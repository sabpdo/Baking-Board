import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Rating/review count from the recipe's own source page, where the
 *  source publishes one (schema.org aggregateRating). Never invented:
 *  no aggregateRating on the page -> nulls. Cached in memory per URL.
 *  GET /api/source-rating?url=<recipe source url>
 *  -> { rating, reviewCount, source } with source = page hostname. */
const cache = new Map<string, { at: number; body: unknown }>();
const TTL = 24 * 3600 * 1000;

function blockedHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === "::1" || h.includes(":");
}

function findAggregate(node: unknown, depth = 0): { rating: number; reviewCount: number } | null {
  if (!node || typeof node !== "object" || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const item of node) { const hit = findAggregate(item, depth + 1); if (hit) return hit; }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const agg = obj.aggregateRating as Record<string, unknown> | undefined;
  if (agg && typeof agg === "object") {
    const rating = Number(agg.ratingValue);
    const count = Number(agg.reviewCount ?? agg.ratingCount);
    if (Number.isFinite(rating) && rating > 0 && rating <= 5 &&
        Number.isFinite(count) && count > 0) {
      return { rating: Math.round(rating * 10) / 10, reviewCount: Math.round(count) };
    }
  }
  for (const v of Object.values(obj)) { const hit = findAggregate(v, depth + 1); if (hit) return hit; }
  return null;
}

export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get("url") ?? "";
  let target: URL;
  try { target = new URL(raw); } catch {
    return NextResponse.json({ rating: null, reviewCount: null, source: null }, { status: 400 });
  }
  if (!/^https?:$/.test(target.protocol) || blockedHost(target.hostname) ||
      /instagram\.com$/.test(target.hostname)) {
    return NextResponse.json({ rating: null, reviewCount: null, source: null });
  }
  const key = target.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.body);
  let body: unknown = { rating: null, reviewCount: null, source: target.hostname.replace(/^www\./, "") };
  try {
    const res = await fetch(target, {
      signal: AbortSignal.timeout(8000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; BakingHub/1.0; +https://baking-inspiration-board.vercel.app)" },
      redirect: "follow",
    });
    if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) {
      const html = (await res.text()).slice(0, 2_000_000);
      const blocks = html.matchAll(
        /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
      for (const m of blocks) {
        try {
          const found = findAggregate(JSON.parse(m[1].trim()));
          if (found) {
            body = { ...found, source: target.hostname.replace(/^www\./, "") };
            break;
          }
        } catch { /* malformed JSON-LD on that page: keep looking */ }
      }
    }
  } catch { /* source unreachable: honest nulls */ }
  cache.set(key, { at: Date.now(), body });
  return NextResponse.json(body);
}
