import { test } from "node:test";
import assert from "node:assert/strict";
import { parseComponentHeading, splitHeadingPrefix } from "./component-heading.ts";

test("shared heading parser: bare, for-the, make-the, assembly (25)", () => {
  assert.equal(parseComponentHeading("Cake")?.label, "For the Cake");
  assert.equal(parseComponentHeading("Frosting")?.component, "Frosting");
  assert.equal(parseComponentHeading("For the Earl Grey milk:")?.component,
    "Earl Grey milk");
  assert.equal(parseComponentHeading("Make the dough")?.label, "For the dough");
  assert.equal(parseComponentHeading("Assembling the Cake")?.kind, "assembly");
  assert.equal(parseComponentHeading("Salt"), null);
  assert.equal(parseComponentHeading("Ingredients"), null);
  assert.equal(parseComponentHeading("2 cups flour"), null);
  assert.equal(parseComponentHeading("Whisk the flour."), null);
  assert.equal(parseComponentHeading("Milk soak:",
    { allowDecoratedBare: true })?.component, "Milk soak");
  assert.equal(parseComponentHeading("Simple syrup",
    { known: ["For the simple syrup"] })?.component, "Simple syrup");
});
test("heading prefixes: bare component yes, Bake: no (25)", () => {
  assert.equal(splitHeadingPrefix("Frosting: beat the butter.")?.heading.label,
    "For the Frosting");
  assert.equal(splitHeadingPrefix("Bake: 25 minutes"), null);
  assert.equal(splitHeadingPrefix("Note: chill overnight"), null);
});
