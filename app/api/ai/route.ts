import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";

/** AI baking assistant. Full AI activates when OPENAI_API_KEY or
 * ANTHROPIC_API_KEY is set in Vercel env (never hardcode keys). Without a
 * key returns configured:false and the client answers locally from the
 * recipe data itself (next/repeat/ingredients/timers) — no fake AI. */
export async function POST(req: Request) {
  const { question, recipe, step } = await req.json().catch(() => ({}));
  if (!question || !recipe) return NextResponse.json({ error: "question + recipe required" }, { status: 400 });
  const system = `You are a friendly baking assistant walking Sabrina through a recipe hands-free. Be brief (1-3 sentences, spoken aloud). Recipe: ${recipe.title}. Ingredients: ${(recipe.ingredientsDetail ?? []).map((i: any) => `${i.amount ?? ""} ${i.name}`).join("; ")}. Steps: ${(recipe.method ?? []).map((s: string, i: number) => `${i + 1}. ${s}`).join(" ")} Current step: ${(step ?? 0) + 1}. Answer from this recipe; flag substitutions as suggestions.`;
  try {
    if (process.env.OPENAI_API_KEY) {
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4o-mini", max_tokens: 300,
          messages: [{ role: "system", content: system }, { role: "user", content: String(question) }] }),
      });
      const d = await r.json();
      const answer = d.choices?.[0]?.message?.content;
      if (answer) return NextResponse.json({ configured: true, provider: "openai", answer });
      return NextResponse.json({ configured: true, error: "OpenAI call failed", detail: d.error?.message }, { status: 502 });
    }
    if (process.env.ANTHROPIC_API_KEY) {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001", max_tokens: 300,
          system, messages: [{ role: "user", content: String(question) }] }),
      });
      const d = await r.json();
      const answer = d.content?.[0]?.text;
      if (answer) return NextResponse.json({ configured: true, provider: "anthropic", answer });
      return NextResponse.json({ configured: true, error: "Anthropic call failed", detail: d.error?.message }, { status: 502 });
    }
  } catch (e) { return NextResponse.json({ configured: true, error: String(e) }, { status: 502 }); }
  return NextResponse.json({ configured: false,
    hint: "Set OPENAI_API_KEY or ANTHROPIC_API_KEY in Vercel env to enable full AI. Local recipe answers work without it." });
}
