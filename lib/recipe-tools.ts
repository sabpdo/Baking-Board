/** Optional "special tools & pans" for a recipe.
 *
 *  Extracted only from what the source actually says, never guessed:
 *  a JSON-LD `tool` field, an explicit Equipment / Special tools
 *  section in the page text, or a special pan/appliance named in the
 *  method ("9×9 inch light metal baking pan", "food processor",
 *  "springform pan"). Ordinary bowls, spoons and whisks are not
 *  listed. No tools found -> empty list -> the section stays hidden. */

import { decodeEntities } from "./import-sections.ts";

const clean = (v: unknown) =>
  decodeEntities(String(v ?? "")).replace(/\s+/g, " ").trim()
  .replace(/^[-•*]\s*/, "").replace(/[.;]$/, "");

const EQUIPMENT_HEADING =
  /^(special\s+)?(equipment|tools|bakeware|pans?)\s*(you(?:'ll| will) need|needed|required)?\s*:?$/i;
const SECTION_END =
  /^(ingredients?|instructions?|method|directions?|notes?|tips?|storage|nutrition|for the\b.*|assembling\b.*)\s*:?$/i;

/** Nav/affiliate junk and ordinary utensils are not special tools:
 *  "Shop", "Buy Now", "(affiliate links):", mixing bowls, whisks. */
const JUNK_TOOL =
  /affiliate|buy now|parchment &|& mats\b|^(bakeware|cookware|kitchenware)\b|^(shop|appliances|subscribe|sign up|home|recipes?|about|contact)\b|\$\s?[\d.]+|:\s*$|\b(cornstarch|flour|sugar|butter|eggs?)\s*:/i;
const ORDINARY_TOOL =
  /\b(mixing bowls?|glass bowls?|whisk|wooden spoon|rubber spatula|spatula|cooling rack|measuring (cups?|spoons?)|knife|cutting board|kitchen towel|oven mitts?|pot holders?|parchment( paper)?|aluminum foil|plastic wrap|cling film|oven|stovetop|refrigerator|freezer|saucepan|frying pan|sieve|strainer|rolling pin)\b/i;
const keepTool = (t: string) =>
  t.length >= 3 && !JUNK_TOOL.test(t) && !ORDINARY_TOOL.test(t);

/** Items under an Equipment-style heading in visible page lines. */
export function toolsFromLines(lines: string[]): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of lines) {
    const line = decodeEntities(raw).trim();
    if (!line) continue;
    if (EQUIPMENT_HEADING.test(line)) { inSection = true; continue; }
    if (!inSection) continue;
    if (SECTION_END.test(line) || line.length > 90 || /[.!?]$/.test(line)) break;
    // One tool per line; a comma list on one line splits too.
    for (const part of line.split(/,(?![^()]*\))|;/))
      if (keepTool(clean(part))) out.push(clean(part));
    if (out.length >= 12) break;
  }
  return dedupe(out).slice(0, 12);
}

/** Special pans/appliances explicitly named in method steps.
 *  Surveyed Dec 29, 2026 across the 59 seed + 14 live extractor
 *  recipes: "parchment-lined" used to report parchment paper as a
 *  special tool (6 of 24 hits — consumable, now excluded), while
 *  baking/cookie/sheet pans (11 mentions), loaf tins, electric and
 *  immersion blenders/mixers were missed. Ordinary bowls, whisks,
 *  saucepans, sieves and rolling pins stay out. */
