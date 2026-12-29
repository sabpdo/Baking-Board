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

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** Flatten recipeInstructions, segmenting HowToSections. */
export function methodFromInstructions(v: unknown): string[] {
  if (!v) return [];
  if (typeof v === "string") return v.trim() ? [clean(v)] : [];
  if (Array.isArray(v)) return v.flatMap(methodFromInstructions);
  if (typeof v !== "object") return [];
  const o = v as Record<string, unknown>;
  const steps = o.itemListElement;
  if (steps !== undefined) {
    const inner = methodFromInstructions(steps);
    const name = clean(o.name);
    if (!name || !inner.length) return inner;
    // Section heading prefixes its first step: "For the Earl Grey
    // Cake: preheat the oven…" — segmented, never a step of its own.
    const first = inner[0];
    return [`${name.replace(/:$/, "")}: ${first.charAt(0).toLowerCase()}${first.slice(1)}`,
      ...inner.slice(1)];
  }
  const text = clean(o.text ?? o.name);
  return text ? [text] : [];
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
  if (known.has(norm(`for the ${t}`)))
    return `For the ${t.split(/\s+/).length === 1 ? t.toLowerCase() : t}`;
  if (/^for (the|a|an)\b/i.test(t) && t.split(/\s+/).length <= 7) return t;
  if (/^(to serve|for serving|to assemble|assembling\b.*)$/i.test(t)
      && t.split(/\s+/).length <= 7) return t;
  return null;
};

/** Tag flat JSON-LD ingredients with the subsection heading each one
 *  sits under in the page text: "1 cup flour (for the cake)". The
 *  parenthetical is what the ingredient list groups by. Returns the
 *  original list unless at least two subsections were found and at
 *  least 80% of ingredients matched the page in order. */
export function segmentIngredients(
  lines: string[], ingredients: string[], knownSections: string[] = [],
): string[] {
  if (ingredients.length < 2 || !lines.length) return ingredients;
  const known = new Set(knownSections.map(norm));
  const wanted = ingredients.map(norm);
  const assigned: (string | null)[] = ingredients.map(() => null);
  let next = 0;
  let heading: string | null = null;
  for (const raw of lines) {
    if (next >= ingredients.length) break;
    const line = raw.trim();
    if (!line) continue;
    const head = isHeading(line, known);
    if (head) { heading = head; continue; }
    const n = norm(line);
    const w = wanted[next];
    // Page lines often add gram weights the JSON-LD omits
    // ("3 tbsp (12 g) Earl Grey tea" vs "3 tbsp Earl Grey tea"),
    // so match when the ingredient's tokens appear in order.
    const wt = w ? w.split(" ") : [];
    const nt = n ? n.split(" ") : [];
    let wi = 0;
    for (const t of nt) if (t === wt[wi]) wi++;
    const tokenMatch = wt.length >= 2 && wi === wt.length &&
      nt.length <= wt.length + 5;
    if (n && w && (n === w || tokenMatch ||
        (n.length >= 8 && w.startsWith(n)) ||
        (w.length >= 8 && n.startsWith(w)))) {
      assigned[next] = heading;
      next++;
    }
  }
  const matched = next;
  const distinct = new Set(assigned.filter(Boolean));
  if (matched < Math.ceil(ingredients.length * 0.8) || distinct.size < 2)
    return ingredients;
  return ingredients.map((ing, i) => {
    const h = assigned[i];
    if (!h || ing.toLowerCase().includes(h.toLowerCase())) return ing;
    const label = h.charAt(0).toLowerCase() + h.slice(1);
    return `${ing} (${label.startsWith("for ") ? label : `for the ${label.replace(/^the\s+/i, "")}`})`;
  });
}

/** A method step's component heading, when extraction prefixed one:
 *  "For the Earl Grey Cake: preheat…" -> { label: "For the Earl Grey
 *  Cake", text: "preheat…" }; "Assembling the Cake: cut…" and
 *  "Make the frosting: beat…" likewise. Plain steps return null. */
export function methodHeading(step: string):
  { label: string; text: string } | null {
  const m = step.match(
    /^(For the [^:]{2,60}|Assembling(?:(?: the)? [^:]{2,50})?|Assembly|To (?:make|prepare) the [^:]{2,60}|To (?:assemble|finish)(?:(?: the)? [^:]{2,50})?|(?:Make|Prepare) the [^:]{2,60}|Finish(?:ing)?(?:(?: the)? [^:]{2,50})?):\s+/i);
  if (!m) return null;
  const label = m[1].trim();
  // "Make the frosting" / "To make the cake" read as a component box
  // titled like the ingredient boxes; assembly/finishing keep the
  // source's own heading.
  const shown = /^(?:to )?(?:make|prepare) the /i.test(label)
    ? `For the ${label.replace(/^(?:to )?(?:make|prepare) the /i, "")}`
    : label;
  const rest = step.slice(m[0].length);
  return { label: shown,
    text: rest.charAt(0).toUpperCase() + rest.slice(1) };
}

/** Group method steps into component boxes. A headed step starts a
 *  new box; unheaded steps continue the current one. Row indexes are
 *  global so step numbering runs 1..N across boxes. */
export function groupMethodSteps(steps: string[]):
  { label: string | null; rows: { text: string; raw: string; i: number }[] }[] {
  const groups: { label: string | null;
    rows: { text: string; raw: string; i: number }[] }[] = [];
  steps.forEach((raw, i) => {
    const head = methodHeading(raw);
    const last = groups[groups.length - 1];
    const label = head ? head.label : last?.label ?? null;
    const row = { text: head ? head.text : raw, raw, i };
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  });
  return groups;
}

/** Component labels named by flat method steps ("To make the cake:"
 *  -> "For the cake"), for matching ingredient subsections. */
export function methodSectionNames(method: string[]): string[] {
  return [...new Set(method
    .map((step) => methodHeading(step)?.label)
    .filter(Boolean) as string[])];
}

/** Decode HTML entities left in JSON-LD strings ("don&#39;t",
 *  "butter &amp; sugar", "it&#8217;s"). */
export function decodeEntities(v: string): string {
  const named: Record<string, string> = {
    amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ",
    rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c",
    hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", deg: "\u00b0",
    frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be", times: "\u00d7",
  };
  return v
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => named[name.toLowerCase()] ?? m);
}

/** schema.org duration -> labelled card time. Handles full ISO
 *  durations ("P0Y0M0DT2H10M0.000S" from Food Network). Total stays
 *  total; cook-only is bake, prep-only is prep. Never guessed. */
export function labelledDuration(
  value: unknown, label: "total" | "bake" | "prep"): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const iso = raw.match(
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (iso && iso.slice(1).some(Boolean)) {
    const mins = Math.round(
      parseFloat(iso[4] ?? "0") * 24 * 60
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
