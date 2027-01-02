import { createHash } from "node:crypto";
import { del, put } from "@vercel/blob";
import { sniffImageType } from "./validate";
import { dbConfigured, sql } from "./db";
import type { Profile } from "./types";
import { photoFingerprint, type PhotoItem, type PhotoReplacement } from "./sync";

/** Bake/rating/avatar/imported photos belong in Vercel Blob, not as
 *  base64 data URLs in Neon or in every /api/state response. Data
 *  URLs made whole-profile saves exceed Vercel's 4.5MB payload limit
 *  (413 at the edge, no log) and would keep growing with every bake.
 *  On save, each data URL is uploaded once (content-hash pathname,
 *  so retries dedupe) and only the short https URL is stored. The
 *  ack carries fingerprint -> URL replacements so the client can
 *  rewrite its local copy without the server echoing megabytes.
 *  If Blob is not configured or an upload fails, the data URL is
 *  stored as before (never lose a photo) and the ack/health say so
 *  loudly instead of silently. */
export const blobConfigured = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
export const isPhotoDataUrl = (u: unknown): u is string =>
  typeof u === "string" && DATA_URL_RE.test(u);

export interface BlobifyResult {
  replacements: PhotoReplacement[];
  migrated: number;
  fallback: number;
}

async function blobifyUrl(bakerId: string, url: string,
    cache: Map<string, string | null>): Promise<string | null> {
  const hit = cache.get(url);
  if (hit !== undefined) return hit;
  let out: string | null = null;
  const m = url.match(DATA_URL_RE);
  if (m && blobConfigured()) {
    try {
      const bytes = Buffer.from(m[2], "base64");
      // Declared type must match the actual bytes, and one photo is
      // capped well under the save-chunk limit.
      if (bytes.length > 2_000_000 || sniffImageType(bytes) !== m[1]) {
        console.info(JSON.stringify({ event: "photo_blob_rejected",
          baker: bakerId, bytes: bytes.length, declared: m[1] }));
        cache.set(url, null);
        return null;
      }
      const hash = createHash("sha256").update(bytes).digest("hex");
      const ext = m[1] === "jpeg" ? "jpg" : m[1];
      const blob = await put(
        `baking-photos/${bakerId}/${hash}.${ext}`, bytes,
        { access: "public", contentType: `image/${m[1]}`,
          addRandomSuffix: false, allowOverwrite: true });
      out = blob.url;
    } catch (e) {
      console.info(JSON.stringify({ event: "photo_blob_upload_failed",
        baker: bakerId, bytes: url.length, error: String(e).slice(0, 200) }));
    }
  }
  cache.set(url, out);
  return out;
}

class Blobifier {
  cache = new Map<string, string | null>();
  replacements: PhotoReplacement[] = [];
  migrated = 0;
  fallback = 0;
  uploadedBytes = 0;
  constructor(private bakerId: string) {}
  async url(u: unknown): Promise<unknown> {
    if (!isPhotoDataUrl(u)) return u;
    // Per-save upload quota: a runaway client cannot fill Blob in
    // one profile save. Over-quota photos keep their data URL
    // (fallback, loudly counted) instead of being lost.
    if (this.migrated + this.fallback >= 100
        || this.uploadedBytes + u.length > 60_000_000) {
      this.fallback++;
      return u;
    }
    this.uploadedBytes += u.length;
    const hosted = await blobifyUrl(this.bakerId, u, this.cache);
    if (!hosted) { this.fallback++; return u; }
    this.migrated++;
    this.replacements.push({ key: photoFingerprint(u), url: hosted });
    return hosted;
  }
  result(): BlobifyResult {
    // One replacement per distinct photo, even if used twice.
    const seen = new Map<string, PhotoReplacement>();
    for (const r of this.replacements) seen.set(r.key, r);
    return { replacements: [...seen.values()],
      migrated: this.migrated, fallback: this.fallback };
  }
}

