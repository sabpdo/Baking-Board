import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { blobConfigured } from "@/lib/photo-storage";
import { pushConfigured } from "@/lib/push";
export const dynamic = "force-dynamic";

/**
 * Minimal public health: booleans and aggregate counts only — no
 * stack/config values, no data. Includes extractor queue metrics
 * (pending/oldest/stuck/failed) so a wedged queue is visible, and
 * the data-URL photo count that caught the Dec 29 sync failure.
 */
export async function GET() {
  const flags = {
    databaseConfigured: dbConfigured(),
    databaseReachable: false,
    emailConfigured: Boolean(process.env.RESEND_API_KEY),
    spoonacularConfigured: Boolean(process.env.SPOONACULAR_API_KEY),
    aiConfigured: Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY),
    blobConfigured: blobConfigured(),
    pushConfigured: pushConfigured(),
    extractorConfigured: Boolean(process.env.EXTRACTOR_ADMIN_TOKEN),
    claimConfigured: Boolean(process.env.BAKING_CLAIM_CODE || process.env.CLAIM_CODE),
  };
  let sync: Record<string, unknown> = {};
  let queue: Record<string, unknown> = {};
  if (flags.databaseConfigured) {
    try {
      await ensureSchema();
      const q = sql();
      const [photos, ratings, avatars, imported, extras, queueRows] = await Promise.all([
        q`SELECT count(*)::int AS n,
            count(*) FILTER (WHERE url LIKE 'data:%')::int AS data_urls
          FROM bake_photos`,
        q`SELECT count(*) FILTER (WHERE photo LIKE 'data:%')::int AS data_urls
          FROM ratings`,
        q`SELECT count(*) FILTER (WHERE avatar_url LIKE 'data:%')::int AS data_urls
          FROM bakers`,
        q`SELECT count(*) FILTER (
            WHERE recipe->>'imageUrl' LIKE 'data:%')::int AS data_urls
          FROM imported_recipes`,
        q`SELECT max(data->>'savedAt') AS last_saved_at,
            count(*)::int AS profiles FROM baker_extras`,
        q`SELECT
            count(*) FILTER (WHERE status = 'pending')::int AS pending,
            count(*) FILTER (WHERE status = 'processing')::int AS processing,
            count(*) FILTER (WHERE status = 'failed')::int AS failed,
            count(*) FILTER (WHERE status = 'done')::int AS done,
            count(*) FILTER (WHERE status = 'processing'
              AND (lease_expires_at < now()
                   OR (lease_expires_at IS NULL
                       AND updated_at < now() - interval '30 minutes')))::int AS stuck,
            COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at)
              FILTER (WHERE status = 'pending')))::int, 0) AS oldest_pending_seconds
          FROM extractor_queue`,
      ]);
      flags.databaseReachable = true;
      sync = {
        bakePhotos: photos[0].n,
        dataUrlPhotos: photos[0].data_urls + ratings[0].data_urls +
          avatars[0].data_urls + imported[0].data_urls,
        profilesWithSaves: extras[0].profiles,
        lastProfileSaveAt: extras[0].last_saved_at,
      };
      queue = {
        pending: queueRows[0].pending,
        processing: queueRows[0].processing,
        failed: queueRows[0].failed,
        done: queueRows[0].done,
        stuck: queueRows[0].stuck,
        oldestPendingSeconds: queueRows[0].oldest_pending_seconds,
      };
    } catch { flags.databaseReachable = false; }
  }
  return NextResponse.json({
    ok: !flags.databaseConfigured || flags.databaseReachable,
    ...flags, sync, queue,
  }, { headers: { "Cache-Control": "no-store" } });
}
