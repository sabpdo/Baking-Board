import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { blobConfigured } from "@/lib/photo-storage";
import { pushConfigured } from "@/lib/push";
import { rateLimit } from "@/lib/rate-limit";
import { claimCodeConfigured, claimCodeExpiryMissing } from "@/lib/claim-code";
export const dynamic = "force-dynamic";

/**
 * Health, split by audience (audit: config disclosure).
 * Public callers get `{ ok }` and nothing else — which optional
 * services are configured, which env vars are missing, and the
 * extractor queue depth are operator details, not public ones.
 * The detailed flags/blockers/queue answer only to a caller with
 * the extractor admin token (x-extractor-token), the same
 * credential the queue processor and daily seeding already use.
 * The UI does not read this endpoint: reset-email state comes from
 * /api/auth, so gating the detail changes nothing for bakers.
 */
function adminOk(req: Request): boolean {
  const token = process.env.EXTRACTOR_ADMIN_TOKEN;
  const given = req.headers.get("x-extractor-token");
  if (!token || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "health:ip", limit: 600, windowSeconds: 3600 }).catch(() => null);
  if (limit?.limited)
    return NextResponse.json({ ok: false, error: "Too many requests." },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  const detailed = adminOk(req);
  // A presented-but-wrong admin token is an auth failure, not a
  // public health check (same rule as the extractor queue).
  if (req.headers.get("x-extractor-token") && !detailed)
    return NextResponse.json({ ok: false, error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const flags = {
    databaseConfigured: dbConfigured(),
    databaseReachable: false,
    emailConfigured: Boolean(process.env.RESEND_API_KEY),
    blobConfigured: blobConfigured(),
    pushConfigured: pushConfigured(),
    extractorConfigured: Boolean(process.env.EXTRACTOR_ADMIN_TOKEN),
    // Config state as booleans only, never values: the operator
    // can say plainly what is off (reset email, AI assistant,
    // claim codes) without leaking a secret.
    aiConfigured: Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY),
    ttsConfigured: Boolean(process.env.OPENAI_API_KEY),
    claimConfigured: claimCodeConfigured(),
    // True = operator claim code has no expiry recorded; rotate it
    // and set BAKING_CLAIM_CODE_EXPIRES_AT (see README).
    claimCodeExpiryMissing: claimCodeExpiryMissing(),
    // Plain-language blockers, so "not configured" is never a
    // mystery and never dressed up as working.
    blockers: [
      ...(process.env.RESEND_API_KEY ? []
        : ["Password reset email is off: RESEND_API_KEY is not set on the server."]),
      ...(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY ? []
        : ["AI assistant is off: no OPENAI_API_KEY or ANTHROPIC_API_KEY is set; local recipe mode answers instead."]),
      ...(claimCodeExpiryMissing()
        ? ["Claim code has no expiry set: set BAKING_CLAIM_CODE_EXPIRES_AT and rotate it."]
        : []),
    ],
  };
  let queue: Record<string, unknown> = {};
  if (flags.databaseConfigured) {
    try {
      await ensureSchema();
      const q = sql();
      if (detailed) {
        const rows = await q`SELECT
            count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'processing'
              AND (lease_expires_at < now()
                   OR (lease_expires_at IS NULL
                       AND updated_at < now() - interval '30 minutes')))::int AS stuck,
            COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at)
              FILTER (WHERE status = 'pending')))::int, 0) AS oldest_pending_seconds
          FROM extractor_queue`;
        queue = {
          pending: rows[0].pending,
          stuck: rows[0].stuck,
          oldestPendingSeconds: rows[0].oldest_pending_seconds,
        };
      } else {
        await q`SELECT 1`;
      }
      flags.databaseReachable = true;
    } catch { flags.databaseReachable = false; }
  }
  const ok = !flags.databaseConfigured || flags.databaseReachable;
  if (!detailed)
    // Vary on the admin header: without it the shared cache serves
    // this public copy to token callers too (and a wrong token
    // would look like a pass instead of a 401).
    return NextResponse.json({ ok }, { headers: {
      "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
      Vary: "x-extractor-token" } });
  return NextResponse.json({ ok, ...flags, queue }, { headers: {
    "Cache-Control": "private, no-store" } });
}
