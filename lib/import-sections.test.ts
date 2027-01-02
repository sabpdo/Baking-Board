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

import { groupMethodSteps } from "./import-sections.ts";

test("method boxes: assembling is its own box, numbering global", () => {
  const steps = [
    "For the Earl Grey Cake: preheat the oven.",
    "Whisk the flour.",
    "For the Earl Grey Milk Soak: steep the tea.",
    "Mix in the condensed milk.",
    "For the Lavender Cream Cheese Frosting: whip the butter.",
    "Beat in the sugar.",
    "Assembling the Cake: poke holes in the cooled cake.",
    "Pour the soak over, then frost.",
  ];
  const groups = groupMethodSteps(steps);
  assert.deepEqual(groups.map((g) => g.label), [
    "For the Earl Grey Cake", "For the Earl Grey Milk Soak",
    "For the Lavender Cream Cheese Frosting", "Assembling the Cake",
  ]);
  assert.deepEqual(groups.map((g) => g.rows.length), [2, 2, 2, 2]);
  assert.deepEqual(groups.flatMap((g) => g.rows.map((r) => r.i)),
    [0, 1, 2, 3, 4, 5, 6, 7]);
  // Heading text is not repeated inside the step.
  assert.equal(groups[3].rows[0].text, "Poke holes in the cooled cake.");
  assert.equal(groups[0].rows[0].text, "Preheat the oven.");
});

test("method boxes: plain steps stay one unlabelled group", () => {
  const groups = groupMethodSteps(["Mix.", "Bake: 25 minutes.", "Cool."]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, null);
  assert.equal(groups[0].rows.length, 3);
});

import { decodeEntities, decodeEntitiesDeep, labelledDuration, methodSectionNames } from "./import-sections.ts";

test("To make the cake headings segment like For the cake", () => {
  const groups = groupMethodSteps([
    "To make the cake: Preheat the oven.",
    "Whisk the flour.",
    "To make the frosting: Beat the butter.",
    "To assemble the cake: Stack the layers.",
    "To make the chili oil: Heat the oil.",
  ]);
  assert.deepEqual(groups.map((g) => g.label), [
    "For the cake", "For the frosting",
    "To assemble the cake", "For the chili oil",
  ]);
  assert.deepEqual(methodSectionNames([
    "To make the cake: Preheat.", "Whisk.", "To make the frosting: Beat.",
  ]), ["For the cake", "For the frosting"]);
});

test("bare page headings match known method sections", () => {
  const out = segmentIngredients(
    ["Cake", "2 cups flour", "Frosting", "1 cup butter",
     "2 cups powdered sugar", "3 eggs"],
    ["2 cups flour", "3 eggs", "1 cup butter", "2 cups powdered sugar"],
    ["For the cake", "For the frosting"]);
  // Page order differs from JSON-LD order here, so no guessing:
  // either fully segmented in order or untouched.
  assert.ok(out.every((l) => !l.includes("(for the")) ||
    out[0].includes("(for the cake)"));
  const inOrder = segmentIngredients(
    ["Cake", "2 cups flour", "3 eggs", "Frosting", "1 cup butter",
     "2 cups powdered sugar"],
    ["2 cups flour", "3 eggs", "1 cup butter", "2 cups powdered sugar"],
    ["For the cake", "For the frosting"]);
  assert.equal(inOrder[0], "2 cups flour (for the Cake)");
  assert.equal(inOrder[3], "2 cups powdered sugar (for the Frosting)");
});

test("entities and ISO durations decode", () => {
  assert.equal(decodeEntities("don&#39;t &amp; it&#8217;s &#x2014; ok"),
    "don't & it\u2019s \u2014 ok");
  assert.equal(labelledDuration("P0Y0M0DT2H10M0.000S", "total"),
    "2 hr 10 min total");
  assert.equal(labelledDuration("PT38M", "bake"), "38 min bake");
  assert.equal(labelledDuration("P1DT2H", "total"), "26 hr total");
  assert.equal(labelledDuration(null, "total"), null);
});

