import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import type { Profile } from "@/lib/types";
import { profileCounts } from "@/lib/sync";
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
            .includes(r.recipe?.id)).map((r: any) => r.recipe),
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

export async function POST(req: Request) {
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });
  const me = await sessionBaker(req);
  if (!me) return NextResponse.json({ error: "Log in to save your pantry and favorites." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  // Accept the current { profile } shape; tolerate the old { profiles }
  // shape by picking out only the caller's own entry.
  const p: Profile | undefined = body.profile
    ?? (Array.isArray(body.profiles) ? body.profiles.find((x: Profile) => x?.id === me.id) : undefined);
  if (!p || p.id !== me.id)
    return NextResponse.json({ error: "You can only save your own profile." }, { status: 403 });

  await ensureSchema();
  const q = sql();
  const prevRow = (await q`SELECT data FROM baker_extras WHERE baker_id = ${me.id}`)[0]?.data ?? {};
  const currentVersion = Number.isFinite(prevRow.syncVersion) ? prevRow.syncVersion : 0;
  // Optimistic concurrency: a stale tab/device must merge, never
  // whole-profile replace a newer server copy (the 20 vs 0/1 bug).
  if (typeof body.baseVersion === "number" && body.baseVersion !== currentVersion) {
    console.warn(JSON.stringify({ event: "profile_save_conflict", baker: me.id, baseVersion: body.baseVersion, currentVersion }));
    return NextResponse.json({ error: "Your account changed in another tab. Merging before saving.", syncVersion: currentVersion }, { status: 409 });
  }
  const nextVersion = currentVersion + 1;
  // Profile photo: small image data URL or https URL; anything else
  // (including explicit null/empty from Remove) clears it. A profile
  // that predates the field leaves the stored photo untouched.
  const avatar = p.avatarUrl === undefined ? undefined
    : typeof p.avatarUrl === "string" && p.avatarUrl.length < 600_000 &&
        (/^data:image\/(jpeg|png|webp);base64,/.test(p.avatarUrl) ||
         /^https:\/\/[^\s]{1,500}$/.test(p.avatarUrl))
      ? p.avatarUrl : null;
  const queries: any[] = [
    avatar === undefined
      ? q`UPDATE bakers SET emoji = ${p.emoji ?? ""} WHERE id = ${me.id}`
      : q`UPDATE bakers SET emoji = ${p.emoji ?? ""}, avatar_url = ${avatar} WHERE id = ${me.id}`,
    q`DELETE FROM pantry_items WHERE baker_id = ${me.id}`,
    q`DELETE FROM favorites WHERE baker_id = ${me.id}`,
    q`DELETE FROM bakes_done WHERE baker_id = ${me.id}`,
    q`DELETE FROM ratings WHERE baker_id = ${me.id}`,
    q`DELETE FROM bake_photos WHERE baker_id = ${me.id}`,
    q`DELETE FROM imported_recipes WHERE baker_id = ${me.id}`,
  ];
  for (const ing of (p.pantry ?? []).slice(0, 500)) {
    if (typeof ing !== "string" || !ing.trim()) continue;
    const meta = p.pantryMeta?.[ing.trim().toLowerCase()] ?? {};
    queries.push(q`INSERT INTO pantry_items (baker_id, ingredient, expires_on, quantity)
      VALUES (${me.id}, ${ing.trim().slice(0, 120)},
        ${/^\d{4}-\d{2}-\d{2}$/.test(meta.expires ?? "") ? meta.expires : null},
        ${(meta.quantity ?? "").slice(0, 60)})
      ON CONFLICT (baker_id, ingredient) DO NOTHING`);
  }
  for (const id of (p.favs ?? []).slice(0, 2000))
    if (Number.isFinite(id)) queries.push(q`INSERT INTO favorites VALUES (${me.id}, ${Number(id)}) ON CONFLICT DO NOTHING`);
  for (const [id, at] of Object.entries(p.done ?? {}).slice(0, 2000))
    if (/^\d{4}-\d{2}-\d{2}/.test(String(at)))
      queries.push(q`INSERT INTO bakes_done VALUES (${me.id}, ${Number(id)}, ${String(at).slice(0, 10)}) ON CONFLICT DO NOTHING`);
  for (const [id, r] of Object.entries(p.ratings ?? {}).slice(0, 2000))
    if (r && r.stars >= 1 && r.stars <= 5)
      queries.push(q`INSERT INTO ratings (baker_id, recipe_id, stars, review, photo)
        VALUES (${me.id}, ${Number(id)}, ${Math.round(r.stars)}, ${String(r.review ?? "").slice(0, 4000)},
          ${typeof r.photo === "string" && r.photo.length < 2_000_000
            && !(me.id === "p1" && Number(id) === 5 && r.photo.length === 139571) ? r.photo : null})
        ON CONFLICT DO NOTHING`);
  const deletedIds = new Set((Array.isArray(p.deletedImportedIds)
    ? p.deletedImportedIds : []).filter((n: any) => Number.isFinite(n)).map(Number));
  for (const r of (p.imported ?? []).slice(0, 500))
    if (r && Number.isFinite(r.id) && r.title && !deletedIds.has(Number(r.id)))
      queries.push(q`INSERT INTO imported_recipes VALUES (${me.id}, ${r.id}, ${JSON.stringify(r)}::jsonb) ON CONFLICT DO NOTHING`);
  for (const [id, urls] of Object.entries(p.photos ?? {}).slice(0, 500))
    for (const url of (urls ?? []).slice(0, 20))
      // Privacy cleanup: the deleted floor-plan upload must never be
      // re-saved from a stale on-device profile copy.
      if (typeof url === "string" && url.length < 2_000_000
        && !(me.id === "p1" && Number(id) === 5 && url.length === 139571))
        queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url) VALUES (${me.id}, ${Number(id)}, ${url})`);
  // Deleted-upload tombstones: an older client that does not send the
  // field must not wipe them (its stale copy would resurrect uploads).
  const prevExtras = Array.isArray(p.deletedImportedIds) ? null : prevRow;
  const extras = {
    caption: typeof p.caption === "string" ? p.caption.trim().slice(0, 160) : "",
    deletedImportedIds: (Array.isArray(p.deletedImportedIds)
      ? p.deletedImportedIds : prevExtras?.deletedImportedIds ?? [])
      .filter((n: any) => Number.isFinite(n)).slice(0, 2000).map(Number),
    checkedIngredients: Object.fromEntries(Object.entries(p.checkedIngredients ?? {}).slice(0, 500)
      .map(([k, v]) => [k, (Array.isArray(v) ? v : []).filter((x) => typeof x === "string").slice(0, 80).map((x) => x.slice(0, 120))])),
    reelCollections: (p.reelCollections ?? []).slice(0, 60)
      .filter((c) => c && typeof c.name === "string")
      .map((c) => ({ id: String(c.id ?? "").slice(0, 60), name: c.name.slice(0, 80),
        urls: (Array.isArray(c.urls) ? c.urls : []).filter((u) => typeof u === "string").slice(0, 500) })),
    skippedReels: (p.skippedReels ?? []).filter((u) => typeof u === "string").slice(0, 1000),
    tools: [...new Set((p.tools ?? []).filter((t) => typeof t === "string" && t.trim())
      .map((t) => t.trim().slice(0, 80)))].slice(0, 200),
    followingCookbooks: (p.followingCookbooks ?? []).filter((u) => typeof u === "string").slice(0, 500),
    likedCookbooks: (p.likedCookbooks ?? []).filter((u) => typeof u === "string").slice(0, 500),
    syncVersion: nextVersion, savedAt: new Date().toISOString(),
  };
  queries.push(q`INSERT INTO baker_extras (baker_id, data) VALUES (${me.id}, ${JSON.stringify(extras)}::jsonb)
    ON CONFLICT (baker_id) DO UPDATE SET data = EXCLUDED.data`);
  try { await q.transaction(queries); } catch (e) {
    console.error(JSON.stringify({ event: "profile_save_failed", baker: me.id, error: String(e).slice(0, 300) }));
    return NextResponse.json({ error: "Save failed on the server. Your changes are queued on this device and will retry." }, { status: 500 });
  }
  const counts = profileCounts(p);
  console.info(JSON.stringify({ event: "profile_saved", baker: me.id, syncVersion: nextVersion, counts }));
  return NextResponse.json({ configured: true, saved: me.id, syncVersion: nextVersion, counts });
}
