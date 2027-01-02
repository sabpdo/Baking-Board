import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bestSrcsetUrl, canonicalSourceUrl, isSocialUrl, parseSrcset,
  socialPlatform,
} from "./import-url.ts";

test("srcset parsing is comma-safe (46)", () => {
  const srcset =
    "https://cdn.example.com/w_400,h_300,c_fill/cake.jpg 400w, " +
    "https://cdn.example.com/w_1200,h_900,c_fill/cake.jpg 1200w, " +
    "https://cdn.example.com/w_2400,h_1800,c_fill/cake.jpg 2400w";
  assert.deepEqual(parseSrcset(srcset).map((c) => c.width), [400, 1200, 2400]);
  assert.equal(bestSrcsetUrl(srcset, 800),
    "https://cdn.example.com/w_1200,h_900,c_fill/cake.jpg");
  assert.equal(bestSrcsetUrl("a.jpg 1x, b.jpg 2x"), "b.jpg");
  assert.equal(bestSrcsetUrl(""), null);
  assert.deepEqual(parseSrcset("only.jpg"), [
    { url: "only.jpg", width: null, density: null }]);
});
test("social detection is host-based (46)", () => {
  assert.equal(socialPlatform("https://www.instagram.com/reel/abc/"), "instagram");
  assert.equal(socialPlatform("https://m.tiktok.com/v/123"), "tiktok");
  assert.equal(socialPlatform("https://youtu.be/abc"), "youtube");
  assert.equal(socialPlatform("https://example.com/instagram.com/reel/abc"), null);
  assert.equal(socialPlatform("https://instagram.com.evil.example/reel/abc"), null);
  assert.equal(socialPlatform("https://notinstagram.com/reel/abc"), null);
  assert.equal(isSocialUrl("https://example.com/recipes/cake"), false);
});
test("canonical source URL strips tracking/www/scheme noise (30/46)", () => {
  assert.equal(
    canonicalSourceUrl("http://www.example.com/cake/?utm_source=x&id=7#top"),
    "https://example.com/cake?id=7");
  assert.equal(canonicalSourceUrl("not a url"), null);
});
