import { NextResponse } from "next/server";
import { bumpSyncVersionQuery, dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import type { Profile } from "@/lib/types";
import { avatarAccepted, MAX_CHUNK_BYTES, photoAccepted, profileCounts, type PhotoItem } from "@/lib/sync";
import { blobConfigured, blobifyItems, blobifyProfile, deleteUnreferencedBlobs } from "@/lib/photo-storage";
import { decodeEntitiesDeep } from "@/lib/import-sections";
import { createHash } from "node:crypto";
import { readBodyCapped, serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit, rateLimitUserAndIp } from "@/lib/rate-limit";
import { repairProfile, repairRecipes } from "@/lib/sanitize";
import { csrfOriginOk } from "@/lib/csrf";
import {
  normalizeStars, ratingWorthStoring, safeHttpsUrl, safeImageUrl,
  validPhotoDataUrl, validateRecipePayload,
} from "@/lib/validate";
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
  // Expensive (full public profile payload): per-IP cap. Generous
  // enough for normal browsing/pagination, fatal to scraping loops.
  const getLimit = await rateLimit(req, {
    bucket: "state-get:ip", limit: 600, windowSeconds: 3600 });
  if (getLimit.limited) return tooManyRequests(getLimit);
  try {
    await ensureSchema();
    const me = await sessionBaker(req);
    const q = sql();
    const params = new URL(req.url).searchParams;
    const profileLimit = Math.min(200, Math.max(1,
      Number(params.get("profileLimit")) || 200));
    const profileOffset = Math.max(0, Number(params.get("profileOffset")) || 0);
    // Delta check: a client that already holds the current own
    // sync version can skip the full payload.
    const sinceVersion = params.get("sinceVersion");
    if (me && sinceVersion !== null && /^\d+$/.test(sinceVersion)) {
      const rows = await q`SELECT sync_version FROM baker_extras
        WHERE baker_id = ${me.id}`;
      const current = Number(rows[0]?.sync_version ?? 0);
      if (current === Number(sinceVersion))
        return NextResponse.json({ configured: true, me, unchanged: true,
          syncVersion: current, profiles: [] },
          { headers: { "Cache-Control": "private, no-cache", Vary: "Cookie" } });
    }
    // Summary view (payload split): slim profiles + a public stamp
    // covering every public row count/version, so guests (and clean
    // logged-in tabs) poll this small payload and only fetch the
    // full profiles when the stamp moves.
    if (params.get("view") === "summary") {
      const [bakers, stampRows, ownRows] = await Promise.all([
        q`SELECT b.id, b.name, b.emoji, b.avatar_url,
             e.data->>'caption' AS caption,
             e.data->'followingCookbooks' AS following
           FROM bakers b LEFT JOIN baker_extras e ON e.baker_id = b.id
           ORDER BY b.created_at LIMIT ${profileLimit} OFFSET ${profileOffset}`,
        q`SELECT
            (SELECT count(*) FROM bakers)::int AS bakers,
            (SELECT COALESCE(sum(sync_version),0) FROM baker_extras)::bigint AS versions,
            (SELECT count(*) FROM favorites)::int AS favs,
            (SELECT count(*) FROM ratings)::int AS ratings,
            (SELECT count(*) FROM bake_photos)::int AS photos,
            (SELECT count(*) FROM imported_recipes)::int AS imported,
            (SELECT COALESCE(max(id),0) FROM bake_photos)::bigint AS photo_max`,
        me ? q`SELECT sync_version FROM baker_extras WHERE baker_id = ${me.id}`
           : Promise.resolve([]),
      ]);
      const stamp = createHash("sha256")
        .update(JSON.stringify(stampRows[0] ?? {})).digest("hex").slice(0, 24);
      const profiles = (bakers as any[]).map((b) => ({
        id: b.id, name: b.name, emoji: b.emoji ?? "",
        avatarUrl: safeImageUrl(b.avatar_url), claimed: true,
        caption: String(b.caption ?? "").slice(0, 160),
        pantry: [], pantryMeta: {}, favs: [], done: {}, ratings: {},
        imported: [], photos: {},
        followingCookbooks: Array.isArray(b.following)
          ? b.following.filter((x: any) => typeof x === "string").slice(0, 500) : [],
      }));
      const body = { configured: true, me, profiles, summary: true,
        publicStamp: stamp,
        syncVersion: Number((ownRows as any[])[0]?.sync_version ?? 0),
        pagination: { profileLimit, profileOffset,
          returned: profiles.length,
          nextOffset: profiles.length === profileLimit
            ? profileOffset + profileLimit : null } };
      const etag = `"${createHash("sha256")
        .update(JSON.stringify(body)).digest("hex").slice(0, 32)}"`;
      const headers = me
        ? { "Cache-Control": "private, no-cache", Vary: "Cookie", ETag: etag }
        : { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
            Vary: "Cookie", ETag: etag };
      if (req.headers.get("if-none-match") === etag)
        return new NextResponse(null, { status: 304, headers });
      return NextResponse.json(body, { headers });
    }
    // Page of bakers first; every subquery below is scoped to this
    // page's ids, so pagination actually bounds the payload work
    // instead of reading every baker's rows on every page.
    const bakers = await q`SELECT id, name, emoji, avatar_url,
         (password_hash IS NOT NULL) AS claimed
       FROM bakers ORDER BY created_at
       LIMIT ${profileLimit} OFFSET ${profileOffset}`;
    const pageIds = (bakers as any[]).map((b) => b.id);
    // Private rows (pantry, done dates, full extras) are filtered
    // to the owner IN SQL; other bakers' private data never leaves
    // the database. Public extras are projected to caption +
    // following only, not the whole JSON blob.
    const [pantry, favs, done, ratings, photos, imported, publicExtras, ownExtras] =
      pageIds.length ? await Promise.all([
        me && pageIds.includes(me.id) ? q`SELECT baker_id, ingredient, expires_on::text AS expires_on, quantity
               FROM pantry_items WHERE baker_id = ${me.id}`
           : Promise.resolve([]),
        q`SELECT baker_id, recipe_id::text AS recipe_id FROM favorites
          WHERE baker_id = ANY(${pageIds})`,
        me && pageIds.includes(me.id) ? q`SELECT baker_id, recipe_id::text AS recipe_id, done_at::text AS done_at
               FROM bakes_done WHERE baker_id = ${me.id}`
           : Promise.resolve([]),
        q`SELECT baker_id, recipe_id::text AS recipe_id, stars, review, photo
          FROM ratings WHERE baker_id = ANY(${pageIds})`,
        q`SELECT baker_id, recipe_id::text AS recipe_id, url FROM bake_photos
          WHERE baker_id = ANY(${pageIds}) ORDER BY id`,
        q`SELECT baker_id, recipe FROM imported_recipes
          WHERE baker_id = ANY(${pageIds}) ORDER BY recipe_id`,
        q`SELECT baker_id, data->>'caption' AS caption,
             data->'followingCookbooks' AS following,
             data->'deletedImportedIds' AS deleted_ids
           FROM baker_extras WHERE baker_id = ANY(${pageIds})`,
        me && pageIds.includes(me.id) ? q`SELECT data, sync_version FROM baker_extras WHERE baker_id = ${me.id}`
           : Promise.resolve([]),
      ]) : [[], [], [], [], [], [], [], []];
    const ownData = (ownExtras as any[])[0]?.data ?? {};
    const profiles: Profile[] = bakers.map((b: any) => {
      const own = me?.id === b.id;
      const pub = (publicExtras as any[]).find((r: any) => r.baker_id === b.id);
      const deletedIds: number[] = Array.isArray(pub?.deleted_ids) ? pub.deleted_ids : [];
      return {
        id: b.id, name: b.name, emoji: b.emoji ?? "",
        avatarUrl: safeImageUrl(b.avatar_url),
        // Claimed status is private: public profiles always report
        // claimed so unclaimed accounts cannot be enumerated as
        // takeover targets. Only the owner sees the real value.
        claimed: own ? Boolean(b.claimed) : true,
        caption: String(pub?.caption ?? "").slice(0, 160),
        pantry: own ? (pantry as any[]).map((r: any) => r.ingredient) : [],
        pantryMeta: own ? Object.fromEntries((pantry as any[])
          .filter((r: any) => r.expires_on || r.quantity)
          .map((r: any) => [String(r.ingredient).toLowerCase(),
            { expires: r.expires_on ?? undefined, quantity: r.quantity || undefined }])) : {},
        favs: favs.filter((r: any) => r.baker_id === b.id).map((r: any) => Number(r.recipe_id)),
        done: own ? Object.fromEntries((done as any[])
          .map((r: any) => [Number(r.recipe_id), r.done_at])) : {},
        ratings: Object.fromEntries(ratings.filter((r: any) => r.baker_id === b.id)
          .map((r: any) => [Number(r.recipe_id),
            { stars: r.stars ?? null, review: r.review ?? "",
              ...(safeImageUrl(r.photo) ? { photo: safeImageUrl(r.photo) as string } : {}) }])),
        // Read-side quarantine: a malformed stored recipe (legacy
        // rows, pre-validation writes) is shape-repaired or dropped
        // here, never shipped raw to crash every public render.
        imported: repairRecipes(
          imported.filter((r: any) => r.baker_id === b.id
            && !deletedIds.includes(r.recipe?.id))
            .map((r: any) => validateRecipePayload(decodeEntitiesDeep(r.recipe)))
            .filter(Boolean),
          { requireId: true }).recipes,
        photos: photos.filter((r: any) => r.baker_id === b.id && safeImageUrl(r.url))
          .reduce((m: any, r: any) => ((m[Number(r.recipe_id)] ??= []).push(r.url), m), {}),
        followingCookbooks: Array.isArray(pub?.following)
          ? pub.following.filter((x: any) => typeof x === "string").slice(0, 500) : [],
        ...(own ? (() => {
          // Repair stored extras: a malformed blob must not wedge
          // the owner's sync/render on every load.
          const repaired = repairProfile({ id: b.id, ...ownData })?.profile;
          return {
          checkedIngredients: repaired?.checkedIngredients ?? {},
          reelCollections: (repaired?.reelCollections ?? []).map((c) => ({
            ...c, urls: c.urls.map((u) => safeHttpsUrl(u)).filter(Boolean) as string[] })),
          skippedReels: (repaired?.skippedReels ?? [])
            .map((u) => safeHttpsUrl(u)).filter(Boolean) as string[],
          likedCookbooks: repaired?.likedCookbooks ?? [],
          tools: repaired?.tools ?? [],
          deletedImportedIds: repaired?.deletedImportedIds ?? [],
          syncVersion: Number((ownExtras as any[])[0]?.sync_version
            ?? ownData.syncVersion ?? 0),
          };
        })() : {}),
      };
    });
    const body = { configured: true, me, profiles,
      pagination: { profileLimit, profileOffset,
        returned: profiles.length,
        nextOffset: profiles.length === profileLimit
          ? profileOffset + profileLimit : null } };
    const etag = `"${createHash("sha256")
      .update(JSON.stringify(body)).digest("hex").slice(0, 32)}"`;
    // Shared caching ONLY for guest (no-session) responses, which
    // carry public profile bits alone. A logged-in response holds
    // the owner's private rows and is private/no-cache. Vary:
    // Cookie keeps the two variants apart at any shared cache, so
    // a guest copy can never be served to a session or vice versa.
    const cacheHeaders = me
      ? { "Cache-Control": "private, no-cache", Vary: "Cookie" }
      : { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
          Vary: "Cookie" };
    if (req.headers.get("if-none-match") === etag)
      return new NextResponse(null, { status: 304,
        headers: { ETag: etag, ...cacheHeaders } });
    return NextResponse.json(body,
      { headers: { ...cacheHeaders, ETag: etag } });
  } catch (e) {
    return serverError("state_get_failed", e, "Profiles are unavailable right now.");
  }
}

