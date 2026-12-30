import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTool, toolSatisfied, toolStatus } from "./pantry-tools.ts";
import { toolsForRecipe, toolsFromMethod } from "./recipe-tools.ts";

test("synonyms satisfy each other", () => {
  assert.ok(toolSatisfied("loaf pan", ["loaf tin"]));
  assert.ok(toolSatisfied("baking sheet", ["cookie sheet"]));
  assert.ok(toolSatisfied("sheet pan", ["baking sheet"]));
  assert.ok(toolSatisfied("muffin tin", ["muffin pan"]));
  assert.ok(!toolSatisfied("bundt pan", ["loaf pan"]));
});

test("sizes must match when both sides name one", () => {
  assert.ok(toolSatisfied("9-inch springform pan", ["springform pan"]));
  assert.ok(toolSatisfied("springform pan", ["9-inch springform pan"]));
  assert.ok(toolSatisfied("9x13-inch metal pan", ["9x13-inch baking pan"]));
  assert.ok(!toolSatisfied("9-inch springform pan", ["8-inch springform pan"]));
  assert.ok(!toolSatisfied("9x13-inch baking pan", ["8x8-inch baking pan"]));
});

test("electric mixer is either kind; stand and hand stay distinct", () => {
  assert.ok(toolSatisfied("electric mixer", ["stand mixer"]));
  assert.ok(toolSatisfied("electric mixer", ["hand mixer"]));
  assert.ok(toolSatisfied("stand mixer", ["electric mixer"]));
  assert.ok(!toolSatisfied("stand mixer", ["hand mixer"]));
});

test("toolStatus splits have and missing", () => {
  assert.deepEqual(
    toolStatus(["stand mixer", "springform pan"], ["stand mixer"]),
    { have: ["stand mixer"], missing: ["springform pan"] });
  assert.deepEqual(toolStatus([], ["stand mixer"]), { have: [], missing: [] });
});

test("parseTool splits size from base", () => {
  assert.deepEqual(parseTool("9×9 inch light metal baking pan"),
    { base: "baking pan", size: "9x9inch" });
  assert.deepEqual(parseTool("loaf tin"), { base: "loaf pan", size: null });
});

test("corpus false negatives now extract; parchment noise is gone", () => {
  const tools = toolsFromMethod([
    "Line a baking sheet with parchment. Pour into a lined loaf tin.",
    "Cream the butter with an electric mixer, then blend with an immersion blender.",
    "Press the dough into a parchment-lined springform pan.",
    "Pour into a 12\" x 18\" sheet pan and bake.",
    "Divide between two 9-inch round cake pans.",
  ]);
  assert.ok(tools.includes("baking sheet"), tools.join());
  assert.ok(tools.includes("loaf tin"), tools.join());
  assert.ok(tools.includes("electric mixer"), tools.join());
  assert.ok(tools.includes("immersion blender"), tools.join());
  assert.ok(tools.includes("springform pan"), tools.join());
  assert.ok(tools.some((t) => t.includes("sheet pan")), tools.join());
  assert.ok(tools.some((t) => t.includes("9-inch") && t.includes("cake pan")), tools.join());
  assert.ok(!tools.some((t) => /parchment/.test(t)), tools.join());
});

test("optional appliance alternatives are not needs; required ones are", () => {
  assert.deepEqual(toolsFromMethod([
    "Bake at 220°C for 30 minutes; air fryer works at the same setting."]), []);
  assert.deepEqual(toolsFromMethod([
    "Cook in the air fryer at 350°F for 12 minutes."]), ["air fryer"]);
});

test("ordinary kitchen gear stays out", () => {
  assert.deepEqual(toolsFromMethod([
    "Whisk in a medium bowl, simmer in a saucepan, dust through a sieve, roll out with a rolling pin."]), []);
});

test("toolsForRecipe derives from method when nothing is stored", () => {
  assert.deepEqual(toolsForRecipe({
    method: ["Grease a 9-inch springform pan."] }), ["9-inch springform pan"]);
  assert.deepEqual(toolsForRecipe({
    tools: ["Bundt pan"], method: ["Grease a springform pan."] }), ["Bundt pan"]);
  assert.deepEqual(toolsForRecipe({ tools: [], method: ["Stir in a bowl."] }), []);
});
