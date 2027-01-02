import { NextResponse } from "next/server";
import { decodeEntities, labelledDuration, methodFromInstructions,
  methodSectionNames, sectionNames, segmentIngredients } from "@/lib/import-sections";
import { extractTools } from "@/lib/recipe-tools";
import { bestSrcsetUrl, parseSrcset, socialPlatform } from "@/lib/import-url";
import { recipeTimeText } from "@/lib/import-sections";
import { jsonError, readJsonBody, requireSession, tooManyRequests } from "@/lib/api-guard";
import { csrfOriginOk } from "@/lib/csrf";
import { rateLimitUserAndIp } from "@/lib/rate-limit";
import { safeFetch, SsrfError, validatePublicUrl } from "@/lib/ssrf";
import { safeHttpsUrl } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** Import a recipe from a URL: server-fetch the page, prefer JSON-LD
 * schema.org/Recipe, fall back to OpenGraph + visible text. Instagram
 * usually blocks scrapers — client then offers paste-caption fallback. */
const strip = (h: string) => decodeEntities(
    h.replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, "\n"))
  .split("\n").map((l) => l.trim()).filter(Boolean);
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
        ? parseSrcset(srcset).map((o) => ({ url: o.url, w: o.width ?? 0 }))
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
    return safeHttpsUrl(abs.toString());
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
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  const { me, response } = await requireSession(req, "Log in to import a recipe.");
  if (response) return response;
  const limit = await rateLimitUserAndIp(req, {
    bucket: "import", userId: me.id, userLimit: 60, ipLimit: 120, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 20_000);
  let u: URL;
  try { u = validatePublicUrl(body?.url); }
  catch { return jsonError("Only public http(s) links can be imported.", 400); }
  // Reel/TikTok pages don't expose the recipe to scrapers; tell the
  // client to queue them for extraction instead of importing junk.
  if (socialPlatform(u.toString()))
    return NextResponse.json({
      error: "Reel/TikTok links are extracted from the queue.",
      blocked: true, upstreamStatus: null, queueOnly: true,
    }, { status: 502 });
  let html: string;
  try {
    // Shared SSRF guard: DNS validation + pinned connection +
    // redirect revalidation + streamed 2MB cap (lib/ssrf.ts).
    const r = await safeFetch(u.toString(), { timeoutMs: 12_000, maxBytes: 2_000_000 });
    u = new URL(r.finalUrl);
    if (r.status < 200 || r.status >= 300) return NextResponse.json({
      error: `Site returned ${r.status} — it blocked the import.`,
      blocked: [401, 403, 429].includes(r.status), upstreamStatus: r.status,
    }, { status: 502 });
    const type = String(r.headers["content-type"] ?? "");
    if (type && !/text\/|application\/(json|ld\+json|xhtml)/i.test(type))
      return NextResponse.json({
        error: "That link didn't lead to a recipe page.",
        blocked: true, upstreamStatus: r.status,
      }, { status: 502 });
    html = r.text;
  } catch (e) {
    return NextResponse.json({
      error: e instanceof SsrfError
        ? "Only public http(s) links can be imported."
        : "Couldn't fetch that link (Instagram often blocks this).",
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
      timeText: recipeTimeText(ld ?? {}),
      yieldText: asText(ld?.recipeYield).map(decodeEntities)[0] ?? null, sourceUrl: safeHttpsUrl(u.toString()),
      // raw text helps the client prefill paste-edit when no structured recipe exists
      rawText: ld ? "" : lines.slice(0, 120).join("\n").slice(0, 6000),
    },
  });
}
