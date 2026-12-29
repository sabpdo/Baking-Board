import { test } from "node:test";
import assert from "node:assert/strict";
import { scaleAmount, scaleMethodText, scaleYield } from "./ingredients.ts";

test("unicode fractions scale once", () => {
  assert.equal(scaleAmount("½ tsp", 2), "1 tsp");
  assert.equal(scaleAmount("½ tsp", 3), "1½ tsp");
  assert.equal(scaleAmount("¼ cup", 2), "½ cup");
  assert.equal(scaleAmount("⅓ cup", 3), "1 cup");
  assert.equal(scaleAmount("¾ cup", 2), "1½ cups");
  assert.equal(scaleAmount("¼ tsp", 3), "¾ tsp");
});

test("mixed numbers scale once, ascii and unicode", () => {
  assert.equal(scaleAmount("1½ cups", 2), "3 cups");
  assert.equal(scaleAmount("1 1/2 cups", 2), "3 cups");
  assert.equal(scaleAmount("1 1/2 cups", 0.5), "¾ cup");
  assert.equal(scaleAmount("2¼ cups", 2), "4½ cups");
  assert.equal(scaleAmount("1/2 tsp", 3), "1½ tsp");
});

test("fractions render as glyphs, not decimals", () => {
  assert.equal(scaleAmount("9 cups", 0.5), "4½ cups");
  assert.equal(scaleAmount("4.5 cups", 1), "4½ cups");
});

test("plurals agree with the scaled value", () => {
  assert.equal(scaleAmount("2 cups", 0.5), "1 cup");
  assert.equal(scaleAmount("1 cup", 2), "2 cups");
  assert.equal(scaleAmount("1 egg", 3), "3 eggs");
});

test("yield scales with plurals", () => {
  assert.equal(scaleYield("12 cookies", 2), "24 cookies");
  assert.equal(scaleYield("1 loaf", 2), "2 loaves");
  assert.equal(scaleYield("Serves 4", 0.5), "Serves 2");
  assert.equal(scaleYield("Makes 9 brownies", 0.5), "Makes 4½ brownies");
  assert.equal(scaleYield("1 cake (9-inch pan)", 2), "2 cakes (9-inch pan)");
});

test("method amounts scale; proportions, times, temps do not", () => {
  assert.equal(
    scaleMethodText(
      "Add ½ cup sugar and 2 eggs. Bake 30 minutes at 350°F in a 9-inch pan. Fold in ½ of the flour.",
      2),
    "Add 1 cup sugar and 4 eggs. Bake 30 minutes at 350°F in a 9-inch pan. Fold in ½ of the flour.");
  assert.equal(scaleMethodText("Whisk 1½ tsp salt with 100 g flour.", 3),
    "Whisk 4½ tsp salt with 300 g flour.");
  assert.equal(scaleMethodText("Pour in ¾ cup milk.", 2),
    "Pour in 1½ cups milk.");
});