/** Rewrite every photo data URL in a profile to its Blob URL. */
export async function blobifyProfile(p: Profile):
    Promise<{ profile: Profile; result: BlobifyResult }> {
  const b = new Blobifier(p.id);
  const photos: Profile["photos"] = {};
  for (const [id, urls] of Object.entries(p.photos ?? {}))
    photos[Number(id)] = await Promise.all(
      (urls ?? []).map(async (u) => await b.url(u) as string));
  const ratings: Profile["ratings"] = {};
  for (const [id, r] of Object.entries(p.ratings ?? {}))
    ratings[Number(id)] = r?.photo
      ? { ...r, photo: await b.url(r.photo) as string } : r;
  const imported = await Promise.all((p.imported ?? []).map(async (r) =>
    r && isPhotoDataUrl(r.imageUrl)
      ? { ...r, imageUrl: await b.url(r.imageUrl) as string } : r));
  const avatarUrl = p.avatarUrl === undefined ? undefined
    : await b.url(p.avatarUrl) as string | null;
  return { profile: { ...p, photos, ratings, imported, avatarUrl },
    result: b.result() };
}

/** Same for one chunk of photo items. */
export async function blobifyItems(bakerId: string, items: PhotoItem[]):
    Promise<{ items: PhotoItem[]; result: BlobifyResult }> {
  const b = new Blobifier(bakerId);
  const out: PhotoItem[] = [];
  for (const item of items) {
    if (item.kind === "importedRecipe") {
      const imageUrl = item.recipe?.imageUrl;
      out.push(isPhotoDataUrl(imageUrl)
        ? { ...item, recipe: { ...item.recipe,
            imageUrl: await b.url(imageUrl) as string } }
        : item);
    } else {
      out.push({ ...item, url: await b.url(item.url) as string });
    }
  }
  return { items: out, result: b.result() };
}

/** True for URLs in our own Blob store (the only ones we delete). */
export const isOwnBlobUrl = (u: unknown): u is string =>
  typeof u === "string"
  && /^https:\/\/[^/]+\.public\.blob\.vercel-storage\.com\/baking-photos\//.test(u);

/** Best-effort Blob deletion; never throws into a save/delete path. */
export async function deleteBlobUrls(urls: Iterable<string>): Promise<number> {
  const targets = [...new Set([...urls].filter(isOwnBlobUrl))].slice(0, 500);
  if (!targets.length || !blobConfigured()) return 0;
  try {
    await del(targets);
    return targets.length;
  } catch (e) {
    console.info(JSON.stringify({ event: "photo_blob_delete_failed",
      count: targets.length, error: String(e).slice(0, 200) }));
    return 0;
  }
}

/**
 * Delete Blob photos that nothing references anymore (photo removed
 * from a profile, account deleted, extractor recipe deleted). A URL
 * still referenced by any baker/recipe row is kept: content-hash
 * paths can be shared across recipes.
 */
export async function deleteUnreferencedBlobs(urls: Iterable<string>): Promise<number> {
  const targets = [...new Set([...urls].filter(isOwnBlobUrl))].slice(0, 500);
  if (!targets.length) return 0;
  if (!dbConfigured()) return deleteBlobUrls(targets);
  try {
    const q = sql();
    const stillUsed = new Set<string>();
    for (const url of targets) {
      const rows = await q`
        SELECT 1 AS hit FROM bake_photos WHERE url = ${url}
        UNION ALL SELECT 1 FROM ratings WHERE photo = ${url}
        UNION ALL SELECT 1 FROM bakers WHERE avatar_url = ${url}
        UNION ALL SELECT 1 FROM imported_recipes WHERE recipe->>'imageUrl' = ${url}
        UNION ALL SELECT 1 FROM extractor_queue
          WHERE result_recipe->>'imageUrl' = ${url}
        LIMIT 1`;
      if (rows.length) stillUsed.add(url);
    }
    return deleteBlobUrls(targets.filter((u) => !stillUsed.has(u)));
  } catch (e) {
    console.info(JSON.stringify({ event: "photo_blob_gc_failed",
      error: String(e).slice(0, 200) }));
    return 0;
  }
}
