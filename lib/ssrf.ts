import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

/**
 * Shared SSRF guard for every server-side fetch of a user-supplied URL
 * (recipe import, source rating, extractor/photo links).
 *
 * Defenses, in order, on the initial URL and on EVERY redirect hop:
 *  - http(s) only, no credentials, explicit ports limited to 80/443
 *  - hostname must be a public DNS name or a public IP literal:
 *    localhost, *.local / *.internal / *.home.arpa, single-label
 *    names, and private / loopback / link-local / CGNAT / multicast /
 *    reserved / documentation IPs are rejected, IPv4-mapped and
 *    IPv4-compatible IPv6 included
 *  - DNS is resolved up front and EVERY answer must be public
 *  - the connection is pinned to a validated address (custom lookup
 *    + TLS servername = original hostname), so a rebinding second
 *    resolution cannot swap in a private address between check and
 *    connect
 *  - redirects are followed manually (max 5) with full revalidation
 *  - response bodies are streamed with a hard byte cap and an
 *    overall timeout; oversized bodies abort instead of buffering
 */

export class SsrfError extends Error {
  constructor(message: string) { super(message); this.name = "SsrfError"; }
}

const v4Parts = (ip: string): number[] | null => {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
};

/** True for any non-public IPv4 address. */
export function isPrivateIpv4(ip: string): boolean {
  const p = v4Parts(ip);
  if (!p) return true; // unparseable: fail closed
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;          // this-host, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true;          // CGNAT shared address space
  if (a === 169 && b === 254) return true;                    // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;           // private
  if (a === 192 && (b === 0 || b === 88 || b === 168)) return true; // IETF special, 6to4 relay, private
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true; // benchmarking, TEST-NET-2
  if (a === 203 && b === 0) return true;                       // TEST-NET-3
  if (a >= 224) return true;                                  // multicast + reserved + broadcast
  return false;
}

/** Expand an IPv6 literal to its 8 hextets, or null if invalid. */
export function ipv6Hextets(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  // Embedded IPv4 tail (::ffff:127.0.0.1) -> two hextets.
  const v4 = s.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4) {
    const p = v4Parts(v4[1]);
    if (!p) return null;
    s = s.slice(0, -v4[1].length)
      + ((p[0] << 8) | p[1]).toString(16) + ":" + ((p[2] << 8) | p[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    for (const h of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
      out.push(parseInt(h, 16));
    }
    return out;
  };
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

/** True for any non-public IPv6 address (mapped v4 judged as v4). */
export function isPrivateIpv6(ip: string): boolean {
  const h = ipv6Hextets(ip);
  if (!h) return true;
  const [a, b] = h;
  if (h.every((x) => x === 0)) return true;                   // :: unspecified
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1 loopback
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0))
    return isPrivateIpv4(`${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`);
  if ((a & 0xffc0) === 0xfe80) return true;                   // fe80::/10 link-local
  if ((a & 0xfe00) === 0xfc00) return true;                   // fc00::/7 unique-local
  if ((a & 0xff00) === 0xff00) return true;                   // multicast
  if (a === 0x0100 && (b & 0xffc0) === 0) return true;        // 100::/64 discard-only (approx /64)
  if (a === 0x2001 && b === 0x0db8) return true;              // documentation
  if (a === 0x2001 && (b & 0xfff0) === 0x0000) return true;   // 2001::/32 Teredo + special
  if (a === 0x2002) return true;                              // 6to4 (embeds a v4 we cannot trust here)
  if ((a & 0xe000) !== 0x2000) return true;                   // outside global unicast 2000::/3
  return false;
}

export const isPrivateIp = (ip: string): boolean =>
  isIP(ip) === 4 ? isPrivateIpv4(ip) : isIP(ip) === 6 ? isPrivateIpv6(ip) : true;

const BLOCKED_SUFFIX = /\.(local|internal|home\.arpa|lan|intranet|corp|onion)$/i;

/**
 * Syntax-level validation (no DNS). Returns the parsed URL or throws
 * SsrfError. Use before storing a user URL; use safeFetch to fetch.
 */
