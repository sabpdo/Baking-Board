import { test } from "node:test";
import assert from "node:assert/strict";
import { groupVersions, sameItem } from "./versions.ts";

const r = (title: string) => ({ title });

test("miso brown butter cookies are versions of each other", () => {
  assert.ok(sameItem(r("Miso Brown Butter Chocolate Chip Cookies"),
    r("Brown Butter Miso Chocolate Chip Cookies")));
});

test("distinct bakes sharing a broad label stay ungrouped", () => {
  const groups = groupVersions([
    r("Thin Brown Butter Chocolate Cookie Stack"),
    r("Miso Brown Butter Chocolate Chip Cookies"),
    r("Brown Butter Chocolate Swirl Cookies"),
    r("Brown Butter Miso Chocolate Chip Cookies"),
    r("Pumpkin Chocolate Chip Cookies"),
    r("Pumpkin Chocolate Chip Muffins"),
    r("Pumpkin Butter Mochi"),
  ]);
  assert.deepEqual(groups.map((g) => g.length), [1, 2, 1, 1, 1, 1]);
});

test("exact same title groups; extra words make it distinct", () => {
  assert.ok(sameItem(r("Tiramisu Cookies"), r("Tiramisu Cookies")));
  assert.ok(sameItem(r("Cut-Out Sugar Cookies"), r("Cutout Sugar Cookies")));
  assert.ok(!sameItem(r("Mango Sticky Rice Mochi Cookies"),
    r("Mango Sticky Rice Cookies")));
  assert.ok(!sameItem(r("No-Chill Cut-Out Sugar Cookies"),
    r("Cut-Out Sugar Cookies")));
});

test("accents fold; singular/plural fold conservatively (29)", () => {
  assert.ok(sameItem(r("Crème Brûlée"), r("Creme Brulee")));
  assert.ok(sameItem(r("Chocolate Chip Cookie"), r("Chocolate Chip Cookies")));
  assert.ok(sameItem(r("Fudge Brownie"), r("Fudge Brownies")));
  assert.ok(sameItem(r("Berry Tart"), r("Berry Tarts")));
  assert.ok(!sameItem(r("Pumpkin Cookie"), r("Pumpkin Muffins")));
  assert.ok(!sameItem(r("Crème Brûlée Cake"), r("Creme Brulee")));
  assert.ok(!sameItem(r("Hummus Cookies"), r("Hummu Cookies")));
});
