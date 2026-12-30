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
