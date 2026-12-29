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
  if (/^for (the|a|an)\b/i.test(t) && t.split(/\s+/).length <= 7) return t;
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
