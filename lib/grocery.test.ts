import { test } from "node:test";
import assert from "node:assert/strict";
import { groceryLines, groceryName } from "./grocery.ts";

test("reported preview cleans up: double parens, notes, superscript", () => {
  assert.deepEqual(groceryLines([
    { amount: null, name: "all-purpose flour ((250g))" },
    { amount: null, name: "baking powder" },
    { amount: null, name: "granulated sugar" },
    { amount: null, name: "salt" },
    { amount: null, name: "unsalted butter (very cold (85g), unsalted european butter is ideal, but not required)" },
    { amount: null, name: "whole milk¹ ((177ml) buttermilk or 2% milk will also work)" },
  ]), [
    "250 g all-purpose flour",
    "baking powder",
    "granulated sugar",
    "salt",
    "85 g unsalted butter",
    "177 ml whole milk",
  ]);
});

test("amount field wins once, conversion parens dropped, scale applies", () => {
  assert.deepEqual(groceryLines([
    { amount: "2 cups (250g)", name: "all-purpose flour ((250g))" },
    { amount: "½ cup", name: "whole milk¹, room temperature" },
  ], 2), ["4 cups all-purpose flour", "1 cup whole milk"]);
});

test("repeated items group into one line", () => {
  assert.deepEqual(groceryLines([
    { amount: "100g", name: "granulated sugar" },
    { amount: "50g", name: "granulated sugar, divided" },
    { amount: "100g", name: "granulated sugar" },
  ]), ["250 g granulated sugar"]);
});

test("names drop prep clauses and footnotes", () => {
  assert.equal(groceryName("mascarpone cheese, room temperature"), "mascarpone cheese");
  assert.equal(groceryName("vanilla extract*"), "vanilla extract");
});

test("aggregation: mixed/ascii fractions, ranges, unit synonyms (27)", () => {
  assert.deepEqual(groceryLines([
    { amount: "1 1/2 cups", name: "flour" },
    { amount: "1/2 cup", name: "flour" },
  ]), ["2 cups flour"]);
  assert.deepEqual(groceryLines([
    { amount: "½ cup", name: "sugar" },
    { amount: "¼ cup", name: "sugar" },
  ]), ["¾ cup sugar"]);
  assert.deepEqual(groceryLines([
    { amount: "200 g", name: "butter" },
    { amount: "50 grams", name: "butter" },
  ]), ["250 g butter"]);
  assert.deepEqual(groceryLines([
    { amount: "200 grams", name: "butter" },
    { amount: "50 grams", name: "butter" },
  ]), ["250 grams butter"]);
  assert.deepEqual(groceryLines([
    { amount: "1-2 tbsp", name: "milk" },
    { amount: "1 tablespoon", name: "milk" },
  ]), ["2–3 tbsp milk"]);
  assert.deepEqual(groceryLines([
    { amount: "1 cup", name: "milk" },
    { amount: "2 cups", name: "milk" },
  ]), ["3 cups milk"]);
});
test("aggregation: singular/plural item names combine (27)", () => {
  assert.deepEqual(groceryLines([
    { amount: "2", name: "eggs" },
    { amount: "3", name: "egg" },
  ]), ["5 eggs"]);
  assert.deepEqual(groceryLines([
    { amount: "1", name: "lemon" },
    { amount: "2", name: "lemons" },
  ]), ["3 lemons"]);
  assert.deepEqual(groceryLines([
    { amount: "100 g", name: "berries" },
    { amount: "50 g", name: "berry" },
  ]), ["150 g berries"]);
});
