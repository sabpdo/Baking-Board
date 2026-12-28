import { NextResponse, after } from "next/server";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { sessionBaker } from "@/lib/auth";
import { pushConfigured } from "@/lib/push";

export const dynamic = "force-dynamic";

/**
 * Closed-app timer alerts (Web Push).
 * GET  /api/push -> { configured, publicKey }
 * POST /api/push { action: "subscribe", subscription }   (per device;
 *      baker attached when logged in, guests allowed)
 * POST /api/push { action: "unsubscribe", endpoint }
 * POST /api/push { action: "schedule", endpoint, timerId, label, fireAt }
 * POST /api/push { action: "cancel", endpoint, timerId }
 * Scheduling also kicks the dispatch chain (see dispatch route) so a
 * timer alert fires on time even with the app fully closed.
 */
export async function GET() {
  return NextResponse.json({
    configured: pushConfigured(),
    publicKey: process.env.VAPID_PUBLIC_KEY || null,
  });
}

const clip = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function kickDispatch(req: Request) {
  const token = process.env.PUSH_DISPATCH_TOKEN || process.env.EXTRACTOR_ADMIN_TOKEN;
  if (!token) return;
  const origin = new URL(req.url).origin;
  after(async () => {
    try {
      await fetch(`${origin}/api/push/dispatch`, {
        method: "POST", headers: { "x-push-token": token },
        signal: AbortSignal.timeout(55_000),
      });
    } catch { /* backup sweep covers a dropped chain */ }
  });
}

export async function POST(req: Request) {
  if (!pushConfigured() || !dbConfigured())
    return NextResponse.json({ error: "Push is not set up on the server yet." }, { status: 503 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  await ensureSchema();
  const q = sql();
  const action = body.action;

  if (action === "subscribe") {
    const sub = body.subscription as
      { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
    const endpoint = clip(sub?.endpoint, 2000);
    const p256dh = clip(sub?.keys?.p256dh, 500);
    const auth = clip(sub?.keys?.auth, 500);
    if (!endpoint || !p256dh || !auth || !endpoint.startsWith("https://"))
      return NextResponse.json({ error: "Bad subscription." }, { status: 400 });
    const baker = await sessionBaker(req).catch(() => null);
    await q`
      INSERT INTO push_subscriptions (endpoint, p256dh, auth, baker_id)
      VALUES (${endpoint}, ${p256dh}, ${auth}, ${baker?.id ?? null})
      ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        baker_id = COALESCE(EXCLUDED.baker_id, push_subscriptions.baker_id),
        updated_at = now()`;
    return NextResponse.json({ ok: true });
  }

  if (action === "unsubscribe") {
    const endpoint = clip(body.endpoint, 2000);
    if (!endpoint) return NextResponse.json({ error: "Bad request." }, { status: 400 });
    await q`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`;
    return NextResponse.json({ ok: true });
  }

  if (action === "schedule" || action === "cancel") {
    const endpoint = clip(body.endpoint, 2000);
    const timerId = clip(body.timerId, 100);
    if (!endpoint || !timerId)
      return NextResponse.json({ error: "Bad request." }, { status: 400 });
    if (action === "cancel") {
      await q`UPDATE scheduled_pushes SET cancelled = true
        WHERE endpoint = ${endpoint} AND timer_id = ${timerId} AND sent_at IS NULL`;
      return NextResponse.json({ ok: true });
    }
    const label = clip(body.label, 80) || "Timer";
    const fireAtMs = typeof body.fireAt === "number" ? body.fireAt : NaN;
    // Timers cap at 6h in the UI; allow a little slack, reject the past.
    if (!Number.isFinite(fireAtMs) || fireAtMs < Date.now() - 60_000
        || fireAtMs > Date.now() + 7 * 3600_000)
      return NextResponse.json({ error: "Bad fire time." }, { status: 400 });
    const subs = await q`SELECT endpoint FROM push_subscriptions WHERE endpoint = ${endpoint}`;
    if (!subs.length)
      return NextResponse.json({ error: "Unknown subscription." }, { status: 404 });
    await q`
      INSERT INTO scheduled_pushes (id, endpoint, timer_id, label, fire_at)
      VALUES (${`${timerId}:${endpoint.slice(-40)}`}, ${endpoint}, ${timerId},
        ${label}, ${new Date(fireAtMs).toISOString()})
      ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label,
        fire_at = EXCLUDED.fire_at, sent_at = NULL, cancelled = false`;
    kickDispatch(req);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
