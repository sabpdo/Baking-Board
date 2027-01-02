import { test } from "node:test";
import assert from "node:assert/strict";
import {
  labeledTimeYield, lowResolutionNote, photoFileProblem, planResize,
  sanitizeExtractedRecipe, cleanOcrText,
} from "./photo-prep.ts";

test("vision resize caps the long edge and never upscales", () => {
  assert.deepEqual(planResize(4032, 3024, { maxEdge: 2048 }),
    { width: 2048, height: 1536, scale: 2048 / 4032 });
  const small = planResize(800, 600, { maxEdge: 2048 });
  assert.equal(small.width, 800); assert.equal(small.height, 600);
});

test("OCR resize upscales small photos toward 1800, caps huge ones", () => {
  const up = planResize(900, 1200, { maxEdge: 2600, minEdge: 1800 });
  assert.equal(Math.max(up.width, up.height), 1800);
  const down = planResize(4032, 3024, { maxEdge: 2600, minEdge: 1800 });
  assert.equal(Math.max(down.width, down.height), 2600);
});

test("rotation swaps axes before measuring", () => {
  const r = planResize(3024, 4032, { maxEdge: 2048, rotation: 90 });
  assert.equal(r.width, 2048); assert.equal(r.height, 1536);
});

test("file validation rejects non-photos and oversize, allows HEIC", () => {
  assert.match(photoFileProblem({ name: "notes.pdf", type: "application/pdf", size: 10 })!, /not a photo/);
  assert.match(photoFileProblem({ name: "a.jpg", type: "image/jpeg", size: 40 * 1024 * 1024 })!, /too large/);
  assert.equal(photoFileProblem({ name: "IMG_1.HEIC", type: "", size: 2_000_000 }), null);
  assert.equal(photoFileProblem({ name: "shot.png", type: "image/png", size: 500_000 }), null);
});

test("low resolution is flagged, normal photos are not", () => {
  assert.match(lowResolutionNote(640, 480)!, /small print/);
  assert.equal(lowResolutionNote(3024, 4032), null);
});

test("sanitize trims/caps and nulls unknown time and yield", () => {
  const r = sanitizeExtractedRecipe({
    title: "  Lemon   bars ", summary: "A lemon bar.",
    ingredients: [" 1 cup flour ", "", 42, "2 eggs"],
    method: ["Mix.", "  Bake 25 minutes at 350°F. "],
    timeText: "unknown", yieldText: "Not specified",
    warnings: ["Sugar amount was blurry"],
  });
  assert.equal(r.title, "Lemon bars");
  assert.deepEqual(r.ingredients, ["1 cup flour", "2 eggs"]);
  assert.equal(r.method[1], "Bake 25 minutes at 350°F.");
  assert.equal(r.timeText, null); assert.equal(r.yieldText, null);
  assert.deepEqual(r.warnings, ["Sugar amount was blurry"]);
});

test("sanitize keeps a shown time exactly as transcribed", () => {
  const r = sanitizeExtractedRecipe({ title: "X", timeText: "Bake: 25 min", yieldText: "Makes 12" });
  assert.equal(r.timeText, "Bake: 25 min"); assert.equal(r.yieldText, "Makes 12");
});

test("OCR cleanup fixes spacing without rewriting amounts", () => {
  assert.equal(cleanOcrText("• 1 / 2 cup sugar\nBake at 350 ° F"),
    "1/2 cup sugar\nBake at 350°F");
});

test("only labeled time/yield lines are promoted from OCR", () => {
  const { timeText, yieldText } = labeledTimeYield(
    "Lemon Bars\nPrep: 15 minutes\nBake for 25 minutes until set.\nMakes 12 bars");
  assert.equal(timeText, "Prep: 15 minutes");
  assert.equal(yieldText, "Makes: 12 bars");
  assert.equal(labeledTimeYield("Bake 25 minutes.").timeText, null);
});

test("photo extraction entities decode", () => {
  const r = sanitizeExtractedRecipe({
    title: "Cr&egrave;me br&ucirc;l&eacute;e",
    ingredients: ["&frac12; cup cream &amp; milk"],
    method: ["Bake until it&#8217;s set."],
  });
  assert.equal(r.title, "Cr\u00e8me br\u00fbl\u00e9e");
  assert.deepEqual(r.ingredients, ["\u00bd cup cream & milk"]);
  assert.deepEqual(r.method, ["Bake until it\u2019s set."]);
  assert.equal(cleanOcrText("It&#8217;s &amp; ready"), "It's & ready");
});

import { capPhotoSelection } from "./photo-prep.ts";
test("photo caps warn instead of truncating silently (47)", () => {
  const many = sanitizeExtractedRecipe({
    title: "x".repeat(200),
    summary: "A generated summary.",
    ingredients: Array.from({ length: 90 }, (_, i) => `${i} g flour`),
    method: Array.from({ length: 70 }, () => "Mix."),
    warnings: ["Blurry amount"],
  });
  assert.equal(many.truncated, true);
  assert.equal(many.ingredients.length, 80);
  assert.equal(many.method.length, 60);
  assert.ok(many.warnings.some((w) => /first 80 ingredients/.test(w)));
  assert.ok(many.warnings.some((w) => /title was longer/.test(w)));
  assert.ok(many.warnings.includes("Blurry amount"));
  assert.equal(many.summaryDraft, true);
  assert.match(many.summaryLabel ?? "", /Draft summary/);
  const clean = sanitizeExtractedRecipe({ title: "Bars", ingredients: ["1 cup flour"] });
  assert.equal(clean.truncated, false);
  assert.equal(clean.summaryDraft, false);
  assert.equal(clean.summaryLabel, null);
  const capped = capPhotoSelection([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(capped.kept, [1, 2, 3, 4, 5, 6]);
  assert.match(capped.warnings[0], /first 6 photos/);
});
