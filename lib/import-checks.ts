/** Missing-field checks for imported/extracted recipes.
 *
 *  After a photo/link/paste import, whatever the source did not show
 *  stays blank — never invented. These checks name the blanks so the
 *  review/edit UI can highlight them for Sabrina to fill from the
 *  photo. Filling a field clears its highlight because the checks
 *  are pure functions of the current draft. */

export type ImportDraftLike = {
  title: string; summary?: string;
  ingredients: string; method: string;
  timeText?: string | null; yieldText?: string | null;
};

export type MissingField = {
  field: "title" | "summary" | "ingredients" | "method" | "time" | "yield";
  message: string;
};

const AMOUNT_RE = /^[\d½⅓⅔¼¾⅛⅜⅝⅞]|^(a|an|one|two|three|half|pinch|dash|handful)\b/i;
const TEMP_RE = /\d{2,3}\s*(?:°\s*)?[FC]\b|\d{2,3}\s*degrees/i;
const OVEN_RE = /\b(bake|roast|broil|preheat|oven)\b/i;
const DURATION_RE = /\d+\s*(?:[-–]\s*\d+\s*)?(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/i;
const TIMED_STEP_RE = /\b(bake|roast|chill|rest|rise|proof|simmer|boil|freeze|marinate)\b/i;

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

/** Ingredient lines with no amount at the front ("flour" instead of
 *  "1 cup flour"). "Salt to taste" is complete as written. */
export function ingredientsMissingAmounts(ingredients: string): string[] {
  return lines(ingredients).filter((l) =>
    !AMOUNT_RE.test(l) && !/\bto taste\b/i.test(l) && !l.endsWith(":"));
}

export function missingImportFields(d: ImportDraftLike): MissingField[] {
  const out: MissingField[] = [];
  const ings = lines(d.ingredients);
  const steps = lines(d.method);
  if (!d.title.trim())
    out.push({ field: "title", message: "Title is missing" });
  if (!(d.summary ?? "").trim())
    out.push({ field: "summary", message: "Summary is missing" });
  if (!ings.length)
    out.push({ field: "ingredients", message: "No ingredients yet" });
  else {
    const noAmount = ingredientsMissingAmounts(d.ingredients);
    if (noAmount.length)
      out.push({ field: "ingredients",
        message: `No amount on: ${noAmount.slice(0, 4).join("; ")}${noAmount.length > 4 ? ` +${noAmount.length - 4} more` : ""}` });
  }
  if (!steps.length)
    out.push({ field: "method", message: "No method steps yet" });
  else {
    if (steps.some((s) => OVEN_RE.test(s)) && !steps.some((s) => TEMP_RE.test(s)))
      out.push({ field: "method",
        message: "Oven temperature is missing — add it only if the source shows it" });
    const untimed = steps.filter((s) => TIMED_STEP_RE.test(s) && !DURATION_RE.test(s));
    if (untimed.length && !steps.some((s) => DURATION_RE.test(s)))
      out.push({ field: "method",
        message: "No times in the steps — add them only if the source shows them" });
  }
  if (!(d.timeText ?? "").trim())
    out.push({ field: "time", message: "Total/prep/bake time is missing" });
  if (!(d.yieldText ?? "").trim())
    out.push({ field: "yield", message: "Yield is missing" });
  return out;
}
