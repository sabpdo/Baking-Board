import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
/** Photo-scan import (recipe card / cookbook page / screenshot) via OpenAI
 * vision when OPENAI_API_KEY is set in Vercel env. No key -> configured:false,
 * client tells Sabrina to paste text or add the key. Never hardcode keys. */
export async function POST(req: Request) {
  const { imageDataUrl } = await req.json().catch(() => ({}));
  if (!imageDataUrl || !String(imageDataUrl).startsWith("data:image/"))
    return NextResponse.json({ error: "image required" }, { status: 400 });
  if (!process.env.OPENAI_API_KEY)
    return NextResponse.json({ configured: false,
      hint: "Photo import isn't available right now \u2014 paste the recipe text instead." });
  try {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4o-mini", max_tokens: 1500,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: [
          { type: "text", text: 'Extract this recipe as JSON: {"title":string,"summary":string,"ingredients":string[],"method":string[],"timeText":string|null,"yieldText":string|null}. Summary: one plain short sentence saying what the dish is, no adjectives like pillowy, fragrant, or silky, and no reasons it was picked. Only what is visible; do not invent amounts or times. Label timeText total, bake, or prep exactly as shown; use null when no time is shown.' },
          { type: "image_url", image_url: { url: imageDataUrl } },
        ] }] }),
    });
    const d = await r.json();
    const recipe = JSON.parse(d.choices?.[0]?.message?.content ?? "{}");
    if (!recipe.title) return NextResponse.json({ configured: true, error: "Couldn't read a recipe in that photo." }, { status: 502 });
    return NextResponse.json({ configured: true, recipe });
  } catch (e) { return NextResponse.json({ configured: true, error: String(e) }, { status: 502 }); }
}
