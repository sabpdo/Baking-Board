import { cleanIngredient, displayIngredient } from "./ingredients.ts";

export interface StepIngredient {
  amount: string | null;
  name: string;
  /** A made component ("Flour mixture", "Mochi pieces"), shown as-is
   *  with no amount — never "amount not listed". */
  plain?: boolean;
}

type Detail = { amount: string | null; name: string; component?: string | null };

const STOP = new Set(["unsalted", "salted", "large", "medium", "small", "fresh", "dried",
  "ground", "finely", "roughly", "room", "temperature", "optional", "melted", "softened",
  "cold", "warm", "hot", "plus", "more", "for", "prepared", "chilled", "the", "a", "an", "of",
  "to", "taste", "divided", "extra", "reserved", "remaining"]);
/** Heads shared by several different ingredients in one recipe. A bare
 *  mention ("sugar", "flour") must pick the one belonging to the part
 *  of the recipe this step is making, not every match. */
const GENERIC_HEADS = new Set(["sugar", "flour", "cornstarch", "butter", "chocolate",
  "cream", "milk", "oil", "powder", "extract", "cheese", "salt"]);
/** Modifiers that make a bare head mean a different ingredient:
 *  bare "flour" is not rice flour, bare "sugar" is not brown sugar. */
const TYPE_MODIFIERS = new Set(["rice", "glutinous", "almond", "oat", "cake", "bread",
  "pastry", "whole", "wheat", "tapioca", "potato", "brown", "powdered", "confectioner",
  "icing", "caster", "demerara", "muscovado", "white", "dark", "milk", "semi", "bittersweet",
  "unsweetened", "dutch", "heavy", "sour", "cream", "coconut", "olive", "vegetable",
  "canola", "sesame", "baking", "cream"]);
const PURPOSES = ["dusting", "topping", "garnish", "serving", "greasing", "rolling"];

export function normWords(t: string): string[] {
  return t.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)
    .filter(Boolean).map((w) => w.length > 3 && w.endsWith("ies") ? w.slice(0, -3) + "y"
      : w.length > 3 && w.endsWith("es") && !/(cheese|please)$/.test(w) ? w.slice(0, -2)
      : w.length > 3 && w.endsWith("s") && !/(ss|us)$/.test(w) ? w.slice(0, -1) : w);
}

interface Parsed {
  index: number;
  detail: Detail;
  /** Base name with component/purpose qualifiers removed. */
  base: string;
  core: string[];
  head: string;
  /** Component from a qualifier: "granulated sugar (mochi)" -> "mochi". */
  component: string | null;
  /** "cornstarch, for dusting" -> "dusting". */
  purpose: string | null;
  reusable: boolean; // divided / reserved / extra / plus more
  phrases: { phrase: string; score: number }[];
}

function parseIngredient(detail: Detail, index: number): Parsed {
  const raw = detail.name;
  const paren = raw.match(/\(([^)]+)\)/);
  let component: string | null = null;
  // Explicit component (from extraction headings) wins; otherwise a
  // parenthetical qualifier: "(mochi)" / "(for the Earl Grey milk)"
  // name a component — the full phrase, not just its last word, so
  // "Earl Grey milk" is not confused with the milk ingredient.
  // "(optional)" and "(room temperature)" do not.
  const named = detail.component?.trim() ||
    (paren && !/optional|room|temperature|prepared|divided/.test(paren[1].toLowerCase())
      ? paren[1].replace(/^for\s+(the\s+)?/i, "").trim() : "");
  if (named) {
    const words = normWords(named).filter((w) => !STOP.has(w));
    if (words.length && words.length <= 4) component = words.join(" ");
  }
  const purpose = PURPOSES.find((p) =>
    new RegExp(`\\bfor ${p}\\b|\\b${p}\\b[^,]*$`, "i").test(raw)) ?? null;
  const reusable = /\b(divided|reserved|extra|plus more|remaining)\b/i.test(raw);
  // Matchable name: display name minus the parenthetical qualifier, so
  // "granulated sugar (mochi)" never matches on the word "mochi".
  const base = displayIngredient(raw).name.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const core = normWords(cleanIngredient(base)).filter((w) => !STOP.has(w));
  const head = core[core.length - 1] ?? "";
  const phrases: Parsed["phrases"] = [];
  const add = (words: string[], score: number) => {
    const phrase = words.join(" ");
    if (phrase.length >= 3 && !phrases.some((p) => p.phrase === phrase))
      phrases.push({ phrase, score });
  };
  if (!(core.length === 1 && GENERIC_HEADS.has(core[0]))) add(core, 4);
  if (core.length > 2) { add(core.slice(-2), 3); add(core.slice(0, 2), 3); }
  // Distinctive single words: "vanilla" for vanilla extract, "cinnamon"
  // for ground cinnamon. Generic heads are handled separately below.
  for (const w of core)
    if (!GENERIC_HEADS.has(w) && w.length >= 3) add([w], 2);
  return { index, detail, base, core, head, component, purpose, reusable, phrases };
}

