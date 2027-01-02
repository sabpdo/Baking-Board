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
const FRAC_GLYPHS: [number, string][] = [
  [1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [3 / 8, "⅜"], [1 / 2, "½"],
  [5 / 8, "⅝"], [2 / 3, "⅔"], [3 / 4, "¾"], [7 / 8, "⅞"],
];
/** Unit synonyms fold to one canonical unit so "200 g" + "50 grams",
 *  "1 cup" + "2 cups", "1 tbsp" + "2 tablespoons" aggregate. */
const UNIT_CANON: Record<string, string> = {
  g: "g", gram: "g", grams: "g", gr: "g",
  kg: "kg", kilogram: "kg", kilograms: "kg",
  ml: "ml", milliliter: "ml", milliliters: "ml",
  millilitre: "ml", millilitres: "ml",
  l: "l", liter: "l", liters: "l", litre: "l", litres: "l",
  cup: "cup", cups: "cup",
  tbsp: "tbsp", tablespoon: "tbsp", tablespoons: "tbsp", tbs: "tbsp",
  tsp: "tsp", teaspoon: "tsp", teaspoons: "tsp",
  oz: "oz", ounce: "oz", ounces: "oz",
  lb: "lb", lbs: "lb", pound: "lb", pounds: "lb",
  clove: "clove", cloves: "clove", can: "can", cans: "can",
  stick: "stick", sticks: "stick", pinch: "pinch", pinches: "pinch",
  egg: "egg", eggs: "egg", piece: "piece", pieces: "piece",
  slice: "slice", slices: "slice", bunch: "bunch", bunches: "bunch",
  head: "head", heads: "head", sprig: "sprig", sprigs: "sprig",
};
/** Full-word display when every contributor spelled the unit out. */
const UNIT_FULL: Record<string, [string, string]> = {
  g: ["gram", "grams"], kg: ["kilogram", "kilograms"],
  ml: ["milliliter", "milliliters"], l: ["liter", "liters"],
  cup: ["cup", "cups"], tbsp: ["tablespoon", "tablespoons"],
  tsp: ["teaspoon", "teaspoons"], oz: ["ounce", "ounces"],
  lb: ["pound", "pounds"], clove: ["clove", "cloves"],
  can: ["can", "cans"], stick: ["stick", "sticks"],
  pinch: ["pinch", "pinches"], egg: ["egg", "eggs"],
  piece: ["piece", "pieces"], slice: ["slice", "slices"],
  bunch: ["bunch", "bunches"], head: ["head", "heads"],
  sprig: ["sprig", "sprigs"],
};
interface ParsedAmount {
  low: number; high: number; unit: string;
  /** Unit as written (for abbreviated-vs-full display choice). */
  writtenUnit: string; about: boolean;
}
const NUM = String.raw`(?:\d+\s+\d+\s*\/\s*\d+|\d+\s*[¼½¾⅓⅔⅛⅜⅝⅞]|\d+\s*\/\s*\d+|[¼½¾⅓⅔⅛⅜⅝⅞]|\d+(?:\.\d+)?)`;
function numValue(tok: string): number {
  const t = tok.trim();
  const mixedAscii = t.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixedAscii) return +mixedAscii[1] + +mixedAscii[2] / +mixedAscii[3];
  const mixedGlyph = t.match(/^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/);
  if (mixedGlyph) return +mixedGlyph[1] + FRAC[mixedGlyph[2]];
  const ascii = t.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (ascii) return +ascii[1] / +ascii[2];
  if (FRAC[t] !== undefined) return FRAC[t];
  return parseFloat(t);
}
/** Parse "1 1/2 cups", "1½ cups", "1/2 cup", "1-2 tbsp", "200 grams",
 *  "about 3 eggs". Null for anything else (kept verbatim, joined +). */
