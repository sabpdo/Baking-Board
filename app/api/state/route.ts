import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import type { Profile } from "@/lib/types";
import { MAX_CHUNK_BYTES, photoAccepted, profileCounts, type PhotoItem } from "@/lib/sync";
import { blobConfigured, blobifyItems, blobifyProfile } from "@/lib/photo-storage";
import { decodeEntitiesDeep } from "@/lib/import-sections";
export const dynamic = "force-dynamic";

/**
 * Baker state in Neon Postgres, per account (Dec 26, 2026).
 * GET  -> { configured, me, profiles }
 *   Public bits for every baker: name, claimed, caption, star
 *   ratings/reviews, bake photos, favorites, uploaded recipes, and
 *   who they follow (their Discover profile). Pantry, done dates,
 *   checked ingredients, collections and deleted-upload tombstones
 *   are returned only for the logged-in baker's own profile.
 * POST { profile } -> saves the logged-in baker's own profile only.
 *   A session cookie is required and the profile id must match it;
 *   anything else is rejected, so nobody can overwrite another baker.
 */
export async function GET(req: Request) {
  if (!dbConfigured()) return NextResponse.json({ configured: false, me: null, profiles: [] });
  try {
    await ensureSchema();
    const me = await sessionBaker(req);
    const q = sql();
    const [bakers, pantry, favs, done, ratings, photos, imported, extras] = await Promise.all([
      q`SELECT id, name, emoji, avatar_url, (password_hash IS NOT NULL) AS claimed FROM bakers ORDER BY created_at`,
      q`SELECT baker_id, ingredient, expires_on::text AS expires_on, quantity FROM pantry_items`,
      q`SELECT baker_id, recipe_id::text AS recipe_id FROM favorites`,
      q`SELECT baker_id, recipe_id::text AS recipe_id, done_at::text AS done_at FROM bakes_done`,
      q`SELECT baker_id, recipe_id::text AS recipe_id, stars, review, photo FROM ratings`,
      q`SELECT baker_id, recipe_id::text AS recipe_id, url FROM bake_photos ORDER BY id`,
      q`SELECT baker_id, recipe FROM imported_recipes ORDER BY recipe_id`,
      q`SELECT baker_id, data FROM baker_extras`,
    ]);
    const profiles: Profile[] = bakers.map((b: any) => {
      const own = me?.id === b.id;
      const ownPantry = own ? pantry.filter((r: any) => r.baker_id === b.id) : [];
      return {
        id: b.id, name: b.name, emoji: b.emoji ?? "", avatarUrl: b.avatar_url ?? null, claimed: Boolean(b.claimed),
        caption: String(extras.find((r: any) => r.baker_id === b.id)?.data?.caption ?? "").slice(0, 160),
        pantry: ownPantry.map((r: any) => r.ingredient),
        pantryMeta: Object.fromEntries(ownPantry
          .filter((r: any) => r.expires_on || r.quantity)
          .map((r: any) => [String(r.ingredient).toLowerCase(),
            { expires: r.expires_on ?? undefined, quantity: r.quantity || undefined }])),
        favs: favs.filter((r: any) => r.baker_id === b.id).map((r: any) => Number(r.recipe_id)),
        done: own ? Object.fromEntries(done.filter((r: any) => r.baker_id === b.id).map((r: any) => [Number(r.recipe_id), r.done_at])) : {},
        ratings: Object.fromEntries(ratings.filter((r: any) => r.baker_id === b.id).map((r: any) => [Number(r.recipe_id), { stars: r.stars, review: r.review ?? "", ...(r.photo != null ? { photo: r.photo } : {}) }])),
        imported: imported.filter((r: any) => r.baker_id === b.id
          && !(extras.find((x: any) => x.baker_id === b.id)?.data?.deletedImportedIds ?? [])
            .includes(r.recipe?.id)).map((r: any) => decodeEntitiesDeep(r.recipe)),
        photos: photos.filter((r: any) => r.baker_id === b.id).reduce((m: any, r: any) => ((m[Number(r.recipe_id)] ??= []).push(r.url), m), {}),
        ...(() => { const x = extras.find((r: any) => r.baker_id === b.id)?.data ?? {};
          const pub = { followingCookbooks:
            Array.isArray(x.followingCookbooks) ? x.followingCookbooks : [] };
          return own ? { ...pub,
            checkedIngredients: x.checkedIngredients ?? {},
            reelCollections: Array.isArray(x.reelCollections) ? x.reelCollections : [],
            skippedReels: Array.isArray(x.skippedReels) ? x.skippedReels : [],
            likedCookbooks: Array.isArray(x.likedCookbooks) ? x.likedCookbooks : [],
            // Owned tools/pans: private, owner only, like the pantry.
            tools: Array.isArray(x.tools)
              ? x.tools.filter((t: any) => typeof t === "string").slice(0, 200) : [],
            deletedImportedIds: Array.isArray(x.deletedImportedIds)
              ? x.deletedImportedIds.filter((n: any) => Number.isFinite(n)) : [],
            syncVersion: Number.isFinite(x.syncVersion) ? x.syncVersion : 0 }
            : pub; })(),
      };
    });
    return NextResponse.json({ configured: true, me, profiles },
      { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return NextResponse.json({ configured: true, error: String(e), me: null, profiles: [] }, { status: 500 }); }
}

/** Every POST outcome is logged with payload bytes — a save that
 *  fails silently (401/403 unlogged, or 413 at the edge never
 *  reaching this function) is indistinguishable from no save. */
const logSave = (event: string, fields: Record<string, unknown>) =>
  console.info(JSON.stringify({ event, ...fields }));

async function dbCounts(q: any, bakerId: string) {
  const [done, imported, favs, ratings, photos] = await Promise.all([
    q`SELECT count(*)::int AS n FROM bakes_done WHERE baker_id = ${bakerId}`,
    q`SELECT count(*)::int AS n FROM imported_recipes WHERE baker_id = ${bakerId}`,
    q`SELECT count(*)::int AS n FROM favorites WHERE baker_id = ${bakerId}`,
    q`SELECT count(*)::int AS n FROM ratings WHERE baker_id = ${bakerId}`,
    q`SELECT count(*)::int AS n FROM bake_photos WHERE baker_id = ${bakerId}`,
  ]);
  return { done: done[0].n, imported: imported[0].n, favs: favs[0].n,
    ratings: ratings[0].n, photos: photos[0].n };
}

/** Photo chunk: appends/replaces only the pieces the slim core
 *  left out. Idempotent (bake photos dedupe on retry) and pinned
 *  to the sync version the core save created, so a stale tab's
 *  chunks can never land on a newer profile. Does not bump the
 *  version: core + chunks are one logical save. */
async function saveChunk(me: { id: string }, body: any, bytes: number) {
  const items: PhotoItem[] = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
  await ensureSchema();
  const q = sql();
  const prevRow = (await q`SELECT data FROM baker_extras WHERE baker_id = ${me.id}`)[0]?.data ?? {};
  const currentVersion = Number.isFinite(prevRow.syncVersion) ? prevRow.syncVersion : 0;
  if (body.expectVersion !== currentVersion) {
    logSave("profile_chunk_conflict", { baker: me.id, bytes,
      expectVersion: body.expectVersion ?? null, currentVersion });
    return NextResponse.json({ error: "Your account changed in another tab. Merging before saving.",
      syncVersion: currentVersion }, { status: 409 });
  }
  // Photos go to Blob; only short https URLs land in Neon. If Blob
  // is unavailable the data URL is stored (never lose a photo) and
  // the ack says fallback > 0 so it cannot pass unnoticed.
  const blobified = await blobifyItems(me.id, items);
  const queries: any[] = [];
  let applied = 0;
  for (const item of blobified.items) {
    if (!item || typeof item !== "object") continue;
    if (item.kind === "bake" && Number.isFinite(item.recipeId) &&
        photoAccepted(me.id, Number(item.recipeId), item.url)) {
      queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url)
        SELECT ${me.id}, ${Number(item.recipeId)}, ${item.url}
        WHERE NOT EXISTS (SELECT 1 FROM bake_photos
          WHERE baker_id = ${me.id} AND recipe_id = ${Number(item.recipeId)}
            AND url = ${item.url})`);
      applied++;
    } else if (item.kind === "rating" && Number.isFinite(item.recipeId) &&
        photoAccepted(me.id, Number(item.recipeId), item.url)) {
      queries.push(q`UPDATE ratings SET photo = ${item.url}
        WHERE baker_id = ${me.id} AND recipe_id = ${Number(item.recipeId)}`);
      applied++;
    } else if (item.kind === "avatar" && typeof item.url === "string" &&
        item.url.length < 600_000 &&
        (/^data:image\/(jpeg|png|webp);base64,/.test(item.url) ||
         /^https:\/\/[^\s]{1,500}$/.test(item.url))) {
      queries.push(q`UPDATE bakers SET avatar_url = ${item.url} WHERE id = ${me.id}`);
      applied++;
    } else if (item.kind === "importedImage" && Number.isFinite(item.recipeId) &&
        typeof item.url === "string" && item.url.length < 2_000_000) {
      queries.push(q`UPDATE imported_recipes
        SET recipe = jsonb_set(recipe, '{imageUrl}', to_jsonb(${item.url}::text))
        WHERE baker_id = ${me.id} AND recipe_id = ${Number(item.recipeId)}`);
      applied++;
    } else if (item.kind === "importedRecipe" && item.recipe &&
        Number.isFinite(item.recipe.id) && item.recipe.title) {
      queries.push(q`INSERT INTO imported_recipes VALUES (${me.id}, ${item.recipe.id},
        ${JSON.stringify(decodeEntitiesDeep(item.recipe))}::jsonb)
        ON CONFLICT (baker_id, recipe_id) DO UPDATE SET recipe = EXCLUDED.recipe`);
      applied++;
    }
  }
  try { if (queries.length) await q.transaction(queries); } catch (e) {
    logSave("profile_chunk_failed", { baker: me.id, bytes, items: items.length,
      error: String(e).slice(0, 300) });
    return NextResponse.json({ error: "Photo upload failed on the server. Your changes are queued on this device and will retry." }, { status: 500 });
  }
  const counts = await dbCounts(q, me.id);
  logSave("profile_chunk_saved", { baker: me.id, bytes, items: items.length,
    applied, syncVersion: currentVersion, counts,
    photosMigrated: blobified.result.migrated,
    photosFallback: blobified.result.fallback });
  return NextResponse.json({ configured: true, saved: me.id,
    syncVersion: currentVersion, counts, applied,
    photoReplacements: blobified.result.replacements,
    photoStorage: blobConfigured() ? "blob" : "data-url-fallback" });
}

export async function POST(req: Request) {
  const raw = await req.text().catch(() => "");
  const bytes = Buffer.byteLength(raw);
  // Hard ceiling well under Vercel's 4.5MB edge limit: an oversized
  // save that reaches us gets an exact, logged 413 instead of the
  // silent edge rejection that hid the Dec 29 sync failure.
  if (bytes > MAX_CHUNK_BYTES + 700_000) {
    logSave("profile_save_rejected", { status: 413, bytes, reason: "payload_too_large" });
    return NextResponse.json({ error:
      `That save piece is ${(bytes / 1_000_000).toFixed(1)}MB, over the safe limit. ` +
      "Photos upload in chunks; reload Baking Hub and it will retry in pieces." },
      { status: 413 });
  }
  if (!dbConfigured()) {
    logSave("profile_save_rejected", { status: 503, bytes, reason: "db_not_configured" });
    return NextResponse.json({ configured: false }, { status: 503 });
  }
  const me = await sessionBaker(req);
  if (!me) {
    logSave("profile_save_rejected", { status: 401, bytes, reason: "no_session" });
    return NextResponse.json({ error: "Log in to save your pantry and favorites." }, { status: 401 });
  }
  let body: any;
  try { body = JSON.parse(raw || "{}"); } catch {
    logSave("profile_save_rejected", { status: 400, bytes, baker: me.id, reason: "bad_json" });
    return NextResponse.json({ error: "That save was not readable JSON." }, { status: 400 });
  }
  if (body.mode === "chunk") return saveChunk(me, body, bytes);
  // Accept the current { profile } shape; tolerate the old { profiles }
  // shape by picking out only the caller's own entry.
  const p: Profile | undefined = body.profile
    ?? (Array.isArray(body.profiles) ? body.profiles.find((x: Profile) => x?.id === me.id) : undefined);
  if (!p || p.id !== me.id) {
    logSave("profile_save_rejected", { status: 403, bytes, baker: me.id,
      profileId: p?.id ?? null, reason: "not_own_profile" });
    return NextResponse.json({ error: "You can only save your own profile." }, { status: 403 });
  }
  await ensureSchema();
  const q = sql();
  const prevRow = (await q`SELECT data FROM baker_extras WHERE baker_id = ${me.id}`)[0]?.data ?? {};
  const currentVersion = Number.isFinite(prevRow.syncVersion) ? prevRow.syncVersion : 0;
  // Optimistic concurrency: a stale tab/device must merge, never
  // whole-profile replace a newer server copy (the 20 vs 0/1 bug).
  if (typeof body.baseVersion === "number" && body.baseVersion !== currentVersion) {
    logSave("profile_save_conflict", { baker: me.id, bytes, baseVersion: body.baseVersion, currentVersion });
    return NextResponse.json({ error: "Your account changed in another tab. Merging before saving.", syncVersion: currentVersion }, { status: 409 });
  }
  const nextVersion = currentVersion + 1;
  const blobified = await blobifyProfile(p);
  const bp = blobified.profile;
  // Profile photo: small image data URL or https URL; anything else
  // (including explicit null/empty from Remove) clears it. A profile
  // that predates the field leaves the stored photo untouched.
  const avatar = bp.avatarUrl === undefined ? undefined
    : typeof bp.avatarUrl === "string" && bp.avatarUrl.length < 600_000 &&
        (/^data:image\/(jpeg|png|webp);base64,/.test(bp.avatarUrl) ||
         /^https:\/\/[^\s]{1,500}$/.test(bp.avatarUrl))
      ? bp.avatarUrl : null;
  const queries: any[] = [
    avatar === undefined
      ? q`UPDATE bakers SET emoji = ${bp.emoji ?? ""} WHERE id = ${me.id}`
      : q`UPDATE bakers SET emoji = ${bp.emoji ?? ""}, avatar_url = ${avatar} WHERE id = ${me.id}`,
    q`DELETE FROM pantry_items WHERE baker_id = ${me.id}`,
    q`DELETE FROM favorites WHERE baker_id = ${me.id}`,
    q`DELETE FROM bakes_done WHERE baker_id = ${me.id}`,
    q`DELETE FROM ratings WHERE baker_id = ${me.id}`,
    q`DELETE FROM bake_photos WHERE baker_id = ${me.id}`,
    q`DELETE FROM imported_recipes WHERE baker_id = ${me.id}`,
  ];
  for (const ing of (bp.pantry ?? []).slice(0, 500)) {
    if (typeof ing !== "string" || !ing.trim()) continue;
    const meta = bp.pantryMeta?.[ing.trim().toLowerCase()] ?? {};
    queries.push(q`INSERT INTO pantry_items (baker_id, ingredient, expires_on, quantity)
      VALUES (${me.id}, ${ing.trim().slice(0, 120)},
        ${/^\d{4}-\d{2}-\d{2}$/.test(meta.expires ?? "") ? meta.expires : null},
        ${(meta.quantity ?? "").slice(0, 60)})
      ON CONFLICT (baker_id, ingredient) DO NOTHING`);
  }
  for (const id of (bp.favs ?? []).slice(0, 2000))
    if (Number.isFinite(id)) queries.push(q`INSERT INTO favorites VALUES (${me.id}, ${Number(id)}) ON CONFLICT DO NOTHING`);
  for (const [id, at] of Object.entries(bp.done ?? {}).slice(0, 2000))
    if (/^\d{4}-\d{2}-\d{2}/.test(String(at)))
      queries.push(q`INSERT INTO bakes_done VALUES (${me.id}, ${Number(id)}, ${String(at).slice(0, 10)}) ON CONFLICT DO NOTHING`);
  for (const [id, r] of Object.entries(bp.ratings ?? {}).slice(0, 2000))
    if (r && r.stars >= 1 && r.stars <= 5)
      queries.push(q`INSERT INTO ratings (baker_id, recipe_id, stars, review, photo)
        VALUES (${me.id}, ${Number(id)}, ${Math.round(r.stars)}, ${String(r.review ?? "").slice(0, 4000)},
          ${photoAccepted(me.id, Number(id), r.photo) ? r.photo : null})
        ON CONFLICT DO NOTHING`);
  const deletedIds = new Set((Array.isArray(bp.deletedImportedIds)
    ? bp.deletedImportedIds : []).filter((n: any) => Number.isFinite(n)).map(Number));
  for (const r of (bp.imported ?? []).slice(0, 500))
    if (r && Number.isFinite(r.id) && r.title && !deletedIds.has(Number(r.id)))
      queries.push(q`INSERT INTO imported_recipes VALUES (${me.id}, ${r.id}, ${JSON.stringify(decodeEntitiesDeep(r))}::jsonb) ON CONFLICT DO NOTHING`);
  for (const [id, urls] of Object.entries(bp.photos ?? {}).slice(0, 500))
    // Deduped: counts ack unique photos, and the deleted floor-plan
    // upload must never be re-saved from a stale on-device copy.
    for (const url of [...new Set(urls ?? [])].slice(0, 20))
      if (photoAccepted(me.id, Number(id), url))
        queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url) VALUES (${me.id}, ${Number(id)}, ${url})`);
  // Deleted-upload tombstones: an older client that does not send the
  // field must not wipe them (its stale copy would resurrect uploads).
  const prevExtras = Array.isArray(bp.deletedImportedIds) ? null : prevRow;
  const extras = {
    caption: typeof bp.caption === "string" ? bp.caption.trim().slice(0, 160) : "",
    deletedImportedIds: (Array.isArray(bp.deletedImportedIds)
      ? bp.deletedImportedIds : prevExtras?.deletedImportedIds ?? [])
      .filter((n: any) => Number.isFinite(n)).slice(0, 2000).map(Number),
    checkedIngredients: Object.fromEntries(Object.entries(bp.checkedIngredients ?? {}).slice(0, 500)
      .map(([k, v]) => [k, (Array.isArray(v) ? v : []).filter((x) => typeof x === "string").slice(0, 80).map((x) => x.slice(0, 120))])),
    reelCollections: (bp.reelCollections ?? []).slice(0, 60)
      .filter((c) => c && typeof c.name === "string")
      .map((c) => ({ id: String(c.id ?? "").slice(0, 60), name: c.name.slice(0, 80),
        urls: (Array.isArray(c.urls) ? c.urls : []).filter((u) => typeof u === "string").slice(0, 500) })),
    skippedReels: (bp.skippedReels ?? []).filter((u) => typeof u === "string").slice(0, 1000),
    tools: [...new Set((bp.tools ?? []).filter((t) => typeof t === "string" && t.trim())
      .map((t) => t.trim().slice(0, 80)))].slice(0, 200),
    followingCookbooks: (bp.followingCookbooks ?? []).filter((u) => typeof u === "string").slice(0, 500),
    likedCookbooks: (bp.likedCookbooks ?? []).filter((u) => typeof u === "string").slice(0, 500),
    syncVersion: nextVersion, savedAt: new Date().toISOString(),
  };
  queries.push(q`INSERT INTO baker_extras (baker_id, data) VALUES (${me.id}, ${JSON.stringify(extras)}::jsonb)
    ON CONFLICT (baker_id) DO UPDATE SET data = EXCLUDED.data`);
  try { await q.transaction(queries); } catch (e) {
    logSave("profile_save_failed", { baker: me.id, bytes, error: String(e).slice(0, 300) });
    return NextResponse.json({ error: "Save failed on the server. Your changes are queued on this device and will retry." }, { status: 500 });
  }
  const counts = profileCounts(bp);
  logSave("profile_saved", { baker: me.id, bytes, mode: body.mode ?? "full",
    syncVersion: nextVersion, counts,
    photosMigrated: blobified.result.migrated,
    photosFallback: blobified.result.fallback });
  return NextResponse.json({ configured: true, saved: me.id,
    syncVersion: nextVersion, counts,
    photoReplacements: blobified.result.replacements,
    photoStorage: blobConfigured() ? "blob" : "data-url-fallback" });
}
