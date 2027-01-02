/** Normalize extractor-queue recipes (Instagram reels, TikTok, blocked
 *  links) into the same component segmentation the link importer
 *  produces, so they render in the same ingredient/method boxes.
 *
 *  The queue processor writes result_recipe verbatim; caption-style
 *  extractions segment differently from web JSON-LD:
 *   - ingredient headings as their own line ("Frosting:", "✨ Dough ✨",
 *     "For the filling") instead of ingredientsDetail.component tags
 *   - method headings as standalone steps, bare prefixes
 *     ("Frosting: beat…"), or comma form ("For the frosting, whisk…")
 *     instead of the "For the frosting: …" first-step prefix the
 *     method boxes group by
 *  This rewrites those signals into the canonical form. It never
 *  invents a component: segmentation only appears when the source
 *  (or the processor) actually named one. */

import { decodeEntitiesDeep } from "./import-sections.ts";
import { parseComponentHeading } from "./component-heading.ts";

type Detail = { amount?: string | null; name?: string;
  component?: string | null; [k: string]: unknown };
type RecipeLike = { ingredients?: unknown; ingredientsDetail?: unknown;
  method?: unknown; [k: string]: unknown };

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const norm = (s: string) => s.toLowerCase()
  .replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
const singular = (s: string) => norm(s).replace(/\b(\w+?)s\b/g, "$1");

/** Strip caption decoration: emoji, bullets, dashes, trailing colon. */
function undecorate(line: string): string {
  return line
    .replace(/^[\s\-•*·—–_~✨⭐🌟💛🧁🍰🎂🥐🍪🍩🍮🍯🥛🧈🥚🍫🍓🍋🥥🍵☕️]+/u, "")
    .replace(/[\s\-•*·—–_~✨⭐🌟💛🧁🍰🎂🥐🍪🍩🍮🍯🥛🧈🥚🍫🍓🍋🥥🍵☕️:：]+$/u, "")
    .trim();
}

const AMOUNT_START = /^[\d½⅓⅔¼¾⅛⅜⅝⅞]|^(a|an|one|two|three|half|pinch|dash)\b/i;
const NOT_COMPONENT = /^(ingredients?|instructions?|method|directions?|steps?|notes?|tips?|equipment|tools?|yield|serves?|makes|prep|cook|bake|total|time|for serving|to serve)$/i;

/** A heading line naming a component, or null — the shared parser
 *  (audit item 25), caption style: bare "Cake" / "Frosting" count
 *  even without a colon, decorated title-case headings ("✨ Milk
 *  soak ✨") count, amounts/sentences/generic sections never do. */
export function componentHeading(raw: string): string | null {
  const t = undecorate(raw);
  if (NOT_COMPONENT.test(t)) return null;
  const heading = parseComponentHeading(raw, { allowDecoratedBare: true });
  return heading ? heading.component : null;
}

const parenComponent = (name: string): string | null => {
  const m = name.match(/\(for\s+(?:the\s+)?([^)]+)\)\s*$/i);
  if (!m) return null;
  const c = m[1].trim();
  if (!c || c.split(/\s+/).length > 5
      || /optional|room|temperature|prepared|divided|plus|more|taste/i.test(c))
    return null;
  return c;
};

/** Bare trailing parenthetical ("cream cheese (Basque cheesecake
 *  base)"). Only a component when the same one repeats across rows;
 *  singletons are prep notes ("(sifted)", "(see notes)"). */
const bareParen = (name: string): string | null => {
  const m = name.match(/\(([^)]+)\)\s*$/);
  if (!m || /^for\b/i.test(m[1])) return null;
  const c = m[1].trim();
  // Alt measures ("(1/3 cup)", "(13oz)") repeat across rows too, but
  // they are amounts, not components.
  if (!c || c.split(/\s+/).length > 5 || /[,;]/.test(c) || /\d/.test(c)
      || /optional|room|temperature|prepared|divided|plus|more|taste|notes|sifted|softened|beaten|such as|about|any\b/i.test(c))
    return null;
  return c;
};

/** Canonical box label for a component name. */
const boxLabel = (comp: string) =>
  /^(assembl|finish|decorat|serving)/i.test(comp)
    ? comp : `For the ${comp}`;

/** Segment a flat ingredient line list by heading lines; returns the
 *  lines with "(for the X)" qualifiers (the importer's convention)
 *  and heading lines removed. Unsegmented lists pass through. */
function segmentIngredientLines(lines: string[]): string[] {
  const out: string[] = [];
  let comp: string | null = null;
  let pendingRaw: string | null = null; // heading awaiting ingredients
  let segmented = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const head = componentHeading(line);
    if (head && !AMOUNT_START.test(line)) {
      // Previous heading had nothing under it: preserve it verbatim
      // instead of dropping the component (audit item 25).
      if (pendingRaw) out.push(pendingRaw);
      comp = head; pendingRaw = line; segmented = true; continue;
    }
    pendingRaw = null;
    out.push(comp && !parenComponent(line)
      ? `${line} (for the ${comp})` : line);
  }
  if (pendingRaw) out.push(pendingRaw); // trailing heading preserved
  return segmented && out.length ? out : lines;
}

