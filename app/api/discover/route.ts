import { NextResponse } from "next/server";
import { cleanReel, insertReels, listReels } from "@/lib/discover";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";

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
  try {
    const { configured, reels } = await listReels();
    const queue: Record<string, string> = {};
    if (dbConfigured()) {
      await ensureSchema();
      const q = sql();
      // "Added" (done) is public; who queued what is per-account, so
      // pending/processing only shows for the baker who submitted it.
      const me = await sessionBaker(req);
      const rows = await q`
        SELECT url, status, submitted_by_id FROM extractor_queue
        WHERE url IS NOT NULL ORDER BY created_at DESC LIMIT 300`;
      for (const r of rows as any[]) {
        if (r.url in queue) continue;
        if (r.status === "done" || (me && r.submitted_by_id === me.id)) queue[r.url] = r.status;
      }
    }
    return NextResponse.json({ configured, count: reels.length, reels, queue });
  } catch (e) {
    return NextResponse.json({ configured: false, error: String(e), reels: [], queue: {} }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  if (!token)
    return NextResponse.json({ error: "EXTRACTOR_ADMIN_TOKEN is not set in Vercel; append to lib/discover-seed.json and push instead — GET merges the seed into Neon." }, { status: 503 });
  if (req.headers.get("x-extractor-token") !== token)
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  const incoming = Array.isArray(body.reels) ? body.reels.slice(0, 50) : [];
  const cleaned = incoming.map(cleanReel).filter(Boolean);
  const added = await insertReels(cleaned as NonNullable<ReturnType<typeof cleanReel>>[]);
  return NextResponse.json({ configured: true, received: incoming.length, accepted: cleaned.length, added });
}
