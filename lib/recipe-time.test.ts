import { test } from "node:test";
import assert from "node:assert/strict";
import { cardTime, durationAdjective } from "./recipe-time.ts";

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

test("timer button durations read as compound adjectives", () => {
  assert.equal(durationAdjective("3 minutes"), "3-minute");
  assert.equal(durationAdjective("1 minute"), "1-minute");
  assert.equal(durationAdjective("30 seconds"), "30-second");
  assert.equal(durationAdjective("2 hours"), "2-hour");
  assert.equal(durationAdjective("25-30 minutes"), "25–30-minute");
  assert.equal(durationAdjective("25 to 30 mins"), "25–30-minute");
  assert.equal(durationAdjective("1 hour 15 minutes"), "1-hour-15-minute");
  assert.equal(durationAdjective("1 hour and 15 minutes"), "1-hour-15-minute");
});

test("short clear ranges keep their range; unknown time stays blank", () => {
  assert.equal(cardTime("9–12 min bake").label, "9–12 min bake");
  assert.equal(cardTime("1–2 hr chill").label, "1–2 hr chill");
  assert.equal(cardTime("").label, "");
  assert.equal(cardTime(null).label, "");
  assert.equal(cardTime(undefined).label, "");
  assert.equal(cardTime("Time not stated").label, "");
  assert.equal(cardTime("unknown").kind, "missing");
});

test("unclear hour-plus-minute ranges become one rounded figure", () => {
  assert.equal(cardTime("At least 16 hr 30–40 min").label, "About 16½ hr");
  assert.equal(
    cardTime("At least 16 hours 30-40 minutes chill").label,
    "About 16½ hr chill",
  );
  assert.equal(cardTime("65–77 min total").label, "About 1 hr 15 min total");
  assert.equal(cardTime("2 hr 10–20 min bake").label, "About 2 hr 15 min bake");
  assert.equal(cardTime("At least 16 hr 35 min total").label, "About 16½ hr total");
  assert.equal(cardTime("At least 16 hr 35 min").label, "About 16½ hr");
});