export function validatePublicUrl(raw: unknown): URL {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048)
    throw new SsrfError("Invalid URL.");
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new SsrfError("Invalid URL."); }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new SsrfError("Only http(s) URLs are allowed.");
  if (u.username || u.password) throw new SsrfError("URLs with credentials are not allowed.");
  if (u.port && u.port !== "80" && u.port !== "443")
    throw new SsrfError("Only ports 80 and 443 are allowed.");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || BLOCKED_SUFFIX.test(host))
    throw new SsrfError("That host is not public.");
  const ipKind = isIP(host.replace(/^\[|\]$/g, ""));
  if (ipKind) {
    if (isPrivateIp(host)) throw new SsrfError("That host is not public.");
  } else {
    // Public names have a dot and a plausible TLD; bare labels are
    // intranet names. Reject underscores / leading-trailing hyphens.
    if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host))
      throw new SsrfError("That host is not public.");
  }
  u.hostname = host;
  return u;
}

export const isPublicUrlSyntax = (raw: unknown): boolean => {
  try { validatePublicUrl(raw); return true; } catch { return false; }
};

type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const defaultResolver: Resolver = async (host) =>
  lookup(host, { all: true, verbatim: true });

/** Resolve and require every answer to be a public address. */
export async function resolvePublic(host: string,
    resolve: Resolver = defaultResolver): Promise<{ address: string; family: number }[]> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    if (isPrivateIp(bare)) throw new SsrfError("That host is not public.");
    return [{ address: bare, family: isIP(bare) }];
  }
  let answers: { address: string; family: number }[];
  try { answers = await resolve(bare); }
  catch { throw new SsrfError("That host could not be resolved."); }
  if (!answers.length || answers.some((a) => isPrivateIp(a.address)))
    throw new SsrfError("That host is not public.");
  return answers;
}

export interface SafeFetchResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  finalUrl: string;
  body: Buffer;
  text: string;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** Test seam only; production callers never pass this. */
  resolve?: Resolver;
}

function fetchOnce(u: URL, pinned: { address: string; family: number },
    opts: Required<Pick<SafeFetchOptions, "timeoutMs" | "maxBytes">> & SafeFetchOptions,
    deadline: number): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolvePromise, reject) => {
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80,
      path: u.pathname + u.search,
      method: "GET",
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; BakingHub/1.0; +https://baking-inspiration-board.vercel.app)",
        accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5",
        "accept-encoding": "identity",
        ...opts.headers,
      },
      // Pin the connection to the validated address; TLS still
      // verifies against the original hostname via servername.
      lookup: ((_host: string, _o: unknown, cb: (e: Error | null, a: string, f: number) => void) =>
        cb(null, pinned.address, pinned.family)) as never,
      servername: u.protocol === "https:" && !isIP(u.hostname) ? u.hostname : undefined,
      timeout: Math.max(1, deadline - Date.now()),
    }, (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > opts.maxBytes) {
          req.destroy(new SsrfError("Response too large."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolvePromise({
        status: res.statusCode ?? 0, headers: res.headers,
        body: Buffer.concat(chunks),
      }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new SsrfError("Request timed out.")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * GET a user-supplied URL with the full guard. Redirects (301/302/
 * 303/307/308) are revalidated hop by hop. Throws SsrfError for a
 * blocked target and a plain Error for network failures; callers map
 * both to a generic client message.
 */
export async function safeFetch(raw: unknown,
    options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBytes = options.maxBytes ?? 2_000_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const deadline = Date.now() + timeoutMs;
  let current = validatePublicUrl(raw);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (Date.now() >= deadline) throw new SsrfError("Request timed out.");
    const answers = await resolvePublic(current.hostname, options.resolve);
    const res = await fetchOnce(current, answers[0],
      { ...options, timeoutMs, maxBytes }, deadline);
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      if (hop === maxRedirects) throw new SsrfError("Too many redirects.");
      // Relative redirects resolve against the current URL, then the
      // next loop revalidates syntax + DNS for the new target.
      current = validatePublicUrl(new URL(location, current).toString());
      continue;
    }
    return {
      status: res.status, headers: res.headers,
      finalUrl: current.toString(), body: res.body,
      text: res.body.toString("utf8"),
    };
  }
  throw new SsrfError("Too many redirects.");
}
