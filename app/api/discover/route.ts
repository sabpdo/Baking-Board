import { NextResponse } from "next/server";
import { cleanReel, insertReels, listReels } from "@/lib/discover";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import { createHash, timingSafeEqual } from "node:crypto";
import { jsonError, readJsonBody, serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Daily baking-reel discovery feed (Watch tab).
 * GET  /api/discover -> { configured, reels[], queue: {url: status} }
 *      queue maps extractor-queue URLs to pending/processing/done so the
 *      client can show Add / Queued / Added without extra requests.
 * POST /api/discover -> daily cron inserts up to 50 new reels.
 *      Requires header x-extractor-token = EXTRACTOR_ADMIN_TOKEN.
 *      Body: { reels: [{url,title,creator,caption,thumbnailUrl?,searchQuery}] }
 *      Non-Instagram URLs and non-baking items are filtered server-side;
 *      duplicates (by shortcode) are ignored. If the token is not set in
 *      Vercel, the cron instead appends to lib/discover-seed.json and
 *      pushes — GET merges the seed in memory (reads stay read-only).
 */
export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "discover-get:ip", limit: 600, windowSeconds: 3600 });
  if (limit.limited) return tooManyRequests(limit);
  try {
    const { configured, reels } = await listReels();
    const queue: Record<string, string> = {};
    let me = null;
    if (dbConfigured()) {
      await ensureSchema();
      const q = sql();
      // "Added" (done) is public; who queued what is per-account, so
      // pending/processing only shows for the baker who submitted it.
      me = await sessionBaker(req);
      // Filtered in SQL: done is public, pending/processing only
      // ever leaves the server for its own submitter.
      const rows = me
        ? await q`
            SELECT DISTINCT ON (url) url, status FROM extractor_queue
            WHERE url IS NOT NULL
              AND (status = 'done' OR submitted_by_id = ${me.id})
              AND status <> 'deleted'
            ORDER BY url, CASE status WHEN 'done' THEN 0
              WHEN 'processing' THEN 1 ELSE 2 END, created_at DESC
            LIMIT 1000`
        : await q`
            SELECT DISTINCT ON (url) url, status FROM extractor_queue
            WHERE url IS NOT NULL AND status = 'done'
            ORDER BY url, created_at DESC LIMIT 1000`;
      for (const r of rows as any[]) queue[r.url] = r.status;
    }
    // Guest responses (public reels + done-only queue map) may sit
    // in a short shared cache; a session response carries the
    // baker's own pending/processing map and stays private.
    // Vary: Cookie keeps the variants apart at the CDN.
    const payload = { configured, count: reels.length, reels, queue };
    const etag = `"${createHash("sha256")
      .update(JSON.stringify(payload)).digest("hex").slice(0, 32)}"`;
    const headers = me
      ? { "Cache-Control": "private, no-cache", Vary: "Cookie", ETag: etag }
      : { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
          Vary: "Cookie", ETag: etag };
    if (req.headers.get("if-none-match") === etag)
      return new NextResponse(null, { status: 304, headers });
    return NextResponse.json(payload, { headers });
  } catch (e) {
    return serverError("discover_get_failed", e,
      "Discovery is unavailable right now.");
  }
}

export async function POST(req: Request) {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  if (!token)
    return jsonError("Discovery ingest is not configured.", 503);
  const given = req.headers.get("x-extractor-token") ?? "";
  const a = Buffer.from(given), b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    return jsonError("Unauthorized.", 401);
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });
  const limit = await rateLimit(req, {
    bucket: "discover-ingest:ip", limit: 60, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 500_000);
  if (!body) return jsonError("Bad request.", 400);
  if (body.reels !== undefined && !Array.isArray(body.reels))
    return jsonError("reels must be an array.", 400);
  const incoming = (body.reels ?? []) as unknown[];
  if (incoming.length > 50)
    return jsonError(
      `reels has ${incoming.length} items; the cap is 50. ` +
      "Split the batch — nothing was written.", 400);
  const cleaned = incoming.map(cleanReel).filter(Boolean);
  const added = await insertReels(cleaned as NonNullable<ReturnType<typeof cleanReel>>[]);
  return NextResponse.json({ configured: true, received: incoming.length,
    accepted: cleaned.length, rejected: incoming.length - cleaned.length, added });
}