/** Component the step itself names, e.g. "For the frosting, ..." or a
 *  step that is plainly making the mochi/filling/dough. */
function stepComponent(text: string, components: Set<string>): string | null {
  const words = normWords(text);
  const joined = " " + words.join(" ") + " ";
  // Full component phrase first ("earl grey milk"), then a step that
  // plainly names the component ("make the frosting", "for the cake").
  for (const c of components) if (joined.includes(" " + c + " ")) return c;
  for (const c of components) {
    const last = c.split(" ").pop()!;
    if (new RegExp(`\\b(make|prepare|for|assemble) (the )?${last}\\b`).test(joined))
      return c;
  }
  return null;
}

/**
 * Ingredients for every step, component-aware.
 *
 * Word matching alone pulls the wrong sugar/flour/cornstarch into a
 * step. Instead each ingredient is assigned to the first step that
 * uses it and then consumed, so later steps only get what is left;
 * bare generic mentions ("sugar", "flour") pick the earliest unused
 * candidate that fits the step's component and purpose (dusting
 * cornstarch vs dough cornstarch); made components ("flour mixture",
 * "dough balls", "mochi pieces") show as themselves, not as their
 * raw ingredients again. Amounts are the listed ones, never guessed.
 */
export function ingredientsForSteps(method: string[], detail: Detail[]): StepIngredient[][] {
  const parsed = detail.map(parseIngredient);
  const components = new Set(parsed.map((p) => p.component).filter(Boolean) as string[]);
  const used = new Set<number>();

  // Cumulative "an earlier step cut something into pieces" prefix,
  // so per-step lookups stay O(1) instead of rescanning the method.
  const cutBefore: boolean[] = [];
  method.forEach((t, i) => {
    cutBefore[i] = (cutBefore[i - 1] ?? false)
      || /\bcut\b[^.]*\bpieces\b/i.test(t);
  });
  return method.map((stepText, stepIndex) => {
    const words = normWords(stepText);
    const text = " " + words.join(" ") + " ";
    const found: { pos: number; item: StepIngredient }[] = [];
    const claimed = new Set<number>(); // ingredient indexes shown this step

    // --- made components: mask them so their raw ingredients do not
    // match again ("flour mixture" is not flour, "mochi pieces" is
    // not the mochi sugar).
    let masked = text;
    const sentenceCase = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
    const addComposite = (label: string, pos: number, span: string) => {
      if (!found.some((f) => f.item.name === label))
        found.push({ pos, item: { amount: null, name: label, plain: true } });
      masked = masked.replace(span, " ".repeat(span.length));
    };
    // Named mixtures: "flour mixture", "butter mixture", "dry mixture".
    for (const m of text.matchAll(/\b([a-z]+) mixture\b/g))
      addComposite(`${sentenceCase(m[1])} mixture`, m.index ?? 0, m[0]);
    // Pieces/balls of a component: "mochi pieces", "dough balls".
    for (const m of text.matchAll(/\b([a-z]+) (pieces|balls?)\b/g)) {
      const knownLead = components.has(m[1]) || m[1] === "dough" ||
        parsed.some((p) => p.core.includes(m[1]));
      if (!knownLead || GENERIC_HEADS.has(m[1])) continue;
      addComposite(`${sentenceCase(m[1])} ${m[2] === "ball" ? "balls" : m[2]}`,
        m.index ?? 0, m[0]);
    }
    // A component being placed/filled with: "place mochi in the
    // center" is the mochi pieces made earlier, not raw ingredients.
    for (const compName of components) {
      const at = masked.indexOf(" " + compName + " ");
      if (at < 0) continue;
      if (!new RegExp(`\\b(place|fill|wrap|spoon|pipe|add)\\b[^.]{0,30}\\b${compName}\\b`).test(text)) continue;
      const cutIntoPieces = stepIndex > 0 && cutBefore[stepIndex - 1];
      addComposite(cutIntoPieces ? `${sentenceCase(compName)} pieces` : sentenceCase(compName),
        at, " " + compName + " ");
    }
    // Dough/batter being worked, shown as itself.
    for (const m of masked.matchAll(/\b(?:(cookie|cake) )?(dough|batter)\b/g)) {
      const before = masked.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
      if (/^ balls?\b/.test(masked.slice((m.index ?? 0) + m[0].length))) continue;
      if (!/\b(scoop|roll|flatten|shape|portion|divide|knead|chill|wrap|pour|spread|rest)( each| the| a)?\s*$/.test(before)) continue;
      addComposite(sentenceCase(m[0].trim()), m.index ?? 0, m[0]);
    }

    const comp = stepComponent(stepText, components);
    const dustingContext = /\b(dust|dusted|dusting|coat|coated)\b/.test(text);
    const toppingContext = /\b(top|topping|sprinkle|garnish|press .* on top)\b/.test(text);
    const amountsInStep = new Set(
      [...stepText.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(g|grams?|ml|cups?|tbsp|tablespoons?|tsp|teaspoons?|oz)\b/g)]
        .map((m) => `${m[1]} ${m[2].replace(/s$/, "")}`));

    const scoreCandidate = (p: Parsed): number => {
      let s = 0;
      if (p.component && comp) s += p.component === comp ? 60 : -60;
      if (p.purpose === "dusting") s += dustingContext ? 80 : -80;
      if (p.purpose === "topping") s += toppingContext ? 80 : -40;
      if (dustingContext && !p.purpose) s -= 10;
      // Bare head: a type modifier the step did not say means this is
      // a different ingredient ("flour" != rice flour).
      for (const w of p.core.slice(0, -1))
        if (TYPE_MODIFIERS.has(w) && !words.includes(w)) s -= 25;
      const amt = (p.detail.amount ?? "").toLowerCase()
        .match(/(\d+(?:\.\d+)?)\s*(g|grams?|ml|cups?|tbsp|tablespoons?|tsp|teaspoons?|oz)\b/);
      if (amt && amountsInStep.has(`${amt[1]} ${amt[2].replace(/s$/, "")}`)) s += 50;
      s -= p.index; // ingredient lists run in step order: earliest left wins
      return s;
    };

    const show = (p: Parsed, pos: number, plain = false) => {
      if (claimed.has(p.index)) return;
      if (!plain && found.some((f) => f.item.amount === p.detail.amount &&
        f.item.name === p.detail.name)) { claimed.add(p.index); return; }
      claimed.add(p.index);
      found.push({ pos, item: plain
        ? { amount: null, plain: true,
            name: p.base.split(",")[0].replace(/^ground /, "") }
        : { amount: p.detail.amount, name: p.detail.name } });
    };

    // --- "both sugars" / "all the flour": every unused one of that head
    for (const m of masked.matchAll(/\b(?:both|all)(?: the)? ([a-z]+)\b/g)) {
      const head = normWords(m[1])[0];
      const group = parsed.filter((p) => p.head === head && !used.has(p.index));
      // Only the contiguous block belonging to this part: stop at the
      // first candidate whose component belongs elsewhere.
      for (const p of group) {
        if (p.component && comp && p.component !== comp) continue;
        show(p, m.index ?? 0); used.add(p.index);
      }
      masked = masked.replace(m[0], " ".repeat(m[0].length));
    }

    // --- specific phrases first (full name, then distinctive words)
    const phraseHits: { p: Parsed; pos: number; score: number }[] = [];
    for (const p of parsed) {
      let best = 0; let pos = -1;
      for (const { phrase, score } of p.phrases) {
        const at = masked.indexOf(" " + phrase + " ");
        if (at >= 0 && score > best) { best = score; pos = at; }
      }
      if (best > 0) phraseHits.push({ p, pos, score: best });
    }
    // A specific hit claims its mention; a weaker hit on the same word
    // (rice flour on bare "flour") is left to the generic pass.
    for (const hit of phraseHits.sort((a, b) => b.score - a.score || a.p.index - b.p.index)) {
      if (claimed.has(hit.p.index)) continue;
      if (!used.has(hit.p.index)) { show(hit.p, hit.pos); used.add(hit.p.index); }
      else if ((hit.p.reusable && /\b(extra|remaining|reserved|fold|add)\b/.test(text)) ||
        /\b(sprinkle|dust|garnish|layer|assemble|spread|press .* on top)\b/.test(text))
        show(hit.p, hit.pos, true); // already counted: name only, no amount again
    }

    // --- bare generic heads: one candidate, the one for this part
    for (const head of GENERIC_HEADS) {
      const at = masked.indexOf(" " + head + " ");
      if (at < 0) continue;
      // Already satisfied by a specific phrase containing this head at
      // this spot ("brown sugar", "white chocolate")?
      const satisfied = phraseHits.some((h) => h.p.head === head && claimed.has(h.p.index) &&
        Math.abs(h.pos - at) < 24);
      if (satisfied) continue;
      const candidates = parsed.filter((p) => p.head === head && !used.has(p.index) &&
        !claimed.has(p.index));
      if (!candidates.length) continue;
      const best = candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a))[0];
      show(best, at); used.add(best.index);
    }

    return found.sort((a, b) => a.pos - b.pos).map((f) => f.item);
  });
}

export function ingredientsForStep(stepIndex: number, method: string[],
  detail: Detail[]): StepIngredient[] {
  return ingredientsForSteps(method, detail)[stepIndex] ?? [];
}