function parseAmount(a: string): ParsedAmount | null {
  const m = a.trim().match(new RegExp(
    `^(about\\s+|approx\\.?\\s+|~\\s*)?(${NUM})(?:\\s*[-–—]\\s*(${NUM}))?\\s*([a-zA-Z]*)\\.?$`, "i"));
  if (!m) return null;
  const writtenUnit = (m[4] || "").toLowerCase();
  const unit = writtenUnit ? UNIT_CANON[writtenUnit] : "";
  if (writtenUnit && unit === undefined) return null;
  const low = numValue(m[2]);
  const high = m[3] !== undefined ? numValue(m[3]) : low;
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  return { low, high, unit: unit ?? "", writtenUnit, about: Boolean(m[1]) };
}
function fmt(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const rest = n - whole;
  if (rest < 0.01) return String(whole);
  if (rest > 0.99) return String(whole + 1);
  const glyph = FRAC_GLYPHS.find(([v]) => Math.abs(rest - v) < 0.01);
  if (glyph) return whole ? `${whole}${glyph[1]}` : glyph[1];
  const r = Math.round(n * 100) / 100;
  return String(r);
}
function formatParsed(p: ParsedAmount, spelledOut: boolean): string {
  const qty = p.low === p.high ? fmt(p.low) : `${fmt(p.low)}–${fmt(p.high)}`;
  if (!p.unit) return `${p.about ? "about " : ""}${qty}`;
  const full = UNIT_FULL[p.unit];
  const unit = spelledOut && full
    ? (p.high <= 1 + 1e-9 ? full[0] : full[1])
    : (p.unit === "cup" || p.unit === "clove" || p.unit === "can"
      || p.unit === "stick" || p.unit === "egg" || p.unit === "piece"
      || p.unit === "slice" || p.unit === "bunch" || p.unit === "head"
      || p.unit === "sprig" || p.unit === "pinch"
      ? (p.high <= 1 + 1e-9 ? p.unit
        : p.unit === "pinch" || p.unit === "bunch" ? `${p.unit}es`
        : `${p.unit}s`)
      : p.unit);
  return `${p.about ? "about " : ""}${qty} ${unit}`;
}
/** Singular key for grouping: "eggs"/"egg", "lemons"/"lemon",
 *  "berries"/"berry", "loaves"/"loaf" are one grocery item. */
function nameKey(name: string): string {
  const words = name.split(" ");
  const last = words[words.length - 1];
  const singular = last === "loaves" ? "loaf"
    : last.length > 3 && last.endsWith("ies") ? last.slice(0, -3) + "y"
    : last.length > 3 && /(ches|shes|sses|xes|zes|oes)$/.test(last)
      ? last.slice(0, -2)
    : last.length > 3 && last.endsWith("s") && !/(ss|us|is)$/.test(last)
      && last !== "hummus" && last !== "couscous" && last !== "molasses"
      ? last.slice(0, -1) : last;
  return [...words.slice(0, -1), singular].join(" ");
}
/** Clean grocery lines, grouped by item: repeated items (cake sugar +
 *  frosting sugar) sum when units match (synonyms included), ranges
 *  sum end-to-end, else amounts join by +. Singular/plural spellings
 *  of the item combine into one line. */
export function groceryLines(details: GroceryDetail[], scale = 1): string[] {
  interface Group {
    names: string[];
    amounts: { parsed: ParsedAmount | null; text: string; spelledOut: boolean }[];
  }
  const byName = new Map<string, Group>();
  for (const d of details) {
    const name = groceryName(d.name);
    if (!name) continue;
    const key = nameKey(name);
    const group = byName.get(key) ?? { names: [], amounts: [] };
    if (!group.names.includes(name)) group.names.push(name);
    const amount = groceryAmount(d, scale);
    if (amount) {
      const p = parseAmount(amount);
      const spelledOut = Boolean(p?.writtenUnit
        && p.writtenUnit.length > p.unit.length);
      let merged = false;
      if (p) {
        for (const slot of group.amounts) {
          if (slot.parsed && slot.parsed.unit === p.unit) {
            slot.parsed = {
              low: slot.parsed.low + p.low,
              high: slot.parsed.high + p.high,
              unit: p.unit, writtenUnit: p.writtenUnit,
              about: slot.parsed.about || p.about,
            };
            // Abbreviated anywhere wins the display ("200 g", not
            // "200 grams" after a "50 grams" contributor).
            slot.spelledOut = slot.spelledOut && spelledOut;
            slot.text = formatParsed(slot.parsed, slot.spelledOut);
            merged = true; break;
          }
        }
      }
      if (!merged)
        group.amounts.push({ parsed: p, spelledOut,
          text: p ? formatParsed(p, spelledOut) : amount });
    }
    byName.set(key, group);
  }
  return [...byName.entries()].map(([key, group]) => {
    // Display the plural spelling when the total plainly exceeds one
    // and a plural form was seen; otherwise the first spelling.
    const total = group.amounts.reduce(
      (s, a) => s + (a.parsed ? a.parsed.high : 0), 0);
    const plural = group.names.find((n) => n !== key);
    const name = total > 1 && plural ? plural : group.names[0];
    const amounts = group.amounts.map((a) => a.text);
    return amounts.length ? `${amounts.join(" + ")} ${name}` : name;
  });
}
