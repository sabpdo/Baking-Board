import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteOwnRecipe, isOwnRecipe } from "./own-recipes.ts";
import type { Profile, Recipe } from "./types.ts";

const recipe = (over: Partial<Recipe>): Recipe => ({
  id: 42, title: "Brookie", creator: "x", category: "imported",
  summary: "", tags: [], ingredients: [], ingredientsDetail: [],
  method: [], notes: null, yieldText: null, timeText: null,
  sourceUrl: null, embedUrl: null, featured: false, groupLabel: null,
  variantNote: null, extractionSource: null, sortOrder: 0,
  imported: true, ...over,
});
const profile = (over: Partial<Profile>): Profile => ({
  id: "sabrinado", name: "sabrinado", emoji: "", pantry: [],
  favs: [42, 7], done: { 42: "2026-12-29", 7: "2026-12-01" },
  ratings: { 42: { stars: 5, review: "" } },
  photos: { 42: ["data:x"] }, imported: [],
  checkedIngredients: { 42: ["flour"] }, ...over,
});

test("own uploaded recipe in the profile imported list is deletable", () => {
  const me = profile({ imported: [recipe({})] });
  assert.equal(isOwnRecipe(recipe({}), me), true);
});

test("own extractor-queue import is deletable even though it is not in imported", () => {
  const me = profile({});
  const r = recipe({ extractorId: "ex_1", ownerId: "sabrinado" });
  assert.equal(isOwnRecipe(r, me), true);
});

test("another baker's import and seed recipes are not deletable", () => {
  const me = profile({});
  assert.equal(isOwnRecipe(
    recipe({ extractorId: "ex_1", ownerId: "someone-else" }), me), false);
  assert.equal(isOwnRecipe(recipe({ imported: false }), me), false);
  assert.equal(isOwnRecipe(
    recipe({ extractorId: "ex_1", ownerId: "sabrinado" }),
    profile({ id: "guest" })), false);
  assert.equal(isOwnRecipe(recipe({}), undefined), false);
});

test("deleting an extractor import tombstones it and clears its marks", () => {
  const next = deleteOwnRecipe(profile({}), 42);
  assert.deepEqual(next.deletedImportedIds, [42]);
  assert.deepEqual(next.favs, [7]);
  assert.deepEqual(next.done, { 7: "2026-12-01" });
  assert.deepEqual(next.ratings, {});
  assert.deepEqual(next.photos, {});
  assert.deepEqual(next.checkedIngredients, {});
});

test("deleting an uploaded recipe removes it and tombstones the id", () => {
  const me = profile({ imported: [recipe({}), recipe({ id: 7 })] });
  const next = deleteOwnRecipe(me, 42);
  assert.deepEqual((next.imported ?? []).map((r) => r.id), [7]);
  assert.deepEqual(next.deletedImportedIds, [42]);
  // Idempotent: a second delete keeps one tombstone.
  assert.deepEqual(deleteOwnRecipe(next, 42).deletedImportedIds, [42]);
});
