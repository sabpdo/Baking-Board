import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanIdea } from "./fresh-ideas.ts";

const good = {
  title: "  Lemon tart ",
  creator: "@baker",
  summary: "Bright and simple.",
  tags: ["Tart", "tart", "lemon"],
  sourceUrl: "https://www.instagram.com/reel/ABC_123/?igsh=zzz",
};

test("cleanIdea canonicalizes source and dedupes tags", () => {
  const idea = cleanIdea(good);
  assert.equal(idea?.title, "Lemon tart");
  assert.equal(idea?.canonicalUrl, "https://www.instagram.com/reel/ABC_123");
  assert.deepEqual(idea?.tags, ["tart", "lemon"]);
  assert.equal(idea?.imageUrl, null);
});

test("cleanIdea rejects missing title or non-http source", () => {
  assert.equal(cleanIdea({ ...good, title: "" }), null);
  assert.equal(cleanIdea({ ...good, sourceUrl: "javascript:alert(1)" }), null);
});

test("cleanIdea validation is strict, nothing silently repaired", () => {
  assert.equal(cleanIdea({ ...good, creator: "" }), null);
  assert.equal(cleanIdea({ ...good, summary: undefined }), null);
  assert.equal(cleanIdea({ ...good, sourceUrl: "http://example.com/x" }), null);
  assert.equal(cleanIdea({ ...good, sourceUrl: "https://127.0.0.1/x" }), null);
  assert.equal(cleanIdea({ ...good, sourceUrl: "https://10.0.0.5/x" }), null);
  assert.equal(cleanIdea({ ...good, imageUrl: "javascript:alert(1)" }), null);
  assert.equal(cleanIdea({ ...good,
    embedUrl: "https://evil.example/embed" }), null);
  assert.ok(cleanIdea({ ...good,
    embedUrl: "https://www.instagram.com/reel/ABC_123/embed/" }));
  assert.equal(cleanIdea({ ...good, title: "x".repeat(141) }), null);
  assert.equal(cleanIdea({ ...good, summary: "x".repeat(241) }), null);
  assert.equal(cleanIdea({ ...good,
    tags: Array.from({ length: 9 }, (_, i) => `t${i}`) }), null);
  assert.equal(cleanIdea({ ...good, tags: "tart" }), null);
  const idea = cleanIdea({ ...good,
    title: "<b>Lemon</b> tart", summary: "Bright <script>x</script>simple." });
  assert.equal(idea?.title, "Lemon tart");
  assert.ok(!idea?.summary.includes("<"));
});
