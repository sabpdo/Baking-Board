/** Strip prep notes so "mascarpone cheese, room temperature" -> "mascarpone cheese",
 *  "cocoa powder, for dusting" -> "cocoa powder", "cold espresso, prepared" -> "espresso". */
const PREP = /^(room temperature|prepared|optional|for dusting|for serving|for garnish|chilled.*|softened|melted|divided|plus more.*|to taste|finely .*|roughly .*|thinly .*|at room temp.*)$/i;
/** Editorial asides importers copy from captions, e.g.
 *  "baking soda (basically a very tiny pinch)" -> "baking soda". */
const EDITORIAL = /\b(basically|very tiny|tiny pinch|small pinch|just a pinch|a pinch|pinch of|trust me|optional but|if you can|if possible)\b/i;

function stripEditorial(raw: string): string {
  return raw
    .replace(/\s*\(([^)]*)\)\s*/g, (whole, inside: string) =>
      EDITORIAL.test(inside) ? " " : whole)
    .replace(/,\s*(basically|just|really)\b[^,]*$/i, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.])/g, "$1")
    .trim();
}

export function cleanIngredient(raw: string): string {
  let s = stripEditorial(raw.trim());
  // drop trailing comma clauses that are prep notes
  const parts = s.split(/,\s*/);
  if (parts.length > 1 && parts.slice(1).every((p) => PREP.test(p.trim()))) s = parts[0];
  s = s.replace(/^(cold|warm|hot|freshly|finely|roughly)\s+/i, (m) =>
    /espresso|coffee|water|milk|cream/i.test(s) ? "" : m);
  s = s.replace(/\s*\((optional|room temperature|prepared)\)\s*/gi, "");
  return s.trim().toLowerCase();
}
export function displayIngredient(raw: string): { name: string; note: string | null } {
  const cleaned = stripEditorial(raw);
  const parts = cleaned.split(/,\s*/);
  if (parts.length > 1 && parts.slice(1).every((p) => PREP.test(p.trim())))
    return { name: parts[0], note: parts.slice(1).join(", ") };
  return { name: cleaned, note: null };
}
/** Pantry identity (audit item 26): an ingredient is "had" only when
 *  the pantry holds that exact ingredient, a true synonym, or an
 *  explicitly listed substitution. Substring matching used to say
 *  pantry "sugar" covers "brown sugar", "cream" covers "cream
 *  cheese", and "flour" covers "almond flour" — all false. Generic
 *  names cover only their plain form ("flour" = all-purpose flour,
 *  "sugar" = granulated sugar), never a qualified variant. */
const SYNONYMS: Record<string, string> = {
  "granulated sugar": "sugar", "white sugar": "sugar",
  "white granulated sugar": "sugar",
  "confectioners sugar": "powdered sugar",
  "confectioner sugar": "powdered sugar", "icing sugar": "powdered sugar",
  "all purpose flour": "flour", "plain flour": "flour",
  "ap flour": "flour",
  "heavy whipping cream": "heavy cream",
  "bicarbonate of soda": "baking soda", "bicarb soda": "baking soda",
  "cornflour": "cornstarch", "corn starch": "cornstarch",
  "cocoa": "cocoa powder",
  "caster sugar": "caster sugar", // distinct from granulated; see subs
  "superfine sugar": "caster sugar",
  "kosher salt": "salt", "sea salt": "salt", "table salt": "salt",
  "fine salt": "salt",
  "whole milk": "milk",
  "large egg": "egg", "egg": "egg",
  "vanilla essence": "vanilla extract",
  "double cream": "double cream", // richer than heavy; not a synonym
};
/** Explicit substitutions: needed -> pantry items that may stand in.
 *  Deliberately short and one-directional; anything not listed here
 *  (brown sugar for sugar, cream cheese for cream, almond flour for
 *  flour) is missing, not assumed. */
