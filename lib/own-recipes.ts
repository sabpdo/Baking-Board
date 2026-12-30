import type { Profile, Recipe } from "./types";

/** A recipe the baker added herself, by either route:
 *  - uploaded/imported directly, so it sits in her profile's
 *    `imported` list, or
 *  - sent through the extractor queue (reel/TikTok/link), so it lives
 *    in the queue as a finished public recipe carrying her baker id
 *    as `ownerId`. Those never enter `imported`, which is why they
 *    used to show the Imported badge with no way to delete them.
 *  Seed recipes and another baker's imports are never "own". */
export function isOwnRecipe(recipe: Recipe, me: Profile | undefined): boolean {
  if (!me || me.id === "guest") return false;
  if ((me.imported ?? []).some((x) => x.id === recipe.id)) return true;
  return Boolean(recipe.extractorId) && recipe.ownerId === me.id;
}

/** Delete one of my own added recipes from my profile: drop it from
 *  `imported` when it is there, drop the favorite / made / rating /
 *  photos / ingredient ticks that belonged to it, and record a
 *  tombstone so no stale on-device copy (or a stale extractor feed)
 *  brings it back. Callers must check isOwnRecipe first; this only
 *  ever touches the profile it is given. */
export function deleteOwnRecipe(p: Profile, id: number): Profile {
  const drop = <T,>(rec: Record<number, T> | undefined): Record<number, T> =>
    Object.fromEntries(Object.entries(rec ?? {}).filter(([k]) => Number(k) !== id));
  return { ...p,
    imported: (p.imported ?? []).filter((x) => x.id !== id),
    deletedImportedIds: [...new Set([...(p.deletedImportedIds ?? []), id])],
    favs: p.favs.filter((f) => f !== id),
    done: drop(p.done), ratings: drop(p.ratings), photos: drop(p.photos),
    checkedIngredients: drop(p.checkedIngredients) };
}