/** Every POST outcome is logged with payload bytes — a save that
 *  fails silently (401/403 unlogged, or 413 at the edge never
 *  reaching this function) is indistinguishable from no save. */
const logSave = (event: string, fields: Record<string, unknown>) =>
  console.info(JSON.stringify({ event, ...fields }));

/** In-transaction sync-version guard. DO blocks cannot take bind
 *  parameters, so the (server-issued) baker id is quote-escaped and
 *  the version is a validated integer. Raises 'sync_conflict',
 *  aborting the whole transaction, when the version moved. */
const versionGuard = (q: any, bakerId: string, version: number) =>
  q.query(`DO $guard$ BEGIN
    IF COALESCE((SELECT sync_version FROM baker_extras
                 WHERE baker_id = '${bakerId.replace(/'/g, "''")}'), 0)
       <> ${Math.trunc(version)} THEN
      RAISE EXCEPTION 'sync_conflict';
    END IF; END $guard$`);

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
 *  to the sync version the previous piece created, so a stale
 *  tab's chunks can never land on a newer profile. Each chunk
 *  BUMPS the version and returns it: core + chunks are one logical
 *  save for the writer, but polling tabs key off sync_version
 *  (sinceVersion + the summary stamp), and a chunk that did not
 *  bump was invisible to them — avatar/rating-photo/imported
 *  replacements that changed no row count never showed up until a
 *  full reload. The client rebases expectVersion per chunk. */
