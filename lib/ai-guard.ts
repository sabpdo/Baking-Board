/**
 * Guard for AI answers: the model may only state amounts, times and
 * temperatures that are in the recipe (or the baker's question).
 * Recipe text is untrusted input (imported captions/pages can carry
 * prompt injection), so it is sent as delimited data, never as
 * system instructions — and the answer is checked afterwards:
 * any number+unit the recipe/question does not contain makes the
 * whole answer unsafe to speak, and the caller falls back to a
 * plain "not in the recipe" reply instead of a confident invention.
 *
 * Amounts compare by value+unit across every spelling a baker (or
 * a model slipping one past) might use: digits, decimals, ASCII
 * and unicode fractions, MIXED fractions ("1 1/2 cups", "1½ cups"
 * — the old guard read only the fraction tail, so "1 1/2 cups"
 * passed against a recipe stating "1/2 cup"), spelled-out numbers
 * ("two cups", "half an hour", "one and a half cups",
 * "three hundred fifty degrees"), and ranges at both ends.
 * Temperatures keep their scale: 350°F in the recipe does not
 * license "350°C", and a converted 180°C is an invention unless
 * stated. A bare "350 degrees" matches either stated scale for
 * that number; a scaled answer needs that scale stated.
 */

const UNITS =
  "°\\s*[fc]?|degrees?(?:\\s*(?:fahrenheit|celsius|centigrade|f|c))?|fahrenheit|celsius|centigrade|cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|grams?|g|kg|ml|milliliters?|millilitres?|liters?|litres?|lbs?|pounds?|minutes?|mins?|hours?|hrs?|seconds?|secs?|inch(?:es)?|cm|mm|sticks?|pinch(?:es)?|cloves?|cans?|packages?|packets?";

const FR: Record<string, number> = { "¼": .25, "½": .5, "¾": .75,
  "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 1 / 8, "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8,
  "⅕": .2, "⅖": .4, "⅗": .6, "⅘": .8, "⅙": 1 / 6, "⅚": 5 / 6 };

const WORD_NUM: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  half: .5, quarter: .25,
};
const WORD = Object.keys(WORD_NUM).join("|");

/** Numeric token: mixed fraction first, so "1 1/2" / "1½" is one
 *  value, never just its fraction tail. */
const NUM =
  "(?:\\d+\\s+\\d+\\s*/\\s*\\d+|\\d+\\s*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\\d+(?:\\.\\d+)?\\s*/\\s*\\d+|\\d+(?:\\.\\d+)?|\\.\\d+|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])";
/** Spelled token: "two", "twenty-five", "three hundred fifty",
 *  "one and a half", "three quarters", "half", "a"/"an" (= 1). */
const SPELLED =
  `(?:(?:${WORD})(?:[-\\s]+(?:and\\s+)?(?:a\\s+)?(?:half|quarter|${WORD})){0,3}` +
  `|a|an)`;
const AMOUNT_RE = new RegExp(
  `(${NUM}|${SPELLED})\\s*(?:of\\s+)?(?:an?\\s+)?(${UNITS})\\b`, "gi");
// Range separator: a bare hyphen only between digits ("25-30"),
// never inside a spelled number ("twenty-five minutes" is 25, not
// a 20-to-5 range). Spelled ranges use "to" or a spaced dash.
const RANGE_RE = new RegExp(
  `(${NUM})\\s*[-–—]\\s*(${NUM})\\s*(${UNITS})\\b` +
  `|(${NUM}|${SPELLED})\\s+(?:[-–—]|to)\\s+(${NUM}|${SPELLED})\\s*(${UNITS})\\b`,
  "gi");

