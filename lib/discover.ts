import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import seed from "@/lib/discover-seed.json";

export interface DiscoverReel {
  shortcode: string; url: string; embedUrl: string; title: string;
  creator: string; caption: string; thumbnailUrl: string | null;
  searchQuery: string; discoveredAt: string | null;
  /** Optional direct MP4 supplied by a trusted extractor. When present,
   *  Watch uses a native muted-autoplay player instead of Instagram's
   *  click-to-play embed. Never derived by scraping Instagram here. */
  videoUrl?: string | null;
}

export const SEED_REELS = seed as DiscoverReel[];

const BAKING = /cookie|cake|cheesecake|tiramisu|brownie|blondie|croissant|banana bread|tart|muffin|baking|bake|pastry|bread|pavlova|meringue|macaron|scone|crumble|pie\b|frosting|icing|dough/i;

export function cleanReel(input: any): DiscoverReel | null {
  const url = typeof input?.url === "string" ? input.url.trim() : "";
  const m = url.match(/^https:\/\/(?:www\.)?instagram\.com\/(?:reel|p)\/([\w-]+)\/?/i);
  if (!m) return null;
  const shortcode = m[1];
  const title = String(input.title ?? "").trim().slice(0, 140);
  const caption = String(input.caption ?? "").trim().slice(0, 500);
  if (!BAKING.test(`${title} ${caption} ${input.searchQuery ?? ""}`)) return null;
  const thumb = typeof input.thumbnailUrl === "string" && /^https:\/\//.test(input.thumbnailUrl)
    ? input.thumbnailUrl : null;
  const videoUrl = typeof input.videoUrl === "string" && /^https:\/\//.test(input.videoUrl)
    ? input.videoUrl : null;
  return {
    shortcode,
    url: `https://www.instagram.com/reel/${shortcode}/`,
    embedUrl: `https://www.instagram.com/reel/${shortcode}/embed/`,
    title: title || "Baking reel",
    creator: String(input.creator ?? "").trim().slice(0, 80),
    caption, thumbnailUrl: thumb, videoUrl,
    searchQuery: String(input.searchQuery ?? "").trim().slice(0, 120),
    discoveredAt: null,
  };
}

/** Insert reels, deduped by shortcode. Returns how many were new. */
export async function insertReels(reels: DiscoverReel[]): Promise<number> {
  if (!dbConfigured() || !reels.length) return 0;
  await ensureSchema();
  const q = sql();
  let added = 0;
  // Cap covers the full bundled seed (pruned to 200 by the daily cron);
  // the POST route separately limits incoming batches to 50.
  for (const r of reels.slice(0, 250)) {
    const rows = await q`
      INSERT INTO discover_reels
        (shortcode, url, embed_url, title, creator, caption, thumbnail_url, search_query)
      VALUES (${r.shortcode}, ${r.url}, ${r.embedUrl}, ${r.title}, ${r.creator},
              ${r.caption}, ${r.thumbnailUrl}, ${r.searchQuery})
      ON CONFLICT (shortcode) DO NOTHING
      RETURNING shortcode`;
    if (rows.length) added++;
  }
  return added;
}

/** Newest-first discovery feed. The bundled seed (lib/discover-seed.json,
 *  refreshed by the daily discovery cron) is merged into Neon on read so
 *  the table is always the source of truth once connected; without a
 *  database the seed itself is served, clearly flagged configured:false. */
export async function listReels(limit = 120): Promise<{ configured: boolean; reels: DiscoverReel[] }> {
  if (!dbConfigured()) return { configured: false, reels: SEED_REELS.slice(0, limit) };
  await ensureSchema();
  await insertReels(SEED_REELS.map((r) => cleanReel(r)).filter(Boolean) as DiscoverReel[]);
  const q = sql();
  const rows = await q`
    SELECT shortcode, url, embed_url, title, creator, caption, thumbnail_url,
           search_query, discovered_at::text AS discovered_at
    FROM discover_reels ORDER BY discovered_at DESC, shortcode LIMIT ${limit}`;
  return {
    configured: true,
    reels: rows.map((r: any) => ({
      shortcode: r.shortcode, url: r.url, embedUrl: r.embed_url, title: r.title,
      creator: r.creator, caption: r.caption, thumbnailUrl: r.thumbnail_url,
      searchQuery: r.search_query, discoveredAt: r.discovered_at,
    })),
  };
}
