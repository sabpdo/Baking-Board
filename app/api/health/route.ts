import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { blobConfigured } from "@/lib/photo-storage";
export const dynamic = "force-dynamic";

/** Sync health, monitored daily. The Dec 29, 2026 failure was
 *  invisible: saves died at the edge and nothing reported it.
 *  This exposes the numbers that would have caught it — photos
 *  still stored as data URLs (payload risk), Blob configured,
 *  and the newest profile save — booleans/counts only, no data. */
export async function GET() {
  let database = "not-connected (local profiles)";
  let sync: Record<string, unknown> = {};
  if (dbConfigured()) {
    try {
      await ensureSchema();
      const q = sql();
      const [photos, ratings, avatars, imported, extras] = await Promise.all([
        q`SELECT count(*)::int AS n,
            count(*) FILTER (WHERE url LIKE 'data:%')::int AS data_urls,
            coalesce(sum(length(url)) FILTER (WHERE url LIKE 'data:%'),0)::bigint AS data_bytes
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
      ]);
      database = "neon-connected";
      sync = {
        bakePhotos: photos[0].n,
        dataUrlPhotos: photos[0].data_urls + ratings[0].data_urls +
          avatars[0].data_urls + imported[0].data_urls,
        dataUrlPhotoBytes: Number(photos[0].data_bytes),
        profilesWithSaves: extras[0].profiles,
        lastProfileSaveAt: extras[0].last_saved_at,
      };
    } catch { database = "neon-configured-but-unreachable"; }
  }
  return NextResponse.json({ ok: database !== "neon-configured-but-unreachable",
    stack: "Next.js + TypeScript + React", database,
    auth: "baker accounts with scrypt password hashes + httpOnly session cookie",
    // Whether password-reset email can be sent (RESEND_API_KEY set).
    // Boolean only — never the value.
    emailConfigured: Boolean(process.env.RESEND_API_KEY),
    spoonacularConfigured: Boolean(process.env.SPOONACULAR_API_KEY),
    blobConfigured: blobConfigured(),
    profileSync: "blob-ack-v3", sync });
}
