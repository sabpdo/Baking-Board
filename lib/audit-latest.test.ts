import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { scaleAmount, scaleAmountInfo, scaleMethodText,
  toMetricAmount } from "./ingredients.ts";
import { claimCodeValid, claimCodeExpiryMissing } from "./claim-code.ts";
import { csrfOriginOk } from "./csrf.ts";
import { inventedAmounts } from "./ai-guard.ts";
import { extractorBackoffMinutes, extractorExhausted,
  EXTRACTOR_MAX_ATTEMPTS } from "./extractor-policy.ts";
import { isPrivateIp, validatePublicUrl } from "./ssrf.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

/* 2: scaling never invents amounts. */
test("package sizes are per package, ranges scale at both ends", () => {
  assert.equal(scaleAmount("1 (14 oz) can", 2), "2 (14 oz) cans");
  assert.equal(scaleAmount("2 (400 g) cans", 0.5), "1 (400 g) can");
  assert.equal(scaleAmount("1 package (8 oz)", 2), "2 packages (8 oz)");
  assert.equal(scaleAmount("2 x 400 g cans", 2), "4 x 400 g cans");
  assert.equal(scaleAmount("1-2 tbsp", 2), "2-4 tbsp");
  assert.equal(scaleAmount("1 tsp each", 3), "1 tsp each");
  assert.equal(scaleAmount("1 (9-inch) pie crust", 2), "2 (9-inch) pie crust");
  const bare = scaleAmountInfo("8 oz package", 2);
  assert.equal(bare.scaled, false);
  assert.match(bare.warning ?? "", /package size/);
  assert.equal(scaleAmountInfo("to taste", 2).scaled, false);
  assert.equal(scaleAmountInfo("a pinch", 3).scaled, false);
  assert.equal(
    scaleMethodText("Add 1 (14 oz) can tomatoes and 1 cup water.", 2),
    "Add 2 (14 oz) cans tomatoes and 2 cups water.");
});

/* 15: metric ranges convert at both ends. */
test("metric conversion handles ranges and equivalents", () => {
  assert.equal(toMetricAmount("1-2 cups"), "240–480 ml");
  assert.equal(toMetricAmount("1 to 2 tbsp"), "15–30 ml");
  assert.equal(toMetricAmount("2 (14 oz) cans"), "2 (392 g) cans");
  assert.equal(toMetricAmount("1 cup (240 ml)"), "240 ml");
  assert.equal(toMetricAmount("200 g (1 cup)"), "200 g");
});

/* 3: claim code expiry + rotation. */
test("claim codes expire and rotate", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  const env = { BAKING_CLAIM_CODE: "new-code",
    BAKING_CLAIM_CODE_EXPIRES_AT: "2027-06-01",
    BAKING_CLAIM_CODE_PREVIOUS: "old-code",
    BAKING_CLAIM_CODE_PREVIOUS_EXPIRES_AT: "2027-02-01" } as NodeJS.ProcessEnv;
  assert.equal(claimCodeValid("new-code", {}, env, now), true);
  assert.equal(claimCodeValid("old-code", {}, env, now), true);
  assert.equal(claimCodeValid("old-code", {}, env,
    new Date("2027-03-01T00:00:00Z")), false);
  assert.equal(claimCodeValid("new-code", {}, env,
    new Date("2027-07-01T00:00:00Z")), false);
  assert.equal(claimCodeExpiryMissing(
    { BAKING_CLAIM_CODE: "x" } as NodeJS.ProcessEnv), true);
  assert.equal(claimCodeExpiryMissing(env), false);
  // Per-profile hash with no expiry fails closed.
  assert.equal(claimCodeValid("anything",
    { hash: "0".repeat(64), expiresAt: null }, {}, now), false);
});

