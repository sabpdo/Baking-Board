import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");
const client = ["../app/page.tsx", "../app/page-helpers.ts",
  "../app/ui-shared.tsx", "../app/discover-panel.tsx",
  "../app/bake-today-panel.tsx", "../app/search-cookbook.tsx"]
  .map(read).join("\n");

/* Audit 1: README/UI privacy matches the public API. Favorites and
 * uploads are the public Discover cookbook; pantry/done private. */
test("privacy disclosure matches the state API", () => {
  const readme = read("../README.md");
  assert.ok(readme.includes("Public cookbook, private pantry"));
  assert.ok(!readme.includes(
    "favorites, done dates, and imported recipes are visible only"));
  assert.ok(client.includes("Your public cookbook: your caption,"));
  assert.ok(client.includes("Your pantry, done dates"));
  const state = read("../app/api/state/route.ts");
  assert.ok(state.includes("favorites, uploaded recipes"));
});

/* Audit 2: page.tsx monolith split into named modules. */
test("page monolith is split", () => {
  const page = read("../app/page.tsx");
  assert.ok(page.split("\n").length < 5600,
    `page.tsx is ${page.split("\n").length} lines`);
  for (const mod of ["./page-helpers", "./ui-shared",
      "./discover-panel", "./bake-today-panel", "./search-cookbook"])
    assert.ok(page.includes(`from "${mod}"`), mod);
});

/* Audit 3: daily-seed atomic, no silent truncation. */
test("daily-seed validates first and writes in one transaction", () => {
  const seed = read("../app/api/daily-seed/route.ts");
  assert.ok(seed.includes("nothing was written"));
  assert.ok(seed.includes("q.transaction(queries"));
  assert.ok(!seed.includes(".slice(0, 50)"));
  assert.ok(!seed.includes(".slice(0, 30)"));
  assert.ok(!seed.includes(".slice(0, 10)"));
  assert.ok(seed.includes("rejected: reelsIn.length - reels.length"));
  const discover = read("../app/api/discover/route.ts");
  assert.ok(!discover.includes(".slice(0, 50)"));
});

/* Audit 4: no legacy Bake Today GET with pantry/favs in the URL. */
test("bake-today has no GET handler", () => {
  const bake = read("../app/api/bake-today/route.ts");
  assert.ok(!bake.includes("export async function GET"));
  assert.ok(!bake.includes('searchParams.get("pantry")'));
  assert.ok(!bake.includes('searchParams.get("favs")'));
  assert.ok(client.includes('fetch("/api/bake-today", { method: "POST"'));
});

/* Audit 6: source-rating negative cache is short, failures uncached. */
test("source-rating cache tiers", () => {
  const src = read("../app/api/source-rating/route.ts");
  assert.ok(src.includes("POSITIVE_TTL = 24 * 3600 * 1000"));
  assert.ok(src.includes("NEGATIVE_TTL = 3600 * 1000"));
  assert.ok(src.includes("let ttl: number | null = null"));
  assert.ok(src.includes("if (ttl !== null)"));
});

/* Audit 7: private-copy proves the insert landed before 201. */
test("private-copy cannot false-succeed on id collision", () => {
  const extractor = read("../app/api/extractor/route.ts");
  assert.ok(extractor.includes("randomInt(0, 1000)"));
  assert.ok(extractor.includes("RETURNING recipe_id"));
  assert.ok(extractor.includes("for (let attempt = 0; attempt < 5; attempt++)"));
  assert.ok(extractor.includes("could not be saved"));
  assert.ok(!extractor.includes("Math.random() * 100000"));
});

/* Audit 8: health config detail is operator-only. */
test("health public answer is ok-only", () => {
  const health = read("../app/api/health/route.ts");
  assert.ok(health.includes("return NextResponse.json({ ok }"));
  assert.ok(health.includes("adminOk(req)"));
  assert.ok(health.includes('"Cache-Control": "private, no-store"'));
  assert.ok(health.includes('Vary: "x-extractor-token"'));
});

/* Audit 9: server-rendered recipe pages + sitemap. */
test("seo recipe pages exist and are in the sitemap", () => {
  const page = read("../app/recipes/[id]/page.tsx");
  assert.ok(page.includes("generateStaticParams"));
  assert.ok(page.includes('"@type": "Recipe"'));
  assert.ok(page.includes("r.timeText &&"));
  const sitemap = read("../app/sitemap.ts");
  assert.ok(sitemap.includes("/recipes/${r.id}"));
  const layout = read("../app/layout.tsx");
  assert.ok(layout.includes("SEED_RECIPES.map"));
});

/* Audit 10: seed times only where the method states them; the
 * rest stay null (hidden), never invented totals. */
test("seed recipe times are sourced or absent", () => {
  const recipes = ["../public/data-a.json", "../public/data-b.json"]
    .flatMap((f) => JSON.parse(read(f)).recipes);
  assert.equal(recipes.length, 59);
  const missing = recipes.filter((r: any) => !r.timeText);
  // 32 had no time; 10 filled from their own method text.
  assert.equal(missing.length, 22);
  for (const r of recipes) {
    if (!r.timeText) continue;
    // Every filled stage duration appears in the method verbatim
    // (digits), so no total was summed or guessed.
    const method = (r.method ?? []).join(" ");
    if ([6, 9, 18, 36, 43, 47, 50, 54, 56, 59].includes(r.id))
      for (const n of r.timeText.match(/\d+/g) ?? [])
        assert.ok(method.includes(n), `${r.id} time ${n} not in method`);
  }
});
