import { NextResponse } from "next/server";
import { listReels } from "@/lib/discover";
import dataA from "@/public/data-a.json";
import dataB from "@/public/data-b.json";
import { decodeEntities, decodeEntitiesDeep } from "@/lib/import-sections";
import { sessionBaker } from "@/lib/auth";
import { jsonError, readJsonBody, tooManyRequests } from "@/lib/api-guard";
import { csrfOriginOk } from "@/lib/csrf";
import { rateLimit } from "@/lib/rate-limit";
import { safeHttpsUrl } from "@/lib/validate";
import { bakeTodayCacheKey, createResultCache } from "@/lib/result-cache";
const bakeCache = createResultCache<any>({ ttlMs: 5 * 60_000, maxEntries: 64 });

export const dynamic = "force-dynamic";

/**
 * Bake Today pipeline — "what do you want to bake?"
 * POST /api/bake-today { q, interests[], pantry[], favs[], seed }
 * Query, pantry and favorites travel in the POST body, never the
 * URL: URLs land in logs, history and referers. (GET with the old
 * query params still answers for compatibility, but the app does
 * not use it.)
 *
 * Browsing/searching NEVER extracts or adds anything. Extraction happens
 * only when the user clicks "Add recipe", which posts to /api/extractor.
 *
 * Sources (honest, no invented ratings):
 *  - Saved recipes (the 59 in the book; techniques excluded), ranked by
 *    query match, interest tags/categories, pantry coverage, favorites.
 *  - Discovery reels (discover_reels / seed), ranked by query match.
 *  - TheMealDB (free, no key): dessert search. No ratings/times — blank.
 *  - Spoonacular, only when SPOONACULAR_API_KEY is set in Vercel
 *    (inactive until then; setup steps in README + Bakers > Settings):
 *    complexSearch sorted by popularity. Its score (0-100) is shown as
 *    a 0-5 rating and aggregateLikes as likes — Spoonacular does not
 *    return a review count here, so none is invented. Browsing these
 *    results never extracts; extraction happens only on "Add recipe".
 *  - Curated source search links as the web fallback (no scraping of
 *    search engines; DuckDuckGo HTML returned nothing usable and
 *    scraping it would breach its terms).
 */
type Result = {
  kind: "saved" | "reel" | "web";
  id: string; title: string; creator: string; summary: string;
  tags: string[]; imageUrl: string | null; sourceUrl: string | null;
  source: string; timeText: string | null;
  rating: number | null; ratingCount: number | null; likes: number | null; score: number;
  recipeId?: number;
};

const isTechnique = (r: any) =>
  r.category === "techniques" || (r.tags ?? []).some((t: string) => t.toLowerCase() === "technique");

/** Plain one-sentence summary for web results (instructions/descriptions
 *  from recipe APIs run long and adjective-heavy). */
