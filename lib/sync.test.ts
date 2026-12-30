import test from "node:test";
import assert from "node:assert/strict";
import { ackMatches, parsePending, pendingKey, profileCounts, retryDelayMs } from "./sync.ts";
const p:any={id:"sabrinado",name:"sabrinado",emoji:"",pantry:[],favs:[1,1,2],done:{1:"2026-12-01",2:"bad"},ratings:{1:{stars:5,review:""}},photos:{1:["https://x/y.jpg"]},imported:[{id:9,title:"Biscuits"},{id:10,title:"Gone"}],deletedImportedIds:[10]};
test("counts mirror server sanitization",()=>assert.deepEqual(profileCounts(p),{done:1,imported:1,favs:2,ratings:1,photos:1}));
test("ack must name account, advance version, match counts",()=>{
 assert.equal(ackMatches({saved:"sabrinado",syncVersion:3,counts:profileCounts(p)},p,2),true);
 assert.equal(ackMatches({saved:"sabrinado",syncVersion:2,counts:profileCounts(p)},p,2),false);
 assert.equal(ackMatches({saved:"sabrinado",syncVersion:3,counts:{...profileCounts(p),done:0}},p,2),false);
 assert.equal(ackMatches({saved:"other",syncVersion:3,counts:profileCounts(p)},p,2),false);});
test("pending queue only restores its own account",()=>{
 const raw=JSON.stringify({profile:p,baseVersion:2,queuedAt:"x",attempts:1});
 assert.equal(parsePending(raw,"sabrinado")?.baseVersion,2);
 assert.equal(parsePending(raw,"Sabrina"),null); assert.equal(parsePending("{bad","sabrinado"),null);
 assert.equal(pendingKey("sabrinado"),"bakingPendingSaveV1:sabrinado");});
test("retry backs off and caps",()=>{assert.equal(retryDelayMs(0),2000);assert.equal(retryDelayMs(99),60000);});

import { SCHEMA_SQL } from "./db.ts";
test("recipe_id columns hold Date.now() imported ids (no INT overflow aborting profile saves)", () => {
  assert.ok(!/recipe_id INT\b/.test(SCHEMA_SQL), "no recipe_id INT remains");
  for (const t of ["favorites", "bakes_done", "ratings", "bake_photos"])
    assert.ok(SCHEMA_SQL.includes(`ALTER TABLE ${t} ALTER COLUMN recipe_id TYPE BIGINT`),
      `${t}.recipe_id widened to BIGINT`);
  assert.ok(1798578015392 > 2147483647, "the id from the live NeonDbError exceeds INT");
});

import { chunkItems, countsMatch, describeSyncFailure, MAX_CHUNK_BYTES,
  scanPending, splitProfile } from "./sync.ts";
const photo = (n: number) => "data:image/jpeg;base64," + "A".repeat(n);
test("splitProfile slims every photo data URL out of the core", () => {
  const big: any = { id: "sabrinado", name: "sabrinado", emoji: "", pantry: [],
    favs: [1], done: { 1: "2026-12-01" },
    ratings: { 1: { stars: 5, review: "x", photo: photo(1_400_000) } },
    photos: { 1: [photo(1_500_000), "https://x/y.jpg"], 2: [photo(1_500_000)] },
    imported: [{ id: 1798578015392, title: "T", imageUrl: photo(900_000) }],
    avatarUrl: photo(400_000), deletedImportedIds: [] };
  assert.ok(JSON.stringify(big).length > 4_500_000, "exceeds Vercel limit whole");
  const { core, items } = splitProfile(big);
  assert.ok(!JSON.stringify(core).includes("data:image"), "core has no data URLs");
  assert.equal(core.avatarUrl, undefined);
  assert.deepEqual(core.photos, { 1: ["https://x/y.jpg"] });
  assert.equal(core.ratings[1].photo, undefined);
  assert.equal(core.imported[0].imageUrl, null);
  assert.deepEqual(items.map((i) => i.kind).sort(),
    ["avatar", "bake", "bake", "importedImage", "rating"]);
  const chunks = chunkItems(items);
  assert.ok(chunks.length >= 2);
  for (const c of chunks)
    assert.ok(JSON.stringify({ mode: "chunk", items: c }).length < MAX_CHUNK_BYTES);
  // Core ack counts exclude chunked photos; final counts are the full profile's.
  assert.equal(profileCounts(core).photos, 1);
  assert.equal(profileCounts(big).photos, 3);
  assert.equal(countsMatch({ counts: profileCounts(big), avatarUrl: big.avatarUrl }, big), true);
});
test("counts dedupe photos/imported like the DB primary keys", () => {
  const dup: any = { ...p, photos: { 1: ["https://x/y.jpg", "https://x/y.jpg"] },
    imported: [{ id: 9, title: "A" }, { id: 9, title: "A" }] };
  assert.equal(profileCounts(dup).photos, 1);
  assert.equal(profileCounts(dup).imported, 1);
});
test("scanPending finds queued saves for logged-out accounts", () => {
  const raw = JSON.stringify({ profile: p, baseVersion: 1, queuedAt: "x", attempts: 2 });
  const found = scanPending([[pendingKey("sabrinado"), raw], ["other", raw],
    [pendingKey("p1"), "{bad"]]);
  assert.equal(found.length, 1);
  assert.equal(found[0].profile.name, "sabrinado");
});
test("failure banner text names the exact status", () => {
  assert.match(describeSyncFailure("Save", 401), /HTTP 401.*not logged in/);
  assert.match(describeSyncFailure("Save", 413), /HTTP 413.*too large/);
  assert.match(describeSyncFailure("Photo upload 1 of 3", 500, "boom"),
    /Photo upload 1 of 3 failed \(HTTP 500\)\. Server said: boom/);
  assert.match(describeSyncFailure("Save", 0), /network error/);
});

