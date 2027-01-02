import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_TIMER_FIRE_AHEAD_MS, safeImageUrl, upgradeHttpImageUrl,
  validateRecipePayload } from "./validate.ts";
import { bumpSyncVersionQuery } from "./db.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

test("recipe payload strips unknown fields, keeps the Recipe shape", () => {
  const r = validateRecipePayload({
    id: 123.9, title: "Cake", creator: "A", featured: true,
    groupLabel: "Cakes", variantNote: "v2", extractionSource: "reel",
    sortOrder: 7, imported: true, tools: ["springform"],
    extractorId: "ex_1", ownerId: "p1", admin: true,
    __proto__: { polluted: true }, huge: "x".repeat(10_000),
    ingredientsDetail: [{ amount: "1 cup", name: "flour", evil: 1 }],
    method: ["Mix."],
  });
  assert.equal(r?.id, 123);
  assert.equal(r?.featured, true);
  assert.equal(r?.groupLabel, "Cakes");
  assert.equal(r?.imported, true);
  assert.deepEqual(r?.tools, ["springform"]);
  for (const gone of ["extractorId", "ownerId", "admin", "huge"])
    assert.ok(!(gone in (r ?? {})), gone);
  assert.ok(!("evil" in r!.ingredientsDetail[0]));
  assert.equal(({} as any).polluted, undefined);
});

test("http image URLs upgrade only on known image CDNs", () => {
  assert.equal(
    upgradeHttpImageUrl("http://static1.squarespace.com/a/b.jpeg?format=1500w"),
    "https://static1.squarespace.com/a/b.jpeg?format=1500w");
  assert.equal(safeImageUrl("http://images.squarespace-cdn.com/x.jpg"),
    "https://images.squarespace-cdn.com/x.jpg");
  assert.equal(upgradeHttpImageUrl("http://evil.example/x.jpg"), null);
  assert.equal(safeImageUrl("http://evil.example/x.jpg"), null);
  assert.equal(safeImageUrl("https://example.com/x.jpg"),
    "https://example.com/x.jpg");
  // The shipped book data carries no http image URLs.
  assert.ok(!read("../public/data-b.json").includes("http://"));
  assert.ok(!read("../public/data-a.json").includes("http://"));
});

test("timer fire cap clears the client's 48-hour timers", () => {
  assert.ok(MAX_TIMER_FIRE_AHEAD_MS >= 48 * 3600_000);
});

test("sync-version bump is one upsert-increment statement", () => {
  const q = (strings: TemplateStringsArray, ...vals: unknown[]) =>
    ({ text: strings.join("?"), vals });
  const stmt = bumpSyncVersionQuery(q, "baker-1") as any;
  assert.match(stmt.text, /INSERT INTO baker_extras/);
  assert.match(stmt.text, /ON CONFLICT \(baker_id\) DO UPDATE/);
  assert.match(stmt.text, /sync_version = baker_extras\.sync_version \+ 1/);
  assert.deepEqual(stmt.vals, ["baker-1"]);
});

test("claim entry is reachable from the login UI", () => {
  const page = read("../app/page.tsx");
  assert.ok(page.includes("Set a password for my existing profile"));
  assert.ok(page.includes('setMode("claim"); setNeedsClaimCode(true)'));
  // Claim codes are case-sensitive: no auto-capitalization.
  const claimInput = page.slice(page.indexOf("Claim code"),
    page.indexOf("Claim code") + 400);
  assert.ok(claimInput.includes('autoCapitalize="none"'));
  // Typing a username must not kick the baker out of claim mode.
  assert.ok(!page.includes('if (mode === "claim") setMode("login")'));
});

test("client follows state pagination and extractor cursors", () => {
  const page = read("../app/page.tsx");
  assert.ok(page.includes("d.pagination?.nextOffset"));
  assert.ok(page.includes("profileOffset=${nextOffset}"));
  assert.ok(page.includes("Load more finished recipes"));
  assert.ok(page.includes("Load more of my queue"));
  assert.ok(page.includes("onExtracted(d.recipes ?? [], Boolean(opts?.cursor))"));
});

