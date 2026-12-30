import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import { normalizeExtractorRecipe } from "@/lib/extractor-recipe";
import { canonicalQueueUrl, sameQueueUrl } from "@/lib/deep-link-queue";
import { sendRecipeLoadedPush } from "@/lib/push";

export const dynamic = "force-dynamic";

/**
 * Extractor queue — paste a reel/URL/text/photo link, Crystal's cron
 * processes it into a standardized recipe.
 *
 * GET  /api/extractor            -> { configured, items[], recipes[] }
 *      items: the logged-in baker's own queue rows (guests see none);
 *      recipes: result_recipe of done items, merged into the Recipes
 *      grid by the client (finished recipes are public).
 *      With header x-extractor-token === EXTRACTOR_ADMIN_TOKEN, items
 *      is every pending row, oldest first (cron processing view).
 * POST /api/extractor            -> enqueue. Body: { url?, text?,
 *      photoUrl?, notes? }. Login required (session cookie); the
 *      submitter is taken from the session, never from the body.
 *      URLs validated http(s), 10 submissions/hour/IP. A URL already
 *      pending/processing/done (shortcode/tracking variants included)
 *      returns { duplicate: true, item: { id, status } } instead of a
 *      second queue row — this is what makes the ?queue= deep link
 *      (and double-taps) safe to fire once per load.
 * DELETE /api/extractor          -> delete my own finished import.
 *      Body: { extractorId } or { recipeId }. Login required; only
 *      the baker who submitted it can delete it. The row stays as a
 *      'deleted' tombstone with its recipe cleared, so no stale feed
 *      or late cron update can bring it back.
 * PATCH /api/extractor           -> cron processing update. Requires
 *      header x-extractor-token === EXTRACTOR_ADMIN_TOKEN (Vercel env).
 *      Body: { id, status, resultRecipe?, error? }.
 *      Without the token set, PATCH is disabled (503) — the cron can
 *      instead update extractor_queue directly in Neon. See README.
 */

const STATUSES = ["pending", "processing", "done", "failed"] as const;
type Status = (typeof STATUSES)[number] | "deleted";

// Best-effort per-instance rate limit (serverless instances are ephemeral;
// this blunts casual abuse, it is not a hard guarantee).
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 10;
}

function validUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const clip = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

