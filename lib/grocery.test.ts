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
    "250g all-purpose flour",
    "baking powder",
    "granulated sugar",
    "salt",
    "85g unsalted butter",
    "177ml whole milk",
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
  ]), ["100g + 50g granulated sugar"]);
});

test("names drop prep clauses and footnotes", () => {
  assert.equal(groceryName("mascarpone cheese, room temperature"), "mascarpone cheese");
  assert.equal(groceryName("vanilla extract*"), "vanilla extract");
});
