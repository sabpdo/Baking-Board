import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inventedAmounts } from "./ai-guard.ts";
import { mergeExtras, usernameProblem } from "./account.ts";
import { toMetricAmount } from "./ingredients.ts";
import { findRecipeAggregate } from "./source-rating.ts";
import { cleanCaption, truncateWords } from "./reel-caption.ts";
import { shortcodeLikePattern } from "./deep-link-queue.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

/* 1: AI amount guard — mixed fractions, spelled numbers, F/C. */
test("ai guard: mixed fractions cannot smuggle an amount", () => {
  assert.deepEqual(inventedAmounts("Use 1 1/2 cups", "1/2 cup flour", ""),
    ["1.5|cup"]);
  assert.deepEqual(inventedAmounts("Use 1½ cups", "1 1/2 cups flour", ""), []);
  assert.deepEqual(inventedAmounts("Use 2 3/4 cups", "2 cups, 3/4 cup", ""),
    ["2.75|cup"]);
});
test("ai guard: spelled numbers count both ways", () => {
  assert.deepEqual(inventedAmounts("two cups", "2 cups", ""), []);
  assert.deepEqual(inventedAmounts("2 cups", "two cups", ""), []);
  assert.deepEqual(inventedAmounts("half an hour", "1/2 hour", ""), []);
  assert.deepEqual(inventedAmounts("half an hour", "30 minutes", ""),
    ["0.5|hr"]);
  assert.deepEqual(
    inventedAmounts("one and a half cups", "1.5 cups", ""), []);
  assert.deepEqual(inventedAmounts("three quarters cup", "3/4 cup", ""), []);
  assert.deepEqual(inventedAmounts("a cup", "1 cup", ""), []);
  assert.deepEqual(inventedAmounts("twenty-five minutes", "25 minutes", ""),
    []);
});
test("ai guard: temperature scale is part of the amount", () => {
  assert.deepEqual(inventedAmounts("350°C", "350°F", ""), ["350|degC"]);
  assert.ok(inventedAmounts("180°C", "350°F", "").length > 0);
  assert.deepEqual(inventedAmounts("350 degrees", "350°F", ""), []);
  assert.deepEqual(inventedAmounts("350°F", "350 degrees", ""), ["350|degF"]);
  assert.deepEqual(
    inventedAmounts("three hundred fifty degrees Fahrenheit", "350°F", ""),
    []);
});

