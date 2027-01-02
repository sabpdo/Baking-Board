import type { Profile, Recipe } from "./types.ts";
import { repairProfile } from "./sanitize.ts";

/** Durable profile-sync contract.
 * Server is source of truth. A local edit is not "saved" until the
 * server acknowledges the exact account, a newer sync version, and
 * the counts it stored. Until then the edit stays in an on-device
 * pending queue and is retried (online/focus/timer/manual).
 *
 * Chunked saves (Dec 29, 2026): a whole-profile POST carrying bake
 * photo data URLs (up to 2MB each) + rating photos + avatar can
 * exceed Vercel's 4.5MB function payload limit, so the request is
 * rejected with 413 at the edge and never reaches the function —
 * no server log, no save, retrying forever. Payloads over
 * MAX_CHUNK_BYTES therefore save in pieces: a slim core profile
 * (no photo data URLs) first, verified by its own ack, then the
 * photos in chunks under the limit, each acked. The pending queue
 * entry is cleared only after the final chunk ack's counts match
 * the full local profile. */
export interface ProfileCounts { done: number; imported: number; favs: number; ratings: number; photos: number }
export interface SaveAck { saved?: unknown; syncVersion?: unknown; counts?: Partial<ProfileCounts>; applied?: unknown;
  avatarUrl?: unknown; photoReplacements?: PhotoReplacement[] }
/** One oversized piece moved out of the core profile into a chunk. */
export type PhotoItem =
  | { kind: "bake" | "rating" | "importedImage"; recipeId: number; url: string }
  | { kind: "avatar"; url: string }
  | { kind: "importedRecipe"; recipe: Recipe };
export interface PendingSave { profile: Profile; baseVersion: number; queuedAt: string; attempts: number }

/** Stay well under Vercel's 4.5MB function payload ceiling. */
export const MAX_CHUNK_BYTES = 2_800_000;
export const isDataUrl = (u: unknown): u is string =>
  typeof u === "string" && u.startsWith("data:");
/** Server-side photo acceptance, mirrored: strings under 2MB, minus
 *  the deleted floor-plan upload that must never be re-saved. */
export const photoAccepted = (bakerId: string, recipeId: number, u: unknown): u is string =>
  typeof u === "string" && u.length < 2_000_000 &&
  !(bakerId === "p1" && recipeId === 5 && u.length === 139571);

export function profileCounts(p: Profile): ProfileCounts {
  const deleted = new Set((p.deletedImportedIds ?? []).filter(Number.isFinite).map(Number));
  return {
    done: Object.entries(p.done ?? {}).slice(0, 2000)
      .filter(([, at]) => /^\d{4}-\d{2}-\d{2}/.test(String(at))).length,
    // Unique by id: the DB primary key dedupes, so counts must too
    // or a duplicated local entry could never ack.
    imported: new Set((p.imported ?? []).slice(0, 500)
      .filter((r) => r && Number.isFinite(r.id) && r.title && !deleted.has(Number(r.id)))
      .map((r) => Number(r.id))).size,
    favs: new Set((p.favs ?? []).slice(0, 2000).filter(Number.isFinite).map(Number)).size,
    // Review-only entries (stars null, text/photo present) count too:
    // the server stores them, so the ack count must include them.
    ratings: Object.values(p.ratings ?? {}).slice(0, 2000)
      .filter((r) => r && ((r.stars != null && r.stars >= 1 && r.stars <= 5)
        || (r.stars == null || r.stars === 0)
          && (String(r.review ?? "").trim() || r.photo))).length,
    // Unique per recipe: chunk uploads dedupe server-side.
    photos: Object.entries(p.photos ?? {}).slice(0, 500)
      .reduce((n, [id, urls]) => n + new Set((urls ?? []).slice(0, 20)
        .filter((u) => photoAccepted(p.id, Number(id), u))).size, 0),
  };
}
export function countsMatch(ack: SaveAck, profile: Profile): boolean {
  const want = profileCounts(profile);
  return (Object.keys(want) as (keyof ProfileCounts)[])
    .every((k) => ack.counts?.[k] === want[k]) && avatarAckMatches(ack, profile);
}
/** The ack must prove the profile photo landed, not just counts:
 *  counts never included the avatar, so a rejected/oversized avatar
 *  acked as "saved", the pending queue cleared, and the photo
 *  vanished on the next reload (Dec 29, 2026). Undefined avatar =
 *  core chunk leaving the stored photo untouched; null = removed;
 *  a data URL may come back as its hosted Blob replacement. */
