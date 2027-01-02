import { test } from "node:test";
import assert from "node:assert/strict";
import { rankIdeas } from "./recommend.ts";
import type { Idea, Profile, Recipe } from "./types.ts";

const idea = (id: number, title: string, tags: string[], extra: Partial<Idea> = {}): Idea => ({
  id, title, creator: "Someone", summary: "", tags,
  sourceUrl: `https://example.com/${id}`, embedUrl: null, ...extra,
});
const recipe = (id: number, tags: string[], extra: Partial<Recipe> = {}): Recipe => ({
  id, title: `Recipe ${id}`, creator: "Baker", category: "cookies", summary: "",
  tags, ingredients: [], ingredientsDetail: [], method: [], notes: null,
  yieldText: null, timeText: null, sourceUrl: null, embedUrl: null,
  featured: false, groupLabel: null, variantNote: null,
  extractionSource: null, sortOrder: id, ...extra,
});
const profile = (extra: Partial<Profile> = {}): Profile => ({
  id: "me", name: "Me", emoji: "", pantry: [], favs: [], done: {},
  ratings: {}, photos: {}, ...extra,
});
const ideas = [
  idea(1, "Matcha Cookies", ["matcha", "cookies"]),
  idea(2, "Lemon Loaf", ["lemon", "loaf"]),
  idea(3, "Hojicha Tiramisu", ["hojicha", "tiramisu"]),
  idea(4, "Plain Scones", ["scones"]),
];

test("favorites and pantry rank ideas, with reasons, no duplicates", () => {
  const recipes = [recipe(10, ["matcha"], { ingredients: ["matcha powder"] })];
  const me = profile({ favs: [10], pantry: ["hojicha", "flour"] });
  const sections = rankIdeas(ideas, recipes, me, new Date("2026-12-30T12:00:00"));
  const flat = sections.flatMap((s) => s.items);
  assert.equal(flat.length, ideas.length);
  assert.equal(new Set(flat.map((r) => r.idea.id)).size, ideas.length);
  assert.equal(sections[0].title, "Top picks for you");
  const matcha = flat.find((r) => r.idea.id === 1)!;
  assert.match(matcha.why ?? "", /matcha/);
  const hojicha = flat.find((r) => r.idea.id === 3)!;
  assert.match(hojicha.why ?? "", /Uses your hojicha/);
  // Staple-only pantry matches never claim a reason.
  assert.ok(!flat.some((r) => /Uses your flour/.test(r.why ?? "")));
});

test("ideas already in the book are dropped", () => {
  const recipes = [recipe(10, [], { sourceUrl: "https://www.example.com/2/" })];
  const sections = rankIdeas(ideas, recipes, null);
  assert.ok(!sections.flatMap((s) => s.items).some((r) => r.idea.id === 2));
});

test("guests get theme shelves covering every idea once", () => {
  const sections = rankIdeas(ideas, [], null);
  const titles = sections.map((s) => s.title);
  assert.ok(titles.includes("Cookies and bars"));
  assert.ok(titles.includes("Tiramisu and no-bake"));
  assert.equal(sections.flatMap((s) => s.items).length, ideas.length);
});

test("low ratings push a flavor down", () => {
  const recipes = [recipe(10, ["lemon"])];
  const me = profile({ ratings: { 10: { stars: 1, review: "" } }, favs: [] });
  const sections = rankIdeas(ideas, recipes, me, new Date("2026-12-30T12:00:00"));
  const lemon = sections.flatMap((s) => s.items).find((r) => r.idea.id === 2)!;
  assert.ok(lemon.score < 0);
});

test("expired pantry is separate, never 'before it expires' (30)", () => {
  const me = profile({
    pantry: ["hojicha", "matcha"],
    pantryMeta: {
      hojicha: { expires: "2026-12-20" }, // past, vs today below
      matcha: { expires: "2027-01-03" },  // within 7 days
    },
  });
  const sections = rankIdeas(ideas, [], me, new Date("2026-12-30T12:00:00"));
  const flat = sections.flatMap((s) => s.items);
  const hojicha = flat.find((r) => r.idea.id === 3)!;
  assert.deepEqual(hojicha.expiredPantryHits, ["hojicha"]);
  assert.deepEqual(hojicha.pantryHits, []);
  assert.ok(!/before it expires/.test(hojicha.why ?? ""));
  assert.match(hojicha.why ?? "", /past its listed date/);
  const expiredSection = sections.find((s) => s.title === "Check dates first");
  assert.ok(expiredSection?.items.some((r) => r.idea.id === 3));
  assert.ok(!sections[0].items.some((r) => r.idea.id === 3));
  const matcha = flat.find((r) => r.idea.id === 1)!;
  assert.deepEqual(matcha.expiringPantryHits, ["matcha"]);
  assert.match(matcha.why ?? "", /before it expires/);
  assert.equal(matcha.freshness.expiresInDays, 4);
  assert.equal(matcha.source.host, "example.com");
  assert.equal(matcha.source.creator, "Someone");
});
test("canonical URL dedupe: saved and duplicate ideas drop (30)", () => {
  const dupes = [
    idea(1, "Matcha Cookies", ["matcha"],
      { sourceUrl: "http://www.example.com/a/?utm_source=x" }),
    idea(2, "Matcha Cookies Again", ["matcha"],
      { sourceUrl: "https://example.com/a" }),
    idea(3, "Lemon Loaf", ["lemon"],
      { sourceUrl: "https://example.com/b/?igsh=abc" }),
  ];
  const recipes = [recipe(10, [], { sourceUrl: "https://www.example.com/b/" })];
  const flat = rankIdeas(dupes, recipes, null)
    .flatMap((s) => s.items);
  assert.deepEqual(flat.map((r) => r.idea.id), [1]);
});
test("larger shelves when the pool allows (30)", () => {
  const many = Array.from({ length: 20 }, (_, i) =>
    idea(i + 1, `Matcha Bake ${i + 1}`, ["matcha"]));
  const recipes = [recipe(10, ["matcha"])];
  const me = profile({ favs: [10] });
  const sections = rankIdeas(many, recipes, me, new Date("2026-12-30T12:00:00"));
  assert.equal(sections[0].title, "Top picks for you");
  assert.equal(sections[0].items.length, 6);
  assert.equal(sections.flatMap((s) => s.items).length, 20);
});
