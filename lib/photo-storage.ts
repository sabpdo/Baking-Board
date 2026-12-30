import { createHash } from "node:crypto";
import { put } from "@vercel/blob";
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
  constructor(private bakerId: string) {}
  async url(u: unknown): Promise<unknown> {
    if (!isPhotoDataUrl(u)) return u;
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
