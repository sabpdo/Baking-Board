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

test("tablespoon/teaspoon plurals agree", () => {
  assert.equal(scaleAmount("1 tablespoon", 2), "2 tablespoons");
  assert.equal(scaleAmount("2 tablespoons", 0.5), "1 tablespoon");
  assert.equal(scaleAmount("1 teaspoon", 3), "3 teaspoons");
  assert.equal(scaleMethodText("Add 1 tablespoon oil.", 2), "Add 2 tablespoons oil.");
  assert.equal(scaleMethodText("Add 2 tablespoons oil.", 0.5), "Add 1 tablespoon oil.");
});

test("method piece counts scale", () => {
  assert.equal(scaleMethodText("Divide into 12 balls and roll 24 pieces.", 2),
    "Divide into 24 balls and roll 48 pieces.");
  assert.equal(scaleMethodText("Cut into 16 squares.", 0.5), "Cut into 8 squares.");
  assert.equal(scaleMethodText("Shape into 12 rounds, bake 12 minutes.", 3),
    "Shape into 36 rounds, bake 12 minutes.");
});

test("method ranges and no-space units scale once", () => {
  assert.equal(scaleMethodText("Add 1–2 tbsp water.", 2), "Add 2–4 tbsp water.");
  assert.equal(scaleMethodText("Makes 12-14 cookies.", 2), "Makes 24–28 cookies.");
  assert.equal(scaleMethodText("Whisk 100g flour with 2tbsp sugar.", 2),
    "Whisk 200 g flour with 4 tbsp sugar.");
});

test("per-cookie amounts, times and temps do not scale", () => {
  assert.equal(
    scaleMethodText("Scoop 65 g dough per cookie, roll into 12 balls. Bake 12 minutes at 350°F.", 2),
    "Scoop 65 g dough per cookie, roll into 24 balls. Bake 12 minutes at 350°F.");
  assert.equal(scaleMethodText("Pipe 1 tsp cream for each cookie.", 3),
    "Pipe 1 tsp cream for each cookie.");
  assert.equal(scaleAmount("about 1 tsp per cookie", 2), "about 1 tsp per cookie");
  assert.equal(scaleMethodText("Chill 2 hours, then cut into 16 squares.", 0.5),
    "Chill 2 hours, then cut into 8 squares.");
});

test("egg plurals agree in amounts and method", () => {
  assert.equal(scaleAmount("1 egg", 2), "2 eggs");
  assert.equal(scaleAmount("2 eggs", 0.5), "1 egg");
  assert.equal(scaleMethodText("Whisk 1 egg with 1 teaspoon vanilla.", 2),
    "Whisk 2 eggs with 2 teaspoons vanilla.");
});

import { cleanAmount, missingIngredients } from "./ingredients.ts";
test("amount spacing and pantry word match", () => {
  assert.equal(cleanAmount("200g"), "200 g");
  assert.equal(scaleAmount("1cup", 2), "2 cups");
  assert.deepEqual(missingIngredients(["eggplant", "buttermilk", "egg"], new Set(["egg", "milk"])), ["eggplant", "buttermilk"]);
});

import { ingredientIdentity, pantryHas, pantryMatch } from "./ingredients.ts";
test("pantry identity: qualified variants are not the plain item (26)", () => {
  assert.equal(pantryHas("brown sugar", ["sugar"]), false);
  assert.equal(pantryHas("sugar", ["brown sugar"]), false);
  assert.equal(pantryHas("cream cheese", ["cream"]), false);
  assert.equal(pantryHas("cream", ["cream cheese"]), false);
  assert.equal(pantryHas("almond flour", ["flour"]), false);
  assert.equal(pantryHas("flour", ["almond flour"]), false);
  assert.equal(pantryHas("heavy cream", ["cream"]), false);
  assert.equal(pantryHas("powdered sugar", ["sugar"]), false);
  assert.equal(pantryHas("buttermilk", ["milk"]), false);
});
test("pantry identity: synonyms and explicit substitutions only (26)", () => {
  assert.equal(pantryHas("granulated sugar", ["sugar"]), true);
  assert.equal(pantryHas("all-purpose flour", ["flour"]), true);
  assert.equal(pantryHas("flour", ["all-purpose flour"]), true);
  assert.equal(pantryHas("powdered sugar", ["confectioners' sugar"]), true);
  assert.equal(pantryHas("baking soda", ["bicarbonate of soda"]), true);
  assert.equal(pantryHas("unsalted butter", ["butter"]), true);
  assert.equal(pantryHas("eggs", ["egg"]), true);
  assert.equal(pantryHas("2 cups flour", ["flour"]), true);
  assert.equal(ingredientIdentity("Brown Sugar"), "brown sugar");
  const sub = pantryMatch("sugar", ["caster sugar"]);
  assert.equal(sub.status, "substitute");
  assert.equal(sub.quantityUnknown, true);
  const have = pantryMatch("flour", ["flour"]);
  assert.equal(have.status, "have");
  assert.equal(have.quantityUnknown, true); // presence != enough
  assert.deepEqual(missingIngredients(
    ["brown sugar", "cream cheese", "almond flour", "sugar"],
    new Set(["sugar", "cream", "flour"])),
    ["brown sugar", "cream cheese", "almond flour"]);
});
