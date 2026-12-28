import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Public cookbook social counts for Discover.
 * Returns aggregate follower/like counts only. It never returns another
 * baker's pantry, favorites, done list, imported recipes, notes, or the
 * identities behind a follow/like.
 */
export async function GET() {
  if (!dbConfigured())
    return NextResponse.json({ configured: false, counts: {} });
  try {
    await ensureSchema();
    const rows = await sql()`SELECT data FROM baker_extras`;
    const counts: Record<string, { followers: number; likes: number }> = {};
    const bump = (id: unknown, key: "followers" | "likes") => {
      if (typeof id !== "string" || !id) return;
      counts[id] ??= { followers: 0, likes: 0 };
      counts[id][key]++;
    };
    for (const row of rows as any[]) {
      const data = row.data ?? {};
      for (const id of Array.isArray(data.followingCookbooks) ? data.followingCookbooks : [])
        bump(id, "followers");
      for (const id of Array.isArray(data.likedCookbooks) ? data.likedCookbooks : [])
        bump(id, "likes");
    }
    return NextResponse.json({ configured: true, counts });
  } catch (e) {
    return NextResponse.json(
      { configured: true, error: String(e), counts: {} },
      { status: 500 },
    );
  }
}
