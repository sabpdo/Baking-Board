import { createRequire } from "module";
// web-push is CommonJS; a default ESM import resolves to undefined
// under Next's bundling, so load it through require instead.
const webpush = createRequire(import.meta.url)("web-push") as typeof import("web-push");
import { randomUUID, timingSafeEqual } from "crypto";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";

/**
 * Web Push sender for closed-app timer alerts.
 * Needs VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (and optional
 * VAPID_SUBJECT) in the environment; without them push reports
 * unconfigured and the UI says so plainly.
 */
export const pushConfigured = () =>
  dbConfigured() && Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

export { MAX_TIMER_FIRE_AHEAD_MS } from "@/lib/validate";

let vapidReady = false;
function configure() {
  if (vapidReady) return;
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || "mailto:sabpdo@gmail.com",
    process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  vapidReady = true;
}

/** Dispatch token: PUSH_DISPATCH_TOKEN, falling back to the extractor
 *  admin token so the existing 10-minute queue cron can sweep too. */
export function dispatchAuthorized(req: Request): boolean {
  const given = req.headers.get("x-push-token")
    || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!given) return false;
  for (const token of [process.env.PUSH_DISPATCH_TOKEN, process.env.EXTRACTOR_ADMIN_TOKEN, process.env.CRON_SECRET]) {
    if (!token) continue;
    const a = Buffer.from(given), b = Buffer.from(token);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

export type DispatchResult = { sent: number; failed: number; pending: number; nextFireAt: string | null };

/** "Your queued recipe loaded" push to every device the baker has
 *  subscribed (timer alerts opt-in). Called only on the queue row's
 *  transition into done, and tagged per queue row, so a recipe can
 *  never notify twice. No subscription / push unconfigured = no-op;
 *  the in-app popup still fires when the site is open. */
export async function sendRecipeLoadedPush(
  bakerId: string | null, title: string | null, extractorId: string,
): Promise<{ sent: number; failed: number }> {
  if (!bakerId || !pushConfigured()) return { sent: 0, failed: 0 };
  await ensureSchema();
  configure();
  const q = sql();
  // The submitter plus any baker who queued the same URL while it
  // was pending (extractor_followers) — one recipe, everyone who
  // asked for it hears once.
  const subs = await q`SELECT endpoint, p256dh, auth FROM push_subscriptions
    WHERE baker_id = ${bakerId}
       OR baker_id IN (SELECT baker_id FROM extractor_followers
                       WHERE queue_id = ${extractorId})`;
  let sent = 0, failed = 0;
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({
          title: "Recipe loaded",
          body: title ? `${title} is in your book.` : "Your queued recipe is in your book.",
          tag: `baking-recipe-${extractorId}`, url: "/",
        }),
        { TTL: 86400, urgency: "normal" });
      sent++;
    } catch (e) {
      failed++;
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410)
        await q`DELETE FROM push_subscriptions WHERE endpoint = ${sub.endpoint}`;
    }
  }
  return { sent, failed };
}

/**
 * Send every due, unsent, uncancelled scheduled push.
 *
 * Single-dispatcher lease: one row in push_dispatch_lease; only the
 * holder sends, overlapping chains (schedule kick + cron sweep +
 * self-chain) see leased:false and stand down. Rows are claimed
 * (claim_token/claimed_at) before sending but sent_at is stamped
 * ONLY after the push service accepts delivery, so a crash mid-send
 * retries instead of silently dropping the timer. Failures back off
 * (30s, 2m, 10m, 30m) and give up after 5 attempts; expired
 * subscriptions (404/410) are deleted with their schedules.
 */
export async function dispatchDuePushes(): Promise<DispatchResult & { leased?: boolean }> {
  if (!pushConfigured()) return { sent: 0, failed: 0, pending: 0, nextFireAt: null };
  await ensureSchema();
  configure();
  const q = sql();
  const owner = randomUUID();
  const lease = await q`
    INSERT INTO push_dispatch_lease (id, owner, expires_at)
    VALUES (1, ${owner}, now() + interval '55 seconds')
    ON CONFLICT (id) DO UPDATE SET owner = EXCLUDED.owner,
      expires_at = EXCLUDED.expires_at
      WHERE push_dispatch_lease.expires_at IS NULL
         OR push_dispatch_lease.expires_at < now()
    RETURNING owner`;
  const pendingRow = async () => {
    const next = await q`
      SELECT count(*)::int AS pending, min(fire_at) AS next_fire
      FROM scheduled_pushes WHERE sent_at IS NULL AND NOT cancelled`;
    return { pending: next[0].pending,
      nextFireAt: next[0].next_fire ? new Date(next[0].next_fire).toISOString() : null };
  };
  if (!lease.length || lease[0].owner !== owner)
    return { sent: 0, failed: 0, leased: false, ...(await pendingRow()) };
  let sent = 0, failed = 0;
  try {
    const claimToken = randomUUID();
    const due = await q`
      UPDATE scheduled_pushes
      SET claimed_at = now(), claim_token = ${claimToken}
      WHERE id IN (SELECT id FROM scheduled_pushes
        WHERE fire_at <= now() AND sent_at IS NULL AND NOT cancelled
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND (claimed_at IS NULL OR claimed_at < now() - interval '2 minutes')
        ORDER BY fire_at LIMIT 50 FOR UPDATE SKIP LOCKED)
      RETURNING id, endpoint, timer_id, label, attempts`;
    for (const row of due) {
      const subs = await q`SELECT endpoint, p256dh, auth FROM push_subscriptions
        WHERE endpoint = ${row.endpoint}`;
      if (!subs.length) {
        failed++;
        await q`UPDATE scheduled_pushes SET cancelled = true, claimed_at = NULL
          WHERE id = ${row.id} AND claim_token = ${claimToken}`;
        continue;
      }
      const sub = subs[0];
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify({
            title: `${row.label} timer done`,
            body: "Your baking timer finished — back to the oven.",
            tag: `baking-timer-${row.timer_id}`, url: "/",
          }),
          { TTL: 3600, urgency: "high" });
        // Mark sent only now that delivery was accepted.
        await q`UPDATE scheduled_pushes
          SET sent_at = now(), claimed_at = NULL, claim_token = NULL
          WHERE id = ${row.id} AND claim_token = ${claimToken}`;
        sent++;
      } catch (e) {
        failed++;
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await q`DELETE FROM push_subscriptions WHERE endpoint = ${row.endpoint}`;
        } else {
          const attempts = (row.attempts ?? 0) + 1;
          const backoffSeconds = [30, 120, 600, 1800][Math.min(attempts - 1, 3)];
          await q`UPDATE scheduled_pushes
            SET attempts = ${attempts}, claimed_at = NULL, claim_token = NULL,
                cancelled = ${attempts >= 5},
                next_attempt_at = now() + (${backoffSeconds} || ' seconds')::interval
            WHERE id = ${row.id} AND claim_token = ${claimToken}`;
        }
      }
    }
  } finally {
    await q`UPDATE push_dispatch_lease SET expires_at = now()
      WHERE id = 1 AND owner = ${owner}`.catch(() => {});
  }
  return { sent, failed, leased: true, ...(await pendingRow()) };
}