const SIZE = String.raw`\d+(?:[./]\d+)?[½¼¾⅓⅔]?`;
const NAMED: [RegExp, (m: RegExpMatchArray) => string][] = [
  // Sized pan/tin/dish, keeping the size and any material/type words.
  // Handles 9x13-inch, 9×9 inch, 25×25cm and 12" x 18" sheet pan.
  [new RegExp(String.raw`\b(${SIZE}\s*(?:"|inch|in\.?|cm)?\s*(?:x|×|by)\s*${SIZE}\s*(?:"|-?\s*(?:inch|in\.?|cm))\s+(?:[\w-]+\s+){0,3}?(?:baking pans?|sheet pans?|pans?|dish|tins?))\b`, "i"),
    (m) => m[1]],
  [new RegExp(String.raw`\b(${SIZE}\s*-?\s*(?:inch|in\.?|cm)\s+(?:[\w-]+\s+){0,2}?(?:springform pans?|loaf (?:pans?|tins?)|tart pans?|pie (?:dish|pans?)|cake pans?|baking pans?|baking dish|skillet|dutch oven|ramekins?|round pans?|square pans?))\b`, "i"),
    (m) => m[1]],
  [/\b(springform pan|loaf (?:pan|tin)|bundt pan|muffin (?:tin|pan)|cupcake (?:tin|pan)|donut pan|madeleine pan|tart (?:pan|tin)|pie (?:dish|plate)|dutch oven|cast[- ]iron skillet|baking sheet|cookie sheet|sheet pan|jelly roll pan|tube pan|angel food (?:cake )?pan|chiffon pan)\b/i,
    (m) => m[1]],
  [/\b(stand mixer|hand mixer|electric mixer|food processor|immersion blender|blender|ice cream maker|waffle (?:maker|iron)|pasta maker|mandoline|kitchen torch|blow ?torch|candy thermometer|instant-read thermometer|kitchen scale|bench scraper|piping (?:bag|tips?|nozzles?)|silicone (?:molds?|moulds?|mat)|offset spatula|cake turntable|air fryer|pressure cooker|slow cooker|instant pot)\b/i,
    (m) => m[1]],
];

/** "air fryer works at the same setting" is an option, not a need:
 *  a tool named only as an alternative in its sentence is skipped. */
const OPTIONAL_CONTEXT =
  /\b(works?|optional|alternatively|if you (?:have|prefer)|or use|can also|instead)\b/i;

export function toolsFromMethod(method: string[]): string[] {
  const out: string[] = [];
  for (const rawStep of method)
    for (const sentence of decodeEntities(rawStep).split(/(?<=[.!?])\s+/))
      for (const [re, label] of NAMED)
        // Every mention, not just the first: "electric mixer, then an
        // immersion blender" names two tools in one sentence.
        for (const m of sentence.matchAll(new RegExp(re.source, "gi"))) {
          if (OPTIONAL_CONTEXT.test(sentence)
              && /air fryer|pressure cooker|slow cooker|instant pot/i.test(m[1]))
            continue;
          out.push(clean(label(m)).toLowerCase().replace(/s$/, ""));
        }
  return dedupe(out).slice(0, 8);
}

/** JSON-LD `tool`/`tools`: strings or HowToTool objects. */
export function toolsFromStructured(v: unknown): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return dedupe(v.flatMap(toolsFromStructured));
  if (typeof v === "string") return keepTool(clean(v)) ? [clean(v)] : [];
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return toolsFromStructured(o.name ?? o.text ?? o.itemListElement);
  }
  return [];
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase().replace(/s$/, "");
    if (!item || seen.has(key)) continue;
    // A sized pan covers the bare mention of the same pan.
    if (out.some((o) => o.toLowerCase().includes(key))) continue;
    for (let i = out.length - 1; i >= 0; i--)
      if (key.includes(out[i].toLowerCase().replace(/s$/, ""))) out.splice(i, 1);
    seen.add(key); out.push(item);
  }
  return out;
}

/** Tools to show/check for a recipe. Stored tools (from import or the
 *  baker's edit) win; recipes saved before tool extraction existed —
 *  the whole seed book and extractor queue — derive theirs from the
 *  method text the source actually wrote, so the pantry check works
 *  across the book instead of only on fresh imports. */
export function toolsForRecipe(r: { tools?: string[]; method?: string[] }): string[] {
  const stored = (r.tools ?? []).map(clean).filter(keepTool);
  return stored.length ? dedupe(stored) : toolsFromMethod(r.method ?? []);
}

/** All sources combined; explicit lists win over method mentions. */
export function extractTools(opts: {
  lines?: string[]; method?: string[]; structured?: unknown;
}): string[] {
  return dedupe([
    ...toolsFromStructured(opts.structured),
    ...toolsFromLines(opts.lines ?? []),
    ...toolsFromMethod(opts.method ?? []),
  ]).slice(0, 12);
}
