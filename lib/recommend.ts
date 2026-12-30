import type { Idea, Profile, Recipe } from "./types.ts";
import { cleanIngredient } from "./ingredients.ts";

/** Personalized Fresh-ideas ranking.
 *
 * Taste signals come from the baker's own book: favorites weigh most,
 * then bakes they made and rated 4-5 stars, then their uploads. Terms
 * are tags, category, creator and distinctive ingredients of those
 * recipes. Pantry items named by an idea boost it (expiring ones most),
 * everyday staples do not. Ideas already in the book are dropped.
 * Sections partition the list — no idea appears twice — so the feed
 * reads as clear shelves instead of one scrambled grid. Guests (or a
 * baker with no signals yet) get the same ideas grouped by theme.
 */

export interface RankedIdea {
  idea: Idea;
  score: number;
  /** Plain-language reason, e.g. "Because you like matcha". */
  why: string | null;
  pantryHits: string[];
  tasteHits: string[];
}
export interface IdeaSection { title: string; note: string; items: RankedIdea[] }

const STAPLES = new Set([
  "flour", "all-purpose flour", "sugar", "granulated sugar", "brown sugar",
  "butter", "unsalted butter", "egg", "eggs", "milk", "salt", "vanilla",
  "vanilla extract", "baking powder", "baking soda", "water", "oil",
  "vegetable oil", "powdered sugar", "cornstarch", "heavy cream", "cream",
]);
const STOP = new Set(["the", "and", "with", "cake", "cookies", "cookie", "bread", "easy", "best", "recipe"]);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const normUrl = (u: string | null | undefined) =>
  (u ?? "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

function ideaText(i: Idea) {
  return ` ${norm(`${i.title} ${i.summary} ${i.tags.join(" ")} ${i.creator}`)} `;
}
const mentions = (text: string, term: string) =>
  term.length >= 3 && text.includes(` ${term} `) || text.includes(` ${term}s `);

export function rankIdeas(
  ideas: Idea[], recipes: Recipe[], me: Profile | null, today = new Date(),
): IdeaSection[] {
  const savedUrls = new Set(recipes.map((r) => normUrl(r.sourceUrl)).filter(Boolean));
  const pool = ideas.filter((i) => !savedUrls.has(normUrl(i.sourceUrl)));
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
    for (const r of recipes) {
      let w = 0;
      if (me.favs.includes(r.id)) w += 3;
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
  const pantry = (me?.pantry ?? []).map(cleanIngredient).filter(Boolean);
  const expiringSoon = new Set(pantry.filter((ing) => {
    const exp = me?.pantryMeta?.[ing]?.expires;
    return exp && (new Date(exp + "T12:00:00").getTime() - today.getTime()) / 86400000 <= 7;
  }));
  const hasSignals = taste.size > 0 || pantry.some((p) => !STAPLES.has(p));

  const ranked: RankedIdea[] = pool.map((idea) => {
    const text = ideaText(idea);
    const tasteHits = [...taste.entries()]
      .filter(([term]) => mentions(text, term))
      .sort((a, b) => b[1] - a[1]);
    const pantryHits = pantry.filter((p) =>
      (expiringSoon.has(p) || !STAPLES.has(p)) && mentions(text, norm(p)));
    const creatorW = creators.get(norm(idea.creator)) ?? 0;
    const score =
      tasteHits.slice(0, 4).reduce((s, [, w]) => s + w, 0) +
      pantryHits.reduce((s, p) => s + (expiringSoon.has(p) ? 5 : 2.5), 0) +
      Math.min(4, creatorW);
    const whyParts: string[] = [];
    if (pantryHits.length)
      whyParts.push(`Uses your ${pantryHits.slice(0, 2).join(" and ")}${expiringSoon.has(pantryHits[0]) ? " before it expires" : ""}`);
    if (tasteHits.length)
      whyParts.push(`Because you like ${tasteHits.slice(0, 2).map(([t]) => t).join(" and ")}`);
    if (!whyParts.length && creatorW > 0) whyParts.push(`More from ${idea.creator}`);
    return {
      idea, score, pantryHits,
      tasteHits: tasteHits.map(([t]) => t),
      why: whyParts.join(" · ") || null,
    };
  }).sort((a, b) => b.score - a.score || a.idea.id - b.idea.id);

  if (!hasSignals) return themeSections(ranked);

  const used = new Set<number>();
  const take = (pred: (r: RankedIdea) => boolean, n: number) => {
    const out = ranked.filter((r) => !used.has(r.idea.id) && pred(r)).slice(0, n);
    out.forEach((r) => used.add(r.idea.id));
    return out;
  };
  const sections: IdeaSection[] = [];
  const top = take((r) => r.score > 0, 3);
  if (top.length) sections.push({
    title: "Top picks for you",
    note: "Ranked from your favorites, bakes and pantry",
    items: top,
  });
  const pantryPicks = take((r) => r.pantryHits.length > 0, 4);
  if (pantryPicks.length) sections.push({
    title: "Uses what's in your pantry",
    note: "Ingredients you already have on hand",
    items: pantryPicks,
  });
  const likeYours = take((r) => r.tasteHits.length > 0, 4);
  if (likeYours.length) sections.push({
    title: "More like your favorites",
    note: "Flavors and bakes close to ones you loved",
    items: likeYours,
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
