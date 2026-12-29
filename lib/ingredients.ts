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
export function missingIngredients(ingredients: string[], pantry: Set<string>): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  for (const raw of ingredients) {
    const clean = cleanIngredient(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    const have = [...pantry].some((p) => {
      const pc = cleanIngredient(p);
      return clean.includes(pc) || pc.includes(clean);
    });
    if (!have) out.push(clean);
  }
  return out;
}

const FRACTIONS: [number, string][] = [
  [1 / 16, "1/16"], [1 / 8, "1/8"], [3 / 16, "3/16"], [1 / 4, "1/4"], [1 / 3, "1/3"],
  [3 / 8, "3/8"], [1 / 2, "1/2"], [5 / 8, "5/8"], [2 / 3, "2/3"],
  [3 / 4, "3/4"], [7 / 8, "7/8"],
];
function formatNumber(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const rest = n - whole;
  if (rest < 0.01) return String(whole);
  const frac = FRACTIONS.find(([value]) => Math.abs(rest - value) < 0.01);
  if (frac) return whole ? `${whole} ${frac[1]}` : frac[1];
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
  return s;
}

/** Scale leading numbers/fractions in an amount string: "1 1/2 cups (360 ml)" x2 -> "3 cups (720 ml)" */
export function scaleAmount(amount: string | null, factor: number): string {
  if (!amount) return "";
  const cleaned = cleanAmount(amount);
  if (factor === 1) return cleaned;
  if (cleaned === "a pinch") {
    // Scaling a pinch: keep it a pinch until it is plainly more.
    return factor <= 2 ? "a pinch" : `${formatNumber(factor / 16)} tsp`;
  }
  const frac: Record<string, number> = { "½": .5, "⅓": 1/3, "⅔": 2/3, "¼": .25, "¾": .75, "⅛": .125 };
  const scaled = cleaned.replace(
    /(\d+)\s+(\d+)\/(\d+)|(\d+)\/(\d+)|[½⅓⅔¼¾⅛]|\d+(?:\.\d+)?/g,
    (m, a, b, c, d, e) => {
      const value = a !== undefined ? +a + +b / +c
        : d !== undefined ? +d / +e
        : frac[m] ?? parseFloat(m);
      return formatNumber(value * factor);
    });
  return cleanAmount(scaled);
}
