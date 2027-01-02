import { NextResponse } from "next/server";
import { listIdeas } from "@/lib/fresh-ideas";
import { serverError, tooManyRequests } from "@/lib/api-guard";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** GET /api/ideas -> daily-seeded Fresh Ideas (newest first).
 *  The client merges these with the static ideas in data-b.json,
 *  deduped by source URL. Seeding happens via POST /api/daily-seed. */
export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "ideas-get:ip", limit: 600, windowSeconds: 3600 });
  if (limit.limited) return tooManyRequests(limit);
  try {
    const { configured, ideas } = await listIdeas();
    return NextResponse.json(
      { configured, count: ideas.length, ideas },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } });
  } catch (e) {
    return serverError("ideas_get_failed", e, "Fresh ideas are unavailable right now.");
  }
}
