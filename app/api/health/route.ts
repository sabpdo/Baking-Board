import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { blobConfigured } from "@/lib/photo-storage";
import { pushConfigured } from "@/lib/push";
import { rateLimit } from "@/lib/rate-limit";
import { claimCodeConfigured, claimCodeExpiryMissing } from "@/lib/claim-code";
export const dynamic = "force-dynamic";

/**
 * Minimal public health: ok + configured booleans + extractor
 * queue depth only — no counts of user data, no save timestamps,
 * no config values. Short shared cache: health is polled and the
 * answer changes slowly; 15s of staleness is the trade.
 */
export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "health:ip", limit: 600, windowSeconds: 3600 }).catch(() => null);
  if (limit?.limited)
    return NextResponse.json({ ok: false, error: "Too many requests." },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } });
  const flags = {
    databaseConfigured: dbConfigured(),
    databaseReachable: false,
    emailConfigured: Boolean(process.env.RESEND_API_KEY),
    blobConfigured: blobConfigured(),
    pushConfigured: pushConfigured(),
    extractorConfigured: Boolean(process.env.EXTRACTOR_ADMIN_TOKEN),
    // Config state as booleans only, never values: the UI/health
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
      const rows = await q`SELECT
          count(*) FILTER (WHERE status = 'pending')::int AS pending,
          count(*) FILTER (WHERE status = 'processing'
            AND (lease_expires_at < now()
                 OR (lease_expires_at IS NULL
                     AND updated_at < now() - interval '30 minutes')))::int AS stuck,
          COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at)
            FILTER (WHERE status = 'pending')))::int, 0) AS oldest_pending_seconds
        FROM extractor_queue`;
      flags.databaseReachable = true;
      queue = {
        pending: rows[0].pending,
        stuck: rows[0].stuck,
        oldestPendingSeconds: rows[0].oldest_pending_seconds,
      };
    } catch { flags.databaseReachable = false; }
  }
  return NextResponse.json({
    ok: !flags.databaseConfigured || flags.databaseReachable,
    ...flags, queue,
  }, { headers: {
    "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" } });
}
