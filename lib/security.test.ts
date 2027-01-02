import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isPrivateIp, resolvePublic, safeFetch, validatePublicUrl,
} from "./ssrf.ts";
import {
  extractorTransitionAllowed, normalizeStars, ratingWorthStoring,
  safeEmbedUrl, safeHttpsUrl, safePushEndpoint, sniffImageType,
  validPhotoDataUrl, validateRecipePayload,
} from "./validate.ts";
import { profileCounts } from "./sync.ts";
import { SCHEMA_SQL } from "./db.ts";

test("private/reserved IPs are blocked, public ones pass", () => {
  for (const ip of [
    "127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.1", "192.168.1.1",
    "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "198.51.100.1",
    "::1", "::", "fe80::1", "fd00::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::127.0.0.1", "64:ff9b::a9fe:a9fe",
  ]) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34",
    "2606:4700:4700::1111", "::ffff:808:808"])
    assert.equal(isPrivateIp(ip), false, ip);
});

test("URL syntax guard: ports, credentials, local names", () => {
  assert.equal(validatePublicUrl("https://example.com/recipe").hostname, "example.com");
  for (const bad of [
    "http://localhost/admin", "http://foo.local/", "http://intranet/",
    "https://example.com:8443/", "https://user:pass@example.com/",
    "ftp://example.com/", "http://127.0.0.1/", "http://[::ffff:127.0.0.1]/",
    "https://metadata.google.internal/",
  ]) assert.throws(() => validatePublicUrl(bad), bad);
});

test("DNS answers must all be public", async () => {
  const mixed = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ];
  await assert.rejects(() => resolvePublic("example.com", mixed));
  const good = async () => [{ address: "93.184.216.34", family: 4 }];
  assert.equal((await resolvePublic("example.com", good)).length, 1);
  // safeFetch refuses before connecting when DNS goes private.
  await assert.rejects(() => safeFetch("https://example.com/", {
    resolve: async () => [{ address: "169.254.169.254", family: 4 }],
  }));
});

test("stored URL validation: https + embed/push allowlists", () => {
  assert.equal(safeHttpsUrl("http://example.com/x"), null);
  assert.ok(safeHttpsUrl("https://example.com/x"));
  assert.ok(safeEmbedUrl("https://www.instagram.com/reel/abc/embed/"));
  assert.ok(safeEmbedUrl("https://www.youtube-nocookie.com/embed/x"));
  assert.equal(safeEmbedUrl("https://evil.example/embed"), null);
  assert.ok(safePushEndpoint("https://fcm.googleapis.com/fcm/send/abc"));
  assert.ok(safePushEndpoint("https://web.push.apple.com/abc"));
  assert.equal(safePushEndpoint("https://evil.example/push"), null);
});

test("review-only ratings: null stars with text count and store", () => {
  assert.equal(normalizeStars(0), null);
  assert.equal(normalizeStars(null), null);
  assert.equal(normalizeStars(5), 5);
  assert.equal(normalizeStars(9), undefined);
  assert.equal(ratingWorthStoring(null, "loved it"), true);
  assert.equal(ratingWorthStoring(null, ""), false);
  const p: any = { id: "x", ratings: {
    1: { stars: null, review: "great" },
    2: { stars: 4, review: "" },
    3: { stars: null, review: "" },
  }, done: {}, favs: [], photos: {}, imported: [] };
  assert.equal(profileCounts(p).ratings, 2);
});

test("image bytes must match the declared type", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
  assert.equal(sniffImageType(jpeg), "jpeg");
  assert.equal(sniffImageType(Buffer.from("not an image")), null);
  const dataUrl = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  assert.equal(validPhotoDataUrl(dataUrl), true);
  assert.equal(validPhotoDataUrl(
    `data:image/png;base64,${jpeg.toString("base64")}`), false);
});

test("extractor transitions never un-finish or resurrect", () => {
  assert.equal(extractorTransitionAllowed("pending", "processing"), true);
  assert.equal(extractorTransitionAllowed("processing", "done"), true);
  assert.equal(extractorTransitionAllowed("done", "pending"), false);
  assert.equal(extractorTransitionAllowed("done", "failed"), false);
  assert.equal(extractorTransitionAllowed("deleted", "pending"), false);
  assert.equal(extractorTransitionAllowed("failed", "pending"), true);
});

test("recipe payload validation keeps components, drops bad URLs", () => {
  const r = validateRecipePayload({
    title: "Cake", sourceUrl: "http://127.0.0.1/x",
    embedUrl: "https://evil.example/e",
    ingredientsDetail: [{ amount: "1 cup", name: "flour", component: "cake" }],
    method: ["Mix."],
  });
  assert.equal(r?.sourceUrl, null);
  assert.equal(r?.embedUrl, null);
  assert.equal(r?.ingredientsDetail[0].component, "cake");
  assert.equal(validateRecipePayload({ title: "" }), null);
});

test("schema carries lease, canonical dedupe, rate limits, indexes", () => {
  for (const needle of [
    "canonical_url", "claim_token", "lease_expires_at",
    "extractor_followers", "api_rate_limits", "push_dispatch_lease",
    "email_verified_at", "claim_code_hash", "sync_version",
    "stars IS NULL OR stars BETWEEN 1 AND 5",
  ]) assert.ok(SCHEMA_SQL.includes(needle), needle);
  // The DDL splitter is semicolon-naive: no DO blocks in schema SQL.
  assert.ok(!SCHEMA_SQL.includes("DO $"), "no DO blocks in SCHEMA_SQL");
});

test("next.config has no wildcard image host and sets headers", () => {
  const cfg = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.ok(!cfg.includes('hostname: "**"'));
  assert.ok(cfg.includes("Content-Security-Policy-Report-Only"));
  assert.ok(cfg.includes("frame-ancestors"));
  assert.ok(cfg.includes("nosniff"));
});
