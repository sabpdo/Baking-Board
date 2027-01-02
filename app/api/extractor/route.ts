import { NextResponse } from "next/server";
import { createHash, randomInt, randomUUID, timingSafeEqual } from "crypto";
import { bumpSyncVersionQuery, dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import { normalizeExtractorRecipe } from "@/lib/extractor-recipe";
import { canonicalQueueUrl, queueShortcode, shortcodeLikePattern } from "@/lib/deep-link-queue";
import { inventedAmounts } from "@/lib/ai-guard";
import { sendRecipeLoadedPush } from "@/lib/push";
import { jsonError, readJsonBody, serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit, rateLimitUserAndIp } from "@/lib/rate-limit";
import { validatePublicUrl } from "@/lib/ssrf";
import {
  clip, extractorTransitionAllowed, safeHttpsUrl,
  validateRecipePayload,
} from "@/lib/validate";
import { deleteUnreferencedBlobs } from "@/lib/photo-storage";
import { csrfOriginOk } from "@/lib/csrf";
import { EXTRACTOR_MAX_ATTEMPTS, extractorBackoffMinutes,
  extractorExhausted } from "@/lib/extractor-policy";

export const dynamic = "force-dynamic";

/**
 * Extractor queue — paste a reel/URL/text/photo link, Crystal's cron
 * processes it into a standardized recipe (every 10 minutes).
 *
 * GET  /api/extractor            -> { configured, items[], recipes[], nextCursor }
 *      items: ONLY the logged-in baker's own queue rows (SQL-filtered;
 *      guests see none, nobody sees another baker's source text).
 *      recipes: finished recipes from a separate done-only query
 *      (never crowded out by newer pending rows), cursor-paginated
 *      with ?limit=&cursor= (default limit 500). Own items paginate
 *      separately with ?ownCursor= (response ownNextCursor), so
 *      loading more finished recipes never re-reads the own queue
 *      and vice versa.
 *      With header x-extractor-token === EXTRACTOR_ADMIN_TOKEN, this
 *      CLAIMS up to ?limit= (default 20, max 50) pending/stale rows:
 *      each comes back status=processing with a claimToken and a
 *      15-minute lease. Stale processing rows (lease expired) are
 *      reclaimable, so a dead processor never wedges the queue.
 *      Poison rows stop: at most 5 claims with exponential backoff
 *      between attempts (lib/extractor-policy), then failed until a
 *      baker manually retries (which resets attempts).
 * POST /api/extractor            -> enqueue (login required, DB rate
 *      limits). A canonical URL already pending/processing/done
 *      dedupes via the indexed canonical_url column; another baker
 *      queueing the same URL becomes a follower (notified on done)
 *      instead of being blocked or creating a second row.
 *      { action: "private-copy", extractorId } copies a finished
 *      recipe into the caller's own imported recipes (new unique id).
 * PATCH /api/extractor           -> admin processing update (token),
 *      or owner edit with a session: { extractorId, resultRecipe }
 *      edits the caller's own finished recipe in place.
 *      Admin body: { id, status, resultRecipe?, error?, claimToken? }.
 *      Transitions are validated; done can never be un-finished or
 *      have its recipe nulled; processing->processing is a heartbeat
 *      that extends the lease. Claimed rows require their claimToken.
 * DELETE /api/extractor          -> delete my own finished import and
 *      its dependents (favorites/done/ratings/photos/followers).
 */

const STATUSES = ["pending", "processing", "done", "failed"] as const;
type Status = (typeof STATUSES)[number] | "deleted";
const LEASE_MINUTES = 15;

function extractorAdmin(req: Request): boolean {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  const given = req.headers.get("x-extractor-token");
  if (!token || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const rowToItem = (r: any) => ({
  id: r.id, url: r.url, text: r.source_text, photoUrl: r.photo_url,
  notes: r.notes ?? "", submittedById: r.submitted_by_id,
  submittedByName: r.submitted_by_name, status: r.status as Status,
  resultRecipe: r.result_recipe
    ? validateRecipePayload(normalizeExtractorRecipe(r.result_recipe)) : null,
  error: r.error ?? null,
  createdAt: r.created_at, updatedAt: r.updated_at,
  ...(r.claim_token ? { claimToken: r.claim_token } : {}),
  attempts: r.attempts ?? 0,
  canCancel: r.status === "pending" || r.status === "failed",
  canRetry: r.status === "failed",
  maxAttempts: EXTRACTOR_MAX_ATTEMPTS,
  ...(r.next_attempt_at ? { nextAttemptAt: r.next_attempt_at } : {}),
  ...(r.lease_expires_at ? { leaseExpiresAt: r.lease_expires_at } : {}),
});

export async function GET(req: Request) {
  if (!dbConfigured()) return NextResponse.json({ configured: false, items: [], recipes: [] });
  // Public finished-recipe feed is DB-expensive; admin claims get
  // their own generous bucket in PATCH, this caps guest scraping.
  if (!extractorAdmin(req)) {
    const limit = await rateLimit(req, {
      bucket: "extractor-get:ip", limit: 600, windowSeconds: 3600 });
    if (limit.limited) return tooManyRequests(limit);
  }
  if (req.headers.get("x-extractor-token") && !extractorAdmin(req))
    return jsonError("Unauthorized.", 401);
  try {
    await ensureSchema();
    const q = sql();
    const params = new URL(req.url).searchParams;
    if (extractorAdmin(req)) {
      const limit = Math.min(50, Math.max(1, Number(params.get("limit")) || 20));
      // Poison sweep: rows at the attempt cap fail terminally
      // instead of being reclaimed forever.
      await q`UPDATE extractor_queue
        SET status = 'failed', claim_token = NULL,
            lease_expires_at = NULL, next_attempt_at = NULL,
            error = COALESCE(error,
              'Gave up after repeated attempts — retry it from your queue to try again.'),
            updated_at = now()
        WHERE attempts >= ${EXTRACTOR_MAX_ATTEMPTS}
          AND (status = 'pending'
               OR (status = 'processing'
                   AND (lease_expires_at < now()
                        OR (lease_expires_at IS NULL
                            AND updated_at < now() - interval '30 minutes'))))`;
      // Atomic claim: pending rows plus stale processing rows whose
      // lease expired (dead processor recovery), oldest first.
      const rows = await q`
        UPDATE extractor_queue SET
          status = 'processing',
          claim_token = md5(random()::text || id || clock_timestamp()::text),
          lease_expires_at = now() + (${LEASE_MINUTES} || ' minutes')::interval,
          heartbeat_at = now(), attempts = attempts + 1, updated_at = now()
        WHERE id IN (
          SELECT id FROM extractor_queue
          WHERE attempts < ${EXTRACTOR_MAX_ATTEMPTS}
            AND (next_attempt_at IS NULL OR next_attempt_at <= now())
            AND (status = 'pending'
             OR (status = 'processing'
                 AND (lease_expires_at < now()
                      OR (lease_expires_at IS NULL
                          AND updated_at < now() - interval '30 minutes'))))
          ORDER BY COALESCE(next_attempt_at, created_at) ASC, created_at ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
        RETURNING id, url, source_text, photo_url, notes,
          submitted_by_id, submitted_by_name, status, result_recipe,
          error, claim_token, attempts,
          next_attempt_at::text AS next_attempt_at,
          lease_expires_at::text AS lease_expires_at,
          created_at::text AS created_at, updated_at::text AS updated_at`;
      const items = (rows as any[]).map(rowToItem)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      return NextResponse.json({ configured: true, admin: true, items, recipes: [] },
        { headers: { "Cache-Control": "no-store" } });
    }
    const me = await sessionBaker(req);
    const recipeLimit = Math.min(500, Math.max(1, Number(params.get("limit")) || 500));
    // Composite cursors "<timestamp>~<id>": timestamp alone can skip
    // or repeat rows sharing an updated_at/created_at. A bare
    // timestamp cursor from an older client still works.
    const parseCursor = (raw: string | null) => {
      if (!raw) return null;
      const [time, id] = raw.split("~");
      return /^\d{4}-\d{2}-\d{2}/.test(time ?? "")
        ? { time, id: id && /^[A-Za-z0-9_-]{1,120}$/.test(id) ? id : null }
        : null;
    };
    const cursor = parseCursor(params.get("cursor"));
    const ownCursor = parseCursor(params.get("ownCursor"));
    const OWN_LIMIT = 200;
    // A cursor page only reads its own half: paging finished
    // recipes does not re-read my queue, and vice versa.
    const [ownRows, doneRows] = await Promise.all([
      me && !cursor ? (ownCursor
        ? q`
          SELECT id, url, source_text, photo_url, notes,
                 submitted_by_id, submitted_by_name, status,
                 result_recipe, error, attempts, next_attempt_at::text AS next_attempt_at,
                 created_at::text AS created_at, updated_at::text AS updated_at
          FROM extractor_queue
          WHERE submitted_by_id = ${me.id} AND status <> 'deleted'
            AND (created_at, id) < (${ownCursor.time}::timestamptz,
              ${ownCursor.id ?? ""})
          ORDER BY created_at DESC, id DESC LIMIT ${OWN_LIMIT + 1}`
        : q`
          SELECT id, url, source_text, photo_url, notes,
                 submitted_by_id, submitted_by_name, status,
                 result_recipe, error, attempts, next_attempt_at::text AS next_attempt_at,
                 created_at::text AS created_at, updated_at::text AS updated_at
          FROM extractor_queue
          WHERE submitted_by_id = ${me.id} AND status <> 'deleted'
          ORDER BY created_at DESC, id DESC LIMIT ${OWN_LIMIT + 1}`)
        : Promise.resolve([]),
      // Finished recipes: their own query, so a flood of newer
      // pending rows can never push finished recipes out.
      ownCursor ? Promise.resolve([])
      : cursor
        ? q`
          SELECT id, submitted_by_id, result_recipe,
                 updated_at::text AS updated_at
          FROM extractor_queue
          WHERE status = 'done' AND result_recipe IS NOT NULL
            AND (updated_at, id) < (${cursor.time}::timestamptz,
              ${cursor.id ?? ""})
          ORDER BY updated_at DESC, id DESC LIMIT ${recipeLimit + 1}`
        : q`
          SELECT id, submitted_by_id, result_recipe,
                 updated_at::text AS updated_at
          FROM extractor_queue
          WHERE status = 'done' AND result_recipe IS NOT NULL
          ORDER BY updated_at DESC, id DESC LIMIT ${recipeLimit + 1}`,
    ]);
    const done = doneRows as any[];
    const page = done.slice(0, recipeLimit);
    const own = ownRows as any[];
    const ownPage = own.slice(0, OWN_LIMIT);
    const lastDone = page[page.length - 1];
    const lastOwn = ownPage[ownPage.length - 1];
    const payload = {
      configured: true,
      items: ownPage.map(rowToItem),
      // Quarantine on read: validate the stored shape before it
      // reaches any client; unusable rows are dropped, not shipped.
      recipes: page.flatMap((r) => {
        const validated = validateRecipePayload(
          normalizeExtractorRecipe(r.result_recipe));
        return validated
          ? [{ ...validated, extractorId: r.id, ownerId: r.submitted_by_id }]
          : [];
      }),
      nextCursor: done.length > recipeLimit && lastDone
        ? `${lastDone.updated_at}~${lastDone.id}` : null,
      ownNextCursor: own.length > OWN_LIMIT && lastOwn
        ? `${lastOwn.created_at}~${lastOwn.id}` : null,
    };
    // Delta polling: unchanged queue/book answers 304 to a client
    // revalidating with If-None-Match, guest or logged in.
    const etag = `"${createHash("sha256")
      .update(JSON.stringify(payload)).digest("hex").slice(0, 32)}"`;
    const headers = me
      // Own queue rows are private: never shared-cache a session
      // response. Guests only get public finished recipes, which
      // may sit in a short shared cache (Vary: Cookie keeps the
      // guest and logged-in variants apart at the CDN).
      ? { "Cache-Control": "private, no-cache", Vary: "Cookie" }
      : { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
          Vary: "Cookie" };
    if (req.headers.get("if-none-match") === etag)
      return new NextResponse(null, { status: 304,
        headers: { ...headers, ETag: etag } });
    return NextResponse.json(payload,
      { headers: { ...headers, ETag: etag } });
  } catch (e) {
    return serverError("extractor_get_failed", e, "The recipe queue is unavailable right now.");
  }
}

export async function POST(req: Request) {
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  if (!dbConfigured())
    return jsonError("Saving is unavailable right now — try again in a little while.", 503);
  const me = await sessionBaker(req);
  if (!me) return jsonError("Log in to add recipes to your book.", 401);
  const limit = await rateLimitUserAndIp(req, {
    bucket: "extractor-submit", userId: me.id,
    userLimit: 30, ipLimit: 60, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 200_000);
  if (!body) return jsonError("Bad request.", 400);
  try {
    await ensureSchema();
    const q = sql();

    if (body.action === "cancel" || body.action === "retry") {
      const queueId = clip(body.queueId ?? body.id, 120);
      if (!queueId) return jsonError("queueId is required.", 400);
      let rows: any[];
      try {
        rows = body.action === "cancel"
          ? await q`UPDATE extractor_queue SET status = 'deleted', updated_at = now()
              WHERE id = ${queueId} AND submitted_by_id = ${me.id}
                AND status IN ('pending','failed') RETURNING id, status`
          // Manual retry is a human decision: attempts/backoff reset.
          : await q`UPDATE extractor_queue SET status = 'pending', error = NULL,
              claim_token = NULL, lease_expires_at = NULL,
              attempts = 0, next_attempt_at = NULL, updated_at = now()
              WHERE id = ${queueId} AND submitted_by_id = ${me.id}
                AND status = 'failed' RETURNING id, status`;
      } catch (e) {
        // Another active row for the same canonical URL won while
        // this one was failed (unique index): follow that row.
        if (body.action === "retry"
            && String(e).includes("extractor_queue_canonical_active_unique")) {
          const mine = await q`SELECT canonical_url FROM extractor_queue
            WHERE id = ${queueId} AND submitted_by_id = ${me.id}`;
          const dup = mine[0]?.canonical_url ? await q`
            SELECT id, status, submitted_by_id FROM extractor_queue
            WHERE canonical_url = ${mine[0].canonical_url}
              AND status IN ('pending','processing','done')
            ORDER BY created_at ASC LIMIT 1` : [];
          if (dup.length) {
            if (dup[0].submitted_by_id !== me.id)
              await q`INSERT INTO extractor_followers (queue_id, baker_id)
                VALUES (${dup[0].id}, ${me.id}) ON CONFLICT DO NOTHING`;
            return NextResponse.json({ configured: true, duplicate: true,
              following: dup[0].submitted_by_id !== me.id,
              item: { id: dup[0].id, status: dup[0].status },
              message: "Already in the queue — Crystal will get to it." });
          }
        }
        throw e;
      }
      if (!rows.length)
        return jsonError(body.action === "cancel"
          ? "That item can no longer be cancelled."
          : "That item can no longer be retried.", 409);
      return NextResponse.json({ configured: true, item: rows[0] });
    }

    if (body.action === "private-copy") {
      const extractorId = clip(body.extractorId, 120);
      if (!extractorId) return jsonError("extractorId is required.", 400);
      const rows = await q`SELECT result_recipe FROM extractor_queue
        WHERE id = ${extractorId} AND status = 'done' AND result_recipe IS NOT NULL`;
      if (!rows.length) return jsonError("That recipe is not available to copy.", 404);
      const validated = validateRecipePayload(
        normalizeExtractorRecipe(rows[0].result_recipe));
      if (!validated) return jsonError("That recipe is not available to copy.", 404);
      const copy = validated;
      copy.imported = true;
      // Fresh unique id: the copy is independent of the original
      // (editing/deleting one never touches the other). The insert
      // must prove a row landed (RETURNING) before success is
      // reported: ON CONFLICT DO NOTHING used to swallow an id
      // collision and still answer 201 with a recipe that was
      // never stored. On collision, retry with a new id; the
      // sync-version bump runs in the same statement and only
      // when the copy actually inserted, so another tab/device
      // merges this in and never replaces it away.
      for (let attempt = 0; attempt < 5; attempt++) {
        copy.id = Date.now() * 1000 + randomInt(0, 1000);
        const inserted = await q`
          WITH ins AS (
            INSERT INTO imported_recipes (baker_id, recipe_id, recipe)
            VALUES (${me.id}, ${copy.id}, ${JSON.stringify(copy)}::jsonb)
            ON CONFLICT (baker_id, recipe_id) DO NOTHING
            RETURNING recipe_id),
          bump AS (
            INSERT INTO baker_extras (baker_id, data, sync_version)
            SELECT ${me.id}, jsonb_build_object('syncVersion', 1), 1 FROM ins
            ON CONFLICT (baker_id) DO UPDATE
              SET sync_version = baker_extras.sync_version + 1,
                  data = jsonb_set(COALESCE(baker_extras.data, '{}'::jsonb),
                    '{syncVersion}',
                    to_jsonb(baker_extras.sync_version + 1))
            RETURNING baker_id)
          SELECT recipe_id FROM ins`;
        if ((inserted as unknown[]).length)
          return NextResponse.json(
            { configured: true, recipe: copy }, { status: 201 });
      }
      return jsonError(
        "That copy could not be saved — try again in a moment.", 409);
    }

    const url = body.url ? canonicalQueueUrl(body.url) : null;
    if (body.url && !url)
      return jsonError("That link does not look like a valid http(s) URL.", 400);
    if (url) {
      try { validatePublicUrl(url); }
      catch { return jsonError("Only public http(s) links can be queued.", 400); }
    }
    const photoUrl = body.photoUrl ? safeHttpsUrl(body.photoUrl) : null;
    if (body.photoUrl && !photoUrl)
      return jsonError("That photo link does not look like a valid https URL.", 400);
    // Never silently truncate the source: extraction from a cut
    // caption invents the missing tail. Reject oversize text so
    // the baker can paste the recipe part only.
    if (typeof body.text === "string" && body.text.trim().length > 20000)
      return jsonError(
        "That text is too long to queue whole — paste just the recipe part (under 20,000 characters) so nothing is cut off.",
        400);
    const text = clip(body.text, 20000);
    const notes = clip(body.notes, 1000) ?? "";
    if (!url && !text && !photoUrl)
      return jsonError("Paste a reel/recipe link, recipe text, or a photo link first.", 400);

    if (url) {
      const shortcode = queueShortcode(url);
      // Indexed canonical dedupe; legacy rows without canonical_url
      // still match by exact URL or Instagram shortcode.
      const candidates = await q`
        SELECT id, status, submitted_by_id FROM extractor_queue
        WHERE status IN ('pending','processing','done')
          AND (canonical_url = ${url} OR url = ${url}
               OR (${shortcode}::text IS NOT NULL AND url LIKE ${shortcodeLikePattern(shortcode)} ESCAPE '\\'))
        ORDER BY CASE status WHEN 'done' THEN 0
          WHEN 'processing' THEN 1 ELSE 2 END, created_at ASC
        LIMIT 5`;
      const dup = (candidates as any[])[0];
      if (dup) {
        let following = false;
        if (dup.status !== "done" && dup.submitted_by_id !== me.id) {
          // Another baker's pending row does not block this baker:
          // follow it and get the same done notification.
          await q`INSERT INTO extractor_followers (queue_id, baker_id)
            VALUES (${dup.id}, ${me.id}) ON CONFLICT DO NOTHING`;
          following = true;
        }
        return NextResponse.json({ configured: true, duplicate: true, following,
          item: { id: dup.id, status: dup.status },
          message: dup.status === "done"
            ? "Already in your book — that recipe is already here."
            : "Already in the queue — Crystal will get to it." });
      }
    }
    const id = `ex_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
    try {
      await q`
        INSERT INTO extractor_queue
          (id, url, canonical_url, source_text, photo_url, notes,
           submitted_by_id, submitted_by_name, status)
        VALUES (${id}, ${url}, ${url}, ${text}, ${photoUrl}, ${notes},
          ${me.id}, ${me.name}, 'pending')`;
    } catch (e) {
      // Lost the dedupe race: the partial unique index on
      // canonical_url let exactly one active row in. Become a
      // follower of the winner instead of erroring or duplicating.
      if (!url || !String(e).includes(
          "extractor_queue_canonical_active_unique")) throw e;
      const dupRows = await q`
        SELECT id, status, submitted_by_id FROM extractor_queue
        WHERE canonical_url = ${url}
          AND status IN ('pending','processing','done')
        ORDER BY CASE status WHEN 'done' THEN 0
          WHEN 'processing' THEN 1 ELSE 2 END, created_at ASC LIMIT 1`;
      const dup = dupRows[0];
      if (!dup) throw e;
      let following = false;
      if (dup.status !== "done" && dup.submitted_by_id !== me.id) {
        await q`INSERT INTO extractor_followers (queue_id, baker_id)
          VALUES (${dup.id}, ${me.id}) ON CONFLICT DO NOTHING`;
        following = true;
      }
      return NextResponse.json({ configured: true, duplicate: true, following,
        item: { id: dup.id, status: dup.status },
        message: dup.status === "done"
          ? "Already in your book — that recipe is already here."
          : "Already in the queue — Crystal will get to it." });
    }
    return NextResponse.json({ configured: true, item: { id, status: "pending" as Status } }, { status: 201 });
  } catch (e) {
    return serverError("extractor_post_failed", e, "Saving is unavailable right now — try again in a little while.");
  }
}

export async function PATCH(req: Request) {
  // Cookie-authenticated owner edits need the origin check; the
  // admin token header is itself CSRF-proof.
  if (!req.headers.get("x-extractor-token") && !csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });
  const body = await readJsonBody(req, 500_000);
  if (!body) return jsonError("Bad request.", 400);
  try {
    await ensureSchema();
    const q = sql();

    // Owner edit (session, no admin token): the importer can fix
    // their own finished recipe in place. Id and ownership stay.
    if (!req.headers.get("x-extractor-token")) {
      const me = await sessionBaker(req);
      if (!me) return jsonError("Log in first.", 401);
      const limit = await rateLimitUserAndIp(req, {
        bucket: "extractor-edit", userId: me.id,
        userLimit: 60, ipLimit: 120, windowSeconds: 3600,
      });
      if (limit.limited) return tooManyRequests(limit);
      const extractorId = clip(body.extractorId, 120) ?? clip(body.id, 120);
      const edited = validateRecipePayload(body.resultRecipe);
      if (!extractorId || !edited)
        return jsonError("A recipe with at least a title is required.", 400);
      const rows = await q`
        SELECT result_recipe FROM extractor_queue
        WHERE id = ${extractorId} AND submitted_by_id = ${me.id}
          AND status = 'done'`;
      if (!rows.length)
        return jsonError("That imported recipe is not yours to edit.", 404);
      const mergedValidated = validateRecipePayload({
        ...rows[0].result_recipe, ...edited,
        id: rows[0].result_recipe.id,
      }) ?? edited;
      mergedValidated.id = rows[0].result_recipe.id;
      const merged = validateRecipePayload(
        normalizeExtractorRecipe(mergedValidated)) ?? mergedValidated;
      merged.id = rows[0].result_recipe.id;
      await q`UPDATE extractor_queue
        SET result_recipe = ${JSON.stringify(merged)}::jsonb, updated_at = now()
        WHERE id = ${extractorId} AND submitted_by_id = ${me.id}
          AND status = 'done'`;
      return NextResponse.json({ configured: true,
        item: { id: extractorId, status: "done" }, recipe: merged });
    }

    if (!process.env.EXTRACTOR_ADMIN_TOKEN)
      return jsonError("Extractor processing is not configured.", 503);
    if (!extractorAdmin(req)) return jsonError("Unauthorized.", 401);
    const limit = await rateLimit(req, {
      bucket: "extractor-admin:ip", limit: 600, windowSeconds: 3600,
    });
    if (limit.limited) return tooManyRequests(limit);

    const id = clip(body.id, 120);
    const status = (STATUSES as readonly string[]).includes(body.status as string)
      ? (body.status as Status) : null;
    if (!id || !status) return jsonError("id and a valid status are required.", 400);
    const validated = body.resultRecipe
      ? validateRecipePayload(body.resultRecipe) : null;
    if (body.resultRecipe && !validated)
      return jsonError("resultRecipe needs at least a title.", 400);
    const resultRecipe = validated
      ? validateRecipePayload(normalizeExtractorRecipe(validated)) : null;

    const before = await q`
      SELECT status, submitted_by_id, claim_token, result_recipe, attempts,
             source_text
      FROM extractor_queue WHERE id = ${id}`;
    if (!before.length) return jsonError("Queue item not found.", 404);
    const current = before[0];
    if (!extractorTransitionAllowed(current.status, status))
      return jsonError(
        `Cannot move a ${current.status} item to ${status}.`, 409);
    // Claimed rows only accept updates from their claim holder.
    // (Unclaimed pending rows still accept the legacy direct PATCH;
    // the admin token is required either way.) Every UPDATE below
    // also re-checks status + claim_token atomically in its WHERE
    // (compare-and-swap): a claim that changed hands between the
    // read above and the write makes the UPDATE land on zero rows
    // and the caller gets a 409 instead of clobbering the new
    // holder's work.
    if (current.claim_token && current.status === "processing"
        && body.claimToken !== current.claim_token)
      return jsonError("This item is claimed by another processor.", 409);

    if (status === "done") {
      const recipe = resultRecipe ?? current.result_recipe;
      if (!recipe || !recipe.title)
        return jsonError("Done items need a resultRecipe with at least a title.", 400);
      // Never invent amounts/times/temperatures: when the queue
      // row carries the source text (pasted caption/recipe), every
      // amount in the finished recipe must appear in it. A
      // converted or guessed amount is rejected back to the
      // processor instead of landing in the book as fact.
      if (resultRecipe && typeof current.source_text === "string"
          && current.source_text.trim()) {
        const recipeText = [
          ...(recipe.ingredients ?? []),
          ...(recipe.ingredientsDetail ?? []).map(
            (d: any) => `${d?.amount ?? ""} ${d?.name ?? ""}`),
          ...(recipe.method ?? []),
          recipe.timeText ?? "", recipe.yieldText ?? "",
        ].join("\n");
        const invented = inventedAmounts(recipeText, current.source_text, "");
        if (invented.length)
          return jsonError(
            `resultRecipe states amounts the source does not: ${invented.slice(0, 8).join(", ")}. `
            + "Remove or correct them — never invent amounts, times, or temperatures.",
            422);
      }
      // Unique recipe ids across the queue: a colliding id gets a
      // fresh one instead of shadowing another finished recipe.
      if (Number.isFinite(recipe.id)) {
        const clash = await q`SELECT id FROM extractor_queue
          WHERE id <> ${id} AND status = 'done'
            AND result_recipe->>'id' = ${String(Math.trunc(recipe.id))} LIMIT 1`;
        if (clash.length)
          recipe.id = Date.now() * 1000 + randomInt(0, 1000);
      } else {
        recipe.id = Date.now() * 1000 + randomInt(0, 1000);
      }
      const rows = await q`
        UPDATE extractor_queue
        SET status = 'done',
            result_recipe = ${JSON.stringify(recipe)}::jsonb,
            error = NULL, claim_token = NULL, lease_expires_at = NULL,
            updated_at = now()
        WHERE id = ${id} AND status = ${current.status}
          AND claim_token IS NOT DISTINCT FROM ${current.claim_token}
        RETURNING id, status, attempts`;
      if (!rows.length)
        return jsonError("This item changed hands or was deleted — re-claim it and retry.", 409);
      let notified: { sent: number; failed: number } | undefined;
      if (current.status !== "done") {
        notified = await sendRecipeLoadedPush(
          current.submitted_by_id, recipe.title ?? null, id)
          .catch(() => ({ sent: 0, failed: 1 }));
      }
      return NextResponse.json({ configured: true, item: rows[0], notified });
    }

    if (status === "processing") {
      // Claim or heartbeat: (re)stamp lease + token, never touch a
      // finished recipe.
      const token = clip(body.claimToken, 120) ?? current.claim_token
        ?? randomUUID();
      const rows = await q`
        UPDATE extractor_queue
        SET status = 'processing', claim_token = ${token},
            lease_expires_at = now() + (${LEASE_MINUTES} || ' minutes')::interval,
            heartbeat_at = now(), updated_at = now()
        WHERE id = ${id} AND status = ${current.status}
          AND claim_token IS NOT DISTINCT FROM ${current.claim_token}
        RETURNING id, status, claim_token, attempts,
          lease_expires_at::text AS lease_expires_at`;
      if (!rows.length)
        return jsonError("This item changed hands or was deleted — re-claim it and retry.", 409);
      return NextResponse.json({ configured: true,
        item: { id: rows[0].id, status: rows[0].status,
          claimToken: rows[0].claim_token, attempts: rows[0].attempts,
          leaseExpiresAt: rows[0].lease_expires_at } });
    }

    // pending (retry/requeue) or failed: clear claim, keep any
    // existing result_recipe untouched (never null a recipe here).
    // Requeue carries exponential backoff, and at the attempt cap
    // a requeue becomes a terminal failure (poison row) until a
    // baker manually retries.
    const attempts = Number(current.attempts ?? 0);
    const exhausted = status === "pending" && extractorExhausted(attempts);
    const finalStatus = exhausted ? "failed" : status;
    const backoff = finalStatus === "pending"
      ? extractorBackoffMinutes(attempts) : null;
    const rows = await q`
      UPDATE extractor_queue
      SET status = ${finalStatus},
          error = ${finalStatus === "failed"
            ? clip(body.error, 2000)
              ?? "Gave up after repeated attempts — retry it from your queue to try again."
            : null},
          claim_token = NULL, lease_expires_at = NULL,
          next_attempt_at = CASE WHEN ${backoff}::int IS NULL THEN NULL
            ELSE now() + (${backoff} || ' minutes')::interval END,
          updated_at = now()
      WHERE id = ${id} AND status = ${current.status}
        AND claim_token IS NOT DISTINCT FROM ${current.claim_token}
      RETURNING id, status, attempts,
        next_attempt_at::text AS next_attempt_at`;
    if (!rows.length)
      return jsonError("This item changed hands or was deleted — re-claim it and retry.", 409);
    return NextResponse.json({ configured: true, item: rows[0] });
  } catch (e) {
    return serverError("extractor_patch_failed", e, "The recipe queue is unavailable right now.");
  }
}

export async function DELETE(req: Request) {
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  if (!dbConfigured())
    return jsonError("Deleting is unavailable right now — try again in a little while.", 503);
  const me = await sessionBaker(req);
  if (!me) return jsonError("Log in to delete your imported recipes.", 401);
  const body = await readJsonBody(req, 20_000);
  if (!body) return jsonError("Bad request.", 400);
  const extractorId = clip(body.extractorId, 120);
  const recipeId = Number.isFinite(body.recipeId)
    ? String(Math.trunc(body.recipeId as number)) : null;
  if (!extractorId && !recipeId)
    return jsonError("extractorId or recipeId is required.", 400);
  try {
    await ensureSchema();
    const q = sql();
    const targets = extractorId
      ? await q`SELECT id, result_recipe FROM extractor_queue
          WHERE id = ${extractorId} AND submitted_by_id = ${me.id}
            AND status <> 'deleted'`
      : await q`SELECT id, result_recipe FROM extractor_queue
          WHERE submitted_by_id = ${me.id} AND status <> 'deleted'
            AND result_recipe->>'id' = ${recipeId}`;
    if (!targets.length)
      return jsonError("That imported recipe is not yours to delete.", 404);
    const ids = (targets as any[]).map((r) => r.id);
    // Only timestamp-scale ids: a small id could collide with a
    // book recipe, whose dependents must never be cleaned up here.
    const recipeIds = (targets as any[])
      .map((r) => Number(r.result_recipe?.id))
      .filter((n) => Number.isFinite(n) && n > 100000);
    const blobUrls = (targets as any[])
      .map((r) => r.result_recipe?.imageUrl).filter(Boolean);
    // Dependents cleanup in one transaction: the tombstone plus
    // every fav/done/rating/photo/follower pointing at the recipe,
    // so no dangling references survive the deletion.
    // Every baker whose marks are about to be deleted (plus the
    // owner): their sync versions bump in the same transaction so
    // a stale tab/device cannot resurrect the deleted recipe or
    // its marks with a whole-profile save.
    const affected = recipeIds.length ? await q`
      SELECT DISTINCT baker_id FROM (
        SELECT baker_id FROM favorites WHERE recipe_id = ANY(${recipeIds})
        UNION SELECT baker_id FROM bakes_done WHERE recipe_id = ANY(${recipeIds})
        UNION SELECT baker_id FROM ratings WHERE recipe_id = ANY(${recipeIds})
        UNION SELECT baker_id FROM bake_photos WHERE recipe_id = ANY(${recipeIds})
      ) marks` : [];
    const bumpIds = [...new Set([me.id,
      ...(affected as any[]).map((r) => r.baker_id)])];
    const queries: any[] = [
      q`UPDATE extractor_queue
        SET status = 'deleted', result_recipe = NULL, error = NULL,
            claim_token = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE id = ANY(${ids}) AND submitted_by_id = ${me.id}`,
      q`DELETE FROM extractor_followers WHERE queue_id = ANY(${ids})`,
    ];
    if (recipeIds.length) {
      queries.push(
        q`DELETE FROM favorites WHERE recipe_id = ANY(${recipeIds})`,
        q`DELETE FROM bakes_done WHERE recipe_id = ANY(${recipeIds})`,
        q`DELETE FROM ratings WHERE recipe_id = ANY(${recipeIds})`,
        q`DELETE FROM bake_photos WHERE recipe_id = ANY(${recipeIds})`,
      );
    }
    queries.push(...bumpIds.map((id) => bumpSyncVersionQuery(q, id)));
    await q.transaction(queries);
    if (blobUrls.length) await deleteUnreferencedBlobs(blobUrls);
    return NextResponse.json({ configured: true, deleted: ids });
  } catch (e) {
    return serverError("extractor_delete_failed", e, "Deleting is unavailable right now — try again in a little while.");
  }
}
