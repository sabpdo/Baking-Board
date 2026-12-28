/**
 * Backfill recipe card images from each recipe's source page:
 * og:image / twitter:image (JSON-LD + hero <img> are handled at import
 * time in app/api/import/route.ts). Stores the image URL (hotlink,
 * credited on the card to the source host). Bundled recipe photos were
 * rehosted to Vercel Blob on Dec 28, 2026 (recipes/<id>.jpg in the
 * baking-recipe-images store); do not rerun with --force or the stable
 * Blob URLs will be replaced by expiring signed CDN URLs again.
 * Usage: node scripts/backfill-images.mjs [--force]
 */
import { readFile, writeFile } from "node:fs/promises";

const force = process.argv.includes("--force");
const decode = (v) => v.replace(/&amp;/g, "&").replace(/&quot;/g, '"');
const meta = (h, prop) => {
  const raw =
    h.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))?.[1] ??
    h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i"))?.[1];
  return raw ? decode(raw) : null;
};

let updated = 0, skipped = 0, failed = 0;
for (const file of ["public/data-a.json", "public/data-b.json"]) {
  const data = JSON.parse(await readFile(file, "utf8"));
  for (const r of data.recipes) {
    if (!r.sourceUrl || (r.imageUrl && !force)) { skipped++; continue; }
    try {
      const res = await fetch(r.sourceUrl, {
        redirect: "follow", signal: AbortSignal.timeout(15000),
        headers: { "user-agent": "Mozilla/5.0 (compatible; BakingHub/1.0; +https://baking-inspiration-board.vercel.app)" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = (await res.text()).slice(0, 2_000_000);
      const image = meta(html, "og:image") ?? meta(html, "twitter:image");
      if (!image) throw new Error("no og:image");
      r.imageUrl = new URL(image, r.sourceUrl).toString();
      updated++;
      console.log(`ok   ${r.id} ${r.title}`);
    } catch (e) {
      failed++;
      console.log(`fail ${r.id} ${r.title}: ${e.message}`);
    }
    await new Promise((res) => setTimeout(res, 300));
  }
  await writeFile(file, JSON.stringify(data, null, 1) + "\n");
}
console.log(`updated ${updated}, skipped ${skipped}, failed ${failed}`);
