import { extractTools } from "./recipe-tools.ts";
import { decodeEntities } from "./import-sections.ts";

/** Parse pasted/OCR'd recipe text into title, ingredients, method.
 *
 *  Heading handling (the "funny headings" fix): section subheadings
 *  like "For the Earl Grey milk:" used to land in the ingredient list
 *  as amount-less lines, and "Make the frosting" became a method
 *  step. Now a subheading becomes context instead — ingredients get
 *  "(for the frosting)" appended so amounts still parse first, and a
 *  method subheading prefixes the next step. Trailing sections
 *  (Notes, Tips, Storage, Nutrition…) end the recipe instead of
 *  becoming steps, and junk first lines (Jump to Recipe, Print,
 *  servings/time lines) are never taken as the title. */

const ING_HEADING = /^(ingredients?|what you(?:'ll| will) need|you(?:'ll| will) need)\s*:?$/i;
const STEP_HEADING = /^(instructions?|method|directions?|preparation|steps?|how to make(?: it)?)\s*:?$/i;
const END_HEADING = /^(notes?|tips?|storage|nutrition(?: facts)?|equipment|substitutions?|variations?|faq|recipe notes?)\s*:?$/i;
const JUNK_TITLE = /^(jump to recipe|print( recipe)?|pin( recipe)?|save recipe|share|ingredients?|instructions?|method|directions?)\s*:?$/i;
const META_LINE = /^(prep|cook|bake|total|yield|serves|makes|servings?|course|cuisine|author)\b.*[:\-–]/i;
const AMOUNT_START = /^[\d½⅓⅔¼¾⅛⅜⅝⅞]|^(a|an|one|two|three|half|pinch|dash)\b/i;

/** A subheading inside a section: "For the frosting:", "Earl Grey
 *  Milk", "Make the cake". Short, no amount, no sentence punctuation
 *  (a trailing colon is fine), and not a full instruction. */
function subheading(line: string): string | null {
  const t = line.replace(/:$/, "").trim();
  if (t.length < 3 || t.length > 48) return null;
  if (AMOUNT_START.test(t)) return null;
  if (/[.!?]$/.test(t)) return null;
  if (/^for (the|a|an)\b/i.test(t)) return t;
  if (/^(make|prepare|assemble|finish)\b/i.test(t) && t.split(/\s+/).length <= 6) return t;
  // Title-case-ish short line ending with a colon in the source.
  if (line.endsWith(":") && t.split(/\s+/).length <= 6) return t;
  return null;
}

/** Component named by an ingredient line's parenthetical:
 *  "1 cup butter (for the frosting)" -> "frosting";
 *  "2 tea bags (for the Earl Grey milk)" -> "Earl Grey milk".
 *  Non-component parentheticals (optional, room temperature) -> null. */
export function componentOfIngredientLine(line: string): string | null {
  const m = line.match(/\((?:for\s+)?(?:the\s+)?([^)]+)\)\s*$/i);
  if (!m) return null;
  const c = m[1].trim();
  // Alt-measure parentheticals ("(1/4 cup)", "(13oz)", "(250g)") are
  // amounts, never components — treating them as boxes split every
  // ingredient into its own "For the 1/4 cup" group (Strawberry
  // Shortcake). Component names are words only.
  if (!c || c.split(/\s+/).length > 4 || /\d/.test(c) ||
    !/^[\p{L}][\p{L}\s&'-]*$/u.test(c) ||
    /optional|room|temperature|prepared|divided|plus|more|taste/i.test(c)) return null;
  return c;
}

export function parsePastedRecipe(text: string):
  { title: string; ingredients: string[]; method: string[];
    components: string[]; ingredientComponents: (string | null)[];
    tools: string[] } {
  const lines = decodeEntities(text).split("\n").map((l) => l.trim()).filter(Boolean);
  const firstSection = lines.findIndex((l) => ING_HEADING.test(l) || STEP_HEADING.test(l));
  const titleLine = lines.slice(0, firstSection >= 0 ? firstSection : lines.length)
    .find((l) =>
      !JUNK_TITLE.test(l) && !META_LINE.test(l) && !/^https?:\/\//i.test(l) &&
      !AMOUNT_START.test(l));
  const title = (titleLine ?? "Imported recipe").slice(0, 90);

  const ingAt = lines.findIndex((l) => ING_HEADING.test(l));
  const stepAt = lines.findIndex((l) => STEP_HEADING.test(l));
  const looksIng = (l: string) => /^([\d½⅓⅔¼¾⅛]|[-•*])/.test(l) && l.length < 90;

  let rawIngredients: string[] = [], rawMethod: string[] = [];
  if (ingAt >= 0 || stepAt >= 0) {
    const ingEnd = stepAt > ingAt ? stepAt : lines.length;
    if (ingAt >= 0) rawIngredients = lines.slice(ingAt + 1, ingEnd);
    if (stepAt >= 0) rawMethod = lines.slice(stepAt + 1);
  } else {
    const body = lines.filter((l) => l !== titleLine);
    rawIngredients = body.filter(looksIng);
    rawMethod = body.filter((l) => !looksIng(l) && l.length > 40);
  }

  const ingredients: string[] = [];
  const ingredientComponents: (string | null)[] = [];
  let group: string | null = null;
  for (const raw of rawIngredients) {
    const line = raw.replace(/^[-•*]\s*/, "");
    if (END_HEADING.test(line) || STEP_HEADING.test(line)) break;
    if (ING_HEADING.test(line)) continue;
    const head = subheading(line);
    if (head) { group = head.replace(/^for\s+/i, "for "); continue; }
    ingredients.push(group && !line.toLowerCase().includes(group.toLowerCase())
      ? `${line} (${group.charAt(0).toLowerCase()}${group.slice(1)})`
      : line);
    ingredientComponents.push(
      group ? group.replace(/^for\s+(the\s+)?/i, "") : componentOfIngredientLine(line));
  }

  const method: string[] = [];
  let prefix: string | null = null;
  for (const raw of rawMethod) {
    const line = raw.replace(/^\d+[.)]\s*/, "");
    if (END_HEADING.test(line)) break;
    if (STEP_HEADING.test(line)) continue;
    const head = subheading(line);
    if (head && !AMOUNT_START.test(line)) { prefix = head; continue; }
    method.push(prefix ? `${prefix}: ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line);
    prefix = null;
  }

  const components = [...new Set(ingredientComponents.filter(Boolean) as string[])];
  return { title, ingredients, method, components, ingredientComponents,
    tools: extractTools({ lines, method }) };
}
