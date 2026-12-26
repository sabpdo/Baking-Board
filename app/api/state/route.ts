import { NextResponse } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import type { Profile } from "@/lib/types";
export const dynamic = "force-dynamic";

/** Shared baker state in Neon Postgres. Activates when DATABASE_URL exists
 * (neon deploy / Vercel env). Until then returns configured:false and the
 * client stays in clearly-labeled local-profile mode. No auth yet — profiles
 * are named bakers, not secure logins (Neon Auth is the next step). */
export async function GET() {
  if (!dbConfigured()) return NextResponse.json({ configured: false, profiles: [] });
  try {
    await ensureSchema();
    const q = sql();
    const [bakers, pantry, favs, done, ratings, photos, imported] = await Promise.all([
      q`SELECT id, name, emoji FROM bakers ORDER BY created_at`,
      q`SELECT baker_id, ingredient FROM pantry_items`,
      q`SELECT baker_id, recipe_id FROM favorites`,
      q`SELECT baker_id, recipe_id, done_at::text AS done_at FROM bakes_done`,
      q`SELECT baker_id, recipe_id, stars, review FROM ratings`,
      q`SELECT baker_id, recipe_id, url FROM bake_photos ORDER BY id`,
      q`SELECT baker_id, recipe FROM imported_recipes ORDER BY recipe_id`,
    ]);
    const profiles: Profile[] = bakers.map((b: any) => ({
      id: b.id, name: b.name, emoji: b.emoji ?? "🍰",
      pantry: pantry.filter((r: any) => r.baker_id === b.id).map((r: any) => r.ingredient),
      favs: favs.filter((r: any) => r.baker_id === b.id).map((r: any) => r.recipe_id),
      done: Object.fromEntries(done.filter((r: any) => r.baker_id === b.id).map((r: any) => [r.recipe_id, r.done_at])),
      ratings: Object.fromEntries(ratings.filter((r: any) => r.baker_id === b.id).map((r: any) => [r.recipe_id, { stars: r.stars, review: r.review ?? "" }])),
      imported: imported.filter((r: any) => r.baker_id === b.id).map((r: any) => r.recipe),
      photos: photos.filter((r: any) => r.baker_id === b.id).reduce((m: any, r: any) => ((m[r.recipe_id] ??= []).push(r.url), m), {}),
    }));
    return NextResponse.json({ configured: true, profiles });
  } catch (e) { return NextResponse.json({ configured: true, error: String(e), profiles: [] }, { status: 500 }); }
}

export async function POST(req: Request) {
  if (!dbConfigured()) return NextResponse.json({ configured: false }, { status: 503 });
  const { profiles } = (await req.json()) as { profiles: Profile[] };
  if (!Array.isArray(profiles)) return NextResponse.json({ error: "profiles[] required" }, { status: 400 });
  await ensureSchema();
  const q = sql();
  const queries: any[] = [];
  for (const p of profiles) {
    queries.push(q`INSERT INTO bakers (id, name, emoji) VALUES (${p.id}, ${p.name}, ${p.emoji})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, emoji = EXCLUDED.emoji`);
    queries.push(q`DELETE FROM pantry_items WHERE baker_id = ${p.id}`);
    queries.push(q`DELETE FROM favorites WHERE baker_id = ${p.id}`);
    queries.push(q`DELETE FROM bakes_done WHERE baker_id = ${p.id}`);
    queries.push(q`DELETE FROM ratings WHERE baker_id = ${p.id}`);
    queries.push(q`DELETE FROM bake_photos WHERE baker_id = ${p.id}`);
    queries.push(q`DELETE FROM imported_recipes WHERE baker_id = ${p.id}`);
    for (const ing of p.pantry ?? []) queries.push(q`INSERT INTO pantry_items VALUES (${p.id}, ${ing}) ON CONFLICT DO NOTHING`);
    for (const id of p.favs ?? []) queries.push(q`INSERT INTO favorites VALUES (${p.id}, ${id}) ON CONFLICT DO NOTHING`);
    for (const [id, at] of Object.entries(p.done ?? {})) queries.push(q`INSERT INTO bakes_done VALUES (${p.id}, ${Number(id)}, ${at}) ON CONFLICT DO NOTHING`);
    for (const [id, r] of Object.entries(p.ratings ?? {})) queries.push(q`INSERT INTO ratings VALUES (${p.id}, ${Number(id)}, ${r.stars}, ${r.review ?? ""}) ON CONFLICT DO NOTHING`);
    for (const r of p.imported ?? []) queries.push(q`INSERT INTO imported_recipes VALUES (${p.id}, ${r.id}, ${JSON.stringify(r)}::jsonb) ON CONFLICT DO NOTHING`);
    for (const [id, urls] of Object.entries(p.photos ?? {})) for (const url of urls) queries.push(q`INSERT INTO bake_photos (baker_id, recipe_id, url) VALUES (${p.id}, ${Number(id)}, ${url})`);
  }
  await q.transaction(queries);
  return NextResponse.json({ configured: true, saved: profiles.length });
}
