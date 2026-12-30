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
    "Make the Earl Grey milk: heat the milk until steaming, then steep the tea bags for 10 minutes.",
    "Make the cake: whisk the flour and sugar together.",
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
