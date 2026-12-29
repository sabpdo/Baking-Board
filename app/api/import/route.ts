import { NextResponse } from "next/server";
import { methodFromInstructions, sectionNames, segmentIngredients } from "@/lib/import-sections";
import { extractTools } from "@/lib/recipe-tools";
export const dynamic = "force-dynamic";

/** Import a recipe from a URL: server-fetch the page, prefer JSON-LD
 * schema.org/Recipe, fall back to OpenGraph + visible text. Instagram
 * usually blocks scrapers — client then offers paste-caption fallback. */
const BLOCKED = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[::1\])/i;
const strip = (h: string) => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, "\n").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&nbsp;/g, " ").split("\n").map((l) => l.trim()).filter(Boolean);
const decodeEntities = (v: string) => v
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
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

function findRecipe(node: any): any | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n); if (r) return r; } return null; }
  const t = node["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return node;
  return findRecipe(node["@graph"]);
}
const asText = (v: any): string[] => !v ? [] : Array.isArray(v) ? v.flatMap(asText)
  : typeof v === "string" ? [v] : asText(v.text ?? v.name ?? v.itemListElement ?? []);

/** schema.org duration -> labelled card time. Total stays total;
 *  cook-only is bake time, prep-only is prep time. Never guessed. */
function labelledDuration(value: unknown, label: "total" | "bake" | "prep"): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const iso = raw.match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?)?$/i);
  if (iso && (iso[1] || iso[2] || iso[3])) {
    const mins = Math.round(
      parseFloat(iso[1] ?? "0") * 24 * 60
      + parseFloat(iso[2] ?? "0") * 60
      + parseFloat(iso[3] ?? "0"),
    );
    if (!mins) return null;
    const hours = Math.floor(mins / 60);
    const rest = mins % 60;
    const duration = hours ? (rest ? `${hours} hr ${rest} min` : `${hours} hr`) : `${rest} min`;
    return `${duration} ${label}`;
  }
  return /\b(total|bake|baking|cook|prep)\b/i.test(raw) ? raw : `${raw} ${label}`;
}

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
  const method = methodFromInstructions(ld?.recipeInstructions);
  const ingredients = segmentIngredients(
    lines, asText(ld?.recipeIngredient), sectionNames(ld?.recipeInstructions));
  return NextResponse.json({
    ok: true, structured: Boolean(ld),
    recipe: {
      title: String(title).trim(), creator: u.hostname.replace(/^www\./, ""),
      summary: (() => { const t = String(ld?.description ?? meta(html, "og:description") ?? "").replace(/\s+/g, " ").trim();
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
      yieldText: asText(ld?.recipeYield)[0] ?? null, sourceUrl: u.toString(),
      // raw text helps the client prefill paste-edit when no structured recipe exists
      rawText: ld ? "" : lines.slice(0, 120).join("\n").slice(0, 6000),
    },
  });
}
