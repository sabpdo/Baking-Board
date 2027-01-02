/** Segment structured recipe imports by their subsections.
 *
 *  Many recipe cards (WP Recipe Maker etc.) put the method in
 *  schema.org HowToSection objects: { name: "For the Earl Grey Cake",
 *  itemListElement: [HowToStep, …] }. Reading `name` before
 *  `itemListElement` kept only the four section titles and dropped
 *  every step (the London Fog bug). Here a section name becomes
 *  context: it prefixes the section's first step, matching the
 *  pasted-text parser's convention, and all steps survive.
 *
 *  Ingredients in JSON-LD are one flat list, so their subsections
 *  ("For the cake" / "For the frosting") only exist as headings in
 *  the page's visible text. We walk those lines in order, matching
 *  each structured ingredient as it appears, and tag it with the
 *  heading it sits under. If most ingredients don't match the page
 *  text, the flat list is returned untouched rather than guessed. */

import { parseComponentHeading, splitHeadingPrefix } from "./component-heading.ts";

const clean = (v: unknown) => decodeEntities(String(v ?? "")).replace(/\s+/g, " ").trim();

/** Split one JSON-LD instruction string into steps, conservatively
 *  (audit item 46): only explicit structure splits — line breaks,
 *  numbered/bulleted markers, and component heading lines. A plain
 *  paragraph stays one step; sentences are never split on periods
 *  (abbreviations and temperatures make that guesswork). Heading
 *  lines prefix their first step, matching HowToSection handling,
 *  and a trailing heading with no step after it is preserved as its
 *  own line rather than dropped. */
export function splitInstructionString(raw: string): string[] {
  const text = decodeEntities(raw).replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  // Inline numbered list in one paragraph: "1. Mix. 2. Bake." Split
  // only on a full ascending sequence starting at 1.
  if (!text.includes("\n")) {
    const markers = [...text.matchAll(/(?:^|\s)(\d{1,2})[.)]\s+/g)];
    const ascending = markers.length >= 2
      && markers.every((m, i) => Number(m[1]) === i + 1);
    if (ascending) {
      const parts: string[] = [];
      markers.forEach((m, i) => {
        const start = (m.index ?? 0) + m[0].length;
        const end = i + 1 < markers.length ? markers[i + 1].index : text.length;
        const part = clean(text.slice(start, end));
        if (part) parts.push(part);
      });
      if (parts.length >= 2) return parts;
    }
    return [clean(text)];
  }
  const out: string[] = [];
  let pendingLabel: string | null = null;
  for (const rawLine of text.split("\n")) {
    const line = clean(rawLine.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s+/, ""));
    if (!line) continue;
    const heading = parseComponentHeading(line, { allowDecoratedBare: true });
    // A heading line is short and is not itself an instruction; a
    // long line that merely starts "For the frosting, beat…" is a step.
    if (heading && line.split(/\s+/).length <= 7) {
      if (pendingLabel) out.push(pendingLabel); // unmatched: preserve
      pendingLabel = heading.label;
      continue;
    }
    out.push(pendingLabel
      ? `${pendingLabel}: ${line.charAt(0).toLowerCase()}${line.slice(1)}`
      : line);
    pendingLabel = null;
  }
  if (pendingLabel) out.push(pendingLabel); // trailing heading preserved
  return out;
}

/** Flatten recipeInstructions, segmenting HowToSections. */
export function methodFromInstructions(v: unknown): string[] {
  if (!v) return [];
  if (typeof v === "string") return splitInstructionString(v);
  if (Array.isArray(v)) return v.flatMap(methodFromInstructions);
  if (typeof v !== "object") return [];
  const o = v as Record<string, unknown>;
  const steps = o.itemListElement;
  if (steps !== undefined) {
    const inner = methodFromInstructions(steps);
    const name = clean(o.name).replace(/:$/, "");
    if (!name) return inner;
    if (!inner.length) {
      // Unmatched heading (section with no steps): preserve it as a
      // heading line instead of dropping the component entirely.
      const heading = parseComponentHeading(name, { allowDecoratedBare: true });
      return heading ? [heading.label] : [name];
    }
    // Section heading prefixes its first step: "For the Earl Grey
    // Cake: preheat the oven…" — segmented, never a step of its own.
    // Bare component names ("Sponge", "Whipped Cream") get the
    // canonical "For the …" form the method boxes group by;
    // assembly/finishing keep the source's own heading.
    const label = /^(for|assembl|finish|decorat|to\s)/i.test(name)
      || /^(ingredients?|instructions?|method|directions?|steps?)$/i.test(name)
      ? name : `For the ${name.replace(/^the\s+/i, "")}`;
    const first = inner[0];
    return [`${label}: ${first.charAt(0).toLowerCase()}${first.slice(1)}`,
      ...inner.slice(1)];
  }
  const text = typeof o.text === "string" ? o.text : clean(o.name);
  return text ? splitInstructionString(text) : [];
}

