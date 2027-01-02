import { NextResponse, after } from "next/server";
import { trustedDispatchOrigin } from "@/lib/app-origin";
import { dispatchAuthorized, dispatchDuePushes } from "@/lib/push";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Timer-alert dispatch. Hobby-plan Vercel cron cannot run per minute,
 * so this self-chains: each invocation waits (up to ~50s) for the next
 * timer to come due, sends everything due, and re-invokes itself while
 * timers are still pending. Scheduling a timer kicks the chain; the
 * 10-minute extractor cron also sweeps here as a backup, and dispatch
 * is claim-first idempotent so overlapping chains never double-send.
 * Auth: x-push-token (PUSH_DISPATCH_TOKEN / EXTRACTOR_ADMIN_TOKEN /
 * CRON_SECRET).
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function POST(req: Request) {
  if (!dispatchAuthorized(req))
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const deadline = Date.now() + 50_000;
  let result = await dispatchDuePushes();
  while (result.pending > 0 && result.nextFireAt) {
    const waitMs = new Date(result.nextFireAt).getTime() - Date.now();
    if (waitMs > deadline - Date.now()) break;
    await sleep(Math.max(250, waitMs));
    result = await dispatchDuePushes();
    if (Date.now() >= deadline) break;
  }
  if (result.pending > 0) {
    const token = process.env.PUSH_DISPATCH_TOKEN || process.env.EXTRACTOR_ADMIN_TOKEN;
    const origin = trustedDispatchOrigin(req);
    if (token && origin) after(async () => {
      // Sleep in the next hop, not here: hand off just before the
      // next timer is due (capped), so chains stay short-lived.
      const nextMs = result.nextFireAt ? new Date(result.nextFireAt).getTime() - Date.now() : 0;
      await sleep(Math.max(0, Math.min(nextMs - 45_000, 50_000)));
      try {
        await fetch(`${origin}/api/push/dispatch`, {
          method: "POST", headers: { "x-push-token": token },
          signal: AbortSignal.timeout(55_000),
        });
      } catch { /* backup sweep covers a dropped chain */ }
    });
  }
  return NextResponse.json({ ok: true, ...result });
}