test("Japanese Strawberry Shortcake: split WPRM lines segment by component", () => {
  const instructions = [
    { "@type": "HowToSection", name: "Sponge", itemListElement: [
      { text: "Preheat the oven to 140°C." }, { text: "Bake for 70 minutes." }] },
    { "@type": "HowToSection", name: "Whipped Cream", itemListElement: [
      { text: "Whip the cream." }, { text: "Beat until stiff peaks" }] },
    { "@type": "HowToSection", name: "Assembly", itemListElement: [
      { text: "Combine the sugar and water." }, { text: "Slice the strawberries." }] },
  ];
  const method = methodFromInstructions(instructions);
  assert.equal(method[0], "For the Sponge: preheat the oven to 140°C.");
  assert.equal(method[2], "For the Whipped Cream: whip the cream.");
  assert.equal(method[4], "Assembly: combine the sugar and water.");
  assert.deepEqual(groupMethodSteps(method).map((g) => g.label),
    ["For the Sponge", "For the Whipped Cream", "Assembly"]);

  // Card lines as the page serves them: amount / unit / name split.
  const lines = [
    "Sponge", "4", "large eggs", "60", "g", "Whole milk (1/4 cup)",
    "45", "ml", "Vegetable oil (3 tbsp)", "55", "g", "Cornstarch (1/3 cup 2 tbsp)",
    "55", "g", "All-purpose flour (1/3 cup 2 tbsp)",
    "90", "g", "Granulated sugar (1/3 cup 2 tbsp)",
    "Simple syrup", "65", "g", "Granulated sugar (1/3 cup)",
    "80", "ml", "Water (1/3 cup)",
    "Whipped Cream", "600", "ml", "Whipped Cream (2 1/2 cups)",
    "100", "g", "Granulated sugar (1/2 cup)", "1 tsp", "Vanilla extract",
    "Assembly", "370", "g", "Strawberries (13oz)",
  ];
  const ingredients = [
    "4 large eggs", "60g Whole milk (1/4 cup)", "45ml Vegetable oil (3 tbsp)",
    "55g Cornstarch (1/3 cup 2 tbsp)", "55g All-purpose flour (1/3 cup 2 tbsp)",
    "90g Granulated sugar (1/3 cup 2 tbsp)", "65g Granulated sugar (1/3 cup)",
    "80ml Water (1/3 cup)", "600ml Whipped Cream (2 1/2 cups)",
    "100g Granulated sugar (1/2 cup)", "1 tsp Vanilla extract",
    "370g Strawberries (13oz)",
  ];
  const out = segmentIngredients(lines, ingredients,
    [...sectionNames(instructions), ...methodSectionNames(method)]);
  assert.deepEqual(out, [
    "4 large eggs (for the Sponge)",
    "60g Whole milk (1/4 cup) (for the Sponge)",
    "45ml Vegetable oil (3 tbsp) (for the Sponge)",
    "55g Cornstarch (1/3 cup 2 tbsp) (for the Sponge)",
    "55g All-purpose flour (1/3 cup 2 tbsp) (for the Sponge)",
    "90g Granulated sugar (1/3 cup 2 tbsp) (for the Sponge)",
    "65g Granulated sugar (1/3 cup) (for the Simple syrup)",
    "80ml Water (1/3 cup) (for the Simple syrup)",
    "600ml Whipped Cream (2 1/2 cups) (for the Whipped Cream)",
    "100g Granulated sugar (1/2 cup) (for the Whipped Cream)",
    "1 tsp Vanilla extract (for the Whipped Cream)",
    "370g Strawberries (13oz) (assembly)",
  ]);
});

test("partner entities: named, hex, double-encoded, deep", () => {
  assert.equal(
    decodeEntities("It&#8217;s &frac12; cup, spooned &amp; leveled &mdash; caf&eacute;"),
    "It\u2019s \u00bd cup, spooned & leveled \u2014 caf\u00e9");
  assert.equal(decodeEntities("&amp;#8217; &#x27; &unknown; &#99999999;"),
    "\u2019 ' &unknown; &#99999999;");
  assert.deepEqual(decodeEntitiesDeep({
    title: "Mom&#8217;s &amp; Dad&#8217;s",
    ingredientsDetail: [{ name: "flour (spooned &amp; leveled)" }],
    imageUrl: "data:image/jpeg;base64,abc&amp;def",
  }), {
    title: "Mom\u2019s & Dad\u2019s",
    ingredientsDetail: [{ name: "flour (spooned & leveled)" }],
    imageUrl: "data:image/jpeg;base64,abc&amp;def",
  });
});

