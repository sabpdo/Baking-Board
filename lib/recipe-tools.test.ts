import { test } from "node:test";
import assert from "node:assert/strict";
import { extractTools, toolsFromLines, toolsFromMethod } from "./recipe-tools.ts";

test("London Fog method names its pan and food processor", () => {
  const tools = toolsFromMethod([
    "For the Earl Grey Cake: preheat the oven to 350°F (175°C). Grease a 9×9 inch light metal baking pan and line it with parchment paper.",
    "Add the Earl Grey tea and lavender to a food processor and pulse until finely ground.",
    "Whisk together the flour and salt in a medium bowl.",
  ]);
  assert.ok(tools.some((t) => t.includes("9×9") && t.includes("baking pan")));
  assert.ok(tools.includes("food processor"));
  assert.ok(!tools.some((t) => /bowl|whisk/.test(t)));
});

test("equipment section lists items and stops at ingredients", () => {
  const tools = toolsFromLines([
    "Special equipment", "9-inch springform pan", "Stand mixer, piping bag",
    "Ingredients", "2 cups flour",
  ]);
  assert.deepEqual(tools, ["9-inch springform pan", "Stand mixer", "piping bag"]);
});

test("no tools mentioned means no section", () => {
  assert.deepEqual(extractTools({ lines: ["Cake", "Mix and bake."],
    method: ["Stir everything in a bowl.", "Bake 30 minutes."] }), []);
});

test("structured tool field is read", () => {
  assert.deepEqual(extractTools({
    structured: [{ "@type": "HowToTool", name: "Bundt pan" }, "Kitchen scale"],
  }), ["Bundt pan", "Kitchen scale"]);
});

test("nav and affiliate junk is not a special tool", () => {
  const tools = extractTools({
    lines: ["Equipment", "Shop", "Appliances", "Parchment & Mats",
      "(affiliate links):", "Glass Mixing Bowls", "Whisk",
      "Baking Sheets", "Silicone Baking Mats", "Cornstarch:",
      "Buy Now \u2192", "Ingredients", "2 cups flour"],
    structured: ["Spatula", "Bundt pan"],
  });
  assert.ok(!tools.some((t) => /shop|appliances|affiliate|bowl|whisk|buy|cornstarch|spatula/i.test(t)));
  assert.ok(tools.includes("Baking Sheets"));
  assert.ok(tools.includes("Bundt pan"));
});
