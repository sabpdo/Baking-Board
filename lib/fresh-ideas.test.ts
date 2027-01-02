import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanIdea } from "./fresh-ideas.ts";

test("cleanIdea canonicalizes source and dedupes tags", () => {
  const idea = cleanIdea({
    title: "  Lemon tart ",
    creator: "@baker",
    summary: "Bright and simple.",
    tags: ["Tart", "tart", "lemon"],
    sourceUrl: "https://www.instagram.com/reel/ABC_123/?igsh=zzz",
    imageUrl: "javascript:alert(1)",
  });
  assert.equal(idea?.title, "Lemon tart");
  assert.equal(idea?.canonicalUrl, "https://www.instagram.com/reel/ABC_123");
  assert.deepEqual(idea?.tags, ["tart", "lemon"]);
  assert.equal(idea?.imageUrl, null);
});

test("cleanIdea rejects missing title or non-http source", () => {
  assert.equal(cleanIdea({ title: "", sourceUrl: "https://example.com/x" }), null);
  assert.equal(cleanIdea({ title: "Cake", sourceUrl: "javascript:alert(1)" }), null);
});
