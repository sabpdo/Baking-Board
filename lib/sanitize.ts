import type { Profile, Recipe } from "./types.ts";

/**
 * Pure shape repair for stored/user-supplied recipes and profiles.
 * No Node imports: the same code runs on the server (write + read
 * quarantine) and in the browser (localStorage / API payloads), so a
 * malformed stored object can neither crash a public render nor
 * wedge profile sync with a 500 the client retries forever.
 *
 * Repair, never invent: wrong-typed fields become empty/absent,
 * unusable recipes (no title / no numeric id where one is required)
 * are dropped and counted, and amounts/times/temperatures are only
 * ever copied from the source object, never synthesized.
 */

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const text = (v: unknown, max: number): string =>
  typeof v === "string" ? v.slice(0, max) : "";
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const stringList = (v: unknown, maxItems: number, maxLen: number): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === "string")
    .slice(0, maxItems).map((x) => x.slice(0, maxLen));
const numberList = (v: unknown, maxItems: number): number[] =>
  [...new Set((Array.isArray(v) ? v : [])
    .filter((x): x is number => typeof x === "number" && Number.isFinite(x))
    .map((x) => Math.trunc(x)))].slice(0, maxItems);
const idKey = (k: string): number | null => {
  const n = Number(k);
  return Number.isFinite(n) && /^-?\d+$/.test(k.trim()) ? Math.trunc(n) : null;
};

/** Shape-repair one recipe. Null when there is no usable title (or,
 *  with requireId, no finite numeric id): callers quarantine those
 *  instead of storing/rendering them. URL fields are passed through
 *  as strings-or-null here; the server additionally runs them
 *  through lib/validate's https/allowlist checks before storage. */
export function repairRecipe(v: unknown,
    opts: { requireId?: boolean; keepOwner?: boolean } = {}): Recipe | null {
  if (!isRecord(v)) return null;
  const title = textOrNull(v.title, 300);
  if (!title) return null;
  const hasId = typeof v.id === "number" && Number.isFinite(v.id);
  if (opts.requireId && !hasId) return null;
  const detail = (Array.isArray(v.ingredientsDetail) ? v.ingredientsDetail : [])
    .slice(0, 300).filter(isRecord)
    .map((d) => ({
      amount: typeof d.amount === "string" ? d.amount.slice(0, 120) : null,
      name: text(d.name, 300),
      ...(typeof d.component === "string" && d.component.trim()
        ? { component: d.component.trim().slice(0, 120) } : {}),
    })).filter((d) => d.name.trim());
  const urlOrNull = (x: unknown): string | null =>
    typeof x === "string" && x.length <= 2_000_000 ? x : null;
  return {
    id: hasId ? Math.trunc(v.id as number) : 0,
    title,
    creator: text(v.creator, 160),
    category: text(v.category, 80),
    summary: text(v.summary, 2000),
    tags: stringList(v.tags, 40, 80),
    ingredients: stringList(v.ingredients, 300, 500),
    ingredientsDetail: detail,
    method: stringList(v.method, 300, 4000),
    notes: typeof v.notes === "string" ? v.notes.slice(0, 8000) : null,
    yieldText: typeof v.yieldText === "string" ? v.yieldText.slice(0, 300) : null,
    timeText: typeof v.timeText === "string" ? v.timeText.slice(0, 300) : null,
    sourceUrl: urlOrNull(v.sourceUrl),
    embedUrl: urlOrNull(v.embedUrl),
    imageUrl: urlOrNull(v.imageUrl),
    featured: v.featured === true,
    groupLabel: textOrNull(v.groupLabel, 160),
    variantNote: textOrNull(v.variantNote, 300),
    extractionSource: textOrNull(v.extractionSource, 80),
    sortOrder: typeof v.sortOrder === "number" && Number.isFinite(v.sortOrder)
      ? Math.trunc(v.sortOrder) : 999,
    ...(v.imported === true ? { imported: true } : {}),
    tools: stringList(v.tools, 60, 120),
    ...(opts.keepOwner && typeof v.extractorId === "string"
      ? { extractorId: v.extractorId.slice(0, 120) } : {}),
    ...(opts.keepOwner && typeof v.ownerId === "string"
      ? { ownerId: v.ownerId.slice(0, 120) } : {}),
  };
}

/** Repair a list, quarantining (dropping + counting) unusable rows. */
export function repairRecipes(v: unknown,
    opts: { requireId?: boolean; keepOwner?: boolean; max?: number } = {}):
    { recipes: Recipe[]; dropped: number } {
  const rows = Array.isArray(v) ? v.slice(0, opts.max ?? 500) : [];
  const recipes: Recipe[] = [];
  let dropped = Array.isArray(v) ? Math.max(0, v.length - rows.length) : 0;
  for (const row of rows) {
    const r = repairRecipe(row, opts);
    if (r) recipes.push(r); else dropped++;
  }
  return { recipes, dropped };
}

export interface RepairReport { profile: Profile; dropped: string[] }

/** Repair a whole profile payload into the exact Profile shape.
 *  Returns null only when there is no usable id. Every other field
 *  is coerced to its type (wrong type -> empty), so downstream code
 *  (blobify, SQL inserts, render, merge) can trust the shape.
 *  `avatarUrl: undefined` is preserved: it means "field absent,
 *  leave the stored photo alone", distinct from null (removed). */
