import { test } from "node:test";
import assert from "node:assert/strict";
import { cardTime } from "./recipe-time.ts";

test("summed stage range becomes one rounded figure", () => {
  // 20 + 35 + 10–22 = 65–77 min across three stages.
  assert.equal(
    cardTime("20 min chill + 35 min freeze + 10–22 min bake").label,
    "About 1 hr 15 min",
  );
  // 10 + 15 + 20–25 = 45–50 min.
  assert.equal(
    cardTime("10 min chill + 15 min freeze + 20–25 min bake").label,
    "About 45 min",
  );
});

test("summed stages without a range drop 'listed'", () => {
  assert.equal(
    cardTime("20 min chill + 35 min freeze + 15 min bake").label,
    "About 1 hr 10 min",
  );
});

test("long multi-stage label keeps first stage with a trailing +", () => {
  assert.equal(
    cardTime("Up to 1 hour + up to 2 hours chill, 11-13 minutes bake").label,
    "1 hr+",
  );
});

test("stated totals and single stages keep their range", () => {
  assert.equal(cardTime("65–77 min total").label, "1 hr 5–17 min total");
  assert.equal(cardTime("9–12 min bake").label, "9–12 min bake");
  assert.equal(cardTime("").label, "");
});
