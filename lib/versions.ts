/** Versions = the same exact item, nothing broader.
 *
 *  Broad labels ("Chocolate chip cookies", "Pumpkin bakes") used to
 *  collapse distinct bakes into one card with a "5 versions" badge.
 *  Now two recipes are versions of each other only when their titles
 *  name the same item: same words, any order, punctuation ignored —
 *  "Miso Brown Butter Chocolate Chip Cookies" and "Brown Butter
 *  Miso Chocolate Chip Cookies" group; a pumpkin muffin and a
 *  pumpkin cookie never do. */

export function versionKey(title: string): string {
  return title.toLowerCase()
    .replace(/['’-]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .sort()
    .join(" ");
}

/** Group recipes into version cards, preserving first-seen order. */
export function groupVersions<T extends { title: string }>(recipes: T[]): T[][] {
  const m = new Map<string, T[]>();
  for (const r of recipes) {
    const k = versionKey(r.title);
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m.values()];
}

export const sameItem = (a: { title: string }, b: { title: string }) =>
  versionKey(a.title) === versionKey(b.title);
