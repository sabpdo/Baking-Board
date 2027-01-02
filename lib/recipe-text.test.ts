import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePastedRecipe } from "./recipe-text.ts";

const LONDON_FOG = `Jump to Recipe
London Fog Cake
A cozy Earl Grey cake with vanilla frosting.
Prep: 30 minutes
Bake: 35 min
Makes 12 slices
Ingredients
For the Earl Grey milk:
1 cup whole milk
2 Earl Grey tea bags
For the cake:
2 cups flour
1 1/2 cups sugar
3 eggs
For the frosting:
1 cup butter
3 cups powdered sugar
Instructions
Make the Earl Grey milk
Heat the milk until steaming, then steep the tea bags for 10 minutes.
Make the cake
Whisk the flour and sugar together.
Bake for 35 minutes at 350°F until a tester comes out clean.
Notes
Store covered at room temperature for 2 days.`;

test("London Fog: subheadings become context, not ingredient lines or steps", () => {
  const r = parsePastedRecipe(LONDON_FOG);
  assert.equal(r.title, "London Fog Cake");
  assert.deepEqual(r.ingredients, [
    "1 cup whole milk (for the Earl Grey milk)",
    "2 Earl Grey tea bags (for the Earl Grey milk)",
    "2 cups flour (for the cake)",
    "1 1/2 cups sugar (for the cake)",
    "3 eggs (for the cake)",
    "1 cup butter (for the frosting)",
    "3 cups powdered sugar (for the frosting)",
  ]);
  assert.deepEqual(r.method, [
    "For the Earl Grey milk: heat the milk until steaming, then steep the tea bags for 10 minutes.",
    "For the cake: whisk the flour and sugar together.",
    "Bake for 35 minutes at 350°F until a tester comes out clean.",
  ]);
});

test("junk first lines are never the title", () => {
  const r = parsePastedRecipe("Print Recipe\nIngredients\n1 cup flour\nInstructions\nMix and bake 20 minutes at 350°F.");
  assert.equal(r.title, "Imported recipe");
  assert.deepEqual(r.ingredients, ["1 cup flour"]);
});

test("plain recipe without subheadings is unchanged", () => {
  const r = parsePastedRecipe(
    "Lemon Bars\nIngredients\n1 cup flour\n2 eggs\nMethod\nMix.\nBake 25 minutes at 350°F.");
  assert.equal(r.title, "Lemon Bars");
  assert.deepEqual(r.ingredients, ["1 cup flour", "2 eggs"]);
  assert.deepEqual(r.method, ["Mix.", "Bake 25 minutes at 350°F."]);
});

test("no section headings: amounts are ingredients, long lines are steps", () => {
  const r = parsePastedRecipe(
    "Snack Cake\n1 cup flour\n2 eggs\nWhisk everything together and bake in a lined pan until golden.");
  assert.deepEqual(r.ingredients, ["1 cup flour", "2 eggs"]);
  assert.equal(r.method.length, 1);
});

import { componentOfIngredientLine } from "./recipe-text.ts";

test("alt-measure parentheticals are amounts, not components", () => {
  assert.equal(componentOfIngredientLine("60g Whole milk (1/4 cup)"), null);
  assert.equal(componentOfIngredientLine("370g Strawberries (13oz)"), null);
  assert.equal(componentOfIngredientLine("55g Cornstarch (1/3 cup 2 tbsp)"), null);
  assert.equal(
    componentOfIngredientLine("60g Whole milk (1/4 cup) (for the Sponge)"), "Sponge");
  assert.equal(componentOfIngredientLine("1 cup butter (for the frosting)"), "frosting");
});

test("pasted partner text entities decode", () => {
  const r = parsePastedRecipe(
    "Mom&#8217;s Cake\nIngredients\n&frac12; cup sugar &amp; spice\n" +
    "Instructions\nMix. It&#8217;s ready when golden.");
  assert.equal(r.title, "Mom\u2019s Cake");
  assert.deepEqual(r.ingredients, ["\u00bd cup sugar & spice"]);
  assert.deepEqual(r.method, ["Mix. It\u2019s ready when golden."]);
});

test("bare Cake/Frosting headings; trailing heading preserved (25)", () => {
  const r = parsePastedRecipe([
    "Layer Cake", "Ingredients", "Cake", "2 cups flour", "3 eggs",
    "Frosting", "1 cup butter", "2 cups powdered sugar",
    "Instructions", "Cake", "Whisk and bake 30 minutes at 350°F.",
    "Frosting", "Beat the butter until fluffy.", "For the garnish:",
  ].join("\n"));
  assert.deepEqual(r.ingredients, [
    "2 cups flour (for the Cake)", "3 eggs (for the Cake)",
    "1 cup butter (for the Frosting)",
    "2 cups powdered sugar (for the Frosting)",
  ]);
  assert.deepEqual(r.method, [
    "For the Cake: whisk and bake 30 minutes at 350°F.",
    "For the Frosting: beat the butter until fluffy.",
    "For the garnish",
  ]);
  assert.deepEqual(r.components, ["Cake", "Frosting"]);
});
test("single-component paste keeps its box (25)", () => {
  const r = parsePastedRecipe(
    "Snack Cake\nIngredients\nFor the cake:\n1 cup flour\n2 eggs\n" +
    "Method\nWhisk and bake 20 minutes at 350°F.");
  assert.deepEqual(r.ingredients,
    ["1 cup flour (for the cake)", "2 eggs (for the cake)"]);
  assert.deepEqual(r.components, ["cake"]);
});