async function saveChunk(me: { id: string }, body: any, bytes: number) {
  const items: PhotoItem[] = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
  await ensureSchema();
  const q = sql();
  const prevRow = (await q`SELECT data, sync_version FROM baker_extras WHERE baker_id = ${me.id}`)[0] ?? {};
  const currentVersion = Number(prevRow.sync_version ?? prevRow.data?.syncVersion ?? 0);
  if (!Number.isInteger(body.expectVersion) || body.expectVersion !== currentVersion) {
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
        photoAccepted(me.id, Number(item.recipeId), item.url)
        && (validPhotoDataUrl(item.url) || safeHttpsUrl(item.url))) {
      queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url)
        SELECT ${me.id}, ${Number(item.recipeId)}, ${item.url}
        WHERE NOT EXISTS (SELECT 1 FROM bake_photos
          WHERE baker_id = ${me.id} AND recipe_id = ${Number(item.recipeId)}
            AND url = ${item.url})`);
      applied++;
    } else if (item.kind === "rating" && Number.isFinite(item.recipeId) &&
        photoAccepted(me.id, Number(item.recipeId), item.url)
        && (validPhotoDataUrl(item.url) || safeHttpsUrl(item.url))) {
      // Upsert: a review-only rating whose photo was chunked may
      // have no core row yet (empty review, null stars).
      queries.push(q`INSERT INTO ratings (baker_id, recipe_id, stars, review, photo)
        VALUES (${me.id}, ${Number(item.recipeId)}, NULL, '', ${item.url})
        ON CONFLICT (baker_id, recipe_id) DO UPDATE SET photo = EXCLUDED.photo`);
      applied++;
    } else if (item.kind === "avatar" && avatarAccepted(item.url)) {
      queries.push(q`UPDATE bakers SET avatar_url = ${item.url} WHERE id = ${me.id}`);
      applied++;
    } else if (item.kind === "importedImage" && Number.isFinite(item.recipeId) &&
        typeof item.url === "string" && item.url.length < 2_000_000
        && (validPhotoDataUrl(item.url) || safeHttpsUrl(item.url))) {
      queries.push(q`UPDATE imported_recipes
        SET recipe = jsonb_set(recipe, '{imageUrl}', to_jsonb(${item.url}::text))
        WHERE baker_id = ${me.id} AND recipe_id = ${Number(item.recipeId)}`);
      applied++;
    } else if (item.kind === "importedRecipe" && item.recipe &&
        Number.isFinite(item.recipe.id)) {
      // Full schema validation on write: unknown fields stripped,
      // every array/string shape-capped, URLs allowlisted. A
      // malformed chunk recipe is dropped, never stored raw.
      const validated = validateRecipePayload(decodeEntitiesDeep(item.recipe));
      if (!validated) continue;
      validated.id = Math.trunc(item.recipe.id);
      queries.push(q`INSERT INTO imported_recipes VALUES (${me.id}, ${validated.id},
        ${JSON.stringify(validated)}::jsonb)
        ON CONFLICT (baker_id, recipe_id) DO UPDATE SET recipe = EXCLUDED.recipe`);
      applied++;
    }
  }
  const nextVersion = queries.length ? currentVersion + 1 : currentVersion;
  try {
    await q.transaction([
      q`SELECT pg_advisory_xact_lock(hashtext(${`baker-save:${me.id}`}))`,
      // Version re-checked inside the transaction, under the lock:
      // a save that landed after the pre-check aborts this chunk.
      versionGuard(q, me.id, currentVersion),
      ...queries,
      ...(queries.length ? [bumpSyncVersionQuery(q, me.id)] : []),
    ]);
  } catch (e) {
    if (String(e).includes("sync_conflict"))
      return NextResponse.json({ error: "Your account changed in another tab. Merging before saving.",
        syncVersion: currentVersion }, { status: 409 });
    logSave("profile_chunk_failed", { baker: me.id, bytes, items: items.length,
      error: String(e).slice(0, 300) });
    return NextResponse.json({ error: "Photo upload failed on the server. Your changes are queued on this device and will retry." }, { status: 500 });
  }
  const counts = await dbCounts(q, me.id);
  const storedAvatar = (await q`SELECT avatar_url FROM bakers WHERE id = ${me.id}`)[0]?.avatar_url ?? null;
  logSave("profile_chunk_saved", { baker: me.id, bytes, items: items.length,
    applied, syncVersion: nextVersion, counts,
    photosMigrated: blobified.result.migrated,
    photosFallback: blobified.result.fallback });
  return NextResponse.json({ configured: true, saved: me.id,
    syncVersion: nextVersion, counts, applied, avatarUrl: storedAvatar,
    photoReplacements: blobified.result.replacements,
    photoStorage: blobConfigured() ? "blob" : "data-url-fallback" });
}

export async function POST(req: Request) {
  if (!csrfOriginOk(req))
    return NextResponse.json(
      { error: "That request did not come from Baking Hub." }, { status: 403 });
  // Cap enforced before/while streaming (content-length + running
  // total), not after buffering the whole save.
  const capped = await readBodyCapped(req, MAX_CHUNK_BYTES + 700_000);
  const raw = capped ?? "";
  const bytes = Buffer.byteLength(raw);
  // Hard ceiling well under Vercel's 4.5MB edge limit: an oversized
  // save that reaches us gets an exact, logged 413 instead of the
  // silent edge rejection that hid the Dec 29 sync failure.
  if (capped === null || bytes > MAX_CHUNK_BYTES + 700_000) {
    logSave("profile_save_rejected", { status: 413, bytes, reason: "payload_too_large" });
    return NextResponse.json({ error:
      "That save piece is over the safe limit. " +
      "Photos upload in chunks; reload Baking Hub and it will retry in pieces." },
      { status: 413 });
  }
  if (!dbConfigured()) {
    logSave("profile_save_rejected", { status: 503, bytes, reason: "db_not_configured" });
    return NextResponse.json({ configured: false }, { status: 503 });
  }
  const me = await sessionBaker(req);
  if (me) {
    const limit = await rateLimitUserAndIp(req, {
      bucket: "state-save", userId: me.id,
      userLimit: 600, ipLimit: 1200, windowSeconds: 3600 });
    if (limit.limited) return tooManyRequests(limit);
  }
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
  const rawProfile = body.profile
    ?? (Array.isArray(body.profiles)
      ? body.profiles.find((x: any) => x?.id === me.id) : undefined);
  // Repair before anything touches it: a malformed field (pantry as
  // an object, ratings as a string, a recipe with tags as a string)
  // used to 500 here and wedge sync forever, because the client
  // retries the same payload. Wrong-typed fields become empty,
  // unusable imported recipes are quarantined and counted in the log.
  const repair = repairProfile(rawProfile);
  const p: Profile | undefined = repair?.profile;
  if (repair?.dropped.length)
    logSave("profile_repaired", { baker: me.id, bytes, dropped: repair.dropped });
  if (!p || p.id !== me.id) {
    logSave("profile_save_rejected", { status: 403, bytes, baker: me.id,
      profileId: rawProfile?.id ?? null, reason: "not_own_profile" });
    return NextResponse.json({ error: "You can only save your own profile." }, { status: 403 });
  }
  await ensureSchema();
  const q = sql();
  const prevExtrasRow = (await q`SELECT data, sync_version FROM baker_extras WHERE baker_id = ${me.id}`)[0] ?? {};
  const prevRow = prevExtrasRow.data ?? {};
  const currentVersion = Number(prevExtrasRow.sync_version ?? prevRow.syncVersion ?? 0);
  // baseVersion is required: a save that does not name the version
  // it is based on cannot be checked for staleness and is refused.
  if (!Number.isInteger(body.baseVersion) || body.baseVersion < 0) {
    logSave("profile_save_rejected", { status: 400, bytes, baker: me.id,
      reason: "missing_base_version" });
    return NextResponse.json({ error: "That save did not include its base version. Reload Baking Hub and it will retry.",
      syncVersion: currentVersion }, { status: 400 });
  }
  // Optimistic concurrency: a stale tab/device must merge, never
  // whole-profile replace a newer server copy (the 20 vs 0/1 bug).
  if (body.baseVersion !== currentVersion) {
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
    : avatarAccepted(bp.avatarUrl)
      && (validPhotoDataUrl(bp.avatarUrl) || safeHttpsUrl(bp.avatarUrl))
      ? bp.avatarUrl : null;
  const prevAvatar = avatar === undefined
    ? (await q`SELECT avatar_url FROM bakers WHERE id = ${me.id}`)[0]?.avatar_url ?? null
    : avatar;
  const queries: any[] = [
    avatar === undefined
      ? q`UPDATE bakers SET emoji = ${bp.emoji ?? ""} WHERE id = ${me.id}`
      : q`UPDATE bakers SET emoji = ${bp.emoji ?? ""}, avatar_url = ${avatar} WHERE id = ${me.id}`,
  ];
  // Incremental save: diff desired rows against what is stored and
  // write only the changes. The old whole-profile save deleted and
  // reinserted every pantry/fav/done/rating/photo/imported row on
  // every keystroke-debounced save — O(profile) writes, churned ids,
  // and a much bigger blast radius if anything mid-save went wrong.
  // The version guard inside the transaction still aborts the whole
  // save if another tab landed first, so diffing against this
  // snapshot is safe.
  const [exPantry, exFavs, exDone, exRatings, exPhotos, exImported] =
    await Promise.all([
      q`SELECT ingredient, expires_on::text AS expires_on, quantity
        FROM pantry_items WHERE baker_id = ${me.id}`,
      q`SELECT recipe_id::text AS recipe_id FROM favorites WHERE baker_id = ${me.id}`,
      q`SELECT recipe_id::text AS recipe_id, done_at::text AS done_at
        FROM bakes_done WHERE baker_id = ${me.id}`,
      q`SELECT recipe_id::text AS recipe_id, stars, review, photo
        FROM ratings WHERE baker_id = ${me.id}`,
      q`SELECT id, recipe_id::text AS recipe_id, url
        FROM bake_photos WHERE baker_id = ${me.id} ORDER BY id`,
      q`SELECT recipe_id::text AS recipe_id, recipe
        FROM imported_recipes WHERE baker_id = ${me.id}`,
    ]);
  const wantPantry = new Map<string, { expires: string | null; quantity: string }>();
  for (const ing of (bp.pantry ?? []).slice(0, 500)) {
    if (typeof ing !== "string" || !ing.trim()) continue;
    const meta = bp.pantryMeta?.[ing.trim().toLowerCase()] ?? {};
    wantPantry.set(ing.trim().slice(0, 120), {
      expires: /^\d{4}-\d{2}-\d{2}$/.test(meta.expires ?? "") ? meta.expires! : null,
      quantity: (meta.quantity ?? "").slice(0, 60) });
  }
  const havePantry = new Map((exPantry as any[]).map((r) =>
    [r.ingredient, { expires: r.expires_on ?? null, quantity: r.quantity ?? "" }]));
  for (const ing of havePantry.keys())
    if (!wantPantry.has(ing))
      queries.push(q`DELETE FROM pantry_items
        WHERE baker_id = ${me.id} AND ingredient = ${ing}`);
  for (const [ing, meta] of wantPantry) {
    const have = havePantry.get(ing);
    if (!have)
      queries.push(q`INSERT INTO pantry_items (baker_id, ingredient, expires_on, quantity)
        VALUES (${me.id}, ${ing}, ${meta.expires}, ${meta.quantity})
        ON CONFLICT (baker_id, ingredient) DO UPDATE
          SET expires_on = EXCLUDED.expires_on, quantity = EXCLUDED.quantity`);
    else if (have.expires !== meta.expires || have.quantity !== meta.quantity)
      queries.push(q`UPDATE pantry_items
        SET expires_on = ${meta.expires}, quantity = ${meta.quantity}
        WHERE baker_id = ${me.id} AND ingredient = ${ing}`);
  }
  const wantFavs = new Set((bp.favs ?? []).slice(0, 2000)
    .filter((id) => Number.isFinite(id)).map(Number));
  const haveFavs = new Set((exFavs as any[]).map((r) => Number(r.recipe_id)));
  for (const id of haveFavs)
    if (!wantFavs.has(id))
      queries.push(q`DELETE FROM favorites WHERE baker_id = ${me.id} AND recipe_id = ${id}`);
  for (const id of wantFavs)
    if (!haveFavs.has(id))
      queries.push(q`INSERT INTO favorites VALUES (${me.id}, ${id}) ON CONFLICT DO NOTHING`);
  const wantDone = new Map<number, string>();
  for (const [id, at] of Object.entries(bp.done ?? {}).slice(0, 2000))
    if (/^\d{4}-\d{2}-\d{2}/.test(String(at)))
      wantDone.set(Number(id), String(at).slice(0, 10));
  const haveDone = new Map((exDone as any[]).map((r) =>
    [Number(r.recipe_id), String(r.done_at).slice(0, 10)]));
  for (const id of haveDone.keys())
    if (!wantDone.has(id))
      queries.push(q`DELETE FROM bakes_done WHERE baker_id = ${me.id} AND recipe_id = ${id}`);
  for (const [id, at] of wantDone)
    if (!haveDone.has(id))
      queries.push(q`INSERT INTO bakes_done VALUES (${me.id}, ${id}, ${at}) ON CONFLICT DO NOTHING`);
    else if (haveDone.get(id) !== at)
      queries.push(q`UPDATE bakes_done SET done_at = ${at}
        WHERE baker_id = ${me.id} AND recipe_id = ${id}`);
  const wantRatings = new Map<number,
    { stars: number | null; review: string; photo: string | null }>();
  for (const [id, r] of Object.entries(bp.ratings ?? {}).slice(0, 2000)) {
    const stars = r ? normalizeStars(r.stars) : undefined;
    const review = String(r?.review ?? "").slice(0, 4000);
    const photo = r && photoAccepted(me.id, Number(id), r.photo)
      && (validPhotoDataUrl(r.photo) || safeHttpsUrl(r.photo)) ? r.photo : null;
    if (stars !== undefined && ratingWorthStoring(stars, review, photo))
      wantRatings.set(Number(id), { stars: stars ?? null, review, photo });
  }
  const haveRatings = new Map((exRatings as any[]).map((r) =>
    [Number(r.recipe_id),
     { stars: r.stars ?? null, review: r.review ?? "", photo: r.photo ?? null }]));
  for (const id of haveRatings.keys())
    if (!wantRatings.has(id))
      queries.push(q`DELETE FROM ratings WHERE baker_id = ${me.id} AND recipe_id = ${id}`);
  for (const [id, r] of wantRatings) {
    const have = haveRatings.get(id);
    if (!have || have.stars !== r.stars || have.review !== r.review
        || have.photo !== r.photo)
      queries.push(q`INSERT INTO ratings (baker_id, recipe_id, stars, review, photo)
        VALUES (${me.id}, ${id}, ${r.stars}, ${r.review}, ${r.photo})
        ON CONFLICT (baker_id, recipe_id) DO UPDATE
          SET stars = EXCLUDED.stars, review = EXCLUDED.review,
              photo = EXCLUDED.photo`);
  }
  const deletedIds = new Set((Array.isArray(bp.deletedImportedIds)
    ? bp.deletedImportedIds : []).filter((n: any) => Number.isFinite(n)).map(Number));
  const wantImported = new Map<number, string>();
  for (const r of (bp.imported ?? []).slice(0, 500)) {
    if (!r || !Number.isFinite(r.id) || deletedIds.has(Number(r.id))) continue;
    const validated = validateRecipePayload(decodeEntitiesDeep(r));
    if (!validated) continue;
    validated.id = Math.trunc(r.id);
    wantImported.set(validated.id, JSON.stringify(validated));
  }
  const haveImported = new Map((exImported as any[]).map((r) => {
    const v = validateRecipePayload(decodeEntitiesDeep(r.recipe));
    if (v) v.id = Number(r.recipe_id);
    return [Number(r.recipe_id), v ? JSON.stringify(v) : ""] as const;
  }));
  for (const id of haveImported.keys())
    if (!wantImported.has(id))
      queries.push(q`DELETE FROM imported_recipes
        WHERE baker_id = ${me.id} AND recipe_id = ${id}`);
  for (const [id, json] of wantImported)
    if (haveImported.get(id) !== json)
      queries.push(q`INSERT INTO imported_recipes
        VALUES (${me.id}, ${id}, ${json}::jsonb)
        ON CONFLICT (baker_id, recipe_id) DO UPDATE SET recipe = EXCLUDED.recipe`);
  const wantPhotos = new Set<string>();
  for (const [id, urls] of Object.entries(bp.photos ?? {}).slice(0, 500))
    // Deduped: counts ack unique photos, and the deleted floor-plan
    // upload must never be re-saved from a stale on-device copy.
    for (const url of [...new Set(urls ?? [])].slice(0, 20))
      if (photoAccepted(me.id, Number(id), url)
          && (validPhotoDataUrl(url) || safeHttpsUrl(url)))
        wantPhotos.add(`${Number(id)}\n${url}`);
  const havePhotos = new Set<string>();
  for (const r of exPhotos as any[]) {
    const key = `${Number(r.recipe_id)}\n${r.url}`;
    // Removed or duplicate rows go; kept rows keep their id/order.
    if (!wantPhotos.has(key) || havePhotos.has(key))
      queries.push(q`DELETE FROM bake_photos WHERE id = ${r.id}`);
    else havePhotos.add(key);
  }
  for (const key of wantPhotos)
    if (!havePhotos.has(key)) {
      const [id, url] = key.split("\n");
      queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url)
        VALUES (${me.id}, ${Number(id)}, ${url})`);
    }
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
        urls: (Array.isArray(c.urls) ? c.urls : [])
          .map((u) => safeHttpsUrl(u)).filter(Boolean).slice(0, 500) })),
    skippedReels: (bp.skippedReels ?? []).map((u) => safeHttpsUrl(u)).filter(Boolean).slice(0, 1000),
    tools: [...new Set((bp.tools ?? []).filter((t) => typeof t === "string" && t.trim())
      .map((t) => t.trim().slice(0, 80)))].slice(0, 200),
    followingCookbooks: (bp.followingCookbooks ?? []).filter((u) => typeof u === "string" && u.length <= 120).slice(0, 500),
    likedCookbooks: (bp.likedCookbooks ?? []).filter((u) => typeof u === "string" && u.length <= 120).slice(0, 500),
    syncVersion: nextVersion, savedAt: new Date().toISOString(),
  };
  queries.push(q`INSERT INTO baker_extras (baker_id, data, sync_version)
    VALUES (${me.id}, ${JSON.stringify(extras)}::jsonb, ${nextVersion})
    ON CONFLICT (baker_id) DO UPDATE SET data = EXCLUDED.data,
      sync_version = EXCLUDED.sync_version`);
  // Blob photos referenced before this save, for cleanup of any
  // the new profile no longer references (removed photos/avatar).
  const prevBlobRows = await q`
    SELECT url FROM bake_photos WHERE baker_id = ${me.id}
    UNION SELECT photo FROM ratings WHERE baker_id = ${me.id} AND photo IS NOT NULL
    UNION SELECT avatar_url FROM bakers WHERE id = ${me.id} AND avatar_url IS NOT NULL
    UNION SELECT recipe->>'imageUrl' FROM imported_recipes
      WHERE baker_id = ${me.id} AND recipe->>'imageUrl' IS NOT NULL`
    .catch(() => []);
  try {
    await q.transaction([
      q`SELECT pg_advisory_xact_lock(hashtext(${`baker-save:${me.id}`}))`,
      // Version enforced inside the transaction under the lock, not
      // just by the pre-check above: two racing saves from the same
      // base version cannot both land.
      versionGuard(q, me.id, currentVersion),
      ...queries,
    ]);
  } catch (e) {
    if (String(e).includes("sync_conflict")) {
      logSave("profile_save_conflict", { baker: me.id, bytes,
        baseVersion: body.baseVersion, currentVersion });
      return NextResponse.json({ error: "Your account changed in another tab. Merging before saving.",
        syncVersion: currentVersion }, { status: 409 });
    }
    logSave("profile_save_failed", { baker: me.id, bytes, error: String(e).slice(0, 300) });
    return NextResponse.json({ error: "Save failed on the server. Your changes are queued on this device and will retry." }, { status: 500 });
  }
  // Delete Blob files for photos this save removed (still-referenced
  // URLs are kept by deleteUnreferencedBlobs' reference check).
  const keptUrls = new Set<string>([
    ...Object.values(bp.photos ?? {}).flat(),
    ...Object.values(bp.ratings ?? {}).map((r) => r?.photo).filter(Boolean) as string[],
    ...(bp.avatarUrl ? [bp.avatarUrl] : []),
    ...(bp.imported ?? []).map((r) => r?.imageUrl).filter(Boolean) as string[],
    ...blobified.result.replacements.map((r) => r.url),
  ]);
  const removedUrls = (prevBlobRows as any[]).map((r) => r.url)
    .filter((u: string) => u && !keptUrls.has(u));
  if (removedUrls.length) await deleteUnreferencedBlobs(removedUrls);
  const counts = profileCounts(bp);
  logSave("profile_saved", { baker: me.id, bytes, mode: body.mode ?? "full",
    syncVersion: nextVersion, counts,
    photosMigrated: blobified.result.migrated,
    photosFallback: blobified.result.fallback });
  return NextResponse.json({ configured: true, saved: me.id,
    syncVersion: nextVersion, counts, avatarUrl: prevAvatar,
    photoReplacements: blobified.result.replacements,
    photoStorage: blobConfigured() ? "blob" : "data-url-fallback" });
}
