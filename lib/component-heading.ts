/** Shared component-heading parser (audit item 25).
 *
 *  One place decides whether a line names a recipe component, so the
 *  pasted-text parser, the extractor normalizer and the JSON-LD
 *  importer segment the same way:
 *   - "For the frosting" / "For the Earl Grey milk:" -> frosting…
 *   - "Make the dough" / "To make the cake"          -> dough / cake
 *   - bare "Cake" / "Frosting" / "Whipped Cream"     -> that component
 *     (only for known/common component names, or a caller-supplied
 *     known list, or a decorated caption heading — a bare unknown
 *     word like "Salt" is an ingredient, not a heading)
 *   - "Assembling the Cake" / "To finish" keep their own label.
 *  Generic section names (Ingredients, Method, Notes…), amounts and
 *  sentences are never component headings. Nothing is invented: a
 *  heading is only reported when the source actually wrote one. */

export interface ComponentHeading {
  /** Component name as written, e.g. "frosting", "Earl Grey milk". */
  component: string;
  /** Canonical box label, e.g. "For the frosting", "Assembling". */
  label: string;
  kind: "component" | "assembly" | "finishing";
  /** The heading text with decoration/colon stripped. */
  raw: string;
}

const GENERIC = /^(ingredients?|instructions?|method|directions?|steps?|notes?|tips?|equipment|tools?|yield|serves?|makes|prep|cook|bake|total|time|for serving|to serve|preparation|how to make( it)?|what you(?:'ll| will) need|you(?:'ll| will) need)$/i;
const AMOUNT_START = /^[\d½⅓⅔¼¾⅛⅜⅝⅞]|^(a|an|one|two|three|half|pinch|dash)\b/i;
const VERB_START = /^(mix|whisk|beat|bake|add|pour|stir|fold|heat|preheat|combine|place|transfer|let|cool|chill|roll|cut|brush|frost|top|serve|repeat|continue|remove|set|bring|reduce|simmer|boil|melt|grease|line|sprinkle|dust|spread|layer|stack|slice|dip|coat|knead|rest|cover|refrigerate|freeze)\b/i;

/** Bare names that are components on their own, no colon needed. */
export const COMMON_COMPONENTS = new Set([
  "cake", "frosting", "icing", "glaze", "filling", "dough", "batter",
  "crust", "crumb", "topping", "toppings", "sauce", "syrup", "soak",
  "sponge", "meringue", "ganache", "custard", "curd", "cream",
  "whipped cream", "buttercream", "streusel", "crumble", "base",
  "shell", "layers", "layer", "assembly", "assembling", "finishing",
  "decorating", "egg wash", "simple syrup", "milk soak", "crumb coat",
  "tangzhong", "preferment", "starter", "levain", "poolish", "biga",
]);

const normKey = (s: string) => s.toLowerCase()
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim()
  .replace(/^(for|make|prepare|to make|to prepare) (the |a |an )?/, "")
  .replace(/^the /, "");

