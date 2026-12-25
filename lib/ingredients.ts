/** Strip prep notes so "mascarpone cheese, room temperature" -> "mascarpone cheese",
 *  "cocoa powder, for dusting" -> "cocoa powder", "cold espresso, prepared" -> "espresso". */
const PREP = /^(room temperature|prepared|optional|for dusting|for serving|for garnish|chilled.*|softened|melted|divided|plus more.*|to taste|finely .*|roughly .*|thinly .*|at room temp.*)$/i;
export function cleanIngredient(raw: string): string {
  let s = raw.trim();
  // drop trailing comma clauses that are prep notes
  const parts = s.split(/,\s*/);
  if (parts.length > 1 && parts.slice(1).every((p) => PREP.test(p.trim()))) s = parts[0];
  s = s.replace(/^(cold|warm|hot|freshly|finely|roughly)\s+/i, (m) =>
    /espresso|coffee|water|milk|cream/i.test(s) ? "" : m);
  s = s.replace(/\s*\((optional|room temperature|prepared)\)\s*/gi, "");
  return s.trim().toLowerCase();
}
export function displayIngredient(raw: string): { name: string; note: string | null } {
  const parts = raw.split(/,\s*/);
  if (parts.length > 1 && parts.slice(1).every((p) => PREP.test(p.trim())))
    return { name: parts[0], note: parts.slice(1).join(", ") };
  return { name: raw, note: null };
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
/** Scale leading numbers/fractions in an amount string: "1 1/2 cups (360 ml)" x2 -> "3 cups (720 ml)" */
export function scaleAmount(amount: string | null, factor: number): string {
  if (!amount) return "";
  if (factor === 1) return amount;
  const frac: Record<string, number> = { "½": .5, "⅓": 1/3, "⅔": 2/3, "¼": .25, "¾": .75, "⅛": .125 };
  const fmt = (n: number) => {
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r).replace(/0$/, "");
  };
  return amount
    .replace(/(\d+)\s+(\d+)\/(\d+)/g, (_, a, b, c) => fmt((+a + +b / +c) * factor))
    .replace(/(\d+)\/(\d+)/g, (_, a, b) => fmt((+a / +b) * factor))
    .replace(/[½⅓⅔¼¾⅛]/g, (ch) => fmt(frac[ch] * factor))
    .replace(/\d+(\.\d+)?/g, (m) => fmt(parseFloat(m) * factor));
}
