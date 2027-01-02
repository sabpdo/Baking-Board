import { test } from "node:test";
import assert from "node:assert/strict";
import { bakeTodayCacheKey, createResultCache } from "./result-cache.ts";

test("TTL cache: hits, expiry, LRU cap, single-flight (50)", async () => {
  let now = 1000;
  const cache = createResultCache<string>({
    ttlMs: 500, maxEntries: 2, now: () => now });
  let fills = 0;
  const fill = async () => `v${++fills}`;
  assert.equal(await cache.getOrFill("a", fill), "v1");
  assert.equal(await cache.getOrFill("a", fill), "v1"); // hit
  const [x, y] = await Promise.all([
    cache.getOrFill("b", fill), cache.getOrFill("b", fill)]);
  assert.equal(x, y);
  assert.equal(fills, 2); // one shared fill
  now += 600;
  assert.equal(await cache.getOrFill("a", fill), "v3"); // expired
  cache.set("c", "vc");
  cache.set("d", "vd");
  assert.equal(cache.size, 2);
  await assert.rejects(
    cache.getOrFill("boom", async () => { throw new Error("no"); }));
  assert.equal(cache.get("boom"), undefined); // failures not cached
});
test("Bake Today cache key is order/case stable (50)", () => {
  assert.equal(
    bakeTodayCacheKey({ q: " Lemon  Cake ", interests: ["Matcha", "lemon"],
      pantry: ["Eggs", "flour"], favs: [3, 1], seed: "2027-01-01" }),
    bakeTodayCacheKey({ q: "lemon cake", interests: ["lemon", "matcha"],
      pantry: ["flour", "eggs"], favs: [1, 3], seed: "2027-01-01" }));
});
