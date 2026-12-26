/**
 * Backfill Fresh Ideas images from each idea's own source page.
 * (Bug fixed Dec 26, 2026: ideas had no imageUrl field at all and the
 * card rendered no image — the recipe backfill only touched recipes.)
 * Image priority mirrors app/api/import: JSON-LD Recipe image, then
 * og:image / twitter:image. Every candidate is verified to return an
 * image content-type before it is stored; failures keep imageUrl null
 * so the card falls back to the drawn initial, never a wrong photo.
 * Usage: node scripts/backfill-ideas.mjs [--force]
 */
import { readFile, writeFile } from "node:fs/promises";

const force = process.argv.includes("--force");
const UA = { "user-agent": "Mozilla/5.0 (compatible; BakingHub/1.0; +https://baking-inspiration-board.vercel.app)" };
const decode = (v) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
const meta = (h, prop) => {
  const raw =
    h.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))?.[1] ??
    h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i"))?.[1];
  return raw ? decode(raw) : null;
};
function findRecipe(node) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n); if (r) return r; } return null; }
  const t = node["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return node;
  return findRecipe(node["@graph"]);
}
const fromLd = (v) => !v ? null : Array.isArray(v) ? fromLd(v[0])
  : typeof v === "string" ? v : fromLd(v.url ?? v.contentUrl);

async function verifyImage(url) {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000),
      headers: { ...UA, range: "bytes=0-2048" } });
    const type = res.headers.get("content-type") ?? "";
    return res.ok && type.startsWith("image/") ? type : null;
  } catch { return null; }
}

const data = JSON.parse(await readFile("public/data-b.json", "utf8"));
let ok = 0, failed = 0;
for (const idea of data.ideas ?? []) {
  if (!idea.sourceUrl || (idea.imageUrl && !force)) { if (idea.imageUrl) ok++; continue; }
  try {
    const res = await fetch(idea.sourceUrl, { redirect: "follow", signal: AbortSignal.timeout(20000), headers: UA });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = (await res.text()).slice(0, 2_000_000);
    let ld = null;
    for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try { ld = findRecipe(JSON.parse(m[1])); if (ld) break; } catch { /* keep looking */ }
    }
    const candidates = [fromLd(ld?.image), meta(html, "og:image"), meta(html, "og:image:url"),
      meta(html, "twitter:image"), meta(html, "twitter:image:src")].filter(Boolean);
    let stored = null;
    for (const c of [...new Set(candidates)]) {
      const abs = new URL(c, idea.sourceUrl).toString();
      if (/logo|icon|avatar|sprite|pixel/i.test(abs)) continue;
      const type = await verifyImage(abs);
      if (type) { stored = abs; console.log(`ok   ${idea.id} ${idea.title} [${type}] ${abs.slice(0, 110)}`); break; }
      console.log(`skip ${idea.id} candidate not an image: ${abs.slice(0, 110)}`);
    }
    if (!stored) throw new Error("no verified image on source page");
    idea.imageUrl = stored;
    idea.imageCredit = new URL(idea.sourceUrl).hostname.replace(/^www\./, "");
    ok++;
  } catch (e) {
    failed++;
    idea.imageUrl = null;
    console.log(`fail ${idea.id} ${idea.title}: ${e.message}`);
  }
  await new Promise((r) => setTimeout(r, 300));
}
await writeFile("public/data-b.json", JSON.stringify(data, null, 1) + "\n");
console.log(`ideas with verified image: ${ok}/${(data.ideas ?? []).length}, failed ${failed}`);
