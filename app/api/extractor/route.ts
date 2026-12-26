import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * Extractor queue — paste a reel/URL/text/photo link, Crystal's cron
 * processes it into a standardized recipe.
 *
 * GET  /api/extractor            -> { configured, items[], recipes[] }
 *      items: the logged-in baker's own queue rows (guests see none);
 *      recipes: result_recipe of done items, merged into the Recipes
 *      grid by the client (finished recipes are public).
 * POST /api/extractor            -> enqueue. Body: { url?, text?,
 *      photoUrl?, notes? }. Login required (session cookie); the
 *      submitter is taken from the session, never from the body.
 *      URLs validated http(s), 10 submissions/hour/IP.
 * PATCH /api/extractor           -> cron processing update. Requires
 *      header x-extractor-token === EXTRACTOR_ADMIN_TOKEN (Vercel env).
 *      Body: { id, status, resultRecipe?, error? }.
 *      Without the token set, PATCH is disabled (503) — the cron can
 *      instead update extractor_queue directly in Neon. See README.
 */

const STATUSES = ["pending", "processing", "done", "failed"] as const;
type Status = (typeof STATUSES)[number];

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

export async function GET(req: Request) {
  if (!dbConfigured()) return NextResponse.json({ configured: false, items: [], recipes: [] });
  try {
    await ensureSchema();
    const q = sql();
    const rows = await q`
      SELECT id, url, source_text, photo_url, notes,
             submitted_by_id, submitted_by_name, status,
             result_recipe, error,
             created_at::text AS created_at, updated_at::text AS updated_at
      FROM extractor_queue ORDER BY created_at DESC LIMIT 100`;
    const items = rows.map((r: any) => ({
      id: r.id, url: r.url, text: r.source_text, photoUrl: r.photo_url,
      notes: r.notes ?? "", submittedById: r.submitted_by_id,
      submittedByName: r.submitted_by_name, status: r.status as Status,
      resultRecipe: r.result_recipe ?? null, error: r.error ?? null,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }));
    const me = await sessionBaker(req);
    return NextResponse.json({
      configured: true,
      items: me ? items.filter((i) => i.submittedById === me.id) : [],
      recipes: items.filter((i) => i.status === "done" && i.resultRecipe).map((i) => i.resultRecipe),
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

  const url = body.url ? validUrl(body.url) : null;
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
    const dup = await q`
      SELECT id, status FROM extractor_queue
      WHERE url = ${url} AND status IN ('pending','processing') LIMIT 1`;
    if (dup.length)
      return NextResponse.json({ configured: true, duplicate: true, item: dup[0],
        message: "Already in the queue — Crystal will get to it." });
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
  if (req.headers.get("x-extractor-token") !== token)
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });

  const body = await req.json().catch(() => ({}));
  const id = clip(body.id, 120);
  const status = STATUSES.includes(body.status) ? (body.status as Status) : null;
  if (!id || !status)
    return NextResponse.json({ error: "id and a valid status are required." }, { status: 400 });
  const resultRecipe = body.resultRecipe ?? null;
  if (status === "done" && (!resultRecipe || typeof resultRecipe !== "object" || !resultRecipe.title))
    return NextResponse.json({ error: "Done items need a resultRecipe with at least a title." }, { status: 400 });

  await ensureSchema();
  const q = sql();
  const rows = await q`
    UPDATE extractor_queue
    SET status = ${status},
        result_recipe = ${resultRecipe ? JSON.stringify(resultRecipe) : null}::jsonb,
        error = ${clip(body.error, 2000)},
        updated_at = now()
    WHERE id = ${id}
    RETURNING id, status`;
  if (!rows.length) return NextResponse.json({ error: "Queue item not found." }, { status: 404 });
  return NextResponse.json({ configured: true, item: rows[0] });
}