import { applyPhotoReplacements, payloadProblem, photoFingerprint,
  profileBackup } from "./sync.ts";
test("photo replacements rewrite data URLs, counts unchanged", () => {
  const url = photo(5000);
  const prof: any = { ...p, photos: { 1: [url] },
    ratings: { 1: { stars: 5, review: "", photo: url } },
    imported: [{ id: 9, title: "B", imageUrl: url }], avatarUrl: url };
  const out = applyPhotoReplacements(prof,
    [{ key: photoFingerprint(url), url: "https://blob.example/x.jpg" }]);
  assert.ok(!JSON.stringify(out).includes("data:image"));
  assert.deepEqual(profileCounts(out), profileCounts(prof));
  assert.equal(applyPhotoReplacements(prof, []), prof);
  assert.notEqual(photoFingerprint(url), photoFingerprint(photo(5001)));
});
test("payload preflight refuses pieces near the edge limit", () => {
  assert.equal(payloadProblem(1000), null);
  assert.match(payloadProblem(MAX_CHUNK_BYTES + 1)!, /over the .* safe save limit/);
  assert.ok(MAX_CHUNK_BYTES < 4_500_000, "chunk limit stays under Vercel edge");
});
test("backup carries counts and the full profile", () => {
  const b = profileBackup(p, "2026-12-29T00:00:00Z");
  assert.equal(b.kind, "baking-hub-profile-backup");
  assert.deepEqual(b.counts, profileCounts(p));
  assert.equal(b.profile.id, "sabrinado");
});

import { avatarAccepted, avatarAckMatches } from "./sync.ts";
test("ack must prove the profile photo landed (Dec 29 avatar loss)", () => {
  const url = photo(5000);
  const prof: any = { ...p, avatarUrl: url };
  const counts = profileCounts(prof);
  // Counts-only ack with no avatar stored must NOT pass.
  assert.equal(ackMatches({ saved: "sabrinado", syncVersion: 3, counts, avatarUrl: null }, prof, 2), false);
  assert.equal(ackMatches({ saved: "sabrinado", syncVersion: 3, counts }, prof, 2), false);
  // Stored as-is, or as its Blob replacement, passes.
  assert.equal(ackMatches({ saved: "sabrinado", syncVersion: 3, counts, avatarUrl: url }, prof, 2), true);
  assert.equal(avatarAckMatches({ avatarUrl: "https://blob.example/a.jpg",
    photoReplacements: [{ key: photoFingerprint(url), url: "https://blob.example/a.jpg" }] }, prof), true);
  // Removal must ack null; core (undefined) leaves stored untouched.
  assert.equal(avatarAckMatches({ avatarUrl: null }, { ...p, avatarUrl: null }), true);
  assert.equal(avatarAckMatches({ avatarUrl: url }, { ...p, avatarUrl: null }), false);
  assert.equal(avatarAckMatches({ avatarUrl: null }, { ...p, avatarUrl: undefined }), true);
});
test("oversized avatar is chunked, never silently dropped", () => {
  const big: any = { ...p, avatarUrl: photo(900_000) };
  const { core, items } = splitProfile(big);
  assert.equal(core.avatarUrl, undefined);
  assert.deepEqual(items.map((i) => i.kind), ["avatar"]);
  assert.equal(avatarAccepted(photo(900_000)), true);
  assert.equal(avatarAccepted("data:image/gif;base64,AAAA"), false);
});
