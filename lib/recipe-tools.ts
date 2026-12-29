/** Optional "special tools & pans" for a recipe.
 *
 *  Extracted only from what the source actually says, never guessed:
 *  a JSON-LD `tool` field, an explicit Equipment / Special tools
 *  section in the page text, or a special pan/appliance named in the
 *  method ("9×9 inch light metal baking pan", "food processor",
 *  "springform pan"). Ordinary bowls, spoons and whisks are not
 *  listed. No tools found -> empty list -> the section stays hidden. */

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim()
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
  /\b(mixing bowls?|glass bowls?|whisk|wooden spoon|rubber spatula|spatula|cooling rack|measuring (cups?|spoons?)|knife|cutting board|kitchen towel|oven mitts?|pot holders?)\b/i;
const keepTool = (t: string) =>
  t.length >= 3 && !JUNK_TOOL.test(t) && !ORDINARY_TOOL.test(t);

/** Items under an Equipment-style heading in visible page lines. */
export function toolsFromLines(lines: string[]): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of lines) {
    const line = raw.trim();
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

/** Special pans/appliances explicitly named in method steps. */
const NAMED: [RegExp, (m: RegExpMatchArray) => string][] = [
  // Sized pan/tin/dish, keeping the size and any material/type words.
  [/\b(\d+(?:[./]\d+)?\s*(?:x|×|by)\s*\d+(?:[./]\d+)?\s*-?\s*(?:inch|in\.?|cm)\s+(?:[\w-]+\s+){0,3}?(?:baking pan|pan|dish|tin))\b/i,
    (m) => m[1]],
  [/\b(\d+(?:[./]\d+)?\s*-?\s*(?:inch|in\.?|cm)\s+(?:[\w-]+\s+){0,2}?(?:springform pan|loaf pan|tart pan|pie (?:dish|pan)|cake pan|baking pan|skillet|dutch oven|ramekins?))\b/i,
    (m) => m[1]],
  [/\b(springform pan|loaf pan|bundt pan|muffin (?:tin|pan)|cupcake (?:tin|pan)|donut pan|madeleine pan|tart pan|pie dish|dutch oven|cast[- ]iron skillet)\b/i,
    (m) => m[1]],
  [/\b(stand mixer|hand mixer|food processor|blender|ice cream maker|waffle (?:maker|iron)|pasta maker|mandoline|kitchen torch|blow ?torch|candy thermometer|instant-read thermometer|kitchen scale|bench scraper|piping (?:bag|tips?|nozzles?)|silicone (?:molds?|moulds?|mat)|parchment-lined)\b/i,
    (m) => m[1] === "parchment-lined" ? "parchment paper" : m[1]],
];

export function toolsFromMethod(method: string[]): string[] {
  const out: string[] = [];
  for (const step of method)
    for (const [re, label] of NAMED) {
      const m = step.match(re);
      if (m) out.push(clean(label(m)).toLowerCase());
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