export const PANTRY_SUBSTITUTIONS: Record<string, string[]> = {
  "sugar": ["caster sugar"],
  "caster sugar": ["sugar"],
  "butter": ["unsalted butter", "salted butter"],
  "unsalted butter": ["butter"],
  "salted butter": ["butter"],
  "milk": ["whole milk", "2% milk", "skim milk", "low fat milk"],
  "egg": ["large egg"],
  "egg yolk": ["egg"],
  "egg white": ["egg"],
  "lemon juice": ["lemon"],
  "lime juice": ["lime"],
  "orange juice": ["orange"],
  "lemon zest": ["lemon"],
  "lime zest": ["lime"],
  "orange zest": ["orange"],
};
const SIZE_WORDS = /^(large|medium|small|extra large|jumbo)\s+/;
const AMOUNT_PREFIX = /^[\d½⅓⅔¼¾⅛⅜⅝⅞][\d\s/.,½⅓⅔¼¾⅛⅜⅝⅞-]*\s*(cups?|tbsp|tablespoons?|tsp|teaspoons?|g|grams?|kg|ml|l|liters?|litres?|oz|ounces?|lbs?|pounds?|cloves?|cans?|sticks?|pinch(?:es)?)?\s+/i;

/** Canonical identity of an ingredient name for pantry matching:
 *  amounts, component/prep parentheticals and size words stripped,
 *  accents folded, conservative singular, synonyms folded. */
export function ingredientIdentity(raw: string): string {
  let s = cleanIngredient(raw)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9%]+/g, " ")
    .replace(/\s+/g, " ").trim();
  s = s.replace(AMOUNT_PREFIX, "").replace(SIZE_WORDS, "").trim();
  // "2 eggs" / amountless "eggs": identity is the singular item.
  s = s.split(" ").map((w) =>
    w.length > 3 && w.endsWith("ies") ? w.slice(0, -3) + "y"
    : w.length > 3 && /(ches|shes|sses|xes|zes|oes)$/.test(w) ? w.slice(0, -2)
    : w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)
      && w !== "hummus" && w !== "couscous" && w !== "molasses"
      ? w.slice(0, -1) : w).join(" ");
  return SYNONYMS[s] ?? s;
}

export interface PantryMatch {
  status: "have" | "substitute" | "missing";
  /** Pantry entry that matched, as written; null when missing. */
  matched: string | null;
  /** Presence says nothing about amount: true whenever matched
   *  (the pantry stores names, not verified quantities), so UIs
   *  must not claim "enough" — only "in your pantry". */
  quantityUnknown: boolean;
  note: string | null;
}

/** How one needed ingredient stands against the pantry list. */
export function pantryMatch(clean: string, pantryClean: string[]): PantryMatch {
  const need = ingredientIdentity(clean);
  if (!need) return { status: "missing", matched: null, quantityUnknown: true, note: null };
  const subs = new Set(PANTRY_SUBSTITUTIONS[need] ?? []);
  let substitute: string | null = null;
  for (const pc of pantryClean) {
    if (!pc) continue;
    const have = ingredientIdentity(pc);
    if (have === need)
      return { status: "have", matched: pc, quantityUnknown: true, note: null };
    if (subs.has(have) && !substitute) substitute = pc;
  }
  if (substitute)
    return { status: "substitute", matched: substitute, quantityUnknown: true,
      note: `Your ${substitute} can stand in for ${need}` };
  return { status: "missing", matched: null, quantityUnknown: true, note: null };
}

