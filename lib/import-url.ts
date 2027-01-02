/** URL helpers for import fidelity (audit item 46): comma-safe
 *  srcset parsing and host-based social detection. Pure, no network.
 *
 *  Social detection is by hostname only: "example.com/instagram.com/x"
 *  and "instagram.com.evil.example" are NOT Instagram, and
 *  "notinstagram.com" is not either. Subdomains of the real host
 *  (m.instagram.com, vm.tiktok.com) are. */

export type SocialPlatform =
  | "instagram" | "tiktok" | "youtube" | "facebook" | "pinterest"
  | "x" | "threads" | "snapchat" | "reddit";

const SOCIAL_HOSTS: [SocialPlatform, string[]][] = [
  ["instagram", ["instagram.com", "instagr.am"]],
  ["tiktok", ["tiktok.com"]],
  ["youtube", ["youtube.com", "youtu.be", "youtube-nocookie.com"]],
  ["facebook", ["facebook.com", "fb.watch", "fb.com"]],
  ["pinterest", ["pinterest.com", "pin.it"]],
  ["x", ["x.com", "twitter.com"]],
  ["threads", ["threads.net", "threads.com"]],
  ["snapchat", ["snapchat.com"]],
  ["reddit", ["reddit.com", "redd.it"]],
];

function hostnameOf(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.toLowerCase().replace(/\.$/, "");
  } catch { return null; }
}

/** Which social platform a URL belongs to, by host only. */
export function socialPlatform(raw: string | null | undefined): SocialPlatform | null {
  const host = hostnameOf(raw);
  if (!host) return null;
  for (const [platform, hosts] of SOCIAL_HOSTS)
    for (const h of hosts)
      if (host === h || host.endsWith(`.${h}`)) return platform;
  // Regional Pinterest hosts: pinterest.co.uk, pinterest.de, …
  if (/^(?:[a-z0-9-]+\.)?pinterest\.[a-z]{2,}(?:\.[a-z]{2})?$/.test(host))
    return "pinterest";
  return null;
}

export const isSocialUrl = (raw: string | null | undefined): boolean =>
  socialPlatform(raw) !== null;

/** True when the URL's host is (a subdomain of) `domain`. */
export function hostIs(raw: string | null | undefined, domain: string): boolean {
  const host = hostnameOf(raw);
  const d = domain.toLowerCase().replace(/^www\./, "");
  return Boolean(host && (host === d || host.endsWith(`.${d}`)));
}

export interface SrcsetCandidate {
  url: string;
  /** Width descriptor in px ("800w"), when present. */
  width: number | null;
  /** Density descriptor ("2x"), when present. */
  density: number | null;
}

/** Parse a srcset attribute without splitting on commas inside URLs.
 *
 *  CDN transform URLs carry commas ("…/w_800,h_600,c_fill/photo.jpg
 *  800w, …/w_1600,h_1200/photo.jpg 1600w") and data URLs are mostly
 *  commas; a naive split(",") shreds both. This follows the HTML
 *  srcset tokenization: a URL runs to the next whitespace (a trailing
 *  comma on the URL itself is the separator), then descriptors run
 *  to the next comma. */
export function parseSrcset(srcset: string | null | undefined): SrcsetCandidate[] {
  if (!srcset || typeof srcset !== "string") return [];
  const out: SrcsetCandidate[] = [];
  let i = 0;
  const n = srcset.length;
  while (i < n) {
    // Skip separators between candidates.
    while (i < n && /[\s,]/.test(srcset[i])) i++;
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !/\s/.test(srcset[i])) i++;
    let url = srcset.slice(urlStart, i);
    let width: number | null = null;
    let density: number | null = null;
    if (url.endsWith(",")) {
      // Comma glued to the URL: separator, no descriptors follow.
      url = url.replace(/,+$/, "");
    } else {
      // Descriptors until the next comma (or end).
      const descStart = i;
      while (i < n && srcset[i] !== ",") i++;
      for (const tok of srcset.slice(descStart, i).trim().split(/\s+/).filter(Boolean)) {
        const w = tok.match(/^(\d+)w$/i);
        const d = tok.match(/^(\d+(?:\.\d+)?)x$/i);
        if (w) width = parseInt(w[1], 10);
        else if (d) density = parseFloat(d[1]);
      }
      if (i < n && srcset[i] === ",") i++;
    }
    if (url) out.push({ url, width, density });
  }
  return out;
}

/** Best srcset URL: the smallest candidate at least `minWidth` wide
 *  (hero images), else the widest; density-only sets pick the
 *  highest density. Returns null for an empty/unusable srcset. */
export function bestSrcsetUrl(
  srcset: string | null | undefined, minWidth = 800,
): string | null {
  const candidates = parseSrcset(srcset)
    .filter((c) => !c.url.startsWith("data:"));
  if (!candidates.length) return null;
  const withWidth = candidates.filter((c) => c.width !== null)
    .sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  if (withWidth.length) {
    const bigEnough = withWidth.find((c) => (c.width ?? 0) >= minWidth);
    return (bigEnough ?? withWidth[withWidth.length - 1]).url;
  }
  const withDensity = [...candidates]
    .sort((a, b) => (b.density ?? 1) - (a.density ?? 1));
  return withDensity[0].url;
}

const TRACKING_PARAMS = /^(utm_.+|igsh|igshid|fbclid|gclid|dclid|msclkid|si|feature|ref_src|_r|_t|mc_cid|mc_eid|vero_id|_hsenc|_hsmi)$/i;

/** Canonical form for dedupe: https, no www, no fragment, no
 *  tracking params, no trailing slash, sorted remaining params.
 *  Meaningful query strings (?id=…) are kept. Null if not http(s). */
export function canonicalSourceUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string" || !raw.trim()) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.protocol = "https:";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  if ((u.port === "443" || u.port === "80")) u.port = "";
  u.hash = "";
  for (const key of [...u.searchParams.keys()])
    if (TRACKING_PARAMS.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  // Collapse duplicate slashes some CMSs emit, keep root as "".
  u.pathname = u.pathname.replace(/\/{2,}/g, "/");
  return u.toString().replace(/\/$/, "");
}