export function avatarAckMatches(ack: SaveAck, profile: Profile): boolean {
  if (profile.avatarUrl === undefined) return true;
  if (profile.avatarUrl === null) return ack.avatarUrl === null;
  if (ack.avatarUrl === profile.avatarUrl) return true;
  if (!isDataUrl(profile.avatarUrl) || typeof ack.avatarUrl !== "string")
    return false;
  const key = photoFingerprint(profile.avatarUrl);
  return (ack.photoReplacements ?? []).some(
    (r) => r.key === key && r.url === ack.avatarUrl);
}
export const avatarAccepted = (u: unknown): u is string =>
  typeof u === "string" && u.length < 2_000_000 &&
  (/^data:image\/(jpeg|png|webp);base64,/.test(u) ||
   /^https:\/\/[^\s]{1,500}$/.test(u));
export function ackMatches(ack: SaveAck, profile: Profile, baseVersion: number): boolean {
  if (ack.saved !== profile.id) return false;
  if (typeof ack.syncVersion !== "number" || ack.syncVersion <= baseVersion) return false;
  return countsMatch(ack, profile);
}

/** Split a profile into a slim core (no photo data URLs anywhere:
 *  bake photos, rating photos, avatar, imported-recipe images) and
 *  the photo items to upload in chunks after the core ack. If the
 *  core is still oversized (huge imported recipe text), whole
 *  imported recipes move into chunks too, largest first. Non-data
 *  (https) photo URLs stay in the core: they are tiny. */
export function splitProfile(p: Profile): { core: Profile; items: PhotoItem[] } {
  const items: PhotoItem[] = [];
  const photos: Profile["photos"] = {};
  for (const [id, urls] of Object.entries(p.photos ?? {})) {
    photos[Number(id)] = [];
    for (const u of urls ?? []) {
      if (isDataUrl(u)) {
        if (photoAccepted(p.id, Number(id), u))
          items.push({ kind: "bake", recipeId: Number(id), url: u });
      } else if (typeof u === "string") photos[Number(id)].push(u);
    }
    if (!photos[Number(id)].length) delete photos[Number(id)];
  }
  const ratings: Profile["ratings"] = {};
  for (const [id, r] of Object.entries(p.ratings ?? {})) {
    if (!r) continue;
    const { photo, ...rest } = r;
    ratings[Number(id)] = isDataUrl(photo) ? rest
      : photo === undefined ? r : { ...rest, photo };
    if (isDataUrl(photo) && photoAccepted(p.id, Number(id), photo))
      items.push({ kind: "rating", recipeId: Number(id), url: photo });
  }
  let avatarUrl = p.avatarUrl;
  if (isDataUrl(avatarUrl)) {
    // Core omits the field, which the server reads as "leave the
    // stored photo untouched" until the avatar chunk lands.
    // Always chunk it, even if oversized/invalid: dropping it here
    // acked as saved and silently lost the photo. The chunk ack's
    // applied count + avatar check surface any rejection instead.
    items.push({ kind: "avatar", url: avatarUrl });
    avatarUrl = undefined;
  }
  let imported = (p.imported ?? []).map((r) => {
    if (r && isDataUrl(r.imageUrl)) {
      if (r.imageUrl.length < 2_000_000)
        items.push({ kind: "importedImage", recipeId: Number(r.id), url: r.imageUrl });
      return { ...r, imageUrl: null };
    }
    return r;
  });
  const core: Profile = { ...p, photos, ratings, avatarUrl, imported };
  // Still too big: move whole imported recipes into chunks.
  while (JSON.stringify(core).length > MAX_CHUNK_BYTES && imported.length) {
    const biggest = [...imported].sort((a, b) =>
      JSON.stringify(b).length - JSON.stringify(a).length)[0];
    imported = imported.filter((r) => r !== biggest);
    core.imported = imported;
    items.push({ kind: "importedRecipe", recipe: biggest });
  }
  return { core, items };
}

/** Pack photo items into chunks whose JSON stays under the limit.
 *  A single item larger than the limit (impossible for accepted
 *  photos, which cap at 2MB) would travel alone. */
