import { isPublicUrlSyntax, validatePublicUrl } from "./ssrf.ts";

/**
 * Shared server-side validation for stored/user-supplied data.
 * Pure helpers (no DB) so they unit-test directly. Anything that
 * lands in Neon or comes back out of it passes through here: stored
 * URLs are https-only, embeds are allowlisted, ratings support a
 * review with no stars, and recipe payloads are shape-capped.
 */

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const clip = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

export const clipText = (v: unknown, max: number): string =>
  typeof v === "string" ? v.slice(0, max) : "";

export const stringArray = (v: unknown, maxItems: number, maxLen: number): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === "string")
    .slice(0, maxItems).map((x) => x.slice(0, maxLen));

/** https URL on a public host (syntax-level), or null. */
export function safeHttpsUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2048) return null;
  try {
    const u = validatePublicUrl(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch { return null; }
}

const hostMatches = (host: string, suffixes: string[]) =>
  suffixes.some((s) => host === s || host.endsWith(`.${s}`));

/** Hosts whose pages may be iframed as a recipe/reel embed. */
export const EMBED_HOSTS = [
  "instagram.com", "tiktok.com", "youtube.com", "youtube-nocookie.com",
];
export function safeEmbedUrl(v: unknown): string | null {
  const url = safeHttpsUrl(v);
  if (!url) return null;
  return hostMatches(new URL(url).hostname, EMBED_HOSTS) ? url : null;
}

/** Known recipe-image CDNs (mirrors next.config IMAGE_HOSTS and the
 *  client's safePhoto list): an http URL on one of these is upgraded
 *  to https instead of dropped, since the same host serves TLS.
 *  http anywhere else stays rejected. */
export const IMAGE_UPGRADE_HOSTS = [
  "public.blob.vercel-storage.com", "instagram.com", "cdninstagram.com",
  "fbcdn.net", "themealdb.com", "spoonacular.com", "images.unsplash.com",
  "squarespace.com", "images.squarespace-cdn.com",
  "cdn.prod.website-files.com", "lh3.googleusercontent.com",
];
export function upgradeHttpImageUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2048) return null;
  try {
    const u = validatePublicUrl(v);
    if (u.protocol !== "http:") return null;
    if (!hostMatches(u.hostname, IMAGE_UPGRADE_HOSTS)) return null;
    u.protocol = "https:";
    return u.toString();
  } catch { return null; }
}

/** Image URLs we store: https on a public host (http upgraded only
 *  on known image CDNs), or a validated image data URL (magic bytes
 *  checked at upload in photo-storage). */
export function safeImageUrl(v: unknown): string | null {
  if (typeof v === "string"
      && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v)
      && v.length < 2_000_000) return v;
  return safeHttpsUrl(v) ?? upgradeHttpImageUrl(v);
}

/** Furthest ahead a timer alert may be scheduled. The client
 *  allows 48-hour timers (long proof/ferment), so the server cap
 *  must clear that with slack for adjustments; the dispatch chain
 *  + backup sweep hold future rows until they come due. Lives here
 *  (pure, no DB imports) so it unit-tests directly. */
export const MAX_TIMER_FIRE_AHEAD_MS = 72 * 3600_000;

/** Known Web Push service hosts (item: no arbitrary push endpoints). */
export const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];
export function safePushEndpoint(v: unknown): string | null {
  const url = safeHttpsUrl(v);
  if (!url) return null;
  const host = new URL(url).hostname;
  // Apple/WNS use per-device subdomains (web.push.apple.com,
  // *.notify.windows.com); hostMatches covers exact + subdomains.
  return hostMatches(host, PUSH_HOSTS) ? url : null;
}

/** Discover thumbnail/video hosts: Instagram CDNs only. */
export function safeDiscoverMediaUrl(v: unknown): string | null {
  const url = safeHttpsUrl(v);
  if (!url) return null;
  const host = new URL(url).hostname;
  return hostMatches(host, ["instagram.com", "cdninstagram.com", "fbcdn.net"])
    ? url : null;
}

/**
 * Rating stars, review-only supported: 1-5 stays, 0 / null / absent
 * becomes null (a written review with no star rating). Anything
 * else is invalid. Backward compatible: old clients send 1-5.
 */
export function normalizeStars(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === 0) return null;
  if (typeof v === "number" && Number.isFinite(v)) {
    const n = Math.round(v);
    if (n >= 1 && n <= 5) return n;
  }
  return undefined; // invalid
}

