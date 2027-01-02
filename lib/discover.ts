import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import seed from "@/lib/discover-seed.json";
import { decodeEntities } from "@/lib/import-sections";
import { safeDiscoverMediaUrl } from "@/lib/validate";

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

const BAKING = /brookie|cookie|cake|cheesecake|tiramisu|brownie|blondie|croissant|banana bread|tart|muffin|baking|bake|pastry|bread|pavlova|meringue|macaron|scone|crumble|pie\b|frosting|icing|dough|technique|piping|buttercream|batter|macaronage|crumb coat|folding|sourdough/i;

/** One plain line about the bake. Raw AI captions describing the
 *  creator, stopping mid-sentence, or running long become a line
 *  built from the title. */
export function cleanCaption(title: string, raw: string): string {
  const c = decodeEntities(raw).replace(/\s+/g, " ").trim();
  const bad = !c || c.length > 110
    || /\b(hair|wearing|outfit|dress|shirt|smiling|woman|man|girl|guy|creator|demonstrat\w*|tutorial|step-by-step|short-form|video|hands|kitchen|close-up|on-screen)\b/i.test(c)
    || !/[.!?]$/.test(c);
  if (!bad) return c;
  const t = decodeEntities(title).replace(/\s+/g, " ").trim();
  return t ? `${t.charAt(0).toUpperCase() + t.slice(1)}.` : "";
}

export function cleanReel(input: any): DiscoverReel | null {
  const url = typeof input?.url === "string" ? input.url.trim() : "";
  const m = url.match(/^https:\/\/(?:www\.)?instagram\.com\/(?:reel|p)\/([\w-]+)\/?/i);
  if (!m) return null;
  const shortcode = m[1];
  const title = decodeEntities(String(input.title ?? "")).trim().slice(0, 140);
  const caption = cleanCaption(title, String(input.caption ?? ""));
  if (!BAKING.test(`${title} ${caption} ${input.searchQuery ?? ""}`)) return null;
  // Stored media URLs are allowlisted to Instagram CDNs: a cron
  // payload cannot plant an arbitrary https thumbnail/video host.
  const thumb = safeDiscoverMediaUrl(input.thumbnailUrl);
  const videoUrl = safeDiscoverMediaUrl(input.videoUrl);
  return {
    shortcode,
    url: `https://www.instagram.com/reel/${shortcode}/`,
    embedUrl: `https://www.instagram.com/reel/${shortcode}/embed/`,
    title: title || "Baking reel",
    creator: decodeEntities(String(input.creator ?? "")).trim().slice(0, 80),
    caption, thumbnailUrl: thumb ?? `https://www.instagram.com/p/${shortcode}/media/?size=l`, videoUrl,
    searchQuery: decodeEntities(String(input.searchQuery ?? "")).trim().slice(0, 120),
    discoveredAt: null,
  };
}


/** Broad bake category for variety ordering (not shown as a label). */
export function reelTheme(r: DiscoverReel): string {
  const t = `${r.searchQuery} ${r.title}`.toLowerCase();
  if (/technique/.test(t)) return "techniques";
  if (/cheesecake/.test(t)) return "cheesecake";
  if (/tiramisu|panna cotta|mousse|no-bake|no bake|chilled/.test(t)) return "chilled";
  if (/brookie|blondie|brownie|bar\b/.test(t)) return "brownies & bars";
  if (/banana bread|zucchini bread|pumpkin bread|quick bread|loaf/.test(t)) return "quick breads";
  if (/croissant|laminated|pastry|danish|puff/.test(t)) return "pastry";
  if (/bun|bread|roll|brioche|shokupan|focaccia|sourdough/.test(t)) return "breads & buns";
  if (/cookie|crinkle|shortbread|biscotti/.test(t)) return "cookies";
  if (/tart|pie\b|galette/.test(t)) return "tarts & pies";
  if (/muffin|scone|coffee cake/.test(t)) return "muffins & scones";
  if (/cake|cupcake|bundt|sponge/.test(t)) return "cakes";
  if (/macaron|meringue|pavlova/.test(t)) return "meringues & macarons";
  return "other bakes";
}
/** Sabrina's known tastes — kept a minority of the early feed. */
const TASTE = /ube|matcha|hojicha|black sesame|brown butter|tiramisu|asian bakery|korean cream/i;
export const isTasteReel = (r: DiscoverReel) => TASTE.test(`${r.searchQuery} ${r.title}`);

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}
/** Today's rotation key (her timezone), so the mix reshuffles daily
 *  but stays stable within a day. */
