import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeExtractorRecipe } from "./extractor-recipe.ts";
import { groupMethodSteps } from "./import-sections.ts";

// Reel/TikTok caption style: headings as their own lines, bare
// prefixes, comma form. Must land in the same boxes as web imports.
const reel = {
  title: "London Fog Cake (reel)",
  ingredients: [
    "For the cake:", "2 cups flour", "1 cup sugar",
    "✨ Frosting ✨", "1 cup butter", "2 cups powdered sugar",
    "Milk soak:", "1/2 cup milk",
  ],
  ingredientsDetail: [
    { amount: null, name: "Cake:" },
    { amount: "2 cups", name: "flour" },
    { amount: "1 cup", name: "sugar (for the cake)" },
    { amount: null, name: "Frosting:" },
    { amount: "1 cup", name: "butter" },
    { amount: "2 cups", name: "powdered sugar" },
  ],
  method: [
    "Cake:", "Whisk the flour and sugar.", "Bake 30 minutes.",
    "For the frosting, beat the butter until fluffy.",
    "Add the powdered sugar.",
    "Milk soak: warm the milk and pour over.",
    "Assembling: stack and frost.",
  ],
};

test("reel caption headings segment ingredients and method", () => {
  const r = normalizeExtractorRecipe(structuredClone(reel));
  assert.deepEqual(r.ingredients, [
    "2 cups flour (for the cake)", "1 cup sugar (for the cake)",
    "1 cup butter (for the Frosting)", "2 cups powdered sugar (for the Frosting)",
    "1/2 cup milk (for the Milk soak)",
  ]);
  assert.deepEqual(
    r.ingredientsDetail.map((d: any) => [d.name, d.component]),
    [["flour", "Cake"], ["sugar", "cake"], ["butter", "Frosting"],
     ["powdered sugar", "Frosting"]]);
  const groups = groupMethodSteps(r.method);
  assert.deepEqual(groups.map((g) => [g.label, g.rows.length]), [
    ["For the Cake", 2], ["For the Frosting", 2],
    ["For the Milk soak", 1], ["Assembling", 1],
  ]);
  assert.equal(groups[1].rows[0].text, "Beat the butter until fluffy.");
});

test("existing extractor recipe: comma heading segments (Matcha frosting)", () => {
  const r = normalizeExtractorRecipe({
    ingredients: ["1 cup flour", "1 cup sugar"],
    ingredientsDetail: [
      { amount: "1 cup", name: "flour", component: "cookies" },
      { amount: "1 cup", name: "sugar", component: "frosting" },
    ],
    method: [
      "Whisk the flour.", "Bake 12 minutes.",
      "For the frosting, whisk the sugar and milk until thick.",
      "Beat until fluffy.", "Frost each cookie.",
    ],
  });
  const groups = groupMethodSteps(r.method);
  assert.deepEqual(groups.map((g) => [g.label, g.rows.length]),
    [[null, 2], ["For the frosting", 3]]);
});

test("bare known-component prefix and Make-the opening segment", () => {
  const r = normalizeExtractorRecipe({
    ingredients: [],
    ingredientsDetail: [
      { amount: "2 cups", name: "flour", component: "dough" },
      { amount: "1 cup", name: "jam", component: "filling" },
    ],
    method: [
      "Dough: mix and knead.", "Rest 1 hour.",
      "Make the filling by simmering the jam.", "Fill and bake.",
    ],
  });
  assert.deepEqual(groupMethodSteps(r.method).map((g) => g.label),
    ["For the dough", "For the filling"]);
});

test("no named components: nothing invented, steps untouched", () => {
  const plain = {
    ingredients: ["2 cups flour", "1 tsp salt (optional)"],
    ingredientsDetail: [
      { amount: "2 cups", name: "flour" },
      { amount: "1 tsp", name: "salt (optional)" },
    ],
    method: ["Mix everything.", "Bake: 25 minutes at 350F.", "Cool."],
  };
  const r = normalizeExtractorRecipe(structuredClone(plain));
  assert.deepEqual(r.ingredients, plain.ingredients);
  assert.deepEqual(r.method, plain.method);
  assert.ok(r.ingredientsDetail.every((d: any) => !d.component));
});

test("idempotent on already-segmented recipes", () => {
  const once = normalizeExtractorRecipe(structuredClone(reel));
  const twice = normalizeExtractorRecipe(structuredClone(once));
  assert.deepEqual(twice, once);
});

test("prep-note parentheticals are not components; repeated ones are", () => {
  const r = normalizeExtractorRecipe({
    ingredients: [],
    ingredientsDetail: [
      { amount: "125 gr", name: "flour (sifted)" },
      { amount: "85 gr", name: "butter (unsalted, softened)" },
      { amount: "220g", name: "cream cheese (cheesecake base)" },
      { amount: "36g", name: "sugar (cheesecake base)" },
      { amount: "120g", name: "cream (sea salt cream)" },
      { amount: "6g", name: "sugar (sea salt cream)" },
    ],
    method: ["Make a spread from the butter, sugar and egg.",
      "Make the brownie batter from the boxed mix and bake.",
      "For the cream, whip everything."],
  });
  assert.deepEqual(r.ingredientsDetail.map((d: any) => d.component),
    [null, null, "cheesecake base", "cheesecake base",
     "sea salt cream", "sea salt cream"]);
  assert.equal(r.ingredientsDetail[0].name, "flour (sifted)");
  assert.deepEqual(groupMethodSteps(r.method).map((g) => g.label),
    [null, "For the brownie batter", "For the cream"]);
});

test("extractor entities decode in every field (Sally apple cake)", () => {
  const r = normalizeExtractorRecipe({
    title: "Apple &amp; Spice Cake",
    summary: "It&#8217;s cozy.",
    ingredients: ["2/3 cup flour (spooned &amp; leveled)"],
    ingredientsDetail: [{ amount: "2/3 cup",
      name: "flour (spooned &amp; leveled)" }],
    method: ["Beat until creamy. (It&#8217;s ok if curdled.)"],
    tools: ["9&times;13-inch pan"],
  });
  assert.equal(r.title, "Apple & Spice Cake");
  assert.equal(r.summary, "It\u2019s cozy.");
  assert.deepEqual(r.ingredients, ["2/3 cup flour (spooned & leveled)"]);
  assert.equal(r.ingredientsDetail[0].name, "flour (spooned & leveled)");
  assert.deepEqual(r.method, ["Beat until creamy. (It\u2019s ok if curdled.)"]);
  assert.deepEqual(r.tools, ["9\u00d713-inch pan"]);
});

test("bare headings segment; trailing heading preserved (25)", () => {
  const r = normalizeExtractorRecipe({
    ingredients: ["Cake", "2 cups flour", "Frosting", "1 cup butter",
      "For the garnish:"],
    ingredientsDetail: [
      { amount: null, name: "Cake" },
      { amount: "2 cups", name: "flour" },
      { amount: null, name: "Frosting" },
    ],
    method: ["Cake", "Whisk the flour.", "Frosting: beat the butter.",
      "For the garnish"],
  });
  assert.deepEqual(r.ingredients, [
    "2 cups flour (for the Cake)", "1 cup butter (for the Frosting)",
    "For the garnish:",
  ]);
  assert.deepEqual(r.ingredientsDetail.map((d: any) => [d.name, d.component ?? null]),
    [["flour", "Cake"], ["Frosting", null]]);
  assert.deepEqual(groupMethodSteps(r.method).map((g) => [g.label, g.rows.length]),
    [["For the Cake", 1], ["For the Frosting", 1], ["For the garnish", 1]]);
});