/** Strip caption decoration: emoji, bullets, dashes, trailing colon. */
export function undecorateHeading(line: string): string {
  return line
    .replace(/^[\s\-•*·—–_~✨⭐🌟💛🧁🍰🎂🥐🍪🍩🍮🍯🥛🧈🥚🍫🍓🍋🥥🍵☕️#]+/u, "")
    .replace(/[\s\-•*·—–_~✨⭐🌟💛🧁🍰🎂🥐🍪🍩🍮🍯🥛🧈🥚🍫🍓🍋🥥🍵☕️:：]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

const boxLabel = (component: string, kind: ComponentHeading["kind"]) =>
  kind === "component" ? `For the ${component}` : component;

/**
 * Parse one line as a component heading, or null.
 * `known` = component names already established elsewhere in the
 * recipe (method sections, detail tags): a bare line matching one
 * (singular/plural-insensitive) is a heading even if uncommon.
 * `allowDecoratedBare` (caption imports): a short title-case line
 * with a colon/emoji signal counts, e.g. "Milk soak:".
 */
export function parseComponentHeading(
  rawLine: string,
  opts: { known?: Iterable<string>; allowDecoratedBare?: boolean } = {},
): ComponentHeading | null {
  const hadColon = /[:：]\s*$/.test(rawLine.trim());
  const t = undecorateHeading(rawLine);
  if (t.length < 3 || t.length > 56) return null;
  if (AMOUNT_START.test(t) || /[.!?]$/.test(t)) return null;
  if (GENERIC.test(t)) return null;
  const words = t.split(/\s+/);
  const make = (component: string, kind: ComponentHeading["kind"] = "component"):
    ComponentHeading => ({ component, label: boxLabel(component, kind), kind, raw: t });

  // Assembly / finishing keep the source's own heading.
  if (/^(assembl\w*|assembly)\b/i.test(t) && words.length <= 6)
    return make(t, "assembly");
  if (/^(finish\w*|decorat\w*|to (?:assemble|finish))\b/i.test(t) && words.length <= 6)
    return make(t, /assemble/i.test(t) ? "assembly" : "finishing");
  if (/^for (the|a|an)\b/i.test(t) && words.length <= 7)
    return make(t.replace(/^for\s+(the\s+|a\s+|an\s+)?/i, ""));
  if (/^(?:to )?(?:make|prepare)\s+(?:the\s+|a\s+|an\s+)?/i.test(t) && words.length <= 7)
    return make(t.replace(/^(?:to )?(?:make|prepare)\s+(?:the\s+|a\s+|an\s+)?/i, ""));

  // Bare heading: known component, common component, or (caption
  // style) a decorated short title-case line.
  const key = normKey(t);
  const singular = key.replace(/s$/, "");
  const knownKeys = new Set<string>();
  for (const k of opts.known ?? []) {
    const nk = normKey(k);
    knownKeys.add(nk); knownKeys.add(nk.replace(/s$/, ""));
  }
  if (words.length <= 5 && (knownKeys.has(key) || knownKeys.has(singular)
      || COMMON_COMPONENTS.has(key) || COMMON_COMPONENTS.has(singular))) {
    if (/^(assembly|assembling)$/i.test(t)) return make(t, "assembly");
    if (/^(finishing|decorating)$/i.test(t)) return make(t, "finishing");
    return make(t.replace(/^the\s+/i, ""));
  }
  const decorated = hadColon || rawLine.trim() !== t;
  if (opts.allowDecoratedBare && decorated && words.length <= 5
      && !VERB_START.test(t) && /^[A-Z]/.test(words[0])
      && words.every((w) => /^[\p{L}][\p{L}'-]*$/u.test(w)
        || /^(and|of|the|with|&)$/i.test(w)))
    return make(t.replace(/^the\s+/i, ""));
  // Colon-terminated short line in a section the caller is already
  // segmenting ("Earl Grey Milk:") — only when caller opted in via
  // allowDecoratedBare, handled above.
  return null;
}

/** Heading prefix of a method step: "Frosting: beat…" / "For the
 *  cake: whisk…" / "Cake — whisk…". Returns heading + step text.
 *  Bare prefixes only count for common/known components, so
 *  "Bake: 25 minutes" and "Note: …" stay plain steps. */
export function splitHeadingPrefix(
  step: string, opts: { known?: Iterable<string> } = {},
): { heading: ComponentHeading; text: string } | null {
  const m = step.match(/^([^:—–]{2,56})[:—–]\s+(.+)$/);
  if (!m) return null;
  const heading = parseComponentHeading(m[1], opts);
  if (!heading) return null;
  // A "For the X, …" comma form is handled by callers that segment
  // captions; colon/dash here must not swallow a time/temperature.
  if (/^\d/.test(m[2].trim()) && heading.kind === "component"
      && !/^(for|make|prepare|to)\b/i.test(m[1].trim())) return null;
  return { heading, text: m[2].trim() };
}
