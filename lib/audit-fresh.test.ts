import { test } from "node:test";
import assert from "node:assert/strict";
import { repairProfile, repairRecipe, repairRecipes } from "./sanitize.ts";
import { validateRecipePayload } from "./validate.ts";
import { readBodyCapped } from "./body-cap.ts";
import { appOrigin, trustedDispatchOrigin } from "./app-origin.ts";

/* Fresh audit 1: stored malformed recipes cannot crash render. */
test("malformed recipe fields repair to safe shapes", () => {
  const r = repairRecipe({
    id: 42, title: "Cake", tags: "chocolate", ingredients: "flour",
    ingredientsDetail: [{ amount: 2, name: "flour", component: "cake" }, "junk", null],
    method: [1, "Mix.", null], tools: "whisk", sourceUrl: 7,
  });
  assert.ok(r);
  assert.deepEqual(r.tags, []);
  assert.deepEqual(r.ingredients, []);
  assert.deepEqual(r.method, ["Mix."]);
  assert.equal(r.ingredientsDetail[0].amount, null);
  assert.equal(r.ingredientsDetail[0].component, "cake");
  assert.equal(r.sourceUrl, null);
  assert.equal(repairRecipe({ id: 1, title: "" }), null);
  assert.equal(repairRecipe("nope"), null);
  assert.equal(repairRecipe({ title: "No id" }, { requireId: true }), null);
  const { recipes, dropped } = repairRecipes(
    [{ id: 1, title: "A" }, { id: "x", title: "B" }, null], { requireId: true });
  assert.equal(recipes.length, 1);
  assert.equal(dropped, 2);
});

test("validateRecipePayload strips unknown fields and bad URLs", () => {
  const r = validateRecipePayload({
    id: 9, title: "Pie", evil: "<script>", ownerId: "someone",
    sourceUrl: "javascript:alert(1)", embedUrl: "https://evil.example/x",
    imageUrl: "http://images.squarespace-cdn.com/x.jpg",
    ingredientsDetail: [{ amount: "1 cup", name: "sugar", component: "filling" }],
  });
  assert.ok(r);
  assert.equal("evil" in r, false);
  assert.equal("ownerId" in r, false);
  assert.equal(r.sourceUrl, null);
  assert.equal(r.embedUrl, null);
  assert.equal(r.imageUrl, "https://images.squarespace-cdn.com/x.jpg");
  assert.equal(r.ingredientsDetail[0].component, "filling");
});

/* Fresh audit 5: malformed profile repairs instead of wedging sync. */
test("malformed profile repairs field by field", () => {
  const out = repairProfile({
    id: "p1", name: 5, pantry: { flour: true }, favs: "1,2",
    done: { 3: "2027-01-01", x: "2027-01-01", 4: 99 },
    ratings: { 3: { stars: 99, review: "ok" }, 4: { stars: 5, review: "" },
      5: "junk" },
    photos: { 3: "one.jpg", 4: ["a.jpg", 7, "a.jpg"] },
    pantryMeta: { Flour: { expires: "soon", quantity: 2 } },
    imported: [{ id: 1, title: "Good", tags: "x" }, { title: "No id" }],
    reelCollections: [{ name: "R", urls: "https://x" }],
    skippedReels: "https://x", tools: [1, "whisk"],
  });
  assert.ok(out);
  const p = out.profile;
  assert.deepEqual(p.pantry, []);
  assert.deepEqual(p.favs, []);
  assert.deepEqual(p.done, { 3: "2027-01-01" });
  assert.equal(p.ratings[3], undefined);
  assert.equal(p.ratings[4].stars, 5);
  assert.deepEqual(p.photos, { 4: ["a.jpg"] });
  assert.equal(p.imported?.length, 1);
  assert.deepEqual(p.imported?.[0].tags, []);
  assert.deepEqual(p.reelCollections?.[0].urls, []);
  assert.deepEqual(p.tools, ["whisk"]);
  assert.ok(out.dropped.length > 0);
  assert.equal(repairProfile({ name: "no id" }), null);
  // avatarUrl absent stays absent (leave stored photo alone)
  assert.equal("avatarUrl" in p, false);
  assert.equal(repairProfile({ id: "p", avatarUrl: 7 })?.profile.avatarUrl, null);
});

/* Fresh audit 10: body cap before/while reading. */
test("readBodyCapped refuses declared-oversize without reading", async () => {
  let read = false;
  const req = new Request("https://x.example/api", {
    method: "POST", body: "hello",
    headers: { "content-length": "999999" },
  });
  const orig = req.body?.getReader.bind(req.body);
  if (req.body) req.body.getReader = (...a: any[]) => { read = true; return orig!(...a); };
  assert.equal(await readBodyCapped(req, 10), null);
  assert.equal(read, false);
});

test("readBodyCapped aborts a chunked body over the cap", async () => {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode("12345"));
      c.enqueue(new TextEncoder().encode("67890"));
      c.enqueue(new TextEncoder().encode("overflow"));
      c.close();
    },
  });
  const req = new Request("https://x.example/api",
    { method: "POST", body: stream, duplex: "half" } as any);
  assert.equal(await readBodyCapped(req, 10), null);
  const ok = new Request("https://x.example/api",
    { method: "POST", body: "small" });
  assert.equal(await readBodyCapped(ok, 10), "small");
});

/* Fresh audit 11: secrets never go to a request-derived origin. */
test("dispatch origin allowlist rejects spoofed hosts", () => {
  assert.equal(trustedDispatchOrigin(
    new Request("https://evil.example/api/push")), null);
  assert.equal(trustedDispatchOrigin(
    new Request("https://baking-inspiration-board.vercel.app/api/push")),
    "https://baking-inspiration-board.vercel.app");
  assert.equal(appOrigin(new Request("https://evil.example/")),
    "https://baking-inspiration-board.vercel.app");
});
