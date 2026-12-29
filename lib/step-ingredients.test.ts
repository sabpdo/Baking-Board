import { test } from "node:test";
import assert from "node:assert/strict";
import { ingredientsForSteps } from "./step-ingredients.ts";
import { parsePastedRecipe } from "./recipe-text.ts";

// Multi-component fixture: sugar appears in cake, filling, and
// frosting; butter in cake and frosting. Each step must get its own
// component's amount, never another component's.
const detail = [
  { amount: "2 cups", name: "flour", component: "cake" },
  { amount: "1 1/2 cups", name: "granulated sugar", component: "cake" },
  { amount: "1/2 cup", name: "butter", component: "cake" },
  { amount: "1/3 cup", name: "granulated sugar", component: "filling" },
  { amount: "2 cups", name: "powdered sugar", component: "frosting" },
  { amount: "1 cup", name: "butter", component: "frosting" },
];
const method = [
  "Make the cake: whisk the flour and sugar together.",
  "Beat the butter until fluffy.",
  "For the filling, stir the sugar with lemon juice.",
  "Make the frosting: beat the butter and powdered sugar until smooth.",
];

test("repeated ingredients match their own component per step", () => {
  const steps = ingredientsForSteps(method, detail);
  const amounts = steps.map((s) => s.map((i) => `${i.amount} ${i.name}`));
  assert.ok(amounts[0].includes("1 1/2 cups granulated sugar"), amounts[0].join(", "));
  assert.ok(amounts[1].includes("1/2 cup butter"), amounts[1].join(", "));
  assert.ok(amounts[2].includes("1/3 cup granulated sugar"), amounts[2].join(", "));
  assert.ok(amounts[3].includes("2 cups powdered sugar"), amounts[3].join(", "));
  assert.ok(amounts[3].includes("1 cup butter"), amounts[3].join(", "));
  // No step shows another component's sugar amount.
  assert.ok(!amounts[0].some((a) => a.startsWith("1/3")), amounts[0].join(", "));
  assert.ok(!amounts[2].some((a) => a.startsWith("1 1/2")), amounts[2].join(", "));
});

test("parenthetical components work without the explicit field", () => {
  const legacy = detail.map(({ amount, name, component }) =>
    ({ amount, name: `${name} (for the ${component})` }));
  const steps = ingredientsForSteps(method, legacy);
  assert.ok(steps[2].some((i) => i.amount === "1/3 cup"));
  assert.ok(steps[3].some((i) => i.amount === "1 cup"));
});

test("extraction preserves components end to end (London Fog)", () => {
  const r = parsePastedRecipe(`London Fog Cake
Ingredients
For the Earl Grey milk:
1 cup whole milk
1/4 cup sugar
For the cake:
2 cups flour
1 1/2 cups sugar
For the frosting:
1 cup butter
3 cups powdered sugar
Instructions
Make the Earl Grey milk: heat the milk and stir in the sugar.
Make the cake: whisk flour and sugar.
Make the frosting: beat butter and powdered sugar.`);
  assert.deepEqual(r.components, ["Earl Grey milk", "cake", "frosting"]);
  assert.deepEqual(r.ingredientComponents,
    ["Earl Grey milk", "Earl Grey milk", "cake", "cake", "frosting", "frosting"]);
  const steps = ingredientsForSteps(r.method,
    r.ingredients.map((line, i) => {
      const m = line.match(/^([\d/ ]+(?:cups?|tbsp|tsp)?)\s+(.+)$/);
      return { amount: m?.[1].trim() ?? null,
        name: (m?.[2] ?? line).replace(/\s*\([^)]*\)\s*$/, ""),
        component: r.ingredientComponents[i] };
    }));
  // Earl Grey milk sugar (1/4) in step 1, cake sugar (1 1/2) in step 2.
  assert.ok(steps[0].some((i) => i.amount === "1/4 cup"), JSON.stringify(steps[0]));
  assert.ok(steps[1].some((i) => i.amount === "1 1/2 cups"), JSON.stringify(steps[1]));
  assert.ok(steps[2].some((i) => i.amount === "3 cups"), JSON.stringify(steps[2]));
});
