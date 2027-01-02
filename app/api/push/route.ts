import { NextResponse, after } from "next/server";
import { trustedDispatchOrigin } from "@/lib/app-origin";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { MAX_TIMER_FIRE_AHEAD_MS, pushConfigured } from "@/lib/push";
import { sessionBaker } from "@/lib/auth";
import { jsonError, readJsonBody, requireSession, serverError, tooManyRequests } from "@/lib/api-guard";
import { csrfOriginOk } from "@/lib/csrf";
import { rateLimit, rateLimitUserAndIp } from "@/lib/rate-limit";
import { clip, safePushEndpoint } from "@/lib/validate";

export const dynamic = "force-dynamic";

/**
 * Closed-app timer alerts (Web Push). Every mutation requires a
 * session and acts only on subscriptions owned by that baker: an
 * endpoint string alone is no longer a credential. Endpoints must
 * be on a known push-service host.
 * GET  /api/push[?endpoint=...] -> { configured, publicKey,
 *      loggedIn, subscription: { ownedByMe, ownedByOther } | null }
 *      so the client can reconcile a browser subscription against
 *      the current session instead of assuming it is registered.
 * POST /api/push { action: "subscribe", subscription }
 * POST /api/push { action: "unsubscribe", endpoint }
 * POST /api/push { action: "schedule", endpoint, timerId, label, fireAt }
 * POST /api/push { action: "cancel", endpoint, timerId }
 */
