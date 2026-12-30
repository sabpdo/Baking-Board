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

const FRAC: Record<string, number> = { "¼": .25, "½": .5, "¾": .75, "⅓": 1/3, "⅔": 2/3, "⅛": .125, "⅜": .375, "⅝": .625, "⅞": .875 };
function parseAmount(a: string): { n: number; unit: string } | null {
  const m = a.match(/^(\d+(?:\.\d+)?)?\s*([¼½¾⅓⅔⅛⅜⅝⅞])?\s*([a-zA-Z]*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  return { n: (m[1] ? parseFloat(m[1]) : 0) + (m[2] ? FRAC[m[2]] : 0), unit: (m[3] || "").toLowerCase() };
}
function fmt(n: number): string {
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}
/** Clean grocery lines, grouped by item: repeated items (cake sugar +
 *  frosting sugar) sum when units match, else amounts join by +. */
export function groceryLines(details: GroceryDetail[], scale = 1): string[] {
  const byName = new Map<string, string[]>();
  for (const d of details) {
    const name = groceryName(d.name);
    if (!name) continue;
    const amount = groceryAmount(d, scale);
    const amounts = byName.get(name) ?? [];
    if (amount) {
      const p = parseAmount(amount);
      let merged = false;
      if (p) {
        for (let i = 0; i < amounts.length; i++) {
          const q = parseAmount(amounts[i]);
          if (q && q.unit === p.unit) {
            amounts[i] = `${fmt(q.n + p.n)}${p.unit ? (amount.includes(" ") ? " " : "") + p.unit : ""}`;
            merged = true; break;
          }
        }
      }
      if (!merged) amounts.push(amount);
    }
    byName.set(name, amounts);
  }
  return [...byName.entries()].map(([name, amounts]) =>
    amounts.length ? `${amounts.join(" + ")} ${name}` : name);
}