/** True only when the request carries the cron admin token. */
function extractorAdmin(req: Request): boolean {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  const given = req.headers.get("x-extractor-token");
  if (!token || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!dbConfigured()) return NextResponse.json({ configured: false, items: [], recipes: [] });
  // A token header that does not match is an auth failure, never a
  // silent fallthrough to the public view.
  if (req.headers.get("x-extractor-token") && !extractorAdmin(req))
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    await ensureSchema();
    const q = sql();
    const admin = extractorAdmin(req);
    const rows = admin
      ? await q`
          SELECT id, url, source_text, photo_url, notes,
                 submitted_by_id, submitted_by_name, status,
                 result_recipe, error,
                 created_at::text AS created_at, updated_at::text AS updated_at
          FROM extractor_queue WHERE status = 'pending'
          ORDER BY created_at ASC LIMIT 100`
      : await q`
          SELECT id, url, source_text, photo_url, notes,
                 submitted_by_id, submitted_by_name, status,
                 result_recipe, error,
                 created_at::text AS created_at, updated_at::text AS updated_at
          FROM extractor_queue ORDER BY created_at DESC LIMIT 500`;
    const items = rows.map((r: any) => ({
      id: r.id, url: r.url, text: r.source_text, photoUrl: r.photo_url,
      notes: r.notes ?? "", submittedById: r.submitted_by_id,
      submittedByName: r.submitted_by_name, status: r.status as Status,
      resultRecipe: r.result_recipe ? normalizeExtractorRecipe(r.result_recipe) : null, error: r.error ?? null,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }));
    if (admin)
      return NextResponse.json({ configured: true, admin: true, items, recipes: [] });
    const me = await sessionBaker(req);
    return NextResponse.json({
      configured: true,
      items: me ? items.filter((i) => i.submittedById === me.id && i.status !== "deleted") : [],
      // Finished recipes are public; each carries its queue id and
      // submitter so the importer (and only the importer) gets a
      // Delete button for it.
      recipes: items.filter((i) => i.status === "done" && i.resultRecipe)
        .map((i) => ({ ...i.resultRecipe, extractorId: i.id, ownerId: i.submittedById })),
    });
  } catch (e) {
    return NextResponse.json({ configured: true, error: String(e), items: [], recipes: [] }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!dbConfigured())
    return NextResponse.json({ configured: false, error: "Saving is unavailable right now — try again in a little while." }, { status: 503 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (rateLimited(ip))
    return NextResponse.json({ error: "Too many submissions this hour — try again later." }, { status: 429 });

  const me = await sessionBaker(req);
  if (!me)
    return NextResponse.json({ error: "Log in to add recipes to your book." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const profileId = me.id;
  const profileName = me.name;

  // Canonical form (Instagram shortcode URL, tracking params off) so
  // the same reel queued from two different share links dedupes.
  const url = body.url ? canonicalQueueUrl(body.url) : null;
  const photoUrl = body.photoUrl ? validUrl(body.photoUrl) : null;
  if (body.url && !url) return NextResponse.json({ error: "That link does not look like a valid http(s) URL." }, { status: 400 });
  if (body.photoUrl && !photoUrl) return NextResponse.json({ error: "That photo link does not look like a valid http(s) URL." }, { status: 400 });
  const text = clip(body.text, 20000);
  const notes = clip(body.notes, 1000) ?? "";
  if (!url && !text && !photoUrl)
    return NextResponse.json({ error: "Paste a reel/recipe link, recipe text, or a photo link first." }, { status: 400 });

  await ensureSchema();
  const q = sql();
  if (url) {
    // Dedupe against pending/processing AND done, across URL variants
    // (reel vs p, ?igsh= tracking, trailing slash): older rows were
    // stored uncanonicalized, so compare in JS, not just by equality.
    // Failed/deleted rows do not block a fresh submission.
    const candidates = await q`
      SELECT id, url, status FROM extractor_queue
      WHERE url IS NOT NULL AND status IN ('pending','processing','done')
      ORDER BY created_at DESC LIMIT 300`;
    const rank = (s: string) => s === "done" ? 0 : s === "processing" ? 1 : 2;
    const dup = (candidates as any[])
      .filter((r) => sameQueueUrl(r.url, url))
      .sort((a, b) => rank(a.status) - rank(b.status))[0];
    if (dup)
      return NextResponse.json({ configured: true, duplicate: true,
        item: { id: dup.id, status: dup.status },
        message: dup.status === "done"
          ? "Already in your book — that recipe is already here."
          : "Already in the queue — Crystal will get to it." });
  }
  const id = `ex_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await q`
    INSERT INTO extractor_queue
      (id, url, source_text, photo_url, notes, submitted_by_id, submitted_by_name, status)
    VALUES (${id}, ${url}, ${text}, ${photoUrl}, ${notes}, ${profileId}, ${profileName}, 'pending')`;
  return NextResponse.json({ configured: true, item: { id, status: "pending" as Status } }, { status: 201 });
}

export async function PATCH(req: Request) {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  if (!token)
    return NextResponse.json({ error: "EXTRACTOR_ADMIN_TOKEN is not set in Vercel; update extractor_queue directly in Neon instead." }, { status: 503 });
  if (!extractorAdmin(req))
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });

  const body = await req.json().catch(() => ({}));
  const id = clip(body.id, 120);
  const status = STATUSES.includes(body.status) ? (body.status as Status) : null;
  if (!id || !status)
    return NextResponse.json({ error: "id and a valid status are required." }, { status: 400 });
  const resultRecipe = body.resultRecipe ? normalizeExtractorRecipe(body.resultRecipe) : null;
  if (status === "done" && (!resultRecipe || typeof resultRecipe !== "object" || !resultRecipe.title))
    return NextResponse.json({ error: "Done items need a resultRecipe with at least a title." }, { status: 400 });

  await ensureSchema();
  const q = sql();
  const before = await q`
    SELECT status, submitted_by_id FROM extractor_queue WHERE id = ${id}`;
  const rows = await q`
    UPDATE extractor_queue
    SET status = ${status},
        result_recipe = ${resultRecipe ? JSON.stringify(resultRecipe) : null}::jsonb,
        error = ${clip(body.error, 2000)},
        updated_at = now()
    WHERE id = ${id} AND status <> 'deleted'
    RETURNING id, status`;
  if (!rows.length) return NextResponse.json({ error: "Queue item not found (or deleted by its importer)." }, { status: 404 });
  // Notify the baker who queued it, once: only on the transition
  // into done (a re-PATCH of an already-done row stays silent).
  // Push reaches subscribed devices even with the app closed; the
  // in-app popup covers an open tab. Never fail the PATCH for it.
  let notified: { sent: number; failed: number } | undefined;
  if (status === "done" && before[0] && before[0].status !== "done") {
    notified = await sendRecipeLoadedPush(
      before[0].submitted_by_id, resultRecipe?.title ?? null, id)
      .catch(() => ({ sent: 0, failed: 1 }));
  }
  return NextResponse.json({ configured: true, item: rows[0], notified });
}

export async function DELETE(req: Request) {
  if (!dbConfigured())
    return NextResponse.json({ configured: false, error: "Deleting is unavailable right now — try again in a little while." }, { status: 503 });
  const me = await sessionBaker(req);
  if (!me)
    return NextResponse.json({ error: "Log in to delete your imported recipes." }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const extractorId = clip(body.extractorId, 120);
  const recipeId = Number.isFinite(body.recipeId) ? String(Math.trunc(body.recipeId)) : null;
  if (!extractorId && !recipeId)
    return NextResponse.json({ error: "extractorId or recipeId is required." }, { status: 400 });
  await ensureSchema();
  const q = sql();
  // Owner-only, enforced in the WHERE clause: another baker's import
  // matches no row here. The row is kept as a tombstone (recipe
  // cleared) so the deletion sticks everywhere.
  const rows = extractorId
    ? await q`
        UPDATE extractor_queue
        SET status = 'deleted', result_recipe = NULL, error = NULL, updated_at = now()
        WHERE id = ${extractorId} AND submitted_by_id = ${me.id} AND status <> 'deleted'
        RETURNING id`
    : await q`
        UPDATE extractor_queue
        SET status = 'deleted', result_recipe = NULL, error = NULL, updated_at = now()
        WHERE submitted_by_id = ${me.id} AND status <> 'deleted'
          AND result_recipe ->> 'id' = ${recipeId}
        RETURNING id`;
  if (!rows.length)
    return NextResponse.json({ error: "That imported recipe is not yours to delete." }, { status: 404 });
  return NextResponse.json({ configured: true, deleted: rows.map((r: any) => r.id) });
}
