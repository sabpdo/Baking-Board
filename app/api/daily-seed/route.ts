import { NextResponse } from "next/server";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { cleanReel, insertReelsQuery } from "@/lib/discover";
import { cleanIdea, insertIdeasQuery } from "@/lib/fresh-ideas";
import { canonicalQueueUrl, queueShortcode, shortcodeLikePattern } from "@/lib/deep-link-queue";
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
 *
 * Atomicity + no silent truncation (audit): the whole batch is
 * validated first — an oversize array, a non-array field, an
 * unknown queue kind, or overlong notes rejects the request with
 * 400 and writes nothing, instead of slicing the tail off and
 * reporting success. Accepted rows then land in ONE transaction
 * (reels + ideas + queue inserts), so a failure mid-batch cannot
 * leave half a day seeded. Individually invalid reels/ideas/queue
 * items are counted as rejected in the response, never dropped
 * silently; duplicates are counted separately from rejections.
 */
const CAPS = { reels: 50, ideas: 30, queue: 10 } as const;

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
  // Validate the batch shape before any write: nothing truncated.
  for (const field of ["reels", "ideas", "queue"] as const) {
    if (body[field] === undefined) continue;
    if (!Array.isArray(body[field]))
      return jsonError(`${field} must be an array.`, 400);
    if (body[field].length > CAPS[field])
      return jsonError(
        `${field} has ${body[field].length} items; the cap is ${CAPS[field]}. ` +
        "Split the batch — nothing was written.", 400);
  }
  const reelsIn = (body.reels ?? []) as unknown[];
  const ideasIn = (body.ideas ?? []) as unknown[];
  const queueIn = (body.queue ?? []) as any[];
  for (const item of queueIn) {
    if (item?.kind !== undefined && item.kind !== "recipe"
        && item.kind !== "technique")
      return jsonError('queue kind must be "recipe" or "technique".', 400);
    if (item?.notes !== undefined
        && (typeof item.notes !== "string" || item.notes.length > 400))
      return jsonError("queue notes must be a string of at most 400 characters.", 400);
  }

  const reels = reelsIn.map(cleanReel).filter(Boolean) as
    NonNullable<ReturnType<typeof cleanReel>>[];
  const ideas = ideasIn.map(cleanIdea).filter(Boolean) as
    NonNullable<ReturnType<typeof cleanIdea>>[];
  // Dedupe within the batch itself (same shortcode / canonical URL
  // twice in one payload is one row, counted once).
  const uniqReels = [...new Map(reels.map((r) => [r.shortcode, r])).values()];
  const uniqIdeas = [...new Map(ideas.map((i) => [i.canonicalUrl, i])).values()];

  type QueueRow = { id: string; url: string; notes: string; shortcode: string | null };
  const queueRows: QueueRow[] = [];
  let queueRejected = 0;
  const seenQueue = new Set<string>();
  for (const item of queueIn) {
    const url = canonicalQueueUrl(item?.url);
    if (!url) { queueRejected++; continue; }
    try {
      if (validatePublicUrl(url).protocol !== "https:") throw new Error("http");
    } catch { queueRejected++; continue; }
    if (seenQueue.has(url)) continue; // in-batch duplicate: counted below
    seenQueue.add(url);
    const kind = item?.kind === "technique" ? "technique" : "recipe";
    queueRows.push({
      id: `seed_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`,
      url,
      shortcode: queueShortcode(url),
      notes: `Daily seed ${kind}: extract only what the source states; `
        + (kind === "technique"
          ? "category techniques, keep it out of Bake Today. "
          : "standardized recipe with component boxes. ")
        + (item?.notes ?? ""),
    });
  }

  try {
    await ensureSchema();
    const q = sql();
    // One transaction for the whole day: reels, ideas, and every
    // queue insert land together or not at all. Queue inserts skip
    // rows already pending/processing/done (canonical URL, exact
    // URL, or Instagram shortcode) inside the same statement, and
    // the partial unique index backstops a racing writer.
    const queries: unknown[] = [];
    if (uniqReels.length) queries.push(insertReelsQuery(q, uniqReels));
    if (uniqIdeas.length) queries.push(insertIdeasQuery(q, uniqIdeas));
    for (const row of queueRows)
      queries.push(q`
        INSERT INTO extractor_queue
          (id, url, canonical_url, notes, submitted_by_id, submitted_by_name, status)
        SELECT ${row.id}, ${row.url}, ${row.url}, ${row.notes},
          'daily-seed', 'Baking Hub daily seed', 'pending'
        WHERE NOT EXISTS (
          SELECT 1 FROM extractor_queue
          WHERE status IN ('pending','processing','done')
            AND (canonical_url = ${row.url} OR url = ${row.url}
                 OR (${row.shortcode}::text IS NOT NULL
                     AND url LIKE ${shortcodeLikePattern(row.shortcode)} ESCAPE '\\')))
        ON CONFLICT DO NOTHING
        RETURNING id`);
    const results = queries.length
      ? await q.transaction(queries as any[]) : [];
    let at = 0;
    const reelsAdded = uniqReels.length
      ? (results[at++] as unknown[]).length : 0;
    const ideasAdded = uniqIdeas.length
      ? (results[at++] as unknown[]).length : 0;
    const queued = queueRows.reduce(
      (n, _row, i) => n + (results[at + i] as unknown[]).length, 0);
    const queueDuplicates = queueIn.length - queueRejected - queued;

    // Every received item is accounted for exactly once:
    // received = added/queued + duplicates + rejected. Duplicates
    // split into in-batch repeats and already-stored rows, so the
    // cron log can tell "seeded the same reel twice today" from
    // "already in the book" instead of guessing from accepted.
    return NextResponse.json({
      configured: true,
      reels: { received: reelsIn.length, accepted: uniqReels.length,
        rejected: reelsIn.length - reels.length, added: reelsAdded,
        duplicates: (reels.length - uniqReels.length)
          + (uniqReels.length - reelsAdded),
        duplicatesInBatch: reels.length - uniqReels.length,
        duplicatesExisting: uniqReels.length - reelsAdded },
      ideas: { received: ideasIn.length, accepted: uniqIdeas.length,
        rejected: ideasIn.length - ideas.length, added: ideasAdded,
        duplicates: (ideas.length - uniqIdeas.length)
          + (uniqIdeas.length - ideasAdded),
        duplicatesInBatch: ideas.length - uniqIdeas.length,
        duplicatesExisting: uniqIdeas.length - ideasAdded },
      queue: { received: queueIn.length, queued,
        duplicates: queueDuplicates, rejected: queueRejected },
    });
  } catch (e) {
    return serverError("daily_seed_failed", e,
      "Daily seeding failed; nothing was written.");
  }
}