export function pantryHas(clean: string, pantryClean: string[]): boolean {
  return pantryMatch(clean, pantryClean).status !== "missing";
}
export function missingIngredients(ingredients: string[], pantry: Set<string>): string[] {
  const pantryClean = [...pantry].map(cleanIngredient);
  const seen = new Set<string>(); const out: string[] = [];
  for (const raw of ingredients) {
    const clean = cleanIngredient(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    // Identity match only: pantry "egg" must not cover "eggplant",
    // "milk" must not cover "buttermilk", "sugar" not "brown sugar".
    if (!pantryHas(clean, pantryClean)) out.push(clean);
  }
  return out;
}

const FRACTIONS: [number, string][] = [
  [1 / 16, "1/16"], [1 / 8, "⅛"], [3 / 16, "3/16"], [1 / 4, "¼"], [1 / 3, "⅓"],
  [3 / 8, "⅜"], [1 / 2, "½"], [5 / 8, "⅝"], [2 / 3, "⅔"],
  [3 / 4, "¾"], [7 / 8, "⅞"],
];
const UNICODE_FRAC: Record<string, number> = {
  "½": 1 / 2, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 1 / 4, "¾": 3 / 4,
  "⅛": 1 / 8, "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8,
};
const FRAC_CHARS = Object.keys(UNICODE_FRAC).join("");
/** One number token: mixed unicode (1½), mixed ascii (1 1/2), ascii
 *  fraction (1/2), lone unicode fraction (½), or decimal. Mixed forms
 *  must come first so 1½ is scaled once as 1.5, not as 1 and ½. */
const NUMBER_RE = new RegExp(
  `(\\d+)\\s*([${FRAC_CHARS}])|(\\d+)\\s+(\\d+)\\/(\\d+)|(\\d+)\\/(\\d+)|([${FRAC_CHARS}])|\\d+(?:\\.\\d+)?`, "g");
function numberValue(m: string, g: (string | undefined)[]): number {
  if (g[0] !== undefined) return +g[0] + UNICODE_FRAC[g[1]!];
  if (g[2] !== undefined) return +g[2] + +g[3]! / +g[4]!;
  if (g[5] !== undefined) return +g[5] / +g[6]!;
  if (g[7] !== undefined) return UNICODE_FRAC[g[7]];
  return parseFloat(m);
}
function formatNumber(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const rest = n - whole;
  if (rest < 0.01) return String(whole);
  if (rest > 0.99) return String(whole + 1);
  const frac = FRACTIONS.find(([value]) => Math.abs(rest - value) < 0.01);
  if (frac) return whole ? `${whole}${frac[1]}` : frac[1];
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/0$/, "");
}

/** Plain amount for display: editorial asides removed, and a 1/16 tsp
 *  (or less) reads as "a pinch" instead of a fussy fraction. */
export function cleanAmount(amount: string | null): string {
  if (!amount) return "";
  const s = stripEditorial(amount);
  const tiny = s.match(/^(\d+)\s*\/\s*(\d+)\s*(tsp|teaspoons?)\b\.?$/i);
  if (tiny && Number(tiny[1]) / Number(tiny[2]) <= 1 / 16) return "a pinch";
  const spaced = s
    .replace(/(\d)([a-zA-Z])/g, "$1 $2")
    .replace(/([½⅓⅔¼¾⅛⅜⅝⅞])([a-zA-Z])/g, "$1 $2")
    .replace(/\s{2,}/g, " ");
  return spaced.replace(/\d+\.\d+/g, (m) => {
    const n = parseFloat(m);
    const rest = n - Math.floor(n);
    return FRACTIONS.some(([v]) => Math.abs(rest - v) < 0.01)
      ? formatNumber(n) : m;
  });
}

/** Singular/plural pairs for units and yield nouns. */
const PLURALS: Record<string, string> = {
  cup: "cups", tablespoon: "tablespoons", teaspoon: "teaspoons",
  ounce: "ounces", pound: "pounds", gram: "grams",
  kilogram: "kilograms", liter: "liters", litre: "litres",
  pinch: "pinches", clove: "cloves", can: "cans", stick: "sticks",
  package: "packages", packet: "packets", box: "boxes", jar: "jars",
  bottle: "bottles", carton: "cartons", tub: "tubs", bag: "bags",
  container: "containers", loaf: "loaves",
  egg: "eggs", cookie: "cookies", brownie: "brownies", muffin: "muffins",
  cupcake: "cupcakes", slice: "slices", serving: "servings",
  bun: "buns", roll: "rolls", tart: "tarts", cake: "cakes", pie: "pies",
  bar: "bars", ball: "balls", piece: "pieces", person: "people",
  square: "squares", portion: "portions", round: "rounds",
  disk: "disks", disc: "discs", log: "logs", mound: "mounds",
  scoop: "scoops", dollop: "dollops", patty: "patties",
};
const SINGULARS: Record<string, string> = Object.fromEntries(
  Object.entries(PLURALS).map(([one, many]) => [many, one]));
