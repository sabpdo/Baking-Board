import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Public cookbook social counts for Discover.
 * Aggregate follower/like counts only, computed in SQL (one row per
 * cookbook id, distinct bakers) instead of shipping every baker's
 * extras JSON to the function. Never returns identities or data.
 */
export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "cookbooks:ip", limit: 600, windowSeconds: 3600 });
  if (limit.limited) return tooManyRequests(limit);
  if (!dbConfigured())
    return NextResponse.json({ configured: false, counts: {} });
  try {
    await ensureSchema();
    const rows = await sql()`
      WITH follows AS (
        SELECT DISTINCT baker_id, elem AS cookbook_id
        FROM baker_extras,
             jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(data->'followingCookbooks') = 'array'
                    THEN data->'followingCookbooks' ELSE '[]'::jsonb END) AS elem
      ), likes AS (
        SELECT DISTINCT baker_id, elem AS cookbook_id
        FROM baker_extras,
             jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(data->'likedCookbooks') = 'array'
                    THEN data->'likedCookbooks' ELSE '[]'::jsonb END) AS elem
      )
      SELECT cookbook_id,
        (SELECT count(*)::int FROM follows f WHERE f.cookbook_id = ids.cookbook_id) AS followers,
        (SELECT count(*)::int FROM likes l WHERE l.cookbook_id = ids.cookbook_id) AS likes
      FROM (SELECT cookbook_id FROM follows
            UNION SELECT cookbook_id FROM likes) ids
      WHERE length(cookbook_id) BETWEEN 1 AND 120
      LIMIT 1000`;
    const counts: Record<string, { followers: number; likes: number }> = {};
    for (const r of rows as any[])
      counts[r.cookbook_id] = { followers: r.followers, likes: r.likes };
    return NextResponse.json({ configured: true, counts },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } });
  } catch (e) {
    return serverError("cookbooks_failed", e, "Cookbook counts are unavailable right now.");
  }
}
