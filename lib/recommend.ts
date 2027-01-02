import type { Idea, Profile, Recipe } from "./types.ts";
import { cleanIngredient } from "./ingredients.ts";
import { canonicalSourceUrl } from "./import-url.ts";
import { canonicalQueueUrl } from "./deep-link-queue.ts";

/** Personalized Fresh-ideas ranking.
 *
 * Taste signals come from the baker's own book: favorites weigh most,
 * then bakes they made and rated 4-5 stars, then their uploads. Terms
 * are tags, category, creator and distinctive ingredients of those
 * recipes. Pantry items named by an idea boost it (expiring-soon ones
 * most), everyday staples do not. Ideas already in the book — and
 * duplicate ideas pointing at the same canonical URL — are dropped.
 * Sections partition the list — no idea appears twice — so the feed
 * reads as clear shelves instead of one scrambled grid. Guests (or a
 * baker with no signals yet) get the same ideas grouped by theme.
 *
 * Audit item 30: pantry items past their listed date are separate —
 * never boosted, never "use it before it expires" (it already has),
 * and shelved under "Check dates first" instead of the top picks.
 * Every ranked idea carries freshness + source fields for the UI. */

export interface RankedIdea {
  idea: Idea;
  score: number;
  /** Plain-language reason, e.g. "Because you like matcha". */
  why: string | null;
  /** Non-expired pantry items this idea uses. */
  pantryHits: string[];
  tasteHits: string[];
  /** Pantry items past their listed date that this idea uses. */
  expiredPantryHits: string[];
  /** Pantry hits expiring within 7 days (not yet expired). */
  expiringPantryHits: string[];
  freshness: {
    /** Soonest expiry among pantry hits, in whole days; null when
     *  no hit carries a date. Negative = already past. */
    expiresInDays: number | null;
    expiringSoon: string[];
    expired: string[];
  };
  source: {
    url: string | null;
    /** Hostname without www, e.g. "kingarthurbaking.com". */
    host: string | null;
    creator: string;
  };
}
export interface IdeaSection { title: string; note: string; items: RankedIdea[] }

const STAPLES = new Set([
  "flour", "all-purpose flour", "sugar", "granulated sugar", "brown sugar",
  "butter", "unsalted butter", "egg", "eggs", "milk", "salt", "vanilla",
  "vanilla extract", "baking powder", "baking soda", "water", "oil",
  "vegetable oil", "powdered sugar", "cornstarch", "heavy cream", "cream",
]);
const STOP = new Set(["the", "and", "with", "cake", "cookies", "cookie", "bread", "easy", "best", "recipe"]);

const norm = (s: string) => s.toLowerCase()
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim();

/** Canonical dedupe key: Instagram shortcodes collapse via the queue
 *  canonicalizer; everything else loses www/tracking/trailing slash
 *  and http-vs-https differences. */
export function ideaUrlKey(u: string | null | undefined): string | null {
  if (!u) return null;
  const queued = canonicalQueueUrl(u);
  return canonicalSourceUrl(queued ?? u) ?? norm(u) ?? null;
}
const hostOf = (u: string | null | undefined): string | null => {
  if (!u) return null;
  try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return null; }
};

function ideaText(i: Idea) {
  return ` ${norm(`${i.title} ${i.summary} ${i.tags.join(" ")} ${i.creator}`)} `;
}
/** Whole-phrase mention, singular or simple plural. The word set
 *  gates the substring check so ranking stays near-linear in the
 *  number of taste terms (audit item 50). */
const mentions = (text: string, words: Set<string>, term: string) => {
  if (term.length < 3) return false;
  const first = term.split(" ")[0];
  if (!words.has(first) && !words.has(`${first}s`)) return false;
  return text.includes(` ${term} `) || text.includes(` ${term}s `);
};

/** Whole days from today (local date) to a yyyy-mm-dd expiry;
 *  null for missing/invalid dates. Negative = already expired. */
export function expiryDays(expires: string | undefined, today: Date): number | null {
  if (!expires) return null;
  const m = expires.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const exp = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((exp - now) / 86400000);
}

