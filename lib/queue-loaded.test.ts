import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyQueueLoadedState, loadedToastMessage, newlyLoaded,
  parseQueueLoadedState } from "./queue-loaded.ts";

const item = (id: string, status: string, title = "Cake") =>
  ({ id, status, resultRecipe: status === "done" ? { id: 1, title } : null });

test("first poll is a silent baseline, even with done recipes", () => {
  const { loaded, next } = newlyLoaded(emptyQueueLoadedState(),
    [item("a", "done"), item("b", "pending")]);
  assert.deepEqual(loaded, []);
  assert.equal(next.initialized, true);
});

test("pending -> done notifies once, then never again", () => {
  const base = newlyLoaded(emptyQueueLoadedState(), [item("a", "pending")]).next;
  const first = newlyLoaded(base, [item("a", "done")]);
  assert.deepEqual(first.loaded.map((i) => i.id), ["a"]);
  const again = newlyLoaded(first.next, [item("a", "done")]);
  assert.deepEqual(again.loaded, []);
});

test("recipe first seen done after baseline notifies (queued elsewhere)", () => {
  const base = newlyLoaded(emptyQueueLoadedState(), [item("a", "done")]).next;
  const { loaded } = newlyLoaded(base, [item("a", "done"), item("b", "done")]);
  assert.deepEqual(loaded.map((i) => i.id), ["b"]);
});

test("failed/deleted never notify; state survives a round trip", () => {
  const base = newlyLoaded(emptyQueueLoadedState(),
    [item("a", "pending"), item("b", "processing")]).next;
  const { loaded, next } = newlyLoaded(base,
    [item("a", "failed"), item("b", "done")]);
  assert.deepEqual(loaded.map((i) => i.id), ["b"]);
  assert.deepEqual(parseQueueLoadedState(JSON.stringify(next)), next);
  assert.deepEqual(parseQueueLoadedState("junk"), emptyQueueLoadedState());
});

test("toast message names the recipe / counts the batch", () => {
  assert.match(loadedToastMessage([item("a", "done", "Shortcake")]), /Shortcake/);
  assert.match(loadedToastMessage([item("a", "done"), item("b", "done")]), /2 queued/);
});
