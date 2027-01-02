import { NextResponse } from "next/server";
import { jsonError, readJsonBody, requireSession, tooManyRequests } from "@/lib/api-guard";
import { csrfOriginOk } from "@/lib/csrf";
import { rateLimitUserAndIp } from "@/lib/rate-limit";
export const dynamic = "force-dynamic";

/**
 * OpenAI text-to-speech for read-aloud. Paid: session required,
 * per-user/IP rate limits, text cap, timeout, generic errors.
 * Without the key returns 501 configured:false (nothing spent) and
 * the client falls back to its ranked browser voice.
 */
export async function POST(req: Request) {
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  const key = process.env.OPENAI_API_KEY;
  if (!key) return NextResponse.json({ configured: false }, { status: 501 });
  const { me, response } = await requireSession(req, "Log in to use read-aloud.");
  if (response) return response;
  const limit = await rateLimitUserAndIp(req, {
    bucket: "tts", userId: me.id, userLimit: 120, ipLimit: 240, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 20_000);
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 2000) : "";
  if (!text) return jsonError("Nothing to read aloud.", 400);
  try {
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice: "coral",
        input: text,
        instructions: "Warm, clear, natural reading voice for a baking recipe. Unhurried and friendly, like a good cooking-show host.",
        speed: Math.min(1.5, Math.max(0.7, Number(body?.speed) || 0.95)),
        response_format: "mp3",
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return jsonError("Read-aloud is unavailable right now.", 502);
    const audio = await res.arrayBuffer();
    if (audio.byteLength > 10_000_000)
      return jsonError("Read-aloud is unavailable right now.", 502);
    return new NextResponse(audio, {
      headers: { "content-type": "audio/mpeg", "cache-control": "no-store" },
    });
  } catch {
    return jsonError("Read-aloud is unavailable right now.", 502);
  }
}
