/**
 * Guard for AI answers: the model may only state amounts, times and
 * temperatures that are in the recipe (or the baker's question).
 * Recipe text is untrusted input (imported captions/pages can carry
 * prompt injection), so it is sent as delimited data, never as
 * system instructions — and the answer is checked afterwards:
 * any number+unit the recipe/question does not contain makes the
 * whole answer unsafe to speak, and the caller falls back to a
 * plain "not in the recipe" reply instead of a confident invention.
 */

const NUM_UNIT = /(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])\s*(°\s*[fc]?|degrees?|cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|grams?|g|kg|ml|liters?|litres?|lbs?|pounds?|minutes?|mins?|hours?|hrs?|seconds?|secs?|inch(?:es)?|cm)\b/gi;

const FR: Record<string, number> = { "¼": .25, "½": .5, "¾": .75,
  "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 1 / 8, "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8 };

function numValue(tok: string): number {
  const t = tok.trim();
  if (FR[t] !== undefined) return FR[t];
  const frac = t.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+)$/);
  if (frac) return parseFloat(frac[1]) / parseFloat(frac[2]);
  return parseFloat(t);
}

const canonUnit = (u: string) => {
  const x = u.toLowerCase().replace(/\s+/g, "");
  if (x.startsWith("°") || x.startsWith("degree")) return "deg";
  if (x.startsWith("cup")) return "cup";
  if (x === "tbsp" || x.startsWith("tablespoon")) return "tbsp";
  if (x === "tsp" || x.startsWith("teaspoon")) return "tsp";
  if (x === "oz" || x.startsWith("ounce")) return "oz";
  if (x === "g" || x.startsWith("gram")) return "g";
  if (x.startsWith("liter") || x.startsWith("litre")) return "l";
  if (x.startsWith("lb") || x.startsWith("pound")) return "lb";
  if (x.startsWith("min")) return "min";
  if (x.startsWith("hour") || x.startsWith("hr")) return "hr";
  if (x.startsWith("sec")) return "sec";
  if (x.startsWith("inch")) return "in";
  return x;
};

/** "value|unit" pairs stated in a text, ranges counted at both ends. */
export function statedAmounts(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(NUM_UNIT))
    out.add(`${numValue(m[1])}|${canonUnit(m[2])}`);
  // Range low ends: "25-30 minutes" states 25 as well as 30.
  for (const m of text.matchAll(
      /(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*(°\s*[fc]?|degrees?|cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|grams?|g|kg|ml|minutes?|mins?|hours?|hrs?|seconds?|secs?)\b/gi)) {
    out.add(`${parseFloat(m[1])}|${canonUnit(m[3])}`);
    out.add(`${parseFloat(m[2])}|${canonUnit(m[3])}`);
  }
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
