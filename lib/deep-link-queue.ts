/** Deep-link queueing: /?queue=<encoded reel/recipe URL>&source=sabjen
 *
 *  Opening that link queues the URL in the extractor queue once the
 *  baker is logged in (guests are prompted to log in first, then it
 *  queues). No secret/token is involved — the session cookie is the
 *  only credential, exactly like pasting the link into Add.
 *
 *  Dedupe is the whole point of these helpers: the same reel arrives
 *  as instagram.com/reel/<code>/, /p/<code>/, with ?igsh= tracking,
 *  m.instagram.com, and so on. Canonicalize before comparing, and
 *  compare Instagram posts by shortcode, so an already-queued or
 *  already-extracted recipe is never queued twice.
 */

const TRACKING_PARAMS = /^(utm_.+|igsh|igshid|fbclid|gclid|dclid|msclkid|si|feature|ref_src|_r|_t)$/i;

/** Instagram post/reel shortcode, whatever shape the URL took.
 *  Host-based (audit item 46): "example.com/instagram.com/reel/x"
 *  and "instagram.com.evil.example/reel/x" are not Instagram. */
export function queueShortcode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (host !== "instagram.com" && !host.endsWith(".instagram.com"))
    return null;
  return u.pathname.match(/^\/(?:reel|reels|p|tv)\/([\w-]+)/i)?.[1] ?? null;
}

/** LIKE pattern matching a shortcode as a whole URL path segment,
 *  with LIKE wildcards escaped: shortcodes contain "_", which in
 *  LIKE matches any single character, so the unescaped pattern
 *  %/ABC_def/% also matched ABCxdef and falsely deduped a
 *  different reel. Use with ESCAPE '\\' in SQL. */
export function shortcodeLikePattern(code: string | null | undefined): string {
  return `%/${(code ?? "").replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
}

/** Canonical form of a queueable URL, or null when it is not a valid
 *  http(s) link. Instagram posts collapse to one URL per shortcode;
 *  other links lose their fragment and tracking parameters but keep
 *  meaningful query strings (some recipe sites need ?id=...). */
export function canonicalQueueUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const code = queueShortcode(u.toString());
  if (code) {
    const kind = /^\/p\//i.test(u.pathname) ? "p" : "reel";
    return `https://www.instagram.com/${kind}/${code}/`;
  }
  u.hash = "";
  for (const key of [...u.searchParams.keys()])
    if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
  if (/(^|\.)tiktok\.com$/i.test(u.hostname)) u.search = "";
  return u.toString();
}

/** Same recipe link, allowing for shortcode/tracking/trailing-slash
 *  variants of each other. */
export function sameQueueUrl(a: string | null | undefined,
    b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ca = queueShortcode(a), cb = queueShortcode(b);
  if (ca || cb) return Boolean(ca && cb && ca === cb);
  const na = canonicalQueueUrl(a), nb = canonicalQueueUrl(b);
  if (!na || !nb) return a.trim() === b.trim();
  return na.replace(/\/$/, "") === nb.replace(/\/$/, "");
}

export type ExistingQueueStatus = "pending" | "processing" | "done";

/** Where this URL already stands, from everything the client can see:
 *  my queue rows and finished extractor recipes (GET /api/extractor),
 *  the public queue-status map (GET /api/discover — done for everyone,
 *  pending/processing for my own), and recipes already in the book.
 *  Done wins over in-flight: it is already here, not just coming. */
export function existingQueueStatus(url: string, seen: {
  items?: { url: string | null; status: string }[];
  recipes?: { sourceUrl?: string | null; embedUrl?: string | null }[];
  queueMap?: Record<string, string>;
  bookUrls?: (string | null | undefined)[];
}): ExistingQueueStatus | null {
  let found: ExistingQueueStatus | null = null;
  const note = (status: string | null | undefined) => {
    if (status === "done") found = "done";
    else if (status === "processing" && found !== "done") found = "processing";
    else if (status === "pending" && !found) found = "pending";
  };
  for (const item of seen.items ?? [])
    if (sameQueueUrl(item.url, url)) note(item.status);
  for (const [queuedUrl, status] of Object.entries(seen.queueMap ?? {}))
    if (sameQueueUrl(queuedUrl, url)) note(status);
  if (found === "done") return found;
  for (const r of seen.recipes ?? [])
    if (sameQueueUrl(r.sourceUrl, url) || sameQueueUrl(r.embedUrl, url))
      return "done";
  for (const bookUrl of seen.bookUrls ?? [])
    if (sameQueueUrl(bookUrl, url)) return "done";
  return found;
}

export interface QueueDeepLink {
  /** Canonical URL to queue, or null when the param was not a link. */
  url: string | null;
  /** The &source= tag (e.g. "sabjen"), clipped to a safe label. */
  source: string | null;
}

/** Parse ?queue=...&source=... from a query string. Null when there
 *  is no queue param at all; a present-but-invalid queue value comes
 *  back with url: null so the caller can say so and strip it. */
export function parseQueueDeepLink(search: string): QueueDeepLink | null {
  const params = new URLSearchParams(search);
  if (!params.has("queue")) return null;
  const source = (params.get("source") ?? "").trim()
    .replace(/[^\w-]/g, "").slice(0, 40) || null;
  return { url: canonicalQueueUrl(params.get("queue")), source };
}

/** The same address with queue/source removed (other params and the
 *  hash kept), so a refresh or back-tap never re-queues. */
export function stripQueueParams(pathname: string, search: string,
    hash: string): string {
  const params = new URLSearchParams(search);
  params.delete("queue");
  params.delete("source");
  const rest = params.toString();
  return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}