const plainSummary = (raw: string) => {
  const t = decodeEntities(raw.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  let first = m && m[0].length >= 20 ? m[0] : t;
  if (first.length > 140) first = first.slice(0, 140).replace(/\s+\S*$/, "") + ".";
  return first.replace(/\b(pillowy|fragrant|silky|decadent|luscious|heavenly|dreamy|irresistible|delicious|amazing|ultimate|perfect)\s+/gi, "")
    .replace(/\s+([,.])/g, "$1").trim();
};

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
function matchScore(qWords: string[], text: string): number {
  const t = text.toLowerCase();
  return qWords.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
}

async function mealDb(q: string): Promise<Result[]> {
  const terms = q ? [...new Set([q, ...words(q).filter((w) => w.length > 3)])].slice(0, 3) : ["cake", "cookie", "tart"];
  const out: Result[] = [];
  for (const term of terms) {
    try {
      const res = await fetch(
        `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(term)}`,
        { signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const d = await res.json();
      for (const m of (d.meals ?? []).slice(0, 12)) {
        if (m.strCategory && !/dessert|baking|breakfast/i.test(m.strCategory) && q) {
          // keep only plausibly-baking hits for a query
          if (!/cake|cookie|pie|tart|bread|pudding|brownie|muffin|scone/i.test(m.strMeal)) continue;
        }
        out.push({
          kind: "web", id: `mealdb-${m.idMeal}`, title: m.strMeal,
          creator: m.strArea ? `${m.strArea} · TheMealDB` : "TheMealDB",
          summary: `${m.strMeal}.`,
          tags: String(m.strTags ?? "").split(",").map((t: string) => t.trim()).filter(Boolean).slice(0, 4),
          imageUrl: safeHttpsUrl(m.strMealThumb),
          sourceUrl: safeHttpsUrl(m.strSource) || `https://www.themealdb.com/meal/${m.idMeal}`,
          source: "TheMealDB", timeText: null, rating: null, ratingCount: null, likes: null, score: 0,
        });
      }
    } catch { /* source down — others still serve */ }
  }
  return out;
}

async function spoonacular(q: string): Promise<{ results: Result[]; status: "off" | "on" | "error" }> {
  const key = process.env.SPOONACULAR_API_KEY;
  if (!key) return { results: [], status: "off" };
  try {
    const params = new URLSearchParams({
      apiKey: key, number: "12", sort: "popularity", addRecipeInformation: "true",
      type: "dessert", ...(q ? { query: q } : {}),
    });
    const res = await fetch(`https://api.spoonacular.com/recipes/complexSearch?${params}`,
      { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { results: [], status: "error" };
    const d = await res.json();
    return { status: "on", results: (d.results ?? []).filter((r: any) => typeof r.spoonacularScore !== "number" || r.spoonacularScore >= 60).map((r: any) => ({
      kind: "web" as const, id: `spoon-${r.id}`, title: r.title,
      creator: r.sourceName ?? "Spoonacular",
      summary: `${r.title}.`,
      tags: [...(r.dishTypes ?? []), ...(r.diets ?? [])].slice(0, 4),
      imageUrl: safeHttpsUrl(r.image), sourceUrl: safeHttpsUrl(r.sourceUrl),
      source: "Spoonacular",
      timeText: r.readyInMinutes ? `${r.readyInMinutes} min total` : null,
      rating: typeof r.spoonacularScore === "number" ? Math.round(r.spoonacularScore) / 20 : null,
      ratingCount: null,
      likes: typeof r.aggregateLikes === "number" ? r.aggregateLikes : null,
      score: 0,
    })) };
  } catch { return { results: [], status: "error" }; }
}

interface BakeTodayParams {
  q: string; interests: string[]; pantry: string[]; favs: number[];
  seed: string;
}

export async function POST(req: Request) {
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  const body = await readJsonBody(req, 20_000);
  if (!body) return jsonError("Bad request.", 400);
  const list = (v: unknown, max: number) => (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, max);
  return bakeToday(req, {
    q: typeof body.q === "string" ? body.q.trim().slice(0, 120) : "",
    interests: list(body.interests, 12),
    pantry: list(body.pantry, 200),
    favs: (Array.isArray(body.favs) ? body.favs : [])
      .map(Number).filter(Boolean).slice(0, 500),
    seed: typeof body.seed === "string" ? body.seed.slice(0, 40) : "",
  });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  return bakeToday(req, {
    q: (url.searchParams.get("q") ?? "").trim().slice(0, 120),
    interests: (url.searchParams.get("interests") ?? "").split(",")
      .map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 12),
    pantry: (url.searchParams.get("pantry") ?? "").slice(0, 2000).split(",")
      .map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 200),
    favs: (url.searchParams.get("favs") ?? "").slice(0, 4000).split(",")
      .map(Number).filter(Boolean).slice(0, 500),
    seed: (url.searchParams.get("seed") ?? "").slice(0, 40),
  });
}

async function bakeToday(req: Request, params: BakeTodayParams) {
  // Rate limited per IP (it fans out to external recipe APIs);
  // Spoonacular is paid, so it only runs for a logged-in baker —
  // guests still get saved/reel/TheMealDB picks.
  const limit = await rateLimit(req, {
    bucket: "bake-today:ip", limit: 120, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const me = await sessionBaker(req).catch(() => null);
  const { q, interests, seed } = params;
  const pantry = new Set(params.pantry);
  const favs = new Set(params.favs);
  const qWords = words(q);
  // Rotation seed: client sends the date (daily rotation) and bumps
  // it on Refresh. Without it the same top-scored pick (caramelized
  // banana tiramisu) led every visit, hard refresh included.
  const cacheKey = bakeTodayCacheKey({ q, interests, pantry: [...pantry], favs: [...favs], seed })
    + (me ? ":member" : ":guest");
  const hit = bakeCache.get(cacheKey);
  if (hit) return NextResponse.json(hit,
    { headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
  const jitter = (id: string) => {
    let h = 2166136261;
    for (const c of `${seed}:${id}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 1000) / 1000;
  };
  const rotate = <T extends { id: string; score: number }>(pool: T[], n: number) =>
    q ? pool.slice(0, n)
      : [...pool].sort((a, b) => (b.score + jitter(b.id) * 14) - (a.score + jitter(a.id) * 14)).slice(0, n);

  const saved: Result[] = [...(dataA as any).recipes, ...(dataB as any).recipes]
    .filter((r: any) => !isTechnique(r))
    .map((r: any) => {
      const text = `${r.title} ${r.creator} ${(r.tags ?? []).join(" ")} ${r.summary} ${r.category}`;
      const qm = qWords.length ? matchScore(qWords, text) : 0;
      const interestHits = interests.filter((i) =>
        text.toLowerCase().includes(i)).length;
      const have = (r.ingredients ?? []).filter((i: string) =>
        [...pantry].some((p) => i.toLowerCase().includes(p) || p.includes(i.toLowerCase()))).length;
      const score = qm * 10 + interestHits * 3 + have * 0.6
        + (favs.has(r.id) ? 4 : 0) + (r.featured ? 1 : 0);
      return {
        kind: "saved" as const, id: `saved-${r.id}`, recipeId: r.id,
        title: r.title, creator: r.creator, summary: r.summary ?? "",
        tags: (r.tags ?? []).slice(0, 4), imageUrl: r.imageUrl ?? null,
        sourceUrl: r.sourceUrl ?? null, source: "Your recipe book",
        timeText: r.timeText ?? null, rating: null, ratingCount: null, likes: null, score,
        _qm: qm,
      } as Result & { _qm: number };
    })
    .filter((r: any) => !qWords.length || r._qm > 0)
    .sort((a, b) => b.score - a.score);
  const savedPicks = rotate(saved, q ? 8 : 10);

  const { reels } = await listReels(120).catch(() => ({ reels: [] as any[] }));
  const reelResults: Result[] = reels
    .map((r: any) => {
      const qm = qWords.length ? matchScore(qWords, `${r.title} ${r.caption} ${r.creator} ${r.searchQuery}`) : 0;
      const interestHits = interests.filter((i) =>
        `${r.title} ${r.caption}`.toLowerCase().includes(i)).length;
      return {
        kind: "reel" as const, id: `reel-${r.shortcode}`, title: r.title,
        creator: r.creator, summary: plainSummary(r.caption || r.title), tags: [r.searchQuery].filter(Boolean),
        imageUrl: r.thumbnailUrl ?? null, sourceUrl: r.url,
        source: "Instagram reel", timeText: null, rating: null, ratingCount: null, likes: null,
        score: qm * 10 + interestHits * 3, _qm: qm,
      } as Result & { _qm: number };
    })
    .filter((r: any) => !qWords.length || r._qm > 0)
    .sort((a, b) => b.score - a.score);
  const reelPicks = rotate(reelResults, 8);

  const [meal, spoonRes] = await Promise.all([mealDb(q), me ? spoonacular(q) : Promise.resolve({ results: [] as Result[], status: "off" as const })]);
  const spoon = spoonRes.results;
  const webPool = [...spoon, ...meal]
    .map((r) => ({ ...r, score: (r.rating ?? 0) * 2 + Math.min(6, (r.likes ?? 0) / 200) }))
    .sort((a, b) => b.score - a.score);
  const web = rotate(webPool, 10);

  const seen = new Set<string>();
  const interleaved: Result[] = [];
  for (let i = 0; i < Math.max(savedPicks.length, reelPicks.length, web.length); i++)
    for (const pool of [savedPicks, reelPicks, web]) if (pool[i]) interleaved.push(pool[i]);
  const results = (q ? [...savedPicks, ...reelPicks, ...web] : interleaved).filter((r) => {
    const k = r.title.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });

  const enc = encodeURIComponent(q || interests[0] || "baking recipe");
  const searchLinks = [
    { name: "King Arthur Baking", url: `https://www.kingarthurbaking.com/search?query=${enc}` },
    { name: "Allrecipes", url: `https://www.allrecipes.com/search?q=${enc}` },
    { name: "Serious Eats", url: `https://www.seriouseats.com/search?q=${enc}` },
    { name: "Sally's Baking Addiction", url: `https://sallysbakingaddiction.com/?s=${enc}` },
    { name: "NYT Cooking", url: `https://cooking.nytimes.com/search?q=${enc}` },
  ];

  const payload = {
    query: q,
    sources: {
      saved: savedPicks.length, reels: reelPicks.length,
      themealdb: meal.length, spoonacular: spoon.length,
      spoonacularConfigured: Boolean(process.env.SPOONACULAR_API_KEY) && Boolean(me),
      spoonacularStatus: spoonRes.status,
    },
    results: decodeEntitiesDeep(results), searchLinks,
  };
  bakeCache.set(cacheKey, payload);
  return NextResponse.json(payload,
    { headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
}
