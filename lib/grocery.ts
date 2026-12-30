import { cleanAmount, scaleAmount } from "./ingredients.ts";

export type GroceryDetail = { amount?: string | null; name: string };

const SUPERSCRIPTS = /[⁰¹²³⁴⁵⁶⁷⁸⁹*†‡]+/g;

/** Remove balanced (...) groups, including nested/double parens. */
function stripParens(s: string): string {
  let out = "";
  let depth = 0;
  for (const ch of s) {
    if (ch === "(") { depth++; continue; }
    if (ch === ")") { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0) out += ch;
  }
  return out;
}

function tidy(s: string): string {
  return s
    .replace(SUPERSCRIPTS, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.])/g, "$1")
    .replace(/^[\s,;:.–—-]+|[\s,;:.–—-]+$/g, "")
    .trim();
}

/** Grocery name only: no amounts, prep notes, alternatives, or footnotes.
 *  "unsalted butter (very cold (85g), european is ideal)" -> "unsalted butter"
 *  "whole milk¹ ((177ml) buttermilk will also work)" -> "whole milk" */
export function groceryName(raw: string): string {
  let s = tidy(stripParens(raw));
  // Prep/alternative clauses after a comma are not part of the item.
  s = tidy(s.split(",")[0] ?? s);
  s = s.replace(/^(very\s+)?(cold|warm|hot|chilled|softened|melted|room[- ]temperature)\s+/i, "");
  return tidy(s).toLowerCase();
}

function metricInParens(raw: string): string | null {
  const m = raw.match(/\(+\s*([\d¼½¾⅓⅔⅛⅜⅝⅞][\d\s/.,¼½¾⅓⅔⅛⅜⅝⅞]*\s*(?:g|kg|ml|l|oz)\b)/i);
  return m ? tidy(m[1]) : null;
}

/** One clean amount, once. The amount field wins (parenthetical
 *  conversions dropped); a metric amount buried in the name is used
 *  only when there is no amount field. */
export function groceryAmount(d: GroceryDetail, scale = 1): string {
  const field = d.amount ? tidy(stripParens(d.amount)) : "";
  const chosen = field || metricInParens(d.name) || "";
  if (!chosen) return "";
  return cleanAmount(scaleAmount(chosen, scale));
}

/** Clean grocery lines, grouped by item: repeated items (cake sugar +
 *  frosting sugar) become one line with amounts joined by +. */
export function groceryLines(details: GroceryDetail[], scale = 1): string[] {
  const byName = new Map<string, string[]>();
  for (const d of details) {
    const name = groceryName(d.name);
    if (!name) continue;
    const amount = groceryAmount(d, scale);
    const amounts = byName.get(name) ?? [];
    if (amount && !amounts.includes(amount)) amounts.push(amount);
    byName.set(name, amounts);
  }
  return [...byName.entries()].map(([name, amounts]) =>
    amounts.length ? `${amounts.join(" + ")} ${name}` : name);
}