export async function GET(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "push-get:ip", limit: 600, windowSeconds: 3600 });
  if (limit.limited) return tooManyRequests(limit);
  const me = await sessionBaker(req).catch(() => null);
  const endpoint = safePushEndpoint(
    new URL(req.url).searchParams.get("endpoint"));
  let subscription: { ownedByMe: boolean; ownedByOther: boolean } | null = null;
  if (endpoint && dbConfigured()) {
    try {
      await ensureSchema();
      const rows = await sql()`SELECT baker_id FROM push_subscriptions
        WHERE endpoint = ${endpoint}`;
      subscription = {
        ownedByMe: Boolean(me && rows.length && rows[0].baker_id === me.id),
        ownedByOther: Boolean(rows.length && rows[0].baker_id
          && rows[0].baker_id !== me?.id),
      };
    } catch { subscription = null; }
  }
  return NextResponse.json({
    configured: pushConfigured(),
    publicKey: process.env.VAPID_PUBLIC_KEY || null,
    loggedIn: Boolean(me),
    subscription,
  }, { headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
}

const MAX_SUBSCRIPTIONS_PER_BAKER = 10;
const MAX_PENDING_PER_ENDPOINT = 20;

function kickDispatch(req: Request) {
  const token = process.env.PUSH_DISPATCH_TOKEN || process.env.EXTRACTOR_ADMIN_TOKEN;
  if (!token) return;
  // Allowlist only: the dispatch token must never be POSTed to a
  // request-derived (Host-spoofed) origin.
  const origin = trustedDispatchOrigin(req);
  if (!origin) return;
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
  if (!csrfOriginOk(req))
    return jsonError("That request did not come from Baking Hub.", 403);
  if (!pushConfigured() || !dbConfigured())
    return jsonError("Push is not set up on the server yet.", 503);
  const { me, response } = await requireSession(req, "Log in to use timer alerts.");
  if (response) return response;
  const limit = await rateLimitUserAndIp(req, {
    bucket: "push", userId: me.id, userLimit: 120, ipLimit: 240, windowSeconds: 3600,
  });
  if (limit.limited) return tooManyRequests(limit);
  const body = await readJsonBody(req, 20_000);
  if (!body) return jsonError("Bad request.", 400);
  try {
    await ensureSchema();
    const q = sql();
    const action = body.action;

    if (action === "subscribe") {
      const sub = body.subscription as
        { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
      const endpoint = safePushEndpoint(sub?.endpoint);
      const p256dh = clip(sub?.keys?.p256dh, 500);
      const auth = clip(sub?.keys?.auth, 500);
      if (!endpoint || !p256dh || !auth
          || !/^[A-Za-z0-9_-]+$/.test(p256dh) || !/^[A-Za-z0-9_-]+$/.test(auth))
        return jsonError("Bad subscription.", 400);
      const existing = await q`SELECT baker_id FROM push_subscriptions
        WHERE endpoint = ${endpoint}`;
      if (existing.length && existing[0].baker_id && existing[0].baker_id !== me.id)
        return jsonError("That subscription belongs to another account.", 403);
      if (!existing.length) {
        const count = await q`SELECT count(*)::int AS n FROM push_subscriptions
          WHERE baker_id = ${me.id}`;
        if ((count[0]?.n ?? 0) >= MAX_SUBSCRIPTIONS_PER_BAKER)
          return jsonError("Too many devices subscribed — remove one first.", 409);
      }
      await q`
        INSERT INTO push_subscriptions (endpoint, p256dh, auth, baker_id, last_seen_at)
        VALUES (${endpoint}, ${p256dh}, ${auth}, ${me.id}, now())
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh,
          auth = EXCLUDED.auth, baker_id = EXCLUDED.baker_id,
          updated_at = now(), last_seen_at = now()`;
      return NextResponse.json({ ok: true });
    }

    if (action === "unsubscribe") {
      const endpoint = safePushEndpoint(body.endpoint);
      if (!endpoint) return jsonError("Bad request.", 400);
      await q`DELETE FROM push_subscriptions
        WHERE endpoint = ${endpoint} AND baker_id = ${me.id}`;
      return NextResponse.json({ ok: true });
    }

    if (action === "schedule" || action === "cancel") {
      const endpoint = safePushEndpoint(body.endpoint);
      const timerId = clip(body.timerId, 100);
      if (!endpoint || !timerId) return jsonError("Bad request.", 400);
      const owned = await q`SELECT endpoint FROM push_subscriptions
        WHERE endpoint = ${endpoint} AND baker_id = ${me.id}`;
      if (!owned.length)
        return jsonError("Unknown subscription for this account.", 404);
      if (action === "cancel") {
        await q`UPDATE scheduled_pushes SET cancelled = true
          WHERE endpoint = ${endpoint} AND timer_id = ${timerId} AND sent_at IS NULL`;
        return NextResponse.json({ ok: true });
      }
      const label = clip(body.label, 80) || "Timer";
      const fireAtMs = typeof body.fireAt === "number" ? body.fireAt : NaN;
      // 48-hour timers are a real client option (long ferments);
      // the cap clears them with slack and the dispatch chain /
      // backup sweep holds the future row until it comes due.
      if (!Number.isFinite(fireAtMs) || fireAtMs < Date.now() - 60_000
          || fireAtMs > Date.now() + MAX_TIMER_FIRE_AHEAD_MS)
        return jsonError("That timer is too far ahead for a closed-app alert (72 hours max). The in-page timer still runs.", 400);
      const pending = await q`SELECT count(*)::int AS n FROM scheduled_pushes
        WHERE endpoint = ${endpoint} AND sent_at IS NULL AND NOT cancelled`;
      if ((pending[0]?.n ?? 0) >= MAX_PENDING_PER_ENDPOINT)
        return jsonError("Too many timers scheduled on this device.", 409);
      await q`
        INSERT INTO scheduled_pushes (id, endpoint, timer_id, label, fire_at)
        VALUES (${`${timerId}:${endpoint.slice(-40)}`}, ${endpoint}, ${timerId},
          ${label}, ${new Date(fireAtMs).toISOString()})
        ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label,
          fire_at = EXCLUDED.fire_at, sent_at = NULL, cancelled = false,
          attempts = 0, next_attempt_at = NULL, claimed_at = NULL, claim_token = NULL`;
      kickDispatch(req);
      return NextResponse.json({ ok: true });
    }

    return jsonError("Unknown action.", 400);
  } catch (e) {
    return serverError("push_route_failed", e);
  }
}
