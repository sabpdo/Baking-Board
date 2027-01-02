import { NextResponse } from "next/server";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { cleanReel, insertReels } from "@/lib/discover";
import { cleanIdea, insertIdeas } from "@/lib/fresh-ideas";
import { canonicalQueueUrl, queueShortcode } from "@/lib/deep-link-queue";
import { validatePublicUrl } from "@/lib/ssrf";
import { jsonError, readJsonBody, serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * POST /api/daily-seed — one call for the daily seeding cron, so
 * nobody seeds Baking Hub by hand or edits seed files.
 * Requires header x-extractor-token (same admin token as the
 * extractor queue; value lives only in Vercel + the restricted
 * local token file).
 * Body: {
 *   reels: [{url,title,creator,caption,thumbnailUrl?,searchQuery}],
 *   ideas: [{title,creator,summary,tags,sourceUrl,embedUrl?,imageUrl?}],
 *   queue: [{url, kind: "recipe"|"technique", notes?}]
 * }
 * - reels -> Discover/Watch feed (deduped by shortcode in Neon).
 *   Technique reels carry searchQuery "decorating/technique ..." so
 *   they also surface under Techniques.
 * - ideas -> Fresh Ideas shelves (deduped by canonical source URL).
 * - queue -> extractor_queue rows the existing every-10-minutes
 *   extractor cron turns into standardized recipes (category
 *   "techniques" for methods). Deduped by canonical URL against
 *   pending/processing/done rows, so a source is never extracted
 *   twice. Amounts/times come only from the source at extraction
 *   time; this endpoint stores links, never recipe content.
 */
function adminOk(req: Request): boolean {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  const given = req.headers.get("x-extractor-token");
  if (!token || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!process.env.EXTRACTOR_ADMIN_TOKEN)
    return jsonError("Daily seeding is not configured.", 503);
  if (!adminOk(req)) return jsonError("Unauthorized.", 401);
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });
  const limit = await rateLimit(req, {
    bucket: "daily-seed:ip", limit: 60, windowSeconds: 3600 });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 500_000);
  if (!body) return jsonError("Bad request.", 400);
  try {
    await ensureSchema();
    const reelsIn = Array.isArray(body.reels) ? body.reels.slice(0, 50) : [];
    const ideasIn = Array.isArray(body.ideas) ? body.ideas.slice(0, 30) : [];
    const queueIn = Array.isArray(body.queue) ? body.queue.slice(0, 10) : [];

    const reels = reelsIn.map(cleanReel).filter(Boolean) as NonNullable<ReturnType<typeof cleanReel>>[];
    const ideas = ideasIn.map(cleanIdea).filter(Boolean) as NonNullable<ReturnType<typeof cleanIdea>>[];
    const [reelsAdded, ideasAdded] = await Promise.all([
      insertReels(reels), insertIdeas(ideas),
    ]);

    // Queue recipe/technique sources for the extractor cron.
    const q = sql();
    let queued = 0, queueDuplicates = 0, queueRejected = 0;
    for (const item of queueIn) {
      const url = canonicalQueueUrl(item?.url);
      if (!url) { queueRejected++; continue; }
      try { validatePublicUrl(url); } catch { queueRejected++; continue; }
      const kind = item?.kind === "technique" ? "technique" : "recipe";
      const notes = `Daily seed ${kind}: extract only what the source states; `
        + (kind === "technique"
          ? "category techniques, keep it out of Bake Today. "
          : "standardized recipe with component boxes. ")
        + String(item?.notes ?? "").slice(0, 400);
      const shortcode = queueShortcode(url);
      const dup = await q`
        SELECT id FROM extractor_queue
        WHERE status IN ('pending','processing','done')
          AND (canonical_url = ${url} OR url = ${url}
               OR (${shortcode}::text IS NOT NULL AND url LIKE ${`%/${shortcode}/%`}))
        LIMIT 1`;
      if (dup.length) { queueDuplicates++; continue; }
      const id = `seed_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
      try {
        await q`
          INSERT INTO extractor_queue
            (id, url, canonical_url, notes, submitted_by_id, submitted_by_name, status)
          VALUES (${id}, ${url}, ${url}, ${notes},
            'daily-seed', 'Baking Hub daily seed', 'pending')`;
        queued++;
      } catch (e) {
        if (String(e).includes("extractor_queue_canonical_active_unique"))
          queueDuplicates++;
        else throw e;
      }
    }

    return NextResponse.json({
      configured: true,
      reels: { received: reelsIn.length, accepted: reels.length, added: reelsAdded },
      ideas: { received: ideasIn.length, accepted: ideas.length, added: ideasAdded },
      queue: { received: queueIn.length, queued, duplicates: queueDuplicates, rejected: queueRejected },
    });
  } catch (e) {
    return serverError("daily_seed_failed", e, "Daily seeding failed.");
  }
}