/* 2: email-as-username cannot register; legacy login falls back. */
test("username may not look like an email", () => {
  assert.ok(usernameProblem("sabrina@example.com"));
  assert.equal(usernameProblem("sabrinado"), null);
  const auth = read("../app/api/auth/route.ts");
  assert.ok(auth.includes("usernameProblem(name)"));
  // Login + forgot + merge fall back to the name column.
  assert.ok((auth.match(/Legacy accounts whose USERNAME/g) ?? []).length
    + (auth.match(/lower\(name\) = \$\{identifier/g) ?? []).length >= 2);
});

/* 3: merge is complete (extras union + queue/push/avatar). */
test("mergeExtras unions everything, mine wins conflicts", () => {
  const merged = mergeExtras(
    { caption: "", tools: ["loaf pan"], checkedIngredients: { 1: ["flour"] },
      followingCookbooks: ["other", "x"], deletedImportedIds: [9] },
    { caption: "hi", tools: ["bundt pan"],
      checkedIngredients: { 1: ["sugar"], 2: ["eggs"] },
      reelCollections: [{ id: "c1", name: "Cakes", urls: ["u1"] }],
      skippedReels: ["u2"], likedCookbooks: ["y"],
      deletedImportedIds: [10] },
    "me", "other");
  assert.equal(merged.caption, "hi");
  assert.deepEqual(merged.tools?.sort(), ["bundt pan", "loaf pan"]);
  assert.deepEqual(merged.checkedIngredients?.["1"].sort(),
    ["flour", "sugar"]);
  assert.deepEqual(merged.checkedIngredients?.["2"], ["eggs"]);
  assert.equal(merged.reelCollections?.length, 1);
  assert.deepEqual(merged.skippedReels, ["u2"]);
  assert.deepEqual(merged.followingCookbooks, ["x"]); // not self/other
  assert.deepEqual(merged.likedCookbooks, ["y"]);
  assert.deepEqual(merged.deletedImportedIds?.sort((a, b) => a - b), [9, 10]);
  const auth = read("../app/api/auth/route.ts");
  for (const bit of ["mergeExtras(", "UPDATE extractor_queue",
      "UPDATE push_subscriptions", "avatar_url IS NULL",
      "LEAST(bakes_done.done_at"])
    assert.ok(auth.includes(bit), bit);
});

/* 4: chunk saves bump the version polling keys off. */
test("chunk save bumps sync_version and client rebases", () => {
  const state = read("../app/api/state/route.ts");
  assert.ok(state.includes("bumpSyncVersionQuery(q, me.id)"));
  assert.ok(state.includes("syncVersion: nextVersion"));
  const page = read("../app/page.tsx");
  assert.ok(page.includes("baseVersion = ack.syncVersion"));
});

/* 5 + 9: mobile stats wrap; Watch clears the tab bar. */
test("mobile css: stats wrap, watch reserves tab bar", () => {
  const css = read("../app/mobile.css");
  assert.ok(css.includes(".account-stats { grid-template-columns: repeat(3"));
  assert.ok(css.includes(".stat-strip { grid-template-columns: repeat(2"));
  assert.ok(css.includes("68px - env(safe-area-inset-bottom)"));
  assert.ok(read("../app/layout.tsx").includes('import "./mobile.css"'));
});

/* 6: rating only from the Recipe node, scale honored. */
test("source rating is not borrowed from other nodes", () => {
  const page = { "@graph": [
    { "@type": "Organization",
      aggregateRating: { ratingValue: 5, reviewCount: 9999 } },
    { "@type": "Recipe",
      aggregateRating: { ratingValue: 4.5, reviewCount: 12 } },
  ] };
  assert.deepEqual(findRecipeAggregate(page),
    { rating: 4.5, reviewCount: 12 });
  assert.equal(findRecipeAggregate({ "@type": "WebSite",
    aggregateRating: { ratingValue: 5, reviewCount: 3 } }), null);
  assert.equal(findRecipeAggregate({ "@type": "Recipe" }), null);
  assert.deepEqual(findRecipeAggregate({ "@type": "Recipe",
    aggregateRating: { ratingValue: 9, bestRating: 10, reviewCount: 7 } }),
    { rating: 4.5, reviewCount: 7 });
});

/* 7: metric small amounts keep precision. */
test("metric conversion keeps small amounts honest", () => {
  assert.equal(toMetricAmount("1/8 tsp"), "0.63 ml");
  assert.equal(toMetricAmount("1/4 tsp"), "1.3 ml");
  assert.equal(toMetricAmount("1/2 tsp"), "2.5 ml");
  assert.equal(toMetricAmount("1 cup"), "240 ml");
  assert.equal(toMetricAmount("1/8-1/4 tsp"), "0.63–1.3 ml");
});

/* 8: photo import cross-checks amounts, truncation is honest. */
test("photo import amount cross-check", () => {
  const route = read("../app/api/import-photo/route.ts");
  assert.ok(route.includes("amountsSeen"));
  assert.ok(route.includes("inventedAmounts(recipeText, amountsSeen"));
  assert.ok(route.includes('finish_reason === "length"'));
});

/* 10: daily-seed duplicate accounting adds up. */
test("daily-seed reports duplicates explicitly", () => {
  const seed = read("../app/api/daily-seed/route.ts");
  for (const bit of ["duplicatesInBatch", "duplicatesExisting",
      "received = added/queued + duplicates + rejected"])
    assert.ok(seed.includes(bit), bit);
});

/* 11: reel caption never fabricated; source never truncated. */
test("reel caption is dropped, not fabricated from the title", () => {
  assert.equal(cleanCaption("Best cookies ever!!", "a woman smiling"), "");
  assert.equal(cleanCaption("Cookies", "Cookies."), "");
  assert.equal(cleanCaption("Cookies", "Crisp edges, soft centers."),
    "Crisp edges, soft centers.");
  assert.equal(truncateWords("one two three four", 10), "one two…");
  assert.equal(cleanCaption("Cookie", "x".repeat(200)), "");
  const extractor = read("../app/api/extractor/route.ts");
  assert.ok(extractor.includes("too long to queue whole"));
  assert.ok(extractor.includes("inventedAmounts(recipeText, current.source_text"));
});

/* 12: shortcode LIKE wildcards escaped. */
test("shortcode like pattern escapes wildcards", () => {
  assert.equal(shortcodeLikePattern("ABC_def"), "%/ABC\\_def/%");
  assert.equal(shortcodeLikePattern("a%b"), "%/a\\%b/%");
  for (const f of ["../app/api/extractor/route.ts",
      "../app/api/daily-seed/route.ts"]) {
    const src = read(f);
    assert.ok(src.includes("shortcodeLikePattern("), f);
    assert.ok(!src.includes("url LIKE ${`%/"), f);
  }
});

/* 13: dead forgot-password submit; docs match. */
test("forgot-password submit disabled when email unconfigured", () => {
  const page = read("../app/page.tsx");
  assert.ok(page.includes('mode === "forgot" && emailConfigured === false'));
  const readme = read("../README.md");
  assert.ok(readme.includes("RESEND_API_KEY"));
});

/* 14: monolith split + css split, tests wired. */
test("watch panel and css are split out", () => {
  const page = read("../app/page.tsx");
  assert.ok(page.split("\n").length < 5100,
    `page.tsx is ${page.split("\n").length} lines`);
  assert.ok(page.includes('from "./watch-panel"'));
  assert.ok(read("../app/watch-panel.tsx").includes("export function WatchFeed"));
  assert.ok(read("../app/globals.css").split("\n").length < 3200);
  assert.ok(read("../package.json").includes("audit-2027b.test.ts"));
});
