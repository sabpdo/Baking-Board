import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * OpenAI text-to-speech for read-aloud, when OPENAI_API_KEY is set in
 * Vercel (server-only). Without the key returns 501 configured:false and
 * the client falls back to its ranked browser voice. Never fake audio.
 */
export async function POST(req: Request) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return NextResponse.json({ configured: false }, { status: 501 });
  const { text, speed } = await req.json().catch(() => ({}));
  if (typeof text !== "string" || !text.trim())
    return NextResponse.json({ error: "text required" }, { status: 400 });
  try {
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice: "coral",
        input: text.slice(0, 2000),
        instructions: "Warm, clear, natural reading voice for a baking recipe. Unhurried and friendly, like a good cooking-show host.",
        speed: Math.min(1.5, Math.max(0.7, Number(speed) || 0.95)),
        response_format: "mp3",
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok)
      return NextResponse.json({ configured: true, error: `OpenAI TTS returned ${res.status}` }, { status: 502 });
    return new NextResponse(await res.arrayBuffer(), {
      headers: { "content-type": "audio/mpeg", "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json({ configured: true, error: "OpenAI TTS unreachable" }, { status: 502 });
  }
}
