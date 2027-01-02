/** Pure helpers split out of app/page.tsx (audit: 6,913-line
 *  monolith). No JSX, no component state — guards, formatters,
 *  filters, and text shaping shared by the page's panels. Moved
 *  verbatim; behavior is unchanged. */
import type { Profile, ProfileDB, Recipe } from "@/lib/types";
import { cardTime } from "@/lib/recipe-time";
import { componentOfIngredientLine } from "@/lib/recipe-text";
import type { MissingField } from "@/lib/import-checks";
import { cleanIngredient, pantryHas } from "@/lib/ingredients";

/* ---- shared frontend guards (audit: https-only links/photos,
   plain API errors, truncation warnings) ---- */
/** Only https links are rendered as hrefs. Anything else (http,
 *  javascript:, data:, protocol-relative) becomes no link at all. */
export const safeHttps = (u: string | null | undefined): string | null => {
  if (!u) return null;
  try { const url = new URL(u); return url.protocol === "https:" ? url.toString() : null; }
  catch { return null; }
};
/** Known recipe-image CDNs (mirrors lib/validate IMAGE_UPGRADE_HOSTS
 *  and next.config IMAGE_HOSTS): http on one of these upgrades to
 *  https instead of dropping the photo; http anywhere else is out. */
export const IMAGE_UPGRADE_HOSTS = [
  "public.blob.vercel-storage.com", "instagram.com", "cdninstagram.com",
  "fbcdn.net", "themealdb.com", "spoonacular.com", "images.unsplash.com",
  "squarespace.com", "images.squarespace-cdn.com",
  "cdn.prod.website-files.com", "lh3.googleusercontent.com",
];
/** Photos: https, same-origin paths, blob previews, and the data-URL
 *  bake/profile photos this app itself stores. Nothing else renders. */
