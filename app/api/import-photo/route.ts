import { NextResponse } from "next/server";
import { MAX_PHOTOS, sanitizeExtractedRecipe } from "@/lib/photo-prep";
import { jsonError, readJsonBody, requireSession, tooManyRequests } from "@/lib/api-guard";
import { csrfOriginOk } from "@/lib/csrf";
import { rateLimit, rateLimitUserAndIp } from "@/lib/rate-limit";
import { validPhotoDataUrl } from "@/lib/validate";
import { inventedAmounts } from "@/lib/ai-guard";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Photo-scan import (recipe card / cookbook page / screenshot) via
 *  OpenAI vision when OPENAI_API_KEY is set in Vercel env.
 *
 *  Accepts { imageDataUrls: string[] } (1–6 pages, in reading order —
 *  ingredients page first, then method) and the legacy single
 *  { imageDataUrl }. The client pre-renders each photo (EXIF rotation
 *  applied, long edge ≤2048, JPEG) so requests stay under the
 *  serverless body limit; anything larger is rejected here with a
 *  clear message instead of a platform 413.
 *
 *  No key -> configured:false and the client falls back to on-device
 *  OCR. Never hardcode keys. The model transcribes only: amounts,
 *  times, and temperatures it cannot read go in `warnings`, never
 *  invented, and time/yield stay null when the photo shows none. */

const MAX_TOTAL_CHARS = 4_200_000;

const PROMPT =
  "These photos show one recipe, in reading order (later photos may continue " +
  "the ingredients or the method). Transcribe it exactly as JSON: " +
  '{"title":string,"summary":string,"ingredients":string[],"method":string[],' +
  '"timeText":string|null,"yieldText":string|null,"warnings":string[],' +
  '"amountsSeen":string[]}. amountsSeen lists every amount, time, and ' +
  "temperature exactly as printed in the photos (for example " +
  '"1 1/2 cups", "350°F", "25 minutes"), copied verbatim. ' +
  "Rules: copy amounts, units, fractions, temperatures, and times exactly as " +
  "printed; keep each ingredient as one string and each method step as one " +
  "string, in order, joining lines that wrap. Section subheadings " +
  "(For the frosting, Make the cake) are not ingredients or steps: append " +
  "the group in parentheses to its ingredients and prefix the next step " +
  "with the subheading. Summary: one plain short " +
  "sentence saying what the dish is, no adjectives like pillowy, fragrant, " +
  "or silky, and no reasons it was picked. timeText only when a prep, bake, " +
  "cook, or total time is printed, labeled exactly as shown (for example " +
  '"Bake: 25 min"); otherwise null. yieldText only when a yield, serves, or ' +
  "makes line is printed; otherwise null. Never invent or guess an amount, " +
  "time, or temperature: if something is blurry, cut off, or unreadable, " +
  "leave it out and add a short warning naming what could not be read. " +
  'If no recipe is visible, return {"title":""} with a warning saying so.';

