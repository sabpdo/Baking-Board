import { test } from "node:test";
import assert from "node:assert/strict";
import { methodFromInstructions, sectionNames, segmentIngredients } from "./import-sections.ts";

// London Fog Cake (inbloombakery.com): no Ingredients/Instructions
// headings, subsections repeat for ingredients then method. The old
// importer returned only the four section names as the "method".
const londonFogInstructions = [
  { "@type": "HowToSection", name: "For the Earl Grey Cake", itemListElement: [
    { "@type": "HowToStep", text: "Preheat the oven to 350°F (175°C)." },
    { "@type": "HowToStep", text: "Whisk the flour and tea together." },
    { "@type": "HowToStep", text: "Bake 38-44 minutes." },
  ] },
  { "@type": "HowToSection", name: "For the Earl Grey Milk Soak", itemListElement: [
    { "@type": "HowToStep", text: "Steep the tea in warm milk for 15 minutes." },
    { "@type": "HowToStep", text: "Mix in the condensed milk." },
  ] },
  { "@type": "HowToSection", name: "For the Lavender Cream Cheese Frosting", itemListElement: [
    { "@type": "HowToStep", text: "Whip the butter until fluffy." },
    { "@type": "HowToStep", text: "Beat in the cream cheese and sugar." },
  ] },
  { "@type": "HowToSection", name: "Assembling the Cake", itemListElement: [
    { "@type": "HowToStep", text: "Poke holes in the cooled cake." },
    { "@type": "HowToStep", text: "Pour the soak over, then frost." },
  ] },
];

test("HowToSection steps survive, segmented by their heading", () => {
  const method = methodFromInstructions(londonFogInstructions);
  assert.equal(method.length, 9);
  assert.equal(method[0], "For the Earl Grey Cake: preheat the oven to 350°F (175°C).");
  assert.equal(method[3], "For the Earl Grey Milk Soak: steep the tea in warm milk for 15 minutes.");
  assert.equal(method[5], "For the Lavender Cream Cheese Frosting: whip the butter until fluffy.");
  assert.equal(method[7], "Assembling the Cake: poke holes in the cooled cake.");
  assert.ok(!method.includes("For the Earl Grey Cake"));
});

test("flat steps and strings still work", () => {
  assert.deepEqual(methodFromInstructions(["Mix.", { text: "Bake." }]), ["Mix.", "Bake."]);
  assert.deepEqual(methodFromInstructions(null), []);
});

test("section names are collected for ingredient matching", () => {
  assert.deepEqual(sectionNames(londonFogInstructions), [
    "For the Earl Grey Cake", "For the Earl Grey Milk Soak",
    "For the Lavender Cream Cheese Frosting", "Assembling the Cake",
  ]);
});

test("flat ingredients get their subsection from the page text", () => {
  const lines = [
    "London Fog Cake", "Yield: 16 slices",
    "For the Earl Grey Cake",
    "3 tbsp (12 g) Earl Grey tea", "2 1/4 cups (282 g) all-purpose flour",
    "For the Earl Grey Milk Soak",
    "1/2 cup (120 ml) whole milk", "1/2 cup (150 g) sweetened condensed milk",
    "For the Lavender Cream Cheese Frosting",
    "8 oz (226 g) cream cheese, cold", "2 cups (260 g) powdered sugar",
    "For the Earl Grey Cake", "Preheat the oven to 350°F (175°C).",
  ];
  const ingredients = [
    "3 tbsp (12 g) Earl Grey tea", "2 1/4 cups (282 g) all-purpose flour",
    "1/2 cup (120 ml) whole milk", "1/2 cup (150 g) sweetened condensed milk",
    "8 oz (226 g) cream cheese, cold", "2 cups (260 g) powdered sugar",
  ];
  const out = segmentIngredients(lines, ingredients, sectionNames(londonFogInstructions));
  assert.equal(out[0], "3 tbsp (12 g) Earl Grey tea (for the Earl Grey Cake)");
  assert.equal(out[2], "1/2 cup (120 ml) whole milk (for the Earl Grey Milk Soak)");
  assert.equal(out[5], "2 cups (260 g) powdered sugar (for the Lavender Cream Cheese Frosting)");
});

test("no confident match leaves ingredients untouched", () => {
  const ingredients = ["1 cup flour", "2 eggs"];
  assert.deepEqual(segmentIngredients(["Some blog post"], ingredients), ingredients);
  assert.deepEqual(segmentIngredients([], ingredients), ingredients);
});