export function rankIdeas(
  ideas: Idea[], recipes: Recipe[], me: Profile | null, today = new Date(),
): IdeaSection[] {
  const savedUrls = new Set<string>();
  for (const r of recipes)
    for (const u of [r.sourceUrl, r.embedUrl]) {
      const k = ideaUrlKey(u);
      if (k) savedUrls.add(k);
    }
  // Drop saved ideas and duplicate ideas (same canonical source or
  // embed URL, tracking params/www/scheme aside); first wins.
  const seenIdeaUrls = new Set<string>();
  const pool = ideas.filter((idea) => {
    const keys = [ideaUrlKey(idea.sourceUrl), ideaUrlKey(idea.embedUrl)]
      .filter(Boolean) as string[];
    if (keys.some((k) => savedUrls.has(k) || seenIdeaUrls.has(k)))
      return false;
    keys.forEach((k) => seenIdeaUrls.add(k));
    return true;
  });
  if (!pool.length) return [];

  // ---- taste weights from the baker's own book ----
  const taste = new Map<string, number>();
  const creators = new Map<string, number>();
  const bump = (term: string, w: number) => {
    const t = norm(term);
    if (t.length < 3 || STOP.has(t)) return;
    taste.set(t, Math.min(9, (taste.get(t) ?? 0) + w));
  };
  if (me) {
    const favs = new Set(me.favs);
    for (const r of recipes) {
      let w = 0;
      if (favs.has(r.id)) w += 3;
      if (me.done[r.id]) w += 2;
      const stars = me.ratings[r.id]?.stars ?? 0;
      if (stars >= 4) w += 2; else if (stars > 0 && stars <= 2) w -= 2;
      if (r.imported) w += 1;
      if (!w) continue;
      for (const t of r.tags) bump(t, w);
      bump(r.category, w * 0.6);
      for (const ing of r.ingredients) {
        const c = cleanIngredient(ing);
        if (c && !STAPLES.has(c)) bump(c, w * 0.5);
      }
      const cr = norm(r.creator);
      if (cr) creators.set(cr, (creators.get(cr) ?? 0) + w);
    }
  }
  const pantry = [...new Set((me?.pantry ?? []).map(cleanIngredient).filter(Boolean))];
  // pantryMeta is keyed by cleaned name, but tolerate raw keys too.
  const metaByClean = new Map<string, { expires?: string; quantity?: string }>();
  for (const [k, v] of Object.entries(me?.pantryMeta ?? {}))
    metaByClean.set(cleanIngredient(k), v);
  const daysLeft = new Map<string, number | null>(pantry.map((ing) =>
    [ing, expiryDays(metaByClean.get(ing)?.expires, today)]));
  const expired = new Set(pantry.filter((ing) => {
    const d = daysLeft.get(ing);
    return d !== null && d !== undefined && d < 0;
  }));
  const expiringSoon = new Set(pantry.filter((ing) => {
    const d = daysLeft.get(ing);
    return d !== null && d !== undefined && d >= 0 && d <= 7;
  }));
  const usablePantry = pantry.filter((p) => !expired.has(p));
  const hasSignals = taste.size > 0
    || usablePantry.some((p) => !STAPLES.has(p) || expiringSoon.has(p));
  const tasteEntries = [...taste.entries()];

  const ranked: RankedIdea[] = pool.map((idea) => {
    const text = ideaText(idea);
    const words = new Set(text.trim().split(" ").filter(Boolean));
    const tasteHits = tasteEntries
      .filter(([term]) => mentions(text, words, term))
      .sort((a, b) => b[1] - a[1]);
    const pantryHits = usablePantry.filter((p) =>
      (expiringSoon.has(p) || !STAPLES.has(p)) && mentions(text, words, norm(p)));
    const expiredPantryHits = pantry.filter((p) =>
      expired.has(p) && mentions(text, words, norm(p)));
    const expiringPantryHits = pantryHits.filter((p) => expiringSoon.has(p));
    const creatorW = creators.get(norm(idea.creator)) ?? 0;
    const score =
      tasteHits.slice(0, 4).reduce((s, [, w]) => s + w, 0) +
      pantryHits.reduce((s, p) => s + (expiringSoon.has(p) ? 5 : 2.5), 0) +
      Math.min(4, creatorW);
    const whyParts: string[] = [];
    if (pantryHits.length)
      whyParts.push(`Uses your ${pantryHits.slice(0, 2).join(" and ")}${expiringPantryHits.length ? " before it expires" : ""}`);
    if (tasteHits.length)
      whyParts.push(`Because you like ${tasteHits.slice(0, 2).map(([t]) => t).join(" and ")}`);
    if (!whyParts.length && expiredPantryHits.length)
      whyParts.push(`Uses your ${expiredPantryHits[0]}, past its listed date — check it first`);
    if (!whyParts.length && creatorW > 0) whyParts.push(`More from ${idea.creator}`);
    const dated = [...pantryHits, ...expiredPantryHits]
      .map((p) => daysLeft.get(p)).filter((d): d is number => d != null);
    return {
      idea, score, pantryHits, expiredPantryHits, expiringPantryHits,
      tasteHits: tasteHits.map(([t]) => t),
      why: whyParts.join(" · ") || null,
      freshness: {
        expiresInDays: dated.length ? Math.min(...dated) : null,
        expiringSoon: expiringPantryHits,
        expired: expiredPantryHits,
      },
      source: {
        url: idea.sourceUrl ?? idea.embedUrl ?? null,
        host: hostOf(idea.sourceUrl ?? idea.embedUrl),
        creator: idea.creator,
      },
    };
  }).sort((a, b) => b.score - a.score || a.idea.id - b.idea.id);

  if (!hasSignals) return themeSections(ranked);

  const used = new Set<number>();
  const take = (pred: (r: RankedIdea) => boolean, n: number) => {
    const out: RankedIdea[] = [];
    for (const r of ranked) {
      if (out.length >= n) break;
      if (!used.has(r.idea.id) && pred(r)) { out.push(r); used.add(r.idea.id); }
    }
    return out;
  };
  // Larger shelves when the pool allows (was 3/4/4): the feed is the
  // point of Fresh Ideas, and partitioning still prevents repeats.
  // Ideas using expired pantry are held out of the top shelves and
  // shown separately, however strong their taste score.
  const clean = (r: RankedIdea) => r.expiredPantryHits.length === 0;
  const sections: IdeaSection[] = [];
  const top = take((r) => clean(r) && r.score > 0, 6);
  if (top.length) sections.push({
    title: "Top picks for you",
    note: "Ranked from your favorites, bakes and pantry",
    items: top,
  });
  const pantryPicks = take((r) => clean(r) && r.pantryHits.length > 0, 8);
  if (pantryPicks.length) sections.push({
    title: "Uses what's in your pantry",
    note: "Ingredients you already have on hand",
    items: pantryPicks,
  });
  const likeYours = take((r) => clean(r) && r.tasteHits.length > 0, 8);
  if (likeYours.length) sections.push({
    title: "More like your favorites",
    note: "Flavors and bakes close to ones you loved",
    items: likeYours,
  });
  const expiredPicks = take((r) => r.expiredPantryHits.length > 0, 8);
  if (expiredPicks.length) sections.push({
    title: "Check dates first",
    note: "These use pantry items past their listed date — only bake if they're still good",
    items: expiredPicks,
  });
  // The rest is exploration: rotate daily so it feels fresh without
  // reshuffling on every load.
  const rest = ranked.filter((r) => !used.has(r.idea.id));
  if (rest.length) {
    const day = Math.floor(today.getTime() / 86400000);
    const off = rest.length > 1 ? day % rest.length : 0;
    sections.push({
      title: sections.length ? "Something different" : "Fresh ideas",
      note: "A change of pace from your usual bakes",
      items: [...rest.slice(off), ...rest.slice(0, off)],
    });
  }
  return sections;
}

/** Guest / no-signal shelves: group by what the bake is. */
function themeSections(ranked: RankedIdea[]): IdeaSection[] {
  const shelves: { title: string; note: string; match: RegExp }[] = [
    { title: "Cookies and bars", note: "Small bakes, big payoff", match: /cookie|blondie|brownie|bar\b/ },
    { title: "Tiramisu and no-bake", note: "Chill, slice, serve", match: /tiramisu|no bake|no-bake|krispie/ },
    { title: "Cakes and cheesecakes", note: "For a centerpiece moment", match: /cake|cheesecake|loaf/ },
  ];
  const used = new Set<number>();
  const out: IdeaSection[] = [];
  for (const s of shelves) {
    const items = ranked.filter((r) => !used.has(r.idea.id) &&
      s.match.test(norm(`${r.idea.title} ${r.idea.tags.join(" ")}`)));
    items.forEach((r) => used.add(r.idea.id));
    if (items.length) out.push({ title: s.title, note: s.note, items });
  }
  const rest = ranked.filter((r) => !used.has(r.idea.id));
  if (rest.length) out.push({ title: "More ideas", note: "Worth a look", items: rest });
  return out;
}