export function watchDayKey(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}

/** Variety ordering for Watch: interleave broad themes and creators,
 *  cap any one search theme / creator early in the feed, keep known
 *  tastes a minority of the first 20, rotate the starting mix daily.
 *  Input order (newest first) is only a weak freshness signal. */
export function varietyOrder(reels: DiscoverReel[], day = watchDayKey()): DiscoverReel[] {
  const pool = reels.map((r, i) => ({
    r, i, theme: reelTheme(r), taste: isTasteReel(r),
    query: (r.searchQuery || reelTheme(r)).toLowerCase(),
    creator: (r.creator || "").toLowerCase(),
    jitter: hashStr(`${day}:${r.shortcode}`),
    themeSpin: hashStr(`${day}:theme:${reelTheme(r)}`),
  }));
  pool.sort((a, b) => (a.jitter * 2 + a.themeSpin) - (b.jitter * 2 + b.themeSpin));
  const out: typeof pool = [];
  const themeN = new Map<string, number>(), queryN = new Map<string, number>(),
    creatorN = new Map<string, number>();
  let tasteN = 0;
  while (pool.length) {
    const pos = out.length;
    const prev = out[out.length - 1];
    let best = -1, bestScore = Infinity;
    // Bounded scan window (pool presorted by jitter below): keeps
    // ordering near-linear instead of O(n^2) on large seeds.
    const scan = Math.min(pool.length, 90);
    for (let k = 0; k < scan; k++) {
      const c = pool[k];
      // Hard caps early: no theme floods the first screenfuls.
      if (pos < 20 && (queryN.get(c.query) ?? 0) >= 2) continue;
      if (pos < 20 && c.creator && (creatorN.get(c.creator) ?? 0) >= 1) continue;
      if (pos < 20 && (themeN.get(c.theme) ?? 0) >= 4) continue;
      if (pos < 20 && c.taste && tasteN >= 7) continue; // <=35% of first 20
      let score = c.jitter * 2 + c.themeSpin + c.i / Math.max(1, reels.length);
      score += (themeN.get(c.theme) ?? 0) * 3;
      score += (queryN.get(c.query) ?? 0) * 6;
      score += (creatorN.get(c.creator) ?? 0) * 5;
      if (prev && prev.theme === c.theme) score += 8;
      if (prev && prev.query === c.query) score += 12;
      if (prev && c.creator && prev.creator === c.creator) score += 12;
      if (c.taste && pos < 20) score += 1.5;
      if (score < bestScore) { bestScore = score; best = k; }
    }
    if (best < 0) {
      // Caps exhausted the pool (narrow seed): relax to the least
      // repetitive remaining reel instead of the freshest, so a single
      // theme cannot flood the tail of the first 20.
      let fbScore = Infinity;
      for (let k = 0; k < pool.length; k++) {
        const c = pool[k];
        let score = c.jitter + (queryN.get(c.query) ?? 0) * 6
          + (themeN.get(c.theme) ?? 0) * 3 + (creatorN.get(c.creator) ?? 0) * 5
          + (c.taste ? 40 : 0); // tastes stay a minority even when relaxing
        if (prev && prev.query === c.query) score += 12;
        if (score < fbScore) { fbScore = score; best = k; }
      }
    }
    const [pick] = pool.splice(best, 1);
    out.push(pick);
    themeN.set(pick.theme, (themeN.get(pick.theme) ?? 0) + 1);
    queryN.set(pick.query, (queryN.get(pick.query) ?? 0) + 1);
    if (pick.creator) creatorN.set(pick.creator, (creatorN.get(pick.creator) ?? 0) + 1);
    if (pick.taste) tasteN++;
  }
  return out.map((x) => x.r);
}

