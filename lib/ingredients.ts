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
export function pantryHas(clean: string, pantryClean: string[]): boolean {
  const words = (x: string) => ` ${x.replace(/[^a-z0-9]+/g, " ").trim()} `;
  return pantryClean.some((pc) => pc && (words(clean).includes(words(pc)) || words(pc).includes(words(clean))));
}
export function missingIngredients(ingredients: string[], pantry: Set<string>): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  for (const raw of ingredients) {
    const clean = cleanIngredient(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    // Whole-word phrase match only: pantry "egg" must not cover
    // "eggplant", and "milk" must not cover "buttermilk".
    const have = pantryHas(clean, [...pantry].map(cleanIngredient));
    if (!have) out.push(clean);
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
  egg: "eggs", cookie: "cookies", brownie: "brownies", muffin: "muffins",
  cupcake: "cupcakes", slice: "slices", serving: "servings", loaf: "loaves",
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

/** Scale leading numbers/fractions in an amount string, once each:
 *  "½ tsp" x2 -> "1 tsp", x3 -> "1½ tsp"; "1½ cups" x2 -> "3 cups". */
export function scaleAmount(amount: string | null, factor: number): string {
  if (!amount) return "";
  const cleaned = cleanAmount(amount);
  if (factor === 1) return cleaned;
  // Per-piece amounts ("about 1 tsp per cookie") stay put at any scale;
  // only the batch total / piece count grows.
  if (/\b(per|each|for each)\s+(cookie|ball|piece|muffin|cupcake|brownie|serving|portion|slice|tart|bun|roll)s?\b/i.test(cleaned))
    return cleaned;
  if (cleaned === "a pinch") {
    // Scaling a pinch: keep it a pinch until it is plainly more.
    return factor <= 2 ? "a pinch" : `${formatNumber(factor / 16)} tsp`;
  }
  // Number plus an optional following unit word, so plurals can agree:
  // "2 cups" at ½x -> "1 cup", "1 cup" at 2x -> "2 cups".
  const re = new RegExp(
    `(?:${NUMBER_RE.source})(\\s+(?:${UNIT_WORDS})\\b)?`, "gi");
  const scaled = cleaned.replace(re, (m, ...args) => {
    const groups = args.slice(0, 8) as (string | undefined)[];
    const unit = args[8] as string | undefined;
    const value = numberValue(m, groups) * factor;
    if (!unit) return formatNumber(value);
    const word = unit.trim();
    return `${formatNumber(value)} ${agree(word, value)}`;
  });
  return cleanAmount(scaled);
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
  "sticks?", "eggs?",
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
  // One pass, ranges included ("1–2 tbsp", "12-14 cookies"), so a
  // range end is never scaled a second time as a lone amount.
  const re = new RegExp(
    `(?:${NUMBER_RE.source})(?:\\s*[-–—]\\s*(?:${NUMBER_RE.source}))?(\\s*(?:${METHOD_UNITS})\\b)`, "gi");
  return text.replace(re, (m, ...args) => {
    const g1 = args.slice(0, 8) as (string | undefined)[];
    const g2 = args.slice(8, 16) as (string | undefined)[];
    const unit = (args[16] as string).trim();
    const offset = args[17] as number;
    // Per-piece amounts do not scale: "scoop 65 g dough per cookie",
    // "1 tsp for each cookie", "2 tbsp on each ball" stay as written.
    // Batch piece counts ("divide into 12 balls") still scale, and
    // times/temperatures have no ingredient unit, so they never match.
    const after = text.slice(offset + m.length, offset + m.length + 40);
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
}
