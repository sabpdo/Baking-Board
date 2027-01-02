/** Versions = the same exact item, nothing broader.
 *
 *  Broad labels ("Chocolate chip cookies", "Pumpkin bakes") used to
 *  collapse distinct bakes into one card with a "5 versions" badge.
 *  Now two recipes are versions of each other only when their titles
 *  name the same item: same words, any order, punctuation ignored —
 *  "Miso Brown Butter Chocolate Chip Cookies" and "Brown Butter
 *  Miso Chocolate Chip Cookies" group; a pumpkin muffin and a
 *  pumpkin cookie never do.
 *
 *  Audit item 29: accents fold ("Crème Brûlée" = "Creme Brulee") and
 *  singular/plural folds conservatively ("Cookie" = "Cookies",
 *  "Brownie" = "Brownies") — but only number folds, never words:
 *  an extra word still makes a different item. */

/** Words whose plural is just +s on an -ie ending. */
const IE_PLURALS = new Set([
  "cookie", "brownie", "blondie", "pie", "smoothie", "veggie",
  "auntie", "foodie",
]);
/** Never singularize these (mass nouns / false plurals). */
const KEEP_S = new Set([
  "hummus", "couscous", "molasses", "glass", "swiss", "business",
  "series", "species", "oats", "grits", "greens", "sweets",
]);

function singular(word: string): string {
  if (word.length <= 3 || KEEP_S.has(word)) return word;
  if (word.endsWith("ies")) {
    const ieStem = word.slice(0, -1); // cookies -> cookie
    if (IE_PLURALS.has(ieStem)) return ieStem;
    return word.slice(0, -3) + "y"; // berries -> berry
  }
  if (word.endsWith("ves")) return word.slice(0, -3) + "f"; // loaves -> loaf
  if (/(ches|shes|sses|xes|zes|oes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !/(ss|us|is)$/.test(word))
    return word.slice(0, -1); // cakes -> cake, scones -> scone
  return word;
}

/** Fold accents and ligatures to plain letters; non-Latin scripts
 *  (CJK, Cyrillic…) are kept as-is so distinct titles never collapse
 *  to an empty key. */
function foldAccents(s: string): string {
  return s
    .replace(/æ/g, "ae").replace(/œ/g, "oe").replace(/ß/g, "ss")
    .replace(/ø/g, "o").replace(/đ/g, "d").replace(/ł/g, "l")
    .replace(/þ/g, "th").replace(/ð/g, "d")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** Compounds written open or closed are the same item. */
const COMPOUNDS: Record<string, string> = {
  "cut out": "cutout", "no chill": "nochill", "one bowl": "onebowl",
  "small batch": "smallbatch", "gluten free": "glutenfree",
};

export function versionKey(title: string): string {
  let folded = foldAccents(title.toLowerCase())
    .replace(/['’]s\b/g, "") // Mom's -> mom (not moms -> mom anyway)
    .replace(/['’-]/g, ""); // cut-out = cutout, baker's = bakers
  for (const [open, closed] of Object.entries(COMPOUNDS))
    folded = folded.replace(new RegExp(`\\b${open}\\b`, "g"), closed);
  return folded
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean)
    .map(singular)
    .sort()
    .join(" ");
}

/** Group recipes into version cards, preserving first-seen order. */
export function groupVersions<T extends { title: string }>(recipes: T[]): T[][] {
  const m = new Map<string, T[]>();
  for (const r of recipes) {
    const k = versionKey(r.title);
    const group = m.get(k);
    if (group) group.push(r);
    else m.set(k, [r]);
  }
  return [...m.values()];
}

export const sameItem = (a: { title: string }, b: { title: string }) =>
  versionKey(a.title) === versionKey(b.title);