function spelledValue(tok: string): number | null {
  const parts = tok.toLowerCase().replace(/-/g, " ").split(/\s+/)
    .filter((p) => p && p !== "and");
  if (parts.length === 1 && (parts[0] === "a" || parts[0] === "an"))
    return 1;
  if ((parts[0] === "a" || parts[0] === "an")
      && /^(half|quarter)s?$/.test(parts[1] ?? ""))
    return parts[1].startsWith("half") ? .5 : .25;
  // "three quarters" = 3 x 1/4; "one half" = 1/2.
  if (parts.length === 2 && /^(half|quarter)s?$/.test(parts[1])
      && WORD_NUM[parts[0]] !== undefined)
    return WORD_NUM[parts[0]] * (parts[1].startsWith("half") ? .5 : .25);
  let total = 0, current = 0, seen = false;
  for (const p of parts) {
    if (p === "a" || p === "an") continue; // "one and a half"
    const v = WORD_NUM[p.replace(/s$/, "")] ?? WORD_NUM[p];
    if (v === undefined) return null;
    seen = true;
    if (v === 100) current = (current || 1) * 100;
    else if (v === 1000) { total += (current || 1) * 1000; current = 0; }
    else current += v; // incl. trailing half/quarter: adds
  }
  return seen ? total + current : null;
}

function numValue(tok: string): number | null {
  const t = tok.trim().toLowerCase();
  const mixed = t.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) return +mixed[1] + +mixed[2] / +mixed[3];
  const mixedGlyph = t.match(/^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])$/);
  if (mixedGlyph) return +mixedGlyph[1] + FR[mixedGlyph[2]];
  if (FR[t] !== undefined) return FR[t];
  const frac = t.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+)$/);
  if (frac) return parseFloat(frac[1]) / parseFloat(frac[2]);
  if (/^[\d.]+$/.test(t)) return parseFloat(t);
  return spelledValue(t);
}

const canonUnit = (u: string) => {
  const x = u.toLowerCase().replace(/\s+/g, "");
  if (x.includes("fahrenheit") || x === "°f" || x === "degreesf") return "degF";
  if (x.includes("celsius") || x.includes("centigrade")
      || x === "°c" || x === "degreesc") return "degC";
  if (x.startsWith("°") || x.startsWith("degree")) return "deg";
  if (x.startsWith("cup")) return "cup";
  if (x === "tbsp" || x.startsWith("tablespoon")) return "tbsp";
  if (x === "tsp" || x.startsWith("teaspoon")) return "tsp";
  if (x === "oz" || x.startsWith("ounce")) return "oz";
  if (x === "g" || x.startsWith("gram")) return "g";
  if (x === "ml" || x.startsWith("millilit")) return "ml";
  if (x.startsWith("liter") || x.startsWith("litre")) return "l";
  if (x.startsWith("lb") || x.startsWith("pound")) return "lb";
  if (x.startsWith("min")) return "min";
  if (x.startsWith("hour") || x.startsWith("hr")) return "hr";
  if (x.startsWith("sec")) return "sec";
  if (x.startsWith("inch")) return "in";
  if (x.startsWith("stick")) return "stick";
  if (x.startsWith("pinch")) return "pinch";
  if (x.startsWith("clove")) return "clove";
  if (x.startsWith("can")) return "can";
  if (x.startsWith("package") || x.startsWith("packet")) return "package";
  return x;
};

const key = (v: number, unit: string) =>
  `${Math.round(v * 10000) / 10000}|${unit}`;

/** "value|unit" pairs stated in a text, ranges counted at both ends.
 *  A temperature with a scale also registers the bare-degree form,
 *  so "350 degrees" in an answer matches a recipe's 350°F — but
 *  never the other scale. */
export function statedAmounts(text: string): Set<string> {
  const out = new Set<string>();
  const add = (tok: string, unitRaw: string) => {
    const v = numValue(tok);
    if (v === null || !Number.isFinite(v)) return;
    const unit = canonUnit(unitRaw);
    out.add(key(v, unit));
    if (unit === "degF" || unit === "degC") out.add(key(v, "deg"));
  };
  for (const m of text.matchAll(RANGE_RE)) {
    if (m[1]) { add(m[1], m[3]); add(m[2], m[3]); }
    else { add(m[4], m[6]); add(m[5], m[6]); }
  }
  for (const m of text.matchAll(AMOUNT_RE)) add(m[1], m[2]);
  return out;
}

/** Amounts in `answer` that neither the recipe nor the question
 *  stated. Empty = the answer invents no amount/time/temperature. */
export function inventedAmounts(
    answer: string, recipeText: string, question: string): string[] {
  const allowed = new Set([...statedAmounts(recipeText),
    ...statedAmounts(question)]);
  return [...statedAmounts(answer)].filter((a) => !allowed.has(a));
}