function agree(word: string, value: number): string {
  const lower = word.toLowerCase();
  const fixed = value <= 1 + 1e-9
    ? (SINGULARS[lower] ?? lower)
    : (PLURALS[lower] ?? lower);
  return word[0] === word[0]?.toUpperCase()
    ? fixed[0].toUpperCase() + fixed.slice(1) : fixed;
}
const UNIT_WORDS = Object.keys(PLURALS).concat(Object.values(PLURALS))
  .sort((a, b) => b.length - a.length).join("|");

export interface ScaledAmount {
  text: string;
  /** False when the amount was deliberately left as written. */
  scaled: boolean;
  /** Plain reason it was left alone, for the recipe warning note. */
  warning: string | null;
}

const CONTAINER = "(?:cans?|packages?|packets?|box(?:es)?|jars?|bottles?|cartons?|tubs?|bags?|containers?)";
const SIZE_UNIT = "(?:oz|ounces?|g|grams?|kg|ml|l|liters?|litres?|lbs?|pounds?|fl\\.?\\s*oz)";
/** NUMBER_RE with non-capturing groups, for embedding in larger
 *  patterns whose own group indices must stay predictable. */
const NUM_SRC = NUMBER_RE.source.replace(/\((?!\?)/g, "(?:");
/** Capture groups of a lone number token, for numberValue. */
function tokenGroups(token: string): (string | undefined)[] {
  const m = token.trim().match(new RegExp(`^(?:${NUMBER_RE.source})$`));
  return m ? m.slice(1, 9) : [];
}

/** Scale an amount without inventing one.
 *
 * Package sizes are per package, never totals: "1 (14 oz) can" at 2x
 * is "2 (14 oz) cans", not "2 (28 oz) cans". Per-piece amounts
 * ("1 tsp per cookie", "1 tsp each") stay put. Ranges scale at both
 * ends. Anything with no scalable number ("to taste", "a pinch") or
 * a bare package size with no count ("8 oz package" — 2x could mean
 * two packages or one double-size package, and the source does not
 * say) is left exactly as written and reported via `warning` so the
 * UI can say plainly that it was not scaled. */
export function scaleAmountInfo(
    amount: string | null, factor: number): ScaledAmount {
  if (!amount) return { text: "", scaled: true, warning: null };
  const cleaned = cleanAmount(amount);
  if (factor === 1) return { text: cleaned, scaled: true, warning: null };
  if (/\b(?:per|for each|on each|in each|into each|each|apiece)\b/i.test(cleaned)
      && !new RegExp(`^\\s*(?:${NUM_SRC})\\s+each\\b`, "i").test(cleaned))
    return { text: cleaned, scaled: false,
      warning: "per-piece amount, left as written" };
  if (/^(?:a\s+)?pinch\b/i.test(cleaned) || !new RegExp(NUM_SRC).test(cleaned))
    return { text: cleaned, scaled: false,
      warning: "no exact amount to scale, left as written" };

  // "2 x 400 g cans": count scales, package size does not.
  let m = cleaned.match(new RegExp(
    `^(\\s*(?:about\\s+)?)(${NUM_SRC})\\s*[x×]\\s*(${NUM_SRC}\\s*${SIZE_UNIT}\\s+${CONTAINER}\\b.*)$`, "i"));
  if (m) {
    const value = numberValue(m[2], tokenGroups(m[2])) * factor;
    return { text: `${m[1]}${formatNumber(value)} x ${m[3]}`,
      scaled: true, warning: null };
  }
  // "1 (14 oz) can" / "1 can (14 oz)" / "2 packages (8 oz each)":
  // only the leading count scales; the parenthetical size is the
  // size of one package. A parenthetical conversion with no
  // container ("1 cup (240 ml)") is a total and scales below.
  m = cleaned.match(new RegExp(
    `^(\\s*(?:about\\s+)?)(${NUM_SRC})(\\s*(?:\\([^)]*\\)\\s*)?${CONTAINER}\\b.*)$`, "i"));
  if (m && /\(/.test(m[3])) {
    const value = numberValue(m[2], tokenGroups(m[2])) * factor;
    const rest = m[3].replace(new RegExp(`\\b(${CONTAINER})\\b`, "i"),
      (w) => agree(w, value));
    return { text: `${m[1]}${formatNumber(value)}${rest}`,
      scaled: true, warning: null };
  }
  // Bare package size, no count: do not guess a count or a new size.
  if (new RegExp(`^\\s*(?:${NUM_SRC})\\s*${SIZE_UNIT}\\s+${CONTAINER}\\b`, "i")
        .test(cleaned))
    return { text: cleaned, scaled: false,
      warning: "package size with no count, left as written" };

  // General case: scale each number once, except dimensions,
  // percentages, temperatures and times, which are not amounts.
  const re = new RegExp(
    `(?:${NUM_SRC})(\\s+(?:${UNIT_WORDS})\\b)?`, "gi");
  const scaled = cleaned.replace(re, (match, ...args) => {
    const unit = args[0] as string | undefined;
    const offset = args[1] as number;
    const token = unit ? match.slice(0, match.length - unit.length) : match;
    const after = cleaned.slice(offset + match.length);
    if (/^\s*(?:[-–]\s*)?(?:inch(?:es)?|in\.|cm|mm|°|%|degrees?|minutes?|mins?|hours?|hrs?|seconds?|secs?)\b/i
        .test(after) || /^\s*[-–x×]\s*\d+\s*[-–]?\s*(?:inch|in\.|cm)\b/i.test(after))
      return match;
    const value = numberValue(token, tokenGroups(token)) * factor;
    if (!unit) return formatNumber(value);
    return `${formatNumber(value)} ${agree(unit.trim(), value)}`;
  });
  return { text: cleanAmount(scaled), scaled: true, warning: null };
}

/** Scale leading numbers/fractions in an amount string, once each:
 *  "½ tsp" x2 -> "1 tsp", "1 (14 oz) can" x2 -> "2 (14 oz) cans".
 *  See scaleAmountInfo for the never-invent rules. */
export function scaleAmount(amount: string | null, factor: number): string {
  return scaleAmountInfo(amount, factor).text;
}

/** US -> metric for display, ranges included: "1–2 cups" ->
 *  "240–480 ml", "1 to 2 tbsp" -> "15–30 ml". A parenthetical
 *  equivalent in the other system ("1 cup (240 ml)", "200 g
 *  (1 cup)") is dropped instead of duplicated. Package sizes
 *  convert per package ("2 (14 oz) cans" -> "2 (392 g) cans"). */
export function toMetricAmount(amount: string): string {
  const FR: Record<string, number> = { "½": .5, "⅓": 1/3, "⅔": 2/3,
    "¼": .25, "¾": .75, "⅛": .125, "⅜": 3/8, "⅝": 5/8, "⅞": 7/8 };
  const NUM = "(\\d+\\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\\d+\\s+\\d+/\\d+|\\d+/\\d+|[½⅓⅔¼¾⅛⅜⅝⅞]|[\\d.]+)";
  const val = (t: string) => {
    const mix = t.match(/^(\d+)\s*([½⅓⅔¼¾⅛⅜⅝⅞])$/);
    if (mix) return +mix[1] + FR[mix[2]];
    const ascii = t.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
    if (ascii) return +(ascii[1] ?? 0) + +ascii[2] / +ascii[3];
    return FR[t] ?? parseFloat(t);
  };
  let s = amount;
  // Drop a parenthetical equivalent when the other system is shown.
  const parenAt = s.indexOf("(");
  const main = parenAt >= 0 ? s.slice(0, parenAt) : s;
  if (/\b(?:ml|g|kg|l)\b/i.test(main))
    s = s.replace(/\(\s*[\d\s/.¼½¾⅓⅔⅛⅜⅝⅞–—-]+\s*(?:cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?)\s*\)/gi, "")
      .replace(/\s{2,}/g, " ").trim();
  else if (/\b(?:cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?)\b/i.test(main))
    s = s.replace(/\(\s*[\d\s/.¼½¾⅓⅔⅛⅜⅝⅞–—-]+\s*(?:ml|g|kg|l)\s*\)/gi, "")
      .replace(/\s{2,}/g, " ").trim();
  // Small amounts keep decimals: rounding 1/8 tsp to "1 ml" (from
  // 0.625) or 1/4 tsp to "1 ml" (from 1.25) is a 25-60% error in
  // exactly the potent ingredients (salt, soda, spices) where it
  // matters. Under 10: one decimal (two under 1); 10+: whole.
  const fmtMetric = (n: number) => {
    if (n >= 10) return String(Math.round(n));
    const d = n >= 1 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
    return String(d);
  };
  const convert = (factor: number, unit: string) =>
    (_: string, lo: string, hi?: string) => hi
      ? `${fmtMetric(val(lo) * factor)}–${fmtMetric(val(hi) * factor)} ${unit}`
      : `${fmtMetric(val(lo) * factor)} ${unit}`;
  const range = (unitRe: string) => new RegExp(
    `${NUM}(?:\\s*(?:[-–—]|to)\\s*${NUM})?\\s*(?:${unitRe})\\b`, "gi");
  return s
    .replace(range("cups?"), convert(240, "ml"))
    .replace(range("tbsp|tablespoons?"), convert(15, "ml"))
    .replace(range("tsp|teaspoons?"), convert(5, "ml"))
    .replace(range("fl\\.?\\s*oz|fluid\\s+ounces?"), convert(30, "ml"))
    .replace(range("oz|ounces?"), convert(28, "g"))
    .replace(range("lbs?|pounds?"), convert(454, "g"));
}

/** Scale a yield line: "12 cookies" x2 -> "24 cookies",
 *  "1 loaf" x2 -> "2 loaves", "Serves 4" x½ -> "Serves 2".
 *  Pan sizes ("9-inch") and times are left alone. */
export function scaleYield(yieldText: string | null, factor: number): string {
  if (!yieldText) return "";
  if (factor === 1) return yieldText;
  const re = new RegExp(
    `(?:${NUMBER_RE.source})(\\s+(?:${UNIT_WORDS})\\b)?`, "gi");
  return yieldText.replace(re, (m, ...args) => {
    const groups = args.slice(0, 8) as (string | undefined)[];
    const unit = args[8] as string | undefined;
    const offset = args[9] as number;
    const after = yieldText.slice(offset + m.length);
    // "9-inch pan", "350°F" style numbers are not yields.
    if (/^\s*[-–]?\s*(inch|in\.|cm|mm|°|degrees?|minutes?|hours?)\b/i.test(after))
      return m;
    const value = numberValue(m, groups) * factor;
    if (!unit) return formatNumber(value);
    return `${formatNumber(value)} ${agree(unit.trim(), value)}`;
  });
}

const METHOD_UNITS = [
  "teaspoons?", "tablespoons?", "tsp", "tbsp", "cups?", "ounces?", "oz",
  "pounds?", "lbs?", "grams?", "g", "kilograms?", "kg", "milliliters?",
  "ml", "liters?", "litres?", "pinches", "pinch", "cloves?", "cans?",
  "sticks?", "eggs?", "packages?", "packets?", "box(?:es)?", "jars?",
  "bottles?", "cartons?", "tubs?", "bags?", "containers?",
  // Piece counts written in the method scale with the batch:
  // "divide into 12 balls", "cut into 16 squares", "roll 24 pieces".
  "balls?", "pieces?", "squares?", "portions?", "rounds?", "disks?",
  "discs?", "logs?", "mounds?", "scoops?", "dollops?", "patties",
  "cookies?", "brownies?", "muffins?", "cupcakes?", "slices?",
  "servings?", "buns?", "rolls?", "tarts?", "cakes?", "pies?", "bars?",
].join("|");
/** Scale ingredient amounts written inside method steps:
 *  "add ½ cup sugar" x2 -> "add 1 cup sugar". Proportions ("half the
 *  flour", "½ of the dough"), temperatures, times and pan sizes have
 *  no ingredient unit after the number, so they stay put. */
export function scaleMethodText(text: string, factor: number): string {
  if (factor === 1) return text;
  // Package sizes inside steps are per package: "add 1 (14 oz) can"
  // at 2x is "add 2 (14 oz) cans" — the 14 oz must not scale.
  // Protect those spans, scale the rest, then restore them.
  const protectedSpans: string[] = [];
  const protect = (span: string) => {
    protectedSpans.push(span);
    return `\uE000${protectedSpans.length - 1}\uE001`;
  };
  let work = text
    // "add 1 (14 oz) can" at 2x: scale the count and pluralize the
    // container here, because protecting the size would break the
    // number-unit adjacency the generic pass relies on.
    .replace(new RegExp(
      `(${NUM_SRC})\\s*(\\(\\s*(?:${NUM_SRC})\\s*${SIZE_UNIT}[^)]*\\))\\s*(${CONTAINER})\\b`, "gi"),
      (_m, count: string, span: string, noun: string) => {
        const n = numberValue(count, tokenGroups(count));
        const scaled = n * factor;
        return `${formatNumber(scaled)} ${protect(span)} ${agree(noun, scaled)}`;
      })
    .replace(new RegExp(
      `(\\(\\s*(?:${NUM_SRC})\\s*${SIZE_UNIT}[^)]*\\))(?=\\s*${CONTAINER}\\b)`, "gi"),
      (span) => protect(span))
    .replace(new RegExp(
      `(${CONTAINER}\\s*)(\\(\\s*(?:${NUM_SRC})\\s*${SIZE_UNIT}[^)]*\\))`, "gi"),
      (_m, head: string, span: string) => head + protect(span))
    .replace(new RegExp(
      `([x×]\\s*(?:${NUM_SRC})\\s*${SIZE_UNIT})(?=\\s+${CONTAINER}\\b)`, "gi"),
      (span) => protect(span));
  // One pass, ranges included ("1–2 tbsp", "12-14 cookies"), so a
  // range end is never scaled a second time as a lone amount.
  const re = new RegExp(
    `(?:${NUMBER_RE.source})(?:\\s*[-–—]\\s*(?:${NUMBER_RE.source}))?(\\s*(?:${METHOD_UNITS})\\b)`, "gi");
  const scaledWork = work.replace(re, (m, ...args) => {
    const g1 = args.slice(0, 8) as (string | undefined)[];
    const g2 = args.slice(8, 16) as (string | undefined)[];
    const unit = (args[16] as string).trim();
    const offset = args[17] as number;
    // Per-piece amounts do not scale: "scoop 65 g dough per cookie",
    // "1 tsp for each cookie", "2 tbsp on each ball" stay as written.
    // Batch piece counts ("divide into 12 balls") still scale, and
    // times/temperatures have no ingredient unit, so they never match.
    const after = work.slice(offset + m.length, offset + m.length + 40);
    if (/^[^.,;]{0,30}\b(per|for each|on each|in each|into each|each)\s+(cookie|ball|piece|muffin|cupcake|brownie|serving|portion|slice|tart|bun|roll)s?\b/i.test(after))
      return m;
    const lo = numberValue(m, g1) * factor;
    if (!/[-–—]/.test(m))
      return `${formatNumber(lo)} ${agree(unit, lo)}`;
    // Decimal second end has no fraction groups; read it after the dash.
    const hi = (g2.some((g) => g !== undefined)
      ? numberValue(m, g2)
      : parseFloat(m.split(/[-–—]/)[1] ?? "")) * factor;
    return `${formatNumber(lo)}–${formatNumber(hi)} ${agree(unit, hi)}`;
  });
  return scaledWork.replace(/\uE000(\d+)\uE001/g,
    (_m, i: string) => protectedSpans[Number(i)] ?? _m);
}