export async function POST(req: Request) {
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  // Paid vision calls require a session + rate limits. Checked
  // before the body is read so anonymous traffic costs nothing.
  if (!process.env.OPENAI_API_KEY) {
    // No vision key: answer before reading a multi-MB photo body,
    // rate limited per IP. The client falls back to on-device OCR.
    const limit = await rateLimit(req, {
      bucket: "import-photo-unconfigured:ip", limit: 120, windowSeconds: 3600 });
    if (limit.limited) return tooManyRequests(limit);
    return NextResponse.json({ configured: false,
      hint: "Photo reading service isn't set up — reading on this device instead." });
  }
  {
    const { me, response } = await requireSession(req, "Log in to scan a recipe photo.");
    if (response) return response;
    const limit = await rateLimitUserAndIp(req, {
      bucket: "import-photo", userId: me.id,
      userLimit: 30, ipLimit: 60, windowSeconds: 3600,
    });
    if (limit.limited) return tooManyRequests(limit);
  }
  // Streaming cap before parse: photos are data URLs, so the cap
  // clears MAX_TOTAL_CHARS with JSON overhead and nothing more.
  const body = await readJsonBody(req, MAX_TOTAL_CHARS + 100_000);
  if (!body)
    return NextResponse.json(
      { error: "Those photos are too large together — try fewer pages, or one page at a time." },
      { status: 413 });
  const images: unknown[] = Array.isArray(body?.imageDataUrls)
    ? body.imageDataUrls
    : body?.imageDataUrl ? [body.imageDataUrl] : [];
  if (!images.length)
    return NextResponse.json({ error: "Add at least one recipe photo first." }, { status: 400 });
  if (images.length > MAX_PHOTOS)
    return NextResponse.json(
      { error: `Up to ${MAX_PHOTOS} photos per recipe — remove a few and try again.` },
      { status: 400 });
  if (images.some((u) => !validPhotoDataUrl(u)))
    return NextResponse.json(
      { error: "One of those photos is in a format that can't be read here. JPG, PNG, or a screenshot works." },
      { status: 400 });
  const totalChars = (images as string[]).reduce((n, u) => n + u.length, 0);
  if (totalChars > MAX_TOTAL_CHARS)
    return NextResponse.json(
      { error: "Those photos are too large together — try fewer pages, or one page at a time." },
      { status: 413 });
  let r: Response;
  try {
    r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      signal: AbortSignal.timeout(55_000),
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        max_tokens: 6000, temperature: 0,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: [
          { type: "text", text: PROMPT },
          ...(images as string[]).map((url) => ({
            type: "image_url", image_url: { url, detail: "high" },
          })),
        ] }],
      }),
    });
  } catch {
    return NextResponse.json({ configured: true,
      error: "The photo reading service did not answer. Your photos are kept — try again, or paste the recipe text." },
      { status: 502 });
  }
  if (!r.ok) {
    const error = r.status === 401 || r.status === 403
      ? "The photo reading service rejected its key. Your photos are kept — paste the recipe text for now."
      : r.status === 429
        ? "The photo reading service is rate-limited right now. Wait a minute and try again — your photos are kept."
        : "The photo reading service had a problem with that photo. Your photos are kept — try again, or paste the recipe text.";
    return NextResponse.json({ configured: true, error }, { status: 502 });
  }
  const d = await r.json().catch(() => null);
  let parsed: unknown = null;
  try { parsed = JSON.parse(d?.choices?.[0]?.message?.content ?? ""); } catch { /* below */ }
  if (!parsed)
    return NextResponse.json({ configured: true,
      error: "Couldn't make sense of that photo. Try a straighter, brighter shot with the whole recipe in frame." },
      { status: 502 });
  // A truncated model reply must say so, not pass as a complete
  // recipe with its tail invented or missing.
  if (d?.choices?.[0]?.finish_reason === "length")
    return NextResponse.json({ configured: true,
      error: "That recipe was too long to read in one go — try fewer pages at a time. Your photos are kept." },
      { status: 502 });
  const recipe = sanitizeExtractedRecipe(parsed);
  // Amount cross-check: every amount/time/temperature in the
  // transcribed recipe must be one the model reported seeing
  // printed (amountsSeen, copied verbatim from the photo).
  // Anything else is flagged by name in warnings for the baker to
  // check against the photo before saving — never silently kept.
  const amountsSeen = Array.isArray((parsed as any)?.amountsSeen)
    ? (parsed as any).amountsSeen.filter((x: unknown) => typeof x === "string")
    : null;
  if (amountsSeen) {
    const recipeText = [...recipe.ingredients, ...recipe.method,
      recipe.timeText ?? "", recipe.yieldText ?? ""].join("\n");
    const unchecked = inventedAmounts(recipeText, amountsSeen.join("\n"), "");
    if (unchecked.length)
      recipe.warnings = [...recipe.warnings,
        `Check these amounts against the photo — they were not in the printed amounts read: ${unchecked.slice(0, 8).join(", ")}.`];
  } else if (recipe.ingredients.length || recipe.method.length) {
    recipe.warnings = [...recipe.warnings,
      "Amounts could not be cross-checked — check every number against the photo."];
  }
  if (!recipe.title && !recipe.ingredients.length && !recipe.method.length)
    return NextResponse.json({ configured: true,
      error: recipe.warnings[0] ??
        "Couldn't read a recipe in that photo. Try a straighter, brighter shot with the whole recipe in frame." },
      { status: 502 });
  return NextResponse.json({ configured: true, recipe });
}
