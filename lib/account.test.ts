import { test } from "node:test";
import assert from "node:assert/strict";
import { isEmailLike, localCopyAddsData, normalizeEmail,
  sameBakerName, welcomeGreeting } from "./account.ts";
import type { Profile } from "./types.ts";

const profile = (over: Partial<Profile> = {}): Profile => ({
  id: "p1", name: "Sabrina", emoji: "", pantry: [], favs: [],
  done: {}, ratings: {}, photos: {}, imported: [], ...over,
});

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

test("sameBakerName matches a split identity, not other bakers", () => {
  assert.equal(sameBakerName("Sabrina", "sabrinado"), true);
  assert.equal(sameBakerName("sabrinado", "Sabrina"), true);
  assert.equal(sameBakerName("Sabrina", "Brigitte"), false);
  assert.equal(sameBakerName("Ben", "Benjamin"), false); // too short to trust
});

test("a sanitized server echo adds nothing over the server copy", () => {
  // Fresh tab: localStorage holds the public fields the API returned
  // for Sabrina (one rating), done/pantry stripped. Rescuing this
  // echo used to drop Sabrina from the UI and hide the merge offer.
  const server = profile({ claimed: true, ratings: { 5: { stars: 5, review: "" } } });
  const echo = profile({ ratings: { 5: { stars: 5, review: "" } } });
  assert.equal(localCopyAddsData(echo, server), false);
  assert.equal(localCopyAddsData(profile(), server), false);
  const echoFav = profile({ favs: [5], imported: [{ id: 9 } as Profile["imported"][number]] });
  const serverFav = profile({ favs: [5], imported: [{ id: 9 } as Profile["imported"][number]] });
  assert.equal(localCopyAddsData(echoFav, serverFav), false);
});

test("a real on-device history adds data over the server copy", () => {
  const server = profile({ claimed: true, ratings: { 5: { stars: 5, review: "" } } });
  assert.equal(localCopyAddsData(
    profile({ done: { 5: "2026-12-01" } }), server), true);
  assert.equal(localCopyAddsData(
    profile({ pantry: ["flour"] }), server), true);
  assert.equal(localCopyAddsData(
    profile({ imported: [{ id: 9 } as Profile["imported"][number]] }), server), true);
  assert.equal(localCopyAddsData(profile({ favs: [7] }), server), true);
  assert.equal(localCopyAddsData(
    profile({ photos: { 5: ["https://example.com/a.jpg"] } }), server), true);
  // No server copy at all: any data counts, empty does not.
  assert.equal(localCopyAddsData(profile({ favs: [7] })), true);
  assert.equal(localCopyAddsData(profile()), false);
});

import { siblingHoldsMeaningfulData } from "./account.ts";
test("merge prompt gate: p1 echo (1 shared rating) is not meaningful", () => {
  const mine: any = { id: "sabrinado", name: "sabrinado", pantry: [], favs: [],
    done: {}, ratings: { 5: { stars: 5, review: "" } }, photos: {},
    imported: [{ id: 1798578015392, title: "X" }] };
  const p1: any = { id: "p1", name: "Sabrina", pantry: [], favs: [], done: {},
    ratings: { 5: { stars: 5, review: "" } }, photos: {}, imported: [] };
  assert.equal(siblingHoldsMeaningfulData(p1, mine), false);
  const rich: any = { ...p1, imported: [{ id: 7, title: "Y" }] };
  assert.equal(siblingHoldsMeaningfulData(rich, mine), true);
  const twoRatings: any = { ...p1, ratings: { 5: { stars: 5 }, 6: { stars: 4 }, 7: { stars: 4 } } };
  assert.equal(siblingHoldsMeaningfulData(twoRatings, mine), true);
});
