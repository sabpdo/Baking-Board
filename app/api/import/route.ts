import { NextResponse } from "next/server";
import { decodeEntities, labelledDuration, methodFromInstructions,
  methodSectionNames, sectionNames, segmentIngredients } from "@/lib/import-sections";
import { extractTools } from "@/lib/recipe-tools";
export const dynamic = "force-dynamic";

/** Import a recipe from a URL: server-fetch the page, prefer JSON-LD
 * schema.org/Recipe, fall back to OpenGraph + visible text. Instagram
 * usually blocks scrapers — client then offers paste-caption fallback. */
const BLOCKED = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[::1\])/i;
const strip = (h: string) => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, "\n").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&nbsp;/g, " ").split("\n").map((l) => l.trim()).filter(Boolean);
const meta = (h: string, prop: string) => {
  const raw = h.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))?.[1]
    ?? h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i"))?.[1] ?? null;
  return raw ? decodeEntities(raw) : null;
};
/** Actual recipe image: JSON-LD image, then og:image / twitter:image,
 *  then the largest hero <img> (srcset-aware). Absolutized against the page. */
function scrapeImage(html: string, ld: any, base: URL): string | null {
  const fromLd = (v: any): string | null =>
    !v ? null : Array.isArray(v) ? fromLd(v[0])
    : typeof v === "string" ? v : fromLd(v.url ?? v.contentUrl);
  let candidate = fromLd(ld?.image)
    ?? meta(html, "og:image") ?? meta(html, "og:image:url")
    ?? meta(html, "twitter:image") ?? meta(html, "twitter:image:src");
  if (!candidate) {
    let best: { url: string; w: number } | null = null;
    for (const m of html.matchAll(/<img[^>]+>/gi)) {
      const tag = m[0];
      const srcset = tag.match(/srcset=["']([^"']+)["']/i)?.[1];
      const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1];
      const options = srcset
        ? srcset.split(",").map((part) => {
            const [u, w] = part.trim().split(/\s+/);
            return { url: u, w: parseInt(w) || 0 };
          })
        : src ? [{ url: src, w: parseInt(tag.match(/\bwidth=["']?(\d+)/i)?.[1] ?? "0") }] : [];
      for (const o of options)
        if (o.url && !/logo|icon|avatar|sprite|pixel|tracking/i.test(o.url) && (!best || o.w > best.w))
          best = { url: decodeEntities(o.url), w: o.w };
    }
    candidate = best?.url ?? null;
  }
  if (!candidate) return null;
  try {
    const abs = new URL(candidate, base);
    return /^https?:$/.test(abs.protocol) ? abs.toString() : null;
  } catch { return null; }
}

function findRecipe(node: any, depth = 0): any | null {
  if (!node || typeof node !== "object" || depth > 8) return null;
  if (Array.isArray(node)) {
    for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; }
    return null;
  }
  const t = node["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))
      || (node.recipeIngredient && node.recipeInstructions))
    return node;
  // Recipe nodes hide under @graph, mainEntity, itemListElement…
  for (const v of Object.values(node)) {
    const r = findRecipe(v, depth + 1);
    if (r) return r;
  }
  return null;
}
const asText = (v: any): string[] => !v ? [] : Array.isArray(v) ? v.flatMap(asText)
  : typeof v === "string" ? [v] : asText(v.text ?? v.name ?? v.itemListElement ?? []);

export async function POST(req: Request) {
  const { url } = await req.json().catch(() => ({}));
  let u: URL;
  try { u = new URL(String(url)); } catch { return NextResponse.json({ error: "That doesn't look like a URL." }, { status: 400 }); }
  if (!/^https?:$/.test(u.protocol) || BLOCKED.test(u.hostname))
    return NextResponse.json({ error: "Only public http(s) links can be imported." }, { status: 400 });
  // Reel/TikTok pages don't expose the recipe to scrapers; tell the
  // client to queue them for extraction instead of importing junk.
  if (/(^|\.)tiktok\.com$/i.test(u.hostname)
      || (/instagram\.com$/i.test(u.hostname) && /^\/(reel|reels|p)\//i.test(u.pathname)))
    return NextResponse.json({
      error: "Reel/TikTok links are extracted from the queue.",
      blocked: true, upstreamStatus: null, queueOnly: true,
    }, { status: 502 });
  let html: string;
  try {
    const r = await fetch(u, { redirect: "follow", signal: AbortSignal.timeout(12000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; BakingHub/1.0; +https://baking-inspiration-board.vercel.app)" } });
    if (!r.ok) return NextResponse.json({
      error: `Site returned ${r.status} — it blocked the import.`,
      blocked: [401, 403, 429].includes(r.status), upstreamStatus: r.status,
    }, { status: 502 });
    const type = r.headers.get("content-type") ?? "";
    if (type && !/text\/|application\/(json|ld\+json|xhtml)/i.test(type))
      return NextResponse.json({
        error: "That link didn't lead to a recipe page.",
        blocked: true, upstreamStatus: r.status,
      }, { status: 502 });
    html = (await r.text()).slice(0, 2_000_000);
  } catch {
    return NextResponse.json({
      error: "Couldn't fetch that link (Instagram often blocks this).",
      blocked: true, upstreamStatus: null,
    }, { status: 502 });
  }
  let ld: any = null;
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { ld = findRecipe(JSON.parse(m[1])); if (ld) break; } catch { /* keep looking */ }
  }
  const lines = strip(html);
  const title = ld?.name ?? meta(html, "og:title") ?? html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() ?? "Imported recipe";
  const image = scrapeImage(html, ld, u);
  // Method: segment HowToSections (name prefixes its first step,
  // steps kept). Ingredients are flat in JSON-LD, so their
  // subsections are recovered from the page's own headings.
  const cleanLine = (v: string) => decodeEntities(v)
    .replace(/\s*\(?\$[\d.,]+\)?/g, "")       // Budget Bytes prices
    .replace(/\(\(/g, "(").replace(/\)\)/g, ")")  // RecipeTin double parens
    .replace(/,\s*\(/g, " (").replace(/\(,\s*/g, "(")
    .replace(/\s+/g, " ").trim();
  const method = methodFromInstructions(ld?.recipeInstructions)
    .map((step) => decodeEntities(step).replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const ingredients = segmentIngredients(
    lines, asText(ld?.recipeIngredient).map(cleanLine).filter(Boolean),
    [...sectionNames(ld?.recipeInstructions), ...methodSectionNames(method)]);
  // Nothing readable: queue/paste fallback instead of an empty draft.
  if (!ingredients.length && !method.length)
    return NextResponse.json({
      error: "Couldn't read a recipe on that page.",
      blocked: true, upstreamStatus: null,
    }, { status: 502 });
  return NextResponse.json({
    ok: true, structured: Boolean(ld),
    recipe: {
      title: decodeEntities(String(title)).trim(), creator: u.hostname.replace(/^www\./, ""),
      summary: (() => { const t = decodeEntities(String(ld?.description ?? meta(html, "og:description") ?? "")).replace(/\s+/g, " ").trim();
        const m = t.match(/^.*?[.!?](?=\s|$)/);
        return (m && m[0].length >= 20 ? m[0] : t.slice(0, 140))
          .replace(/\b(pillowy|fragrant|silky|decadent|luscious|heavenly|dreamy|irresistible|delicious|amazing|ultimate|perfect)\s+/gi, "")
          .replace(/\s+([,.])/g, "$1").trim(); })(),
      ingredients, method,
      tools: extractTools({ lines, method, structured: ld?.tool ?? ld?.tools }),
      imageUrl: image, imageCredit: u.hostname.replace(/^www\./, ""),
      timeText: labelledDuration(ld?.totalTime, "total")
        ?? labelledDuration(ld?.cookTime, "bake")
        ?? labelledDuration(ld?.prepTime, "prep"),
      yieldText: asText(ld?.recipeYield).map(decodeEntities)[0] ?? null, sourceUrl: u.toString(),
      // raw text helps the client prefill paste-edit when no structured recipe exists
      rawText: ld ? "" : lines.slice(0, 120).join("\n").slice(0, 6000),
    },
  });
}