export function repairProfile(v: unknown): RepairReport | null {
  if (!isRecord(v)) return null;
  const id = typeof v.id === "string" && v.id.trim() ? v.id.trim().slice(0, 120) : null;
  if (!id) return null;
  const dropped: string[] = [];
  const note = (field: string, bad: boolean) => { if (bad) dropped.push(field); };

  const done: Profile["done"] = {};
  if (isRecord(v.done)) {
    for (const [k, at] of Object.entries(v.done).slice(0, 2000)) {
      const n = idKey(k);
      if (n !== null && typeof at === "string" && /^\d{4}-\d{2}-\d{2}/.test(at))
        done[n] = at.slice(0, 10);
    }
  } else note("done", v.done !== undefined);

  const ratings: Profile["ratings"] = {};
  if (isRecord(v.ratings)) {
    for (const [k, r] of Object.entries(v.ratings).slice(0, 2000)) {
      const n = idKey(k);
      if (n === null || !isRecord(r)) continue;
      const stars = r.stars === null || r.stars === undefined || r.stars === 0
        ? null
        : typeof r.stars === "number" && Number.isFinite(r.stars)
          && Math.round(r.stars) >= 1 && Math.round(r.stars) <= 5
          ? Math.round(r.stars) : undefined;
      if (stars === undefined) continue;
      const review = text(r.review, 4000);
      const photo = typeof r.photo === "string" && r.photo.length < 2_000_000
        ? r.photo : undefined;
      if (stars !== null || review.trim() || photo)
        ratings[n] = { stars, review, ...(photo !== undefined ? { photo } : {}) };
    }
  } else note("ratings", v.ratings !== undefined);

  const photos: Profile["photos"] = {};
  if (isRecord(v.photos)) {
    for (const [k, urls] of Object.entries(v.photos).slice(0, 500)) {
      const n = idKey(k);
      if (n === null) continue;
      const list = [...new Set(stringList(urls, 20, 2_000_000)
        .filter((u) => u.length < 2_000_000))];
      if (list.length) photos[n] = list;
    }
  } else note("photos", v.photos !== undefined);

  const pantryMeta: NonNullable<Profile["pantryMeta"]> = {};
  if (isRecord(v.pantryMeta)) {
    for (const [k, m] of Object.entries(v.pantryMeta).slice(0, 500)) {
      if (!isRecord(m)) continue;
      const expires = typeof m.expires === "string"
        && /^\d{4}-\d{2}-\d{2}$/.test(m.expires) ? m.expires : undefined;
      const quantity = typeof m.quantity === "string"
        ? m.quantity.slice(0, 60) : undefined;
      if (expires || quantity)
        pantryMeta[k.toLowerCase().slice(0, 120)] = { expires, quantity };
    }
  } else note("pantryMeta", v.pantryMeta !== undefined);

  const checkedIngredients: NonNullable<Profile["checkedIngredients"]> = {};
  if (isRecord(v.checkedIngredients)) {
    for (const [k, list] of Object.entries(v.checkedIngredients).slice(0, 500)) {
      const n = idKey(k);
      if (n !== null) checkedIngredients[n] = stringList(list, 80, 120);
    }
  } else note("checkedIngredients", v.checkedIngredients !== undefined);

  const imported = repairRecipes(v.imported, { requireId: true, max: 500 });
  if (imported.dropped) dropped.push(`imported:${imported.dropped}`);
  note("pantry", v.pantry !== undefined && !Array.isArray(v.pantry));
  note("favs", v.favs !== undefined && !Array.isArray(v.favs));

  const profile: Profile = {
    id,
    name: text(v.name, 120) || "Baker",
    emoji: text(v.emoji, 16),
    pantry: [...new Set(stringList(v.pantry, 500, 120)
      .map((s) => s.trim()).filter(Boolean))],
    pantryMeta,
    favs: numberList(v.favs, 2000),
    done, ratings, photos,
    imported: imported.recipes,
    deletedImportedIds: numberList(v.deletedImportedIds, 2000),
    tools: [...new Set(stringList(v.tools, 200, 80)
      .map((s) => s.trim()).filter(Boolean))],
    checkedIngredients,
    reelCollections: (Array.isArray(v.reelCollections) ? v.reelCollections : [])
      .slice(0, 60).filter(isRecord)
      .filter((c) => typeof c.name === "string")
      .map((c) => ({ id: text(c.id, 60), name: text(c.name, 80),
        urls: stringList(c.urls, 500, 2048) })),
    skippedReels: stringList(v.skippedReels, 1000, 2048),
    followingCookbooks: stringList(v.followingCookbooks, 500, 120),
    likedCookbooks: stringList(v.likedCookbooks, 500, 120),
    ...(v.avatarUrl === undefined ? {}
      : { avatarUrl: typeof v.avatarUrl === "string"
          && v.avatarUrl.length < 2_000_000 ? v.avatarUrl : null }),
    caption: text(v.caption, 160),
    ...(typeof v.claimed === "boolean" ? { claimed: v.claimed } : {}),
    ...(typeof v.syncVersion === "number" && Number.isFinite(v.syncVersion)
      ? { syncVersion: Math.trunc(v.syncVersion) } : {}),
  };
  return { profile, dropped };
}