function segmentDetail(detail: Detail[]): Detail[] {
  const bareCounts = new Map<string, number>();
  for (const row of detail) {
    const b = bareParen(clean(row?.name));
    if (b) bareCounts.set(norm(b), (bareCounts.get(norm(b)) ?? 0) + 1);
  }
  const out: Detail[] = [];
  let comp: string | null = null;
  let pendingRow: Detail | null = null;
  for (const row of detail) {
    const name = clean(row?.name);
    if (!name) continue;
    const head = !row.amount ? componentHeading(name) : null;
    if (head) {
      // Unmatched previous heading row is preserved, not dropped.
      if (pendingRow) out.push(pendingRow);
      comp = head; pendingRow = row; continue;
    }
    pendingRow = null;
    const bare = bareParen(name);
    const paren = parenComponent(name)
      ?? (bare && (bareCounts.get(norm(bare)) ?? 0) >= 2 ? bare : null);
    out.push({ ...row,
      name: paren ? name.replace(/\s*\([^)]+\)\s*$/, "").trim() : name,
      component: clean(row.component) || paren || comp || null });
  }
  if (pendingRow) out.push(pendingRow); // trailing heading preserved
  return out;
}

/** Rewrite method steps so component headings prefix their first
 *  step ("For the frosting: beat…"), which groupMethodSteps boxes.
 *  Handles standalone heading steps, bare known-component prefixes,
 *  "For the X, …" comma form, and "Make the X …" openings. */
function segmentMethod(steps: string[], known: string[]): string[] {
  const knownByNorm = new Map(known.map((c) => [singular(c), c]));
  const out: string[] = [];
  let pending: string | null = null;
  const push = (text: string) => {
    const t = clean(text);
    if (!t) return;
    out.push(pending
      ? `${boxLabel(pending)}: ${t.charAt(0).toLowerCase()}${t.slice(1)}`
      : t);
    pending = null;
  };
  const setPending = (comp: string) => {
    // A heading replaced before any step used it is preserved as a
    // standalone heading line, not dropped.
    if (pending) out.push(boxLabel(pending));
    pending = comp;
  };
  for (const raw of steps) {
    const step = clean(raw).replace(/^\d+[.)]\s*/, "");
    if (!step) continue;
    // Standalone heading step (bare "Cake" / "Frosting" included).
    const head = componentHeading(step);
    if (head && step.split(/\s+/).length <= 7
        && !/[.!?]\s+\S/.test(step)) { setPending(head); continue; }
    // "For the frosting, whisk…" / "For the frosting: whisk…"
    let m = step.match(/^for (?:the\s+)?([^,:]{2,48})[,:]\s+(.+)$/i);
    if (m && m[1].split(/\s+/).length <= 6) {
      setPending(knownByNorm.get(singular(m[1])) ?? m[1].trim());
      push(m[2]); continue;
    }
    // "Make the frosting: beat…" / "Make the frosting by beating…"
    m = step.match(/^(?:make|prepare) the ([^,:]{2,48}?)(?:[,:]\s+|\s+by\s+)(.+)$/i);
    if (m && m[1].split(/\s+/).length <= 6) {
      setPending(knownByNorm.get(singular(m[1])) ?? m[1].trim());
      push(m[2]); continue;
    }
    // "Make the brownie batter from the mix…" — heading only, the
    // step itself stays whole inside its box.
    m = step.match(/^(?:make|prepare) the ([^,:]{2,40}?) (?:from|with|using)\b/i);
    if (m && m[1].split(/\s+/).length <= 5) {
      setPending(knownByNorm.get(singular(m[1])) ?? m[1].trim());
      push(step); continue;
    }
    // "Assembling: stack…" / "To finish: dust…"
    m = step.match(/^((?:assembl\w*|finish\w*|decorat\w*)(?: the [^,:]{2,40})?)[,:]\s+(.+)$/i);
    if (m) { setPending(m[1].trim()); push(m[2]); continue; }
    // Bare known-component prefix: "Frosting: beat…" / "Dough — mix…"
    m = step.match(/^([^:—–-]{2,48})[:—–-]\s+(.+)$/);
    if (m) {
      const comp = knownByNorm.get(singular(undecorate(m[1])))
        ?? componentHeading(m[1]);
      if (comp) { setPending(comp); push(m[2]); continue; }
    }
    push(step);
  }
  if (pending) out.push(boxLabel(pending)); // trailing heading preserved
  return out;
}

/** Normalize one extractor result_recipe. Idempotent; non-objects and
 *  already-segmented recipes pass through unchanged in shape. */
export function normalizeExtractorRecipe<T extends RecipeLike>(recipe: T): T {
  if (!recipe || typeof recipe !== "object") return recipe;
  // Partner/caption text arrives with HTML entities ("It&#8217;s",
  // "spooned &amp; leveled"); decode every field before segmenting.
  // GET re-runs this, so already-stored recipes are reprocessed too.
  recipe = decodeEntitiesDeep(recipe);
  const ingredients = Array.isArray(recipe.ingredients)
    ? segmentIngredientLines(recipe.ingredients.map(clean).filter(Boolean))
    : recipe.ingredients;
  const detail = Array.isArray(recipe.ingredientsDetail)
    ? segmentDetail(recipe.ingredientsDetail as Detail[])
    : recipe.ingredientsDetail;
  const known: string[] = [];
  const knownKeys = new Set<string>();
  for (const c of [
    ...(Array.isArray(detail) ? detail.map((d) => clean(d.component)).filter(Boolean) : []),
    ...(Array.isArray(ingredients)
      ? ingredients.map((l) => parenComponent(l)).filter(Boolean) as string[] : []),
  ]) { const k = singular(c); if (!knownKeys.has(k)) { knownKeys.add(k); known.push(c); } }
  const method = Array.isArray(recipe.method)
    ? segmentMethod(recipe.method.map(clean).filter(Boolean), known)
    : recipe.method;
  return { ...recipe, ingredients, ingredientsDetail: detail, method };
}
