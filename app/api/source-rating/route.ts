import { NextResponse } from "next/server";
import { requireSession, tooManyRequests } from "@/lib/api-guard";
import { rateLimitUserAndIp } from "@/lib/rate-limit";
import { safeFetch, validatePublicUrl } from "@/lib/ssrf";
import { findRecipeAggregate } from "@/lib/source-rating";

export const dynamic = "force-dynamic";

/** Rating/review count from the recipe's own source page, where the
 *  source publishes one (schema.org aggregateRating). Never invented:
 *  no aggregateRating on the page -> nulls. Cached in memory per URL.
 *  Session + rate limits (it fetches a user-supplied URL), shared
 *  SSRF guard for the fetch itself.
 *  GET /api/source-rating?url=<recipe source url>
 *  -> { rating, reviewCount, source } with source = page hostname. */
const cache = new Map<string, { at: number; ttl: number; body: unknown }>();
const POSITIVE_TTL = 24 * 3600 * 1000;
const NEGATIVE_TTL = 3600 * 1000;

export async function GET(req: Request) {
  const { me, response } = await requireSession(req, "Log in first.");
  if (response) return response;
  const limit = await rateLimitUserAndIp(req, {
    bucket: "source-rating", userId: me.id,
    userLimit: 120, ipLimit: 240, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const raw = new URL(req.url).searchParams.get("url") ?? "";
  let target: URL;
  try { target = validatePublicUrl(raw); } catch {
    return NextResponse.json({ rating: null, reviewCount: null, source: null }, { status: 400 });
  }
  if (/instagram\.com$/.test(target.hostname))
    return NextResponse.json({ rating: null, reviewCount: null, source: null });
  const key = target.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return NextResponse.json(hit.body);
  let body: unknown = { rating: null, reviewCount: null, source: target.hostname.replace(/^www\./, "") };
  // null = do not cache (fetch failed/blocked/non-HTML: transient).
  let ttl: number | null = null;
  try {
    const res = await safeFetch(target.toString(), { timeoutMs: 8_000, maxBytes: 2_000_000 });
    if (res.status >= 200 && res.status < 300
        && String(res.headers["content-type"] ?? "").includes("text/html")) {
      ttl = NEGATIVE_TTL; // page read fine; no rating found (yet)
      const blocks = res.text.matchAll(
        /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
      for (const m of blocks) {
        try {
          const found = findRecipeAggregate(JSON.parse(m[1].trim()));
          if (found) {
            body = { ...found, source: target.hostname.replace(/^www\./, "") };
            ttl = POSITIVE_TTL;
            break;
          }
        } catch { /* malformed JSON-LD on that page: keep looking */ }
      }
    }
  } catch { /* source unreachable/blocked: honest nulls */ }
  if (ttl !== null) {
    if (cache.size > 1000) cache.clear();
    cache.set(key, { at: Date.now(), ttl, body });
  }
  return NextResponse.json(body);
}
