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
    const name = clean(o.name).replace(/:$/, "");
    if (!name || !inner.length) return inner;
    // Section heading prefixes its first step: "For the Earl Grey
    // Cake: preheat the oven…" — segmented, never a step of its own.
    // Bare component names ("Sponge", "Whipped Cream") get the
    // canonical "For the …" form the method boxes group by;
    // assembly/finishing keep the source's own heading.
    const label = /^(for|assembl|finish|decorat|to\s)/i.test(name)
      || /^(ingredients?|instructions?|method|directions?|steps?)$/i.test(name)
      ? name : `For the ${name}`;
    const first = inner[0];
    return [`${label}: ${first.charAt(0).toLowerCase()}${first.slice(1)}`,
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
  if (known.has(norm(`for the ${t}`))) return `For the ${t}`;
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
  // "60g" (JSON-LD) vs "60" + "g" (page): split digit/letter joins
  // so both tokenize the same.
  const tokens = (s: string) => norm(s)
    .replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2")
    .split(" ").filter(Boolean);
  const wanted = ingredients.map(tokens);
  const assigned: (string | null)[] = ingredients.map(() => null);
  let next = 0;
  let heading: string | null = null;
  const cleanLines = lines.map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < cleanLines.length; i++) {
    if (next >= ingredients.length) break;
    const line = cleanLines[i];
    let head = isHeading(line, known);
    // Bare component heading with no method section ("Simple syrup"
    // between Sponge and Whipped Cream): short title-case line
    // directly followed by an amount line, only once the card has
    // already shown a known section heading.
    if (!head && heading && known.size
        && line.split(/\s+/).length <= 4 && line.length <= 40
        && /^[A-Z][\p{L}\s&'-]*$/u.test(line)
        && /^[\d½⅓⅔¼¾⅛]/.test(cleanLines[i + 1] ?? ""))
      head = line;
    if (head) { heading = head; continue; }
    const wt = wanted[next];
    if (!wt.length) continue;
    // WP Recipe Maker splits amount / unit / name over separate
    // lines ("60", "g", "Whole milk (1/4 cup)"), so match against a
    // window of up to three consecutive lines joined. Page lines
    // also add gram weights the JSON-LD omits, so match when the
    // ingredient's tokens appear in order.
    for (let span = 1; span <= 3 && i + span <= cleanLines.length; span++) {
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
  if (matched < Math.ceil(ingredients.length * 0.8) || distinct.size < 2)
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