/** Names of the method's HowToSections, for ingredient matching. */
export function sectionNames(v: unknown): string[] {
  if (!v || typeof v !== "object") return [];
  if (Array.isArray(v)) return v.flatMap(sectionNames);
  const o = v as Record<string, unknown>;
  const own = o.itemListElement !== undefined && clean(o.name) ? [clean(o.name)] : [];
  return [...own, ...sectionNames(o.itemListElement)];
}

const norm = (s: string) => s.toLowerCase()
  .replace(/^[-•*]\s*/, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .replace(/\s+/g, " ").trim();

const isHeading = (line: string, known: Set<string>) => {
  const t = line.replace(/:$/, "").trim();
  if (t.length < 3 || t.length > 56) return null;
  if (/[.!?]$/.test(t)) return null;
  if (known.has(norm(t))) return t;
  // Bare component name on the page ("Cake", "Frosting") for a known
  // "For the cake" method section.
  if (known.has(norm(`for the ${t}`))) return `For the ${t}`;
  // Ingredient heading plural vs method singular ("The Toppings"
  // over "The Topping" steps): same component, canonical singular.
  const singular = t.replace(/s$/i, "");
  if (singular !== t && (known.has(norm(singular))
      || known.has(norm(`for the ${singular}`))
      || known.has(norm(`the ${singular.replace(/^the\s+/i, "")}`))))
    return `For the ${singular.replace(/^the\s+/i, "")}`;
  if (/^for (the|a|an)\b/i.test(t) && t.split(/\s+/).length <= 7) return t;
  if (/^(to serve|for serving|to assemble|assembling\b.*)$/i.test(t)
      && t.split(/\s+/).length <= 7) return t;
  // Shared parser: bare common components ("Cake", "Frosting",
  // "Whipped Cream") and "Make the dough" headings, even when the
  // method named no matching section.
  const shared = parseComponentHeading(t);
  if (shared) return shared.label;
  return null;
};

/** Tag flat JSON-LD ingredients with the subsection heading each one
 *  sits under in the page text: "1 cup flour (for the cake)". The
 *  parenthetical is what the ingredient list groups by. Returns the
 *  original list unless at least one subsection was found (a single
 *  component still gets its box) and at least 80% of ingredients
 *  matched the page in order. */
export function segmentIngredients(
  lines: string[], ingredients: string[], knownSections: string[] = [],
): string[] {
  if (ingredients.length < 2 || !lines.length) return ingredients;
  const known = new Set(knownSections.map(norm));
  // "60g" (JSON-LD) vs "60" + "g" (page): split digit/letter joins
  // so both tokenize the same.
  const tokens = (s: string) => norm(s)
    .replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2")
    .split(" ").filter(Boolean);
  const wanted = ingredients.map(tokens);
  const assigned: (string | null)[] = ingredients.map(() => null);
  let next = 0;
  let heading: string | null = null;
  // Drop symbol-only lines (WPRM checkbox "▢" before each row):
  // they break both heading lookahead and ingredient windows.
  const cleanLines = lines.map((l) => l.trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l));
  for (let i = 0; i < cleanLines.length; i++) {
    if (next >= ingredients.length) break;
    const line = cleanLines[i];
    let head = isHeading(line, known);
    // Bare component heading with no method section ("Simple syrup"
    // between Sponge and Whipped Cream): short title-case line
    // directly followed by an amount line, only once the card has
    // already shown a known section heading.
    if (!head && heading
        && line.split(/\s+/).length <= 4 && line.length <= 40
        && /^[A-Z][\p{L}\s&'-]*$/u.test(line)
        && /^[\d½⅓⅔¼¾⅛]/.test(cleanLines[i + 1] ?? ""))
      head = line;
    if (head) { heading = head; continue; }
    const wt = wanted[next];
    if (!wt.length) continue;
    // WP Recipe Maker splits amount / unit / name over separate
    // lines ("60", "g", "Whole milk (1/4 cup)"), and prep notes get
    // their own line too ("55", "g", "unsalted butter", "melted"),
    // so match against a window of up to five consecutive lines
    // joined. Page lines also add gram weights the JSON-LD omits,
    // so match when the ingredient's tokens appear in order. A
    // too-narrow window stalls sequential matching on that row and
    // every later ingredient goes unmatched (pineapple buns bug).
    for (let span = 1; span <= 5 && i + span <= cleanLines.length; span++) {
      const nt = tokens(cleanLines.slice(i, i + span).join(" "));
      let wi = 0;
      for (const t of nt) if (t === wt[wi]) wi++;
      if (wi === wt.length && nt.length <= wt.length + 5) {
        assigned[next] = heading;
        next++;
        i += span - 1;
        break;
      }
      // A longer window only helps while tokens are still matching.
      if (wi === 0) break;
    }
  }
  const matched = next;
  const distinct = new Set(assigned.filter(Boolean));
  if (matched < Math.ceil(ingredients.length * 0.8) || distinct.size < 1)
    return ingredients;
  return ingredients.map((ing, i) => {
    const h = assigned[i];
    // Already tagged only if the qualifier itself is present — an
    // ingredient named like its component ("600ml Whipped Cream")
    // still needs its tag.
    if (!h || ing.toLowerCase().includes(`(${h.toLowerCase()})`)
        || ing.toLowerCase().includes(`(for the ${h.replace(/^for the /i, "").toLowerCase()})`))
      return ing;
    const label = h.charAt(0).toLowerCase() + h.slice(1);
    if (/^(assembly|assembling|finishing|decorating)\b/.test(label))
      return `${ing} (${label})`;
    return `${ing} (${label.startsWith("for ") ? label : `for the ${h.replace(/^the\s+/i, "")}`})`;
  });
}

/** A method step's component heading, when extraction prefixed one:
 *  "For the Earl Grey Cake: preheat…" -> { label: "For the Earl Grey
 *  Cake", text: "preheat…" }; "Assembling the Cake: cut…", "Make the
 *  frosting: beat…" and bare "Frosting: beat…" likewise (shared
 *  parser, audit item 25). Plain steps return null — "Bake: 25
 *  minutes" is not a component. A standalone heading line returns
 *  its label with empty text so grouping can preserve it. */
export function methodHeading(step: string):
  { label: string; text: string } | null {
  const split = splitHeadingPrefix(step);
  if (split)
    return { label: split.heading.label,
      text: split.text.charAt(0).toUpperCase() + split.text.slice(1) };
  const alone = parseComponentHeading(step, { allowDecoratedBare: true });
  if (alone && step.trim().split(/\s+/).length <= 7)
    return { label: alone.label, text: "" };
  return null;
}

/** Group method steps into component boxes. A headed step starts a
 *  new box; unheaded steps continue the current one. A standalone
 *  heading (including a trailing/unmatched one) starts its box so
 *  the component is preserved instead of dropped; following steps
 *  land in it, and an unmatched heading stays as a visible row. Row indexes are global so step
 *  numbering runs 1..N across boxes. A single component still gets
 *  its one labelled box. */
export function groupMethodSteps(steps: string[]):
  { label: string | null; rows: { text: string; raw: string; i: number }[] }[] {
  const groups: { label: string | null;
    rows: { text: string; raw: string; i: number }[] }[] = [];
  let pendingHeading: { text: string; raw: string; i: number } | null = null;
  const flushPending = () => {
    // Unmatched/trailing heading: keep it as a visible row in its
    // box (never an empty group — renderers read rows[0]).
    const last = groups[groups.length - 1];
    if (pendingHeading && last && !last.rows.length)
      last.rows.push(pendingHeading);
    pendingHeading = null;
  };
  steps.forEach((raw, i) => {
    const head = methodHeading(raw);
    const last = groups[groups.length - 1];
    if (head && !head.text) {
      // Standalone heading: open its box (unless already in it).
      flushPending();
      if (!last || last.label !== head.label)
        groups.push({ label: head.label, rows: [] });
      pendingHeading = { text: head.label, raw, i };
      return;
    }
    pendingHeading = null;
    const label = head ? head.label : last?.label ?? null;
    const row = { text: head ? head.text : raw, raw, i };
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  });
  flushPending();
  return groups;
}

/** Component labels named by flat method steps ("To make the cake:"
 *  -> "For the cake"), for matching ingredient subsections. */
export function methodSectionNames(method: string[]): string[] {
  return [...new Set(method
    .map((step) => methodHeading(step)?.label)
    .filter(Boolean) as string[])];
}

/** Decode HTML entities left by recipe partners / JSON-LD / captions
 *  ("don&#39;t", "butter &amp; sugar", "it&#8217;s", "&frac12; cup",
 *  double-encoded "&amp;#8217;"). Unknown entities are left as-is;
 *  invalid code points never throw. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ",
  ensp: " ", emsp: " ", thinsp: "\u2009", shy: "",
  rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c",
  sbquo: "\u201a", bdquo: "\u201e", prime: "\u2032", Prime: "\u2033",
  hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", minus: "\u2212",
  deg: "\u00b0", plusmn: "\u00b1", times: "\u00d7", divide: "\u00f7",
  frac12: "\u00bd", frac13: "\u2153", frac14: "\u00bc",
  frac15: "\u2155", frac16: "\u2159", frac18: "\u215b",
  frac23: "\u2154", frac25: "\u2156", frac34: "\u00be",
  frac35: "\u2157", frac38: "\u215c", frac45: "\u2158",
  frac56: "\u215a", frac58: "\u215d", frac78: "\u215e",
  sup1: "\u00b9", sup2: "\u00b2", sup3: "\u00b3",
  copy: "\u00a9", reg: "\u00ae", trade: "\u2122",
  cent: "\u00a2", pound: "\u00a3", euro: "\u20ac", yen: "\u00a5",
  curren: "\u00a4", sect: "\u00a7", para: "\u00b6", middot: "\u00b7",
  bull: "\u2022", dagger: "\u2020", Dagger: "\u2021", permil: "\u2030",
  laquo: "\u00ab", raquo: "\u00bb", iexcl: "\u00a1", iquest: "\u00bf",
  agrave: "\u00e0", aacute: "\u00e1", acirc: "\u00e2", atilde: "\u00e3",
  auml: "\u00e4", aring: "\u00e5", aelig: "\u00e6", ccedil: "\u00e7",
  egrave: "\u00e8", eacute: "\u00e9", ecirc: "\u00ea", euml: "\u00eb",
  igrave: "\u00ec", iacute: "\u00ed", icirc: "\u00ee", iuml: "\u00ef",
  ntilde: "\u00f1", ograve: "\u00f2", oacute: "\u00f3", ocirc: "\u00f4",
  otilde: "\u00f5", ouml: "\u00f6", oslash: "\u00f8", ugrave: "\u00f9",
  uacute: "\u00fa", ucirc: "\u00fb", uuml: "\u00fc", yacute: "\u00fd",
  yuml: "\u00ff", Agrave: "\u00c0", Aacute: "\u00c1", Acirc: "\u00c2",
  Atilde: "\u00c3", Auml: "\u00c4", Aring: "\u00c5", AElig: "\u00c6",
  Ccedil: "\u00c7", Egrave: "\u00c8", Eacute: "\u00c9", Ecirc: "\u00ca",
  Euml: "\u00cb", Igrave: "\u00cc", Iacute: "\u00cd", Icirc: "\u00ce",
  Iuml: "\u00cf", Ntilde: "\u00d1", Ograve: "\u00d2", Oacute: "\u00d3",
  Ocirc: "\u00d4", Otilde: "\u00d5", Ouml: "\u00d6", Oslash: "\u00d8",
  Ugrave: "\u00d9", Uacute: "\u00da", Ucirc: "\u00db", Uuml: "\u00dc",
  Yacute: "\u00dd", szlig: "\u00df", oelig: "\u0153", OElig: "\u0152",
  scaron: "\u0161", Scaron: "\u0160", zcaron: "\u017e", Zcaron: "\u017d",
  fnof: "\u0192", circ: "\u02c6", tilde: "\u02dc",
  alpha: "\u03b1", beta: "\u03b2", gamma: "\u03b3", delta: "\u03b4",
  epsilon: "\u03b5", theta: "\u03b8", lambda: "\u03bb", mu: "\u03bc",
  pi: "\u03c0", sigma: "\u03c3", tau: "\u03c4", phi: "\u03c6",
  omega: "\u03c9", Alpha: "\u0391", Beta: "\u0392", Gamma: "\u0393",
  Delta: "\u0394", Theta: "\u0398", Lambda: "\u039b", Pi: "\u03a0",
  Sigma: "\u03a3", Phi: "\u03a6", Omega: "\u03a9",
  infin: "\u221e", ne: "\u2260", le: "\u2264", ge: "\u2265",
  asymp: "\u2248", equiv: "\u2261", radic: "\u221a", sum: "\u2211",
  prod: "\u220f", int: "\u222b", part: "\u2202", nabla: "\u2207",
  larr: "\u2190", uarr: "\u2191", rarr: "\u2192", darr: "\u2193",
  harr: "\u2194", hearts: "\u2665", star: "\u2605", check: "\u2713",
};
const fromCodePoint = (n: number, fallback: string) =>
  Number.isInteger(n) && n > 0 && n <= 0x10ffff
    && !(n >= 0xd800 && n <= 0xdfff)
    ? String.fromCodePoint(n) : fallback;
function decodeOnce(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?/gi,
      (m, h) => fromCodePoint(parseInt(h, 16), m))
    .replace(/&#(\d+);?/g,
      (m, d) => fromCodePoint(parseInt(d, 10), m))
    .replace(/&([A-Za-z][A-Za-z0-9]+);/g,
      (m, name) => NAMED_ENTITIES[name]
        ?? NAMED_ENTITIES[name.toLowerCase()] ?? m)
    // Semicolon-less forms partners emit ("fish &amp chips"); only
    // known names, and only before a non-word character.
    .replace(/&(amp|quot|apos|lt|gt|nbsp|copy|reg|deg)(?![A-Za-z0-9])/gi,
      (_, name) => NAMED_ENTITIES[name.toLowerCase()]);
}
export function decodeEntities(v: string): string {
  if (!v || !v.includes("&")) return v;
  let out = v;
  // Double-encoded partner text ("&amp;#8217;") needs a second pass;
  // cap it so literal entity examples cannot loop.
  for (let i = 0; i < 3; i++) {
    const next = decodeOnce(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Decode entities in every string of an extracted/stored recipe
 *  (title, summary, ingredients, detail, method, tools, tags…).
 *  Data URLs are left untouched. Reprocessing on read fixes recipes
 *  stored before decoding existed, without a migration. */
export function decodeEntitiesDeep<T>(value: T): T {
  if (typeof value === "string")
    return (value.startsWith("data:") ? value
      : decodeEntities(value)) as T;
  if (Array.isArray(value))
    return value.map((v) => decodeEntitiesDeep(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = decodeEntitiesDeep(v);
    return out as T;
  }
  return value;
}

/** schema.org duration -> labelled card time. Handles full ISO
 *  durations ("P0Y0M0DT2H10M0.000S" from Food Network), including
 *  ISO weeks ("P2W" = 14 days, "P1W2D"). The label is preserved as
 *  given: cookTime is "cook", never relabelled "bake" (audit item
 *  46) — a stovetop custard does not bake. Never guessed. */
export function labelledDuration(
  value: unknown, label: "total" | "bake" | "cook" | "prep"): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const iso = raw.match(
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (iso && iso.slice(1).some(Boolean)) {
    const mins = Math.round(
      parseFloat(iso[1] ?? "0") * 365 * 24 * 60
      + parseFloat(iso[2] ?? "0") * 30 * 24 * 60
      + parseFloat(iso[3] ?? "0") * 7 * 24 * 60
      + parseFloat(iso[4] ?? "0") * 24 * 60
      + parseFloat(iso[5] ?? "0") * 60
      + parseFloat(iso[6] ?? "0")
      + parseFloat(iso[7] ?? "0") / 60);
    if (!mins) return null;
    const hours = Math.floor(mins / 60);
    const rest = mins % 60;
    const duration = hours
      ? (rest ? `${hours} hr ${rest} min` : `${hours} hr`)
      : `${rest} min`;
    return `${duration} ${label}`;
  }
  return /\b(total|bake|baking|cook|prep)\b/i.test(raw) ? raw : `${raw} ${label}`;
}

/** Card time from a JSON-LD recipe's duration fields, labels intact:
 *  totalTime wins, then cookTime as "cook" (not "bake"), then
 *  prepTime. Import route should call this instead of chaining
 *  labelledDuration(..., "bake") for cookTime. */
export function recipeTimeText(ld: {
  totalTime?: unknown; cookTime?: unknown; prepTime?: unknown;
} | null | undefined): string | null {
  if (!ld) return null;
  return labelledDuration(ld.totalTime, "total")
    ?? labelledDuration(ld.cookTime, "cook")
    ?? labelledDuration(ld.prepTime, "prep");
}
