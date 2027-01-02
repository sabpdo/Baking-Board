import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalQueueUrl, existingQueueStatus, parseQueueDeepLink,
  sameQueueUrl, stripQueueParams } from "./deep-link-queue.ts";

test("canonicalizes instagram variants to one URL per shortcode", () => {
  const want = "https://www.instagram.com/reel/ABC_123-x/";
  assert.equal(canonicalQueueUrl("https://www.instagram.com/reel/ABC_123-x/?igsh=zzz"), want);
  assert.equal(canonicalQueueUrl("https://m.instagram.com/reels/ABC_123-x"), want);
  assert.equal(canonicalQueueUrl("http://instagram.com/reel/ABC_123-x/?utm_source=ig"), want);
  assert.equal(canonicalQueueUrl("https://www.instagram.com/p/ABC_123-x/?igsh=zzz"),
    "https://www.instagram.com/p/ABC_123-x/");
});

test("keeps meaningful query strings, drops tracking and fragments", () => {
  assert.equal(canonicalQueueUrl("https://example.com/recipe?id=7&utm_medium=x#top"),
    "https://example.com/recipe?id=7");
  assert.equal(canonicalQueueUrl("https://www.tiktok.com/@a/video/123?is_from_webapp=1"),
    "https://www.tiktok.com/@a/video/123");
});

test("rejects non-links", () => {
  assert.equal(canonicalQueueUrl("not a url"), null);
  assert.equal(canonicalQueueUrl("javascript:alert(1)"), null);
  assert.equal(canonicalQueueUrl(""), null);
  assert.equal(canonicalQueueUrl(null), null);
});

test("sameQueueUrl matches shortcode and trailing-slash variants", () => {
  assert.ok(sameQueueUrl("https://www.instagram.com/reel/ABC/?igsh=1",
    "https://www.instagram.com/p/ABC/"));
  assert.ok(!sameQueueUrl("https://www.instagram.com/reel/ABC/",
    "https://www.instagram.com/reel/ABD/"));
  assert.ok(sameQueueUrl("https://example.com/cake/", "https://example.com/cake"));
  assert.ok(!sameQueueUrl(null, "https://example.com/cake"));
});

test("existingQueueStatus: done beats pending, failed/deleted do not block", () => {
  const url = "https://www.instagram.com/reel/ABC/";
  assert.equal(existingQueueStatus(url, {
    items: [{ url: "https://www.instagram.com/reel/ABC/?igsh=x", status: "pending" }],
  }), "pending");
  assert.equal(existingQueueStatus(url, {
    items: [{ url, status: "pending" }],
    queueMap: { "https://www.instagram.com/p/ABC/": "done" },
  }), "done");
  assert.equal(existingQueueStatus(url, {
    recipes: [{ sourceUrl: "https://www.instagram.com/reel/ABC/?igsh=y" }],
  }), "done");
  assert.equal(existingQueueStatus(url, {
    bookUrls: [null, "https://www.instagram.com/reel/ABC/"],
  }), "done");
  assert.equal(existingQueueStatus(url, {
    items: [{ url, status: "failed" }, { url, status: "deleted" }],
  }), null);
  assert.equal(existingQueueStatus(url, {}), null);
});

test("parseQueueDeepLink reads queue + source, flags invalid links", () => {
  const reel = encodeURIComponent("https://www.instagram.com/reel/ABC/?igsh=z");
  assert.deepEqual(parseQueueDeepLink(`?queue=${reel}&source=sabjen`),
    { url: "https://www.instagram.com/reel/ABC/", source: "sabjen" });
  assert.deepEqual(parseQueueDeepLink("?queue=nope&source=sabjen"),
    { url: null, source: "sabjen" });
  assert.equal(parseQueueDeepLink("?source=sabjen"), null);
  assert.equal(parseQueueDeepLink(""), null);
});

test("stripQueueParams removes only queue and source", () => {
  assert.equal(stripQueueParams("/", "?queue=x&source=sabjen&recipe=3", "#top"),
    "/?recipe=3#top");
  assert.equal(stripQueueParams("/", "?queue=x&source=sabjen", ""), "/");
});

import { queueShortcode } from "./deep-link-queue.ts";
test("shortcode detection is host-based (46)", () => {
  assert.equal(queueShortcode("https://www.instagram.com/reel/ABC123/"), "ABC123");
  assert.equal(queueShortcode("https://example.com/instagram.com/reel/ABC123"), null);
  assert.equal(queueShortcode("https://instagram.com.evil.example/reel/ABC123"), null);
});
