import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";

/** Import a recipe from a URL: server-fetch the page, prefer JSON-LD
 * schema.org/Recipe, fall back to OpenGraph + visible text. Instagram
 * usually blocks scrapers — client then offers paste-caption fallback. */
const BLOCKED = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[::1\])/i;
const strip = (h: string) => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, "\n").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&nbsp;/g, " ").split("\n").map((l) => l.trim()).filter(Boolean);
const meta = (h: string, prop: string) =>
  h.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i"))?.[1]
  ?? h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i"))?.[1] ?? null;

function findRecipe(node: any): any | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n); if (r) return r; } return null; }
  const t = node["@type"];
  if (t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) return node;
  return findRecipe(node["@graph"]);
}
const asText = (v: any): string[] => !v ? [] : Array.isArray(v) ? v.flatMap(asText)
  : typeof v === "string" ? [v] : asText(v.text ?? v.name ?? v.itemListElement ?? []);

export async function POST(req: Request) {
  const { url } = await req.json().catch(() => ({}));
  let u: URL;
  try { u = new URL(String(url)); } catch { return NextResponse.json({ error: "That doesn't look like a URL." }, { status: 400 }); }
  if (!/^https?:$/.test(u.protocol) || BLOCKED.test(u.hostname))
    return NextResponse.json({ error: "Only public http(s) links can be imported." }, { status: 400 });
  let html: string;
  try {
    const r = await fetch(u, { redirect: "follow", signal: AbortSignal.timeout(12000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; BakingBoard/1.0; +https://baking-inspiration-board.vercel.app)" } });
    if (!r.ok) return NextResponse.json({ error: `Site returned ${r.status} — paste the caption/text instead.` }, { status: 502 });
    html = (await r.text()).slice(0, 2_000_000);
  } catch {
    return NextResponse.json({ error: "Couldn't fetch that link (Instagram often blocks this) — paste the caption/text instead." }, { status: 502 });
  }
  let ld: any = null;
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { ld = findRecipe(JSON.parse(m[1])); if (ld) break; } catch { /* keep looking */ }
  }
  const lines = strip(html);
  const title = ld?.name ?? meta(html, "og:title") ?? html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() ?? "Imported recipe";
  const image = (Array.isArray(ld?.image) ? ld.image[0] : ld?.image?.url ?? ld?.image) ?? meta(html, "og:image");
  const ingredients = asText(ld?.recipeIngredient);
  const method = asText(ld?.recipeInstructions);
  return NextResponse.json({
    ok: true, structured: Boolean(ld),
    recipe: {
      title: String(title).trim(), creator: u.hostname.replace(/^www\./, ""),
      summary: String(ld?.description ?? meta(html, "og:description") ?? "").slice(0, 400),
      ingredients, method, imageUrl: typeof image === "string" ? image : null,
      timeText: ld?.totalTime ? String(ld.totalTime).replace(/^PT/, "").replace(/H/, "h ").replace(/M/, "m").trim() : null,
      yieldText: asText(ld?.recipeYield)[0] ?? null, sourceUrl: u.toString(),
      // raw text helps the client prefill paste-edit when no structured recipe exists
      rawText: ld ? "" : lines.slice(0, 120).join("\n").slice(0, 6000),
    },
  });
}
