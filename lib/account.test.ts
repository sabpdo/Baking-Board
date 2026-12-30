import { test } from "node:test";
import assert from "node:assert/strict";
import { isEmailLike, normalizeEmail, welcomeGreeting } from "./account.ts";

test("greeting uses the full username, not its first letter", () => {
  assert.equal(welcomeGreeting("sabrinado"), "Welcome back, sabrinado");
  assert.equal(welcomeGreeting("  sabrinado  "), "Welcome back, sabrinado");
  assert.equal(welcomeGreeting(""), "Welcome back");
  assert.equal(welcomeGreeting("   "), "Welcome back");
});

test("normalizeEmail trims, lowercases, and rejects non-addresses", () => {
  assert.equal(normalizeEmail("  Sabrina@Example.COM "), "sabrina@example.com");
  assert.equal(normalizeEmail("sabrinado"), null);
  assert.equal(normalizeEmail("a@b"), null);
  assert.equal(normalizeEmail("a b@c.com"), null);
  assert.equal(normalizeEmail(""), null);
  assert.equal(normalizeEmail(null), null);
  assert.equal(normalizeEmail(42), null);
});

test("isEmailLike routes login identifiers", () => {
  assert.equal(isEmailLike("sabrina@example.com"), true);
  assert.equal(isEmailLike("sabrinado"), false);
});