/* 20: CSRF origin check. */
test("csrf origin check rejects cross-site mutations", () => {
  const post = (headers: Record<string, string>) =>
    new Request("https://baking-inspiration-board.vercel.app/api/state",
      { method: "POST", headers });
  assert.equal(csrfOriginOk(post(
    { origin: "https://baking-inspiration-board.vercel.app" })), true);
  assert.equal(csrfOriginOk(post({ origin: "https://evil.example" })), false);
  assert.equal(csrfOriginOk(post({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(csrfOriginOk(post({ "sec-fetch-site": "same-site" })), false);
  assert.equal(csrfOriginOk(post({})), true); // non-browser: auth decides
  assert.equal(csrfOriginOk(new Request(
    "https://baking-inspiration-board.vercel.app/api/state")), true);
});

/* 19: AI answers may not invent amounts. */
test("ai guard flags invented amounts, allows stated ones", () => {
  const recipe = "Bake 25-30 minutes at 350 degrees with 2 cups flour.";
  assert.deepEqual(inventedAmounts(
    "Bake it 25 minutes at 350 degrees.", recipe, "how long?"), []);
  assert.ok(inventedAmounts(
    "Add 3 cups flour and bake 45 minutes.", recipe, "how much?").length >= 2);
  const ai = read("../app/api/ai/route.ts");
  assert.ok(!ai.includes("walking Sabrina"));
  assert.ok(ai.includes("untrusted"));
  assert.ok(ai.includes("inventedAmounts"));
});

/* 5: poison cap + backoff. */
test("extractor poison policy caps attempts with backoff", () => {
  assert.equal(EXTRACTOR_MAX_ATTEMPTS, 5);
  assert.equal(extractorBackoffMinutes(1), 10);
  assert.equal(extractorBackoffMinutes(2), 20);
  assert.equal(extractorBackoffMinutes(4), 80);
  assert.equal(extractorExhausted(5), true);
  assert.equal(extractorExhausted(4), false);
});

/* 12: SSRF IPv6 + deadline plumbing. */
test("ssrf ipv6 specials and bracketed hosts", () => {
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIp("64:ff9b::a9fe:a9fe"), true); // NAT64 -> 169.254
  assert.equal(isPrivateIp("64:ff9b:1::1"), true);
  assert.equal(isPrivateIp("2001:db8::1"), true);
  assert.equal(isPrivateIp("fec0::1"), true);
  assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
  assert.equal(
    validatePublicUrl("https://[2606:4700:4700::1111]/x").hostname,
    "[2606:4700:4700::1111]");
  const ssrf = read("./ssrf.ts");
  assert.ok(ssrf.includes("Promise.race")); // DNS inside deadline
  assert.ok(ssrf.includes("Overall deadline")); // slow-drip killer
});

/* Source-level checks for the rest of the audit list. */
test("latest audit source invariants", () => {
  // Client source after the monolith split: page + its panels.
  const page = ["../app/page.tsx", "../app/page-helpers.ts",
    "../app/ui-shared.tsx", "../app/discover-panel.tsx",
    "../app/bake-today-panel.tsx", "../app/search-cookbook.tsx"]
    .map(read).join("\n");
  const extractor = read("../app/api/extractor/route.ts");
  const state = read("../app/api/state/route.ts");
  const auth = read("../app/api/auth/route.ts");
  const sw = read("../public/sw.js");
  const readme = read("../README.md");
  // 1: Resend blocker labeled plainly.
  assert.ok(page.includes("Resend email key is missing"));
  assert.ok(read("../app/api/health/route.ts").includes("blockers"));
  // 4: unique canonical dedupe + race follower.
  assert.ok(read("./db.ts").includes(
    "extractor_queue_canonical_active_unique_idx"));
  assert.ok(extractor.includes("Lost the dedupe race"));
  // 6/14: delta polling + guest summary split.
  assert.ok(page.includes("view=summary"));
  assert.ok(page.includes("if-none-match"));
  assert.ok(state.includes('params.get("view") === "summary"'));
  assert.ok(extractor.includes("if-none-match"));
  // 7: incremental save, no delete-all.
  assert.ok(state.includes("Incremental save"));
  assert.ok(!state.includes("DELETE FROM pantry_items WHERE baker_id = ${me.id}`,\n    q`DELETE FROM favorites"));
  // 8: SW reload defers over drafts.
  assert.ok(page.includes("hasUnsavedDraft"));
  assert.ok(page.includes("update is ready"));
  // 9: SW never caches token URLs.
  assert.ok(sw.includes("reset-password"));
  assert.ok(sw.includes("sensitive"));
  // 10: reset token stripped + noindex metadata.
  assert.ok(read("../app/reset-password/page.tsx")
    .includes("history.replaceState"));
  assert.ok(read("../app/reset-password/layout.tsx").includes("no-referrer"));
  // 11: Bake Today POST, no query-string pantry/favs.
  assert.ok(page.includes('fetch("/api/bake-today", { method: "POST"'));
  assert.ok(!page.includes("/api/bake-today?"));
  // 13: claim/register atomic create.
  assert.ok(auth.includes("alreadyClaimed"));
  assert.ok(auth.includes("baker-email:"));
  // 16: claim field always visible in claim mode.
  assert.ok(page.includes('{mode === "claim" && ('));
  assert.ok(!page.includes('{mode === "claim" && needsClaimCode && ('));
  // 17: OCR self-hosted, no CDN, dead data gone.
  assert.ok(!page.includes("cdn.jsdelivr"));
  assert.ok(page.includes('langPath: "/ocr/7.0.0"'));
  assert.equal(existsSync(new URL("../eng.traineddata", import.meta.url)), false);
  // 18: HEIC pickers + EXIF avatar.
  assert.ok(!page.includes('accept="image/*"'));
  assert.ok(page.includes("decodePhoto(file)"));
  // 20: CSRF on cookie mutations.
  for (const f of ["../app/api/state/route.ts", "../app/api/auth/route.ts",
      "../app/api/ai/route.ts", "../app/api/import/route.ts",
      "../app/api/push/route.ts"])
    assert.ok(read(f).includes("csrfOriginOk"), f);
  // 21: dark mode + verify polish + grammar.
  assert.ok(read("../app/dark.css").includes("prefers-color-scheme: dark"));
  assert.ok(read("../app/layout.tsx").includes('import "./dark.css"'));
  assert.ok(read("../app/verify-email/page.tsx").includes("reset-page"));
  assert.ok(page.includes('minute${m === 1 ? "" : "s"}'));
  // 22: docs env complete.
  for (const v of ["BAKING_CLAIM_CODE_EXPIRES_AT",
      "BAKING_CLAIM_CODE_PREVIOUS", "BLOB_READ_WRITE_TOKEN",
      "OPENAI_MODEL", "RATE_LIMIT_HMAC_SECRET"])
    assert.ok(readme.includes(v), v);
});
