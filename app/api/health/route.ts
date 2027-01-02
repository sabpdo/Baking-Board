import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { blobConfigured } from "@/lib/photo-storage";
import { pushConfigured } from "@/lib/push";
export const dynamic = "force-dynamic";

/**
 * Minimal public health: ok + configured booleans + extractor
 * queue depth only — no counts of user data, no save timestamps,
 * no config values. Short shared cache: health is polled and the
 * answer changes slowly; 15s of staleness is the trade.
 */
export async function GET() {
  const flags = {
    databaseConfigured: dbConfigured(),
    databaseReachable: false,
    emailConfigured: Boolean(process.env.RESEND_API_KEY),
    blobConfigured: blobConfigured(),
    pushConfigured: pushConfigured(),
    extractorConfigured: Boolean(process.env.EXTRACTOR_ADMIN_TOKEN),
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