export const safePhoto = (u: string | null | undefined): string | null => {
  if (!u) return null;
  if (/^data:image\/(png|jpe?g|webp|gif);/i.test(u)) return u;
  if (u.startsWith("blob:")) return u;
  if (u.startsWith("/") && !u.startsWith("//")) return u;
  const https = safeHttps(u);
  if (https) return https;
  try {
    const url = new URL(u);
    if (url.protocol === "http:" && IMAGE_UPGRADE_HOSTS.some(
        (h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) {
      url.protocol = "https:";
      return url.toString();
    }
  } catch { /* not a URL */ }
  return null;
};

export const apiMsg = (status: number, d: any, fallback: string): string =>
  status === 401 ? "Log in to do that — your draft and recipes stay as they are."
  : status === 409 ? "That changed somewhere else first. Refresh, check it, then try again."
  : status === 429 ? "Too many tries just now — wait a minute, then try again."
  : (typeof d?.error === "string" && d.error.trim() ? d.error : fallback);
/** Warnings the extractor/import APIs may attach (truncation, unread
 *  bits). Shown plainly; never silently dropped. */
export const warningsOf = (d: any): string[] => {
  const raw = [...(Array.isArray(d?.warnings) ? d.warnings : []),
    ...(Array.isArray(d?.recipe?.warnings) ? d.recipe.warnings : [])];
  const out = raw.filter((w: unknown) => typeof w === "string" && w.trim())
    .map((w: string) => w.trim());
  if (d?.truncated || d?.recipe?.truncated)
    out.unshift("Part of the source was cut off before it could be read — check the end of the ingredients and method against the original.");
  return [...new Set(out)];
};
export const queueAge = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return "queued just now";
  if (mins < 60) return `queued ${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `queued ${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  return `queued ${days} day${days === 1 ? "" : "s"} ago`;
};

export const missingClass = (missing: MissingField[], field: MissingField["field"]) =>
  missing.some((m) => m.field === field) ? "field-missing" : undefined;

/** Ingredient lines -> detail, preserving the component named by a
 *  "(for the frosting)" qualifier so grouping and step matching can
 *  tell cake sugar from frosting sugar. */
export function detailFromLines(ings: string[]) {
  return ings.map((line) => {
    const component = componentOfIngredientLine(line);
    const clean = component
      ? line.replace(/\s*\((?:for\s+)?(?:the\s+)?[^)]+\)\s*$/i, "").trim() : line;
    const m = clean.match(/^([\d½⅓⅔¼¾⅛][\d\s/½⅓⅔¼¾⅛.]*\s*(?:cups?|tbsp|tsp|tablespoons?|teaspoons?|g|kg|ml|oz|lb|pinch|cloves?|cans?|sticks?)?)\s+(.+)$/i);
    return m ? { amount: m[1].trim(), name: m[2].trim(), component }
      : { amount: null, name: clean, component };
  });
}
/** Component of a detail row: explicit field, else its parenthetical. */
export const detailComponent = (d: { name: string; component?: string | null }) =>
  d.component ?? componentOfIngredientLine(d.name);

/** Rating/reviewing a recipe means you made it (Sabrina, Dec 30):
 *  made = checked off OR rated/reviewed, everywhere — filter,
 *  counts, badges, profile Bakes. Older ratings saved before
 *  saveReview also wrote a done date count too. */
export const isMade = (p: Profile, id: number) => Boolean(p.done[id]
  || (p.ratings[id]?.stars ?? 0) > 0
  || p.ratings[id]?.review?.trim() || p.ratings[id]?.photo);
export const madeIds = (p: Profile) => [...new Set([
  ...Object.keys(p.done).map(Number),
  ...Object.keys(p.ratings).map(Number).filter((id) => isMade(p, id))])];

/** Technique entries (browned butter method, piping, icing...) live in
 *  their own tab: excluded from Bake Today, recipe counts and the main
 *  grid, but still searchable and openable with step highlight. */
export const isTechnique = (r: Recipe) =>
  r.category === "techniques" || r.tags.some((t) => t.toLowerCase() === "technique"); // same key as vanilla site: existing local profiles carry over

/** Flavor filter options. Matched against title, tags, summary and
 *  ingredients, so a flavor counts even when it is not a tag. Only
 *  flavors present in the book are offered. */
export const FLAVORS = [
  "matcha", "chocolate", "brown butter", "strawberry", "coffee", "espresso",
  "pumpkin", "earl grey", "coconut", "banana", "cinnamon",
  "miso", "mango", "pandan", "ube", "black sesame", "lemon", "caramel",
  "peanut butter", "raspberry", "honey", "ginger", "hojicha", "taro",
  "sweet potato", "apple", "orange",
];
export function hasFlavor(r: Recipe, flavor: string): boolean {
  const hay = `${r.title} ${r.tags.join(" ")} ${r.summary} ${r.ingredients.join(" ")}`
    .toLowerCase().replace(/[-_]/g, " ").replace(/browned/g, "brown");
  return hay.includes(flavor);
}
export const TIME_FILTERS: { value: string; label: string; max?: number }[] = [
  { value: "30", label: "30 min or less total", max: 30 },
  { value: "60", label: "1 hr or less total", max: 60 },
  { value: "120", label: "2 hr or less total", max: 120 },
  { value: "missing", label: "Total not listed" },
];
export function matchesTime(r: Recipe, value: string): boolean {
  if (!value) return true;
  const t = cardTime(r.timeText);
  if (value === "missing") return t.missingTotal;
  const max = TIME_FILTERS.find((f) => f.value === value)?.max;
  return max !== undefined && t.totalMinutes !== null && t.totalMinutes <= max;
}

/** Plain one-sentence description for cards: first sentence only,
 *  filler adjectives stripped. Seed summaries are already written this
 *  way; this keeps imported/web/extractor summaries plain too. */
export function plainSummary(raw: string | null | undefined): string {
  let t = String(raw ?? "").replace(/\s+/g, " ").trim();
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  if (m && m[0].length >= 20) t = m[0];
  t = t.replace(/\b(pillowy|fragrant|silky|decadent|luscious|heavenly|dreamy|irresistible|melt-in-your-mouth|delicious|amazing|ultimate|perfect)\s+/gi, "")
    .replace(/\s+([,.])/g, "$1").replace(/,\s*,/g, ",").replace(/\s{2,}/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

export const labelWords = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean));
/** Summary that only repeats the title adds nothing on a card. */
export function cardSummary(title: string, raw: string | null | undefined): string {
  const summary = plainSummary(raw);
  const a = [...labelWords(title)].join(" ");
  const b = [...labelWords(summary)].join(" ");
  return !b || a === b || b === `${a} recipe` ? "" : summary;
}
/** Drop tag chips whose words are all already in the title. */
export function cardTags(title: string, tags: string[]): string[] {
  const titleWords = labelWords(title);
  const seen = new Set<string>();
  return tags.filter((t) => {
    if (t.toLowerCase() === "imported") return false; // badge already says it
    const words = [...labelWords(t)].filter((w) => w !== "recipe");
    const key = words.join(" ");
    if (!words.length || seen.has(key) || words.every((w) => titleWords.has(w))) return false;
    seen.add(key);
    return true;
  });
}

/** Inspiration-only: most ingredients have no quantities, so scaling and
 *  unit conversion would be pretending. Label it and hide those tools. */
export const isInspiration = (r: Recipe) => {
  const d = r.ingredientsDetail ?? [];
  if (isTechnique(r)) return false;
  if (!d.length) return r.ingredients.length > 0;
  return d.filter((x) => x.amount).length / d.length < 0.5;
};

/** Watch caption: one plain line about the bake. Raw AI captions that
 *  describe the creator, stop mid-sentence, or run long are replaced
 *  with a line built from the title. */
export function cleanCaption(title: string, caption: string | null | undefined): string {
  const c = String(caption ?? "").replace(/\s+/g, " ").trim();
  const bad = !c || c.length > 110
    || /\b(hair|wearing|outfit|dress|shirt|smiling|woman|man|girl|guy|creator|demonstrat\w*|tutorial|step-by-step|short-form|video|hands|kitchen|close-up|on-screen)\b/i.test(c)
    || !/[.!?]$/.test(c);
  if (!bad) return plainSummary(c);
  const t = title.replace(/\s+/g, " ").trim();
  return t ? `${t.charAt(0).toUpperCase() + t.slice(1)}.` : "";
}

/* ---------- helpers: difficulty, source, step timers ---------- */
export function difficultyOf(r: Recipe): string {
  const score = r.method.length + Math.ceil(r.ingredients.length / 3);
  return score <= 9 ? "Easy" : score <= 16 ? "Moderate" : "A project";
}
/** Durations written in a step: "25 minutes", "25-30 minutes", "1 hour",
 *  "30 seconds", "1 hour 15 minutes" (one compound duration). */
export const DURATION_RE = /(?:(?<ch>\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\s*(?:and\s*)?(?<cm>\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b)|(?:(?<rl>\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(?<rh>\d+(?:\.\d+)?)\s*(?<ru>hours?|hrs?|minutes?|mins?|seconds?|secs?)\b)|(?:(?<n>\d+(?:\.\d+)?)\s*(?<u>hours?|hrs?|minutes?|mins?|seconds?|secs?)\b)/gi;
export function durationSeconds(m: RegExpMatchArray): number {
  return durationRange(m).high;
}
/** Low/high seconds for a match; ranges keep both ends so the timer
 *  modal can default to the midpoint and offer either end. */
export function durationRange(m: RegExpMatchArray): { low: number; high: number } {
  const g = m.groups ?? {};
  const cap = (n: number) => Math.min(48 * 3600, Math.round(n)); // over 6 hr is allowed; the timer panel warns first
  if (g.ch) { const s = cap(parseFloat(g.ch) * 3600 + parseFloat(g.cm) * 60);
    return { low: s, high: s }; }
  const unit = (g.ru ?? g.u ?? "").toLowerCase();
  const mult = unit.startsWith("h") ? 3600 : unit.startsWith("s") ? 1 : 60;
  return g.rh
    ? { low: cap(parseFloat(g.rl) * mult), high: cap(parseFloat(g.rh) * mult) }
    : { low: cap(parseFloat(g.n) * mult), high: cap(parseFloat(g.n) * mult) };
}
/** "Bake — step 6" style label from the step's own verb. */
export function timerLabelForStep(text: string, i: number): string {
  const verb = text.match(/\b(bake|chill|rest|proof|rise|cool|freeze|marinate|boil|simmer|whisk|beat|knead|soak|steep|refrigerate|set|stand)\b/i)?.[1];
  const name = verb ? verb[0].toUpperCase() + verb.slice(1).toLowerCase() : "Timer";
  return `${name} — step ${i + 1}`;
}
export function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec} sec`;
  if (sec % 3600 === 0) return `${sec / 3600} hr`;
  if (sec > 3600) return `${Math.floor(sec / 3600)} hr ${Math.round((sec % 3600) / 60)} min`;
  return `${Math.round(sec / 60)} min`;
}

export const matchesText = (q: string, ...parts: (string | null | undefined)[]) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = parts.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
};

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? String(iso)
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
export function avgRating(db: ProfileDB, id: number) {
  const rs = db.profiles.map((p) => p.ratings[id]?.stars).filter(Boolean) as number[];
  return rs.length ? { avg: rs.reduce((a, b) => a + b, 0) / rs.length, n: rs.length } : null;
}

export function useItUp(recipes: Recipe[], me: Profile, limit = 6) {
  const pantryClean = me.pantry.map(cleanIngredient);
  const daysLeft = (ing: string) => {
    const exp = me.pantryMeta?.[ing]?.expires;
    if (!exp) return null;
    return Math.ceil((new Date(exp + "T12:00:00").getTime() - Date.now()) / 86400000);
  };
  const has = (clean: string) => pantryHas(clean, pantryClean);
  return recipes.filter((r) => !isTechnique(r)).map((r) => {
    const ings = [...new Set(r.ingredients.map(cleanIngredient).filter(Boolean))];
    const matched = ings.filter(has);
    const missing = ings.filter((i) => !has(i));
    const expiring = matched.filter((i) => { const d = daysLeft(i); return d !== null && d <= 7; });
    const coverage = ings.length ? matched.length / ings.length : 0;
    const score = expiring.length * 4 + matched.length * 1.5 + coverage * 6 - missing.length * 0.4
      + (me.favs.includes(r.id) ? 1 : 0);
    return { recipe: r, matched, missing, expiring, coverage, score, daysLeft };
  }).filter((x) => x.matched.length >= 2 || x.expiring.length >= 1)
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

export type DiscoverReel = {
  shortcode: string; url: string; embedUrl: string; title: string;
  creator: string; caption: string; thumbnailUrl: string | null; searchQuery: string;
  videoUrl?: string | null;
};
