import { NextResponse } from "next/server";
import { jsonError, readJsonBody, requireSession, tooManyRequests } from "@/lib/api-guard";
import { rateLimitUserAndIp } from "@/lib/rate-limit";
import { clip, clipText, stringArray } from "@/lib/validate";
export const dynamic = "force-dynamic";

/** AI baking assistant. Paid provider calls require a session and
 *  are rate limited per user + IP with input caps and a timeout.
 *  Without a provider key returns configured:false (no session
 *  needed, nothing is spent) and the client answers locally. */
export async function POST(req: Request) {
  const hasProvider = Boolean(process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
  if (!hasProvider) return NextResponse.json({ configured: false, hint: "Local recipe mode." });
  const { me, response } = await requireSession(req, "Log in to ask the baking assistant.");
  if (response) return response;
  const limit = await rateLimitUserAndIp(req, {
    bucket: "ai", userId: me.id, userLimit: 60, ipLimit: 120, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 100_000);
  const question = clip(body?.question, 1000);
  const recipe = body?.recipe as Record<string, unknown> | undefined;
  if (!question || !recipe || typeof recipe !== "object")
    return jsonError("Ask a question about a recipe first.", 400);
  const title = clipText(recipe.title, 300);
  const detail = Array.isArray(recipe.ingredientsDetail) ? recipe.ingredientsDetail.slice(0, 100) : [];
  const ingredients = detail.map((i: any) =>
    `${clipText(i?.amount, 80)} ${clipText(i?.name, 200)}`.trim()).join("; ").slice(0, 6000);
  const method = stringArray(recipe.method, 100, 2000)
    .map((s, i) => `${i + 1}. ${s}`).join(" ").slice(0, 12000);
  const step = Number.isFinite(body?.step) ? Math.max(0, Math.trunc(body!.step as number)) : 0;
  const system = `You are a friendly baking assistant walking Sabrina through a recipe hands-free. Be brief (1-3 sentences, spoken aloud). Recipe: ${title}. Ingredients: ${ingredients}. Steps: ${method} Current step: ${step + 1}. Answer from this recipe; flag substitutions as suggestions. Never invent amounts, times, or temperatures that are not in the recipe.`;
  try {
    if (process.env.OPENAI_API_KEY) {
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4o-mini", max_tokens: 300,
          messages: [{ role: "system", content: system }, { role: "user", content: question }] }),
      });
      const d = await r.json().catch(() => null);
      const answer = d?.choices?.[0]?.message?.content;
      if (r.ok && typeof answer === "string" && answer.trim())
        return NextResponse.json({ configured: true, provider: "openai", answer: answer.slice(0, 4000) });
      return jsonError("The baking assistant is unavailable right now.", 502);
    }
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001", max_tokens: 300,
        system, messages: [{ role: "user", content: question }] }),
    });
    const d = await r.json().catch(() => null);
    const answer = d?.content?.[0]?.text;
    if (r.ok && typeof answer === "string" && answer.trim())
      return NextResponse.json({ configured: true, provider: "anthropic", answer: answer.slice(0, 4000) });
    return jsonError("The baking assistant is unavailable right now.", 502);
  } catch {
    return jsonError("The baking assistant is unavailable right now.", 502);
  }
}