test("server-side profile changes bump sync versions in-transaction", () => {
  const auth = read("../app/api/auth/route.ts");
  const extractor = read("../app/api/extractor/route.ts");
  // mergeSnapshot + delete-account affected use the helper;
  // merge-account writes merged extras at nextVersion in the same
  // transaction (Jan 2027 complete-merge audit).
  assert.ok((auth.match(/bumpSyncVersionQuery/g) ?? []).length >= 3);
  assert.ok(auth.includes("mergedExtras.syncVersion = nextVersion"));
  // Extractor DELETE dependents use the helper; private-copy
  // bumps inside its insert CTE, only when a row actually lands.
  assert.ok((extractor.match(/bumpSyncVersionQuery/g) ?? []).length >= 2);
  assert.ok(extractor.includes("bump AS ("));
  assert.ok(extractor.includes("SELECT ${me.id}, jsonb_build_object('syncVersion', 1), 1 FROM ins"));
  // mergeSnapshot imports go through the recipe validator, and the
  // auth body is byte-capped.
  assert.ok(auth.includes("validateRecipePayload(decodeEntitiesDeep(r))"));
  assert.ok(auth.includes("readJsonBody(req, 3_500_000)"));
  assert.ok(auth.includes('"resend-verification"'));
  // Delete-account cleans extractor rows + followers + result images.
  assert.ok(auth.includes("DELETE FROM extractor_queue WHERE submitted_by_id"));
  assert.ok(auth.includes("DELETE FROM extractor_followers"));
  assert.ok(auth.includes("result_recipe->>'imageUrl'"));
});

test("extractor PATCH claim check is atomic, attempts returned", () => {
  const extractor = read("../app/api/extractor/route.ts");
  assert.equal(
    (extractor.match(/claim_token IS NOT DISTINCT FROM/g) ?? []).length, 3);
  assert.ok((extractor.match(/RETURNING[^`]*attempts/g) ?? []).length >= 3);
  assert.ok(extractor.includes("ownNextCursor"));
});

test("state subqueries scope to the page; guest-only shared cache", () => {
  const state = read("../app/api/state/route.ts");
  assert.ok((state.match(/baker_id = ANY\(\$\{pageIds\}\)/g) ?? []).length >= 5);
  assert.ok(state.includes('"public, s-maxage=30'));
  assert.ok(state.includes('"private, no-cache"'));
  assert.ok(state.includes('Vary: "Cookie"'));
});

test("push ownership reconciles; guests get a log-in state", () => {
  const route = read("../app/api/push/route.ts");
  const client = read("../app/pushClient.ts");
  assert.ok(route.includes("ownedByMe") && route.includes("ownedByOther"));
  assert.ok(route.includes("MAX_TIMER_FIRE_AHEAD_MS"));
  assert.ok(client.includes('"needs-login"'));
  assert.ok(client.includes("clearSavedPushEndpoint"));
  // schedulePush returns its result instead of swallowing failures.
  assert.ok(client.includes("Promise<SchedulePushResult> | null"));
  const page = read("../app/page.tsx");
  assert.ok(page.includes("clearSavedPushEndpoint()"));
});

test("CSP reports land on a rate-limited log-only endpoint", () => {
  const cfg = read("../next.config.ts");
  assert.ok(cfg.includes("report-uri /api/csp-report"));
  assert.ok(cfg.includes("report-to csp-endpoint"));
  assert.ok(cfg.includes("Reporting-Endpoints"));
  const route = read("../app/api/csp-report/route.ts");
  assert.ok(route.includes("rateLimit"));
  assert.ok(route.includes("status: 204"));
});

test("verify-email needs a click and strips the token", () => {
  const page = read("../app/verify-email/page.tsx");
  assert.ok(page.includes("Verify my email"));
  assert.ok(page.includes("history.replaceState"));
  // No fetch on mount: the only verify call is the click handler.
  assert.equal((page.match(/action: "verify-email"/g) ?? []).length, 1);
});