test("Pineapple Buns: checkbox lines, prep-note lines, The-headings segment", () => {
  const instructions = [
    { "@type": "HowToSection", name: "The Tangzhong", itemListElement: [
      { text: "Whisk the flour and water." }] },
    { "@type": "HowToSection", name: "The Dough", itemListElement: [
      { text: "Heat the milk." }] },
    { "@type": "HowToSection", name: "The Topping", itemListElement: [
      { text: "Mix the topping." }] },
  ];
  const method = methodFromInstructions(instructions);
  assert.deepEqual(method, [
    "For the Tangzhong: whisk the flour and water.",
    "For the Dough: heat the milk.",
    "For the Topping: mix the topping.",
  ]);
  // Card lines as elasdenis.com serves them: checkbox, amount, unit,
  // name, and prep notes each on their own line; ingredient heading
  // is "The Toppings" (plural) and Egg Wash has no method section.
  const lines = [
    "Ingredients", "The Tangzhong",
    "▢", "20", "g", "all-purpose flour",
    "▢", "⅓", "cup", "water",
    "The Dough",
    "▢", "1/2", "cup", "milk",
    "▢", "55", "g", "unsalted butter", "melted",
    "The Toppings",
    "▢", "135", "g", "sugar",
    "▢", "55", "g", "unsalted butter", "at room temperature",
    "The Egg Wash",
    "▢", "1", "Tbsp.", "milk",
    "▢", "1", "egg yolk",
  ];
  const ingredients = [
    "20 g all-purpose flour", "⅓ cup water", "1/2 cup milk",
    "55 g unsalted butter (melted)", "135 g sugar",
    "55 g unsalted butter (at room temperature)",
    "1 Tbsp. milk", "1 egg yolk",
  ];
  const out = segmentIngredients(lines, ingredients,
    [...sectionNames(instructions), ...methodSectionNames(method)]);
  assert.deepEqual(out, [
    "20 g all-purpose flour (for the Tangzhong)",
    "⅓ cup water (for the Tangzhong)",
    "1/2 cup milk (for the Dough)",
    "55 g unsalted butter (melted) (for the Dough)",
    "135 g sugar (for the Topping)",
    "55 g unsalted butter (at room temperature) (for the Topping)",
    "1 Tbsp. milk (for the Egg Wash)",
    "1 egg yolk (for the Egg Wash)",
  ]);
});

import { recipeTimeText, splitInstructionString } from "./import-sections.ts";
test("instruction strings split conservatively (46)", () => {
  assert.deepEqual(
    splitInstructionString("Mix the flour. Bake 25 minutes at 350°F. Cool."),
    ["Mix the flour. Bake 25 minutes at 350°F. Cool."]);
  assert.deepEqual(
    splitInstructionString("1. Mix the flour. 2. Bake 25 minutes. 3. Cool."),
    ["Mix the flour.", "Bake 25 minutes.", "Cool."]);
  assert.deepEqual(
    splitInstructionString("Whisk the flour.\nBake 25 minutes.\nCool on a rack."),
    ["Whisk the flour.", "Bake 25 minutes.", "Cool on a rack."]);
  assert.deepEqual(
    methodFromInstructions("For the frosting:\nBeat the butter.\nAdd sugar."),
    ["For the frosting: beat the butter.", "Add sugar."]);
  // Trailing heading preserved, not dropped.
  assert.deepEqual(
    splitInstructionString("Bake the cake.\nFor the frosting:"),
    ["Bake the cake.", "For the frosting"]);
});
test("cookTime stays cook; ISO weeks count (46)", () => {
  assert.equal(labelledDuration("PT38M", "cook"), "38 min cook");
  assert.equal(recipeTimeText({ cookTime: "PT38M" }), "38 min cook");
  assert.equal(recipeTimeText({ totalTime: "PT1H", cookTime: "PT38M" }),
    "1 hr total");
  assert.equal(labelledDuration("P2W", "total"), "336 hr total");
  assert.equal(labelledDuration("P1W2D", "total"), "216 hr total");
});
test("bare Cake/Frosting headings and single component (25)", () => {
  const groups = groupMethodSteps([
    "Cake", "Whisk the flour.", "Bake 30 minutes.",
    "Frosting: beat the butter.", "Add the sugar.",
  ]);
  assert.deepEqual(groups.map((g) => [g.label, g.rows.length]),
    [["For the Cake", 2], ["For the Frosting", 2]]);
  const single = groupMethodSteps(["For the cake: whisk.", "Bake."]);
  assert.deepEqual(single.map((g) => g.label), ["For the cake"]);
  // Trailing/unmatched heading keeps its (empty) box.
  const trailing = groupMethodSteps(["Mix.", "Bake.", "For the frosting"]);
  assert.deepEqual(trailing.map((g) => [g.label, g.rows.length]),
    [[null, 2], ["For the frosting", 1]]);
  const segmented = segmentIngredients(
    ["Cake", "2 cups flour", "3 eggs"],
    ["2 cups flour", "3 eggs"], []);
  assert.deepEqual(segmented,
    ["2 cups flour (for the Cake)", "3 eggs (for the Cake)"]);
});