export function chunkItems(items: PhotoItem[],
    limit = MAX_CHUNK_BYTES): PhotoItem[][] {
  const chunks: PhotoItem[][] = [];
  let cur: PhotoItem[] = [], size = 0;
  for (const item of items) {
    const n = JSON.stringify(item).length + 1;
    if (cur.length && size + n > limit) { chunks.push(cur); cur = []; size = 0; }
    cur.push(item); size += n;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export const pendingKey = (id: string) => `bakingPendingSaveV1:${id}`;
export const PENDING_PREFIX = "bakingPendingSaveV1:";
export function parsePending(raw: string | null, id: string): PendingSave | null {
  try {
    const v = JSON.parse(raw ?? "null") as PendingSave | null;
    if (!v || typeof v.baseVersion !== "number") return null;
    // Repair a queued profile before it is merged or re-saved: a
    // malformed pending copy must not wedge every retry/render.
    const repaired = repairProfile(v.profile)?.profile;
    return repaired?.id === id ? { ...v, profile: repaired } : null;
  } catch { return null; }
}
/** Every queued save on this device, any account — a pending entry
 *  whose account is not logged in must still surface (it used to be
 *  invisible, so a logged-out tab looked synced while holding the
 *  only copy of 20 bakes). */
export function scanPending(entries: [string, string | null][]): PendingSave[] {
  const out: PendingSave[] = [];
  for (const [key, raw] of entries) {
    if (!key.startsWith(PENDING_PREFIX)) continue;
    const p = parsePending(raw, key.slice(PENDING_PREFIX.length));
    if (p) out.push(p);
  }
  return out;
}
/** Exact failure for the banner — never a generic "could not save". */
export function describeSyncFailure(step: string, status: number,
    serverError?: string): string {
  const detail = serverError ? ` Server said: ${serverError}` : "";
  if (status === 401)
    return `${step} failed (HTTP 401): this tab is not logged in, so nothing was saved.${detail} Log in and it will retry automatically.`;
  if (status === 403)
    return `${step} failed (HTTP 403): the server refused this profile.${detail}`;
  if (status === 413)
    return `${step} failed (HTTP 413): the save was too large for the server to accept.${detail}`;
  if (status === 409)
    return `${step} hit a newer copy on the server (HTTP 409); merging and retrying.${detail}`;
  if (status === 0)
    return `${step} could not reach the server (network error).${detail} It keeps retrying; your changes are queued on this device.`;
  return `${step} failed (HTTP ${status}).${detail} It keeps retrying; your changes are queued on this device.`;
}
/** Exponential-ish retry cadence, capped; never gives up silently. */
export const retryDelayMs = (attempts: number) =>
  Math.min(60_000, 2_000 * 2 ** Math.min(Math.max(attempts, 0), 5));

/** Fingerprint a photo data URL without echoing it: length + FNV-1a
 *  64-bit over the whole string. The server ack maps fingerprint ->
 *  hosted Blob URL; the client rewrites matching local copies. */
export function photoFingerprint(u: string): string {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < u.length; i++) {
    h ^= BigInt(u.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${u.length}:${h.toString(16)}`;
}
export interface PhotoReplacement { key: string; url: string }
/** Rewrite local photo data URLs to their hosted URLs from an ack.
 *  Counts are unchanged (same photos, shorter addresses), so the
 *  ack count check still holds after rewriting. */
export function applyPhotoReplacements(p: Profile,
    replacements: PhotoReplacement[] | undefined): Profile {
  if (!replacements?.length) return p;
  const map = new Map(replacements.map((r) => [r.key, r.url]));
  const swap = (u: unknown) =>
    isDataUrl(u) ? map.get(photoFingerprint(u)) ?? u : u;
  const photos: Profile["photos"] = {};
  for (const [id, urls] of Object.entries(p.photos ?? {}))
    photos[Number(id)] = [...new Set((urls ?? []).map((u) => swap(u) as string))];
  const ratings: Profile["ratings"] = {};
  for (const [id, r] of Object.entries(p.ratings ?? {}))
    ratings[Number(id)] = r?.photo ? { ...r, photo: swap(r.photo) as string } : r;
  return { ...p, photos, ratings,
    avatarUrl: p.avatarUrl === undefined ? undefined
      : swap(p.avatarUrl) as string | null,
    imported: (p.imported ?? []).map((r) =>
      r && isDataUrl(r.imageUrl)
        ? { ...r, imageUrl: swap(r.imageUrl) as string } : r) };
}
/** Preflight: no save request may approach Vercel's 4.5MB edge
 *  limit. Chunking keeps pieces under MAX_CHUNK_BYTES; anything
 *  still over is refused locally with an exact reason instead of
 *  dying silently as an edge 413. */
export const payloadProblem = (bytes: number): string | null =>
  bytes > MAX_CHUNK_BYTES
    ? `this piece is ${(bytes / 1_000_000).toFixed(1)}MB, over the ` +
      `${(MAX_CHUNK_BYTES / 1_000_000).toFixed(1)}MB safe save limit`
    : null;
/** Portable backup of one profile: everything needed to restore
 *  bakes/favorites/ratings/photos/uploads by hand if sync ever
 *  breaks again. Photos keep whatever address they have (hosted
 *  URL or data URL), so the file is self-describing. */
export function profileBackup(p: Profile, exportedAt: string) {
  return { kind: "baking-hub-profile-backup", version: 1, exportedAt,
    counts: profileCounts(p), profile: p };
}