/** A rating row is worth storing when it has stars, text, or a photo. */
export const ratingWorthStoring = (stars: number | null, review: string,
  photo?: string | null): boolean =>
  stars !== null || review.trim().length > 0 || Boolean(photo);

/** Sanitize the URL fields of a stored recipe in place on a copy.
 *  Component structure (ingredientsDetail.component, method section
 *  prefixes) is preserved untouched. */
export function sanitizeRecipeUrls<T extends Record<string, any>>(recipe: T): T {
  if (!isRecord(recipe)) return recipe;
  const out: Record<string, any> = { ...recipe };
  out.sourceUrl = safeHttpsUrl(out.sourceUrl);
  out.embedUrl = safeEmbedUrl(out.embedUrl);
  out.imageUrl = safeImageUrl(out.imageUrl);
  return out as T;
}

/** Shape-cap a recipe arriving from the extractor/admin/owner edit.
 *  Returns null when there is no usable title. Never invents
 *  amounts/times: absent fields stay absent/null. Unknown fields
 *  are stripped, never spread through: only the Recipe shape in
 *  lib/types.ts may land in storage (extractorId/ownerId are set by
 *  the API at read time and must never be stored from a payload). */
export function validateRecipePayload(v: unknown): Record<string, any> | null {
  if (!isRecord(v)) return null;
  const title = clip(v.title, 300);
  if (!title) return null;
  const detail = (Array.isArray(v.ingredientsDetail) ? v.ingredientsDetail : [])
    .slice(0, 300).filter(isRecord)
    .map((d) => ({
      amount: typeof d.amount === "string" ? d.amount.slice(0, 120) : null,
      name: clipText(d.name, 300),
      ...(typeof d.component === "string" && d.component.trim()
        ? { component: d.component.trim().slice(0, 120) } : {}),
    })).filter((d) => d.name.trim());
  const nullableText = (x: unknown, max: number) =>
    typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null;
  return sanitizeRecipeUrls({
    ...(Number.isFinite(v.id) ? { id: Math.trunc(v.id as number) } : {}),
    title,
    creator: clipText(v.creator, 160),
    category: clipText(v.category, 80),
    summary: clipText(v.summary, 2000),
    tags: stringArray(v.tags, 40, 80),
    ingredients: stringArray(v.ingredients, 300, 500),
    ingredientsDetail: detail,
    method: stringArray(v.method, 300, 4000),
    notes: typeof v.notes === "string" ? v.notes.slice(0, 8000) : null,
    yieldText: typeof v.yieldText === "string" ? v.yieldText.slice(0, 300) : null,
    timeText: typeof v.timeText === "string" ? v.timeText.slice(0, 300) : null,
    sourceUrl: v.sourceUrl,
    embedUrl: v.embedUrl,
    imageUrl: v.imageUrl,
    featured: v.featured === true,
    groupLabel: nullableText(v.groupLabel, 160),
    variantNote: nullableText(v.variantNote, 300),
    extractionSource: nullableText(v.extractionSource, 80),
    sortOrder: Number.isFinite(v.sortOrder)
      ? Math.trunc(v.sortOrder as number) : 999,
    ...(v.imported === true ? { imported: true } : {}),
    tools: stringArray(v.tools, 60, 120),
  });
}

/** Extractor status transitions. `deleted` is terminal; a finished
 *  recipe can never be un-finished by a stale processor. */
export const EXTRACTOR_TRANSITIONS: Record<string, string[]> = {
  pending: ["processing", "done", "failed"],
  processing: ["processing", "done", "failed", "pending"],
  failed: ["pending", "processing"],
  done: ["done"],
  deleted: [],
};
export const extractorTransitionAllowed = (from: string, to: string): boolean =>
  (EXTRACTOR_TRANSITIONS[from] ?? []).includes(to);

/** Magic-byte image sniffing: declared type must match real bytes. */
export function sniffImageType(bytes: Buffer): "jpeg" | "png" | "webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "png";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF"
      && bytes.subarray(8, 12).toString("ascii") === "WEBP")
    return "webp";
  return null;
}

export { isPublicUrlSyntax };

/** A data URL whose bytes really are the declared image type. */
export function validPhotoDataUrl(u: unknown): u is string {
  if (typeof u !== "string" || u.length >= 2_000_000) return false;
  const m = u.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return false;
  try { return sniffImageType(Buffer.from(m[2], "base64")) === m[1]; }
  catch { return false; }
}