/** One INSERT statement for a batch of reels (deduped by
 *  shortcode), as a query object so callers can run it inside a
 *  larger transaction (daily-seed atomicity). Throws past the cap
 *  instead of silently truncating the batch. Cap covers the full
 *  bundled seed (pruned to 200 by the daily cron); POST routes
 *  separately limit incoming batches to 50. */
export function insertReelsQuery(q: any, reels: DiscoverReel[]) {
  if (reels.length > 250)
    throw new Error(`insertReels: ${reels.length} reels exceeds the 250 cap`);
  const rows = reels;
  const values = rows.map((_, i) => {
    const b = i * 8;
    return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
  }).join(",");
  const params = rows.flatMap((r) => [
    r.shortcode, r.url, r.embedUrl, r.title, r.creator,
    r.caption, r.thumbnailUrl, r.searchQuery,
  ]);
  return q.query(
    `INSERT INTO discover_reels
       (shortcode, url, embed_url, title, creator, caption, thumbnail_url, search_query)
     VALUES ${values}
     ON CONFLICT (shortcode) DO NOTHING
     RETURNING shortcode`, params);
}

/** Insert reels in one batched statement, deduped by shortcode.
 *  Returns how many were new. */
export async function insertReels(reels: DiscoverReel[]): Promise<number> {
  if (!dbConfigured() || !reels.length) return 0;
  await ensureSchema();
  const inserted = await insertReelsQuery(sql(), reels);
  return (inserted as unknown[]).length;
}

/** Variety-ordered discovery feed (see varietyOrder). Reads are read-only: the bundled seed
 *  (lib/discover-seed.json, refreshed by the daily discovery cron) is
 *  merged in memory behind the Neon rows instead of being re-inserted
 *  on every GET. Without a database the seed itself is served, clearly
 *  flagged configured:false. */
export async function listReels(limit = 240): Promise<{ configured: boolean; reels: DiscoverReel[] }> {
  if (!dbConfigured()) return { configured: false, reels: varietyOrder([...SEED_REELS].reverse()).slice(0, limit) };
  await ensureSchema();
  const q = sql();
  const rows = await q`
    SELECT shortcode, url, embed_url, title, creator, caption, thumbnail_url,
           search_query, discovered_at::text AS discovered_at
    FROM discover_reels ORDER BY discovered_at DESC, shortcode LIMIT ${limit}`;
  const fromDb: DiscoverReel[] = rows.map((r: any) => ({
    shortcode: r.shortcode, url: r.url, embedUrl: r.embed_url,
    title: decodeEntities(r.title ?? ""),
    creator: decodeEntities(r.creator ?? ""),
    caption: cleanCaption(r.title ?? "", r.caption ?? ""),
    thumbnailUrl: safeDiscoverMediaUrl(r.thumbnail_url) ?? `https://www.instagram.com/p/${r.shortcode}/media/?size=l`,
    searchQuery: decodeEntities(r.search_query ?? ""),
    discoveredAt: r.discovered_at,
  }));
  const seen = new Set(fromDb.map((r) => r.shortcode));
  // Seed is appended oldest-first by the daily cron, so reverse it:
  // newest discoveries lead the feed instead of being truncated behind
  // older Neon rows when the limit is reached.
  const seedExtras = (SEED_REELS.map((r) => cleanReel(r)).filter(Boolean) as DiscoverReel[])
    .filter((r) => !seen.has(r.shortcode))
    .reverse();
  return { configured: true, reels: varietyOrder([...seedExtras, ...fromDb]).slice(0, limit) };
}
