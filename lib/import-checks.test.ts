import { test } from "node:test";
import assert from "node:assert/strict";
import { ingredientsMissingAmounts, missingImportFields } from "./import-checks.ts";

const complete = {
  title: "Lemon Bars", summary: "Lemon bars.",
  ingredients: "1 cup flour\n1/2 cup sugar\n2 eggs\nSalt to taste",
  method: "Mix crust.\nBake 25 minutes at 350°F.",
  timeText: "Bake: 25 min", yieldText: "Makes 12",
};

test("complete draft has nothing missing", () => {
  assert.deepEqual(missingImportFields(complete), []);
});

test("blank title, time, and yield are flagged, then clear when filled", () => {
  const d = { ...complete, title: " ", timeText: null, yieldText: "" };
  assert.deepEqual(missingImportFields(d).map((m) => m.field), ["title", "time", "yield"]);
  assert.deepEqual(missingImportFields(complete), []);
});

test("ingredient lines without amounts are named", () => {
  assert.deepEqual(ingredientsMissingAmounts("1 cup flour\nflour\n½ tsp salt\nlemon juice"),
    ["flour", "lemon juice"]);
  const msgs = missingImportFields({ ...complete, ingredients: "flour\n2 eggs" });
  assert.match(msgs.find((m) => m.field === "ingredients")!.message, /No amount on: flour/);
});

test("oven step without temperature or time is flagged, never filled", () => {
  const msgs = missingImportFields({ ...complete, method: "Mix.\nBake until golden." });
  assert.equal(msgs.filter((m) => m.field === "method").length, 2);
  assert.match(msgs[0].message, /temperature is missing/);
});

test("empty ingredients and method are flagged", () => {
  const fields = missingImportFields({ ...complete, ingredients: "", method: "" })
    .map((m) => m.field);
  assert.deepEqual(fields, ["ingredients", "method"]);
});
