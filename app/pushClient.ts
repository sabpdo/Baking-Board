"use client";
/**
 * Closed-app timer alerts via Web Push.
 * The subscription is per device AND per account: every push API
 * mutation requires a session, so guests get a plain "log in"
 * state instead of a permission prompt that ends in a 401. Timer
 * schedules are registered server-side when a timer
 * starts/resumes/moves, and cancelled on pause/delete, so the
 * alert fires even after the app is fully closed. Scheduling
 * failures are returned to the caller (timer footer shows them);
 * they are never swallowed.
 * iOS: Web Push only works from the installed home-screen app
 * (iOS 16.4+) and permission must come from a tap — the timer UI
 * walks through that instead of failing silently.
 */
const ENDPOINT_KEY = "baking-hub-push-endpoint";

export type PushState =
  | "checking" | "unsupported" | "needs-install" | "needs-login" | "off"
  | "denied" | "on" | "unconfigured" | "error";

export interface SchedulePushResult {
  ok: boolean;
  status?: number;
  error?: string;
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function isIos(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
export function pushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function savedEndpoint(): string | null {
  try { return localStorage.getItem(ENDPOINT_KEY); } catch { return null; }
}

/** Forget the saved endpoint (logout, or the server says this
 *  session does not own it) so timers stop trying to schedule
 *  alerts the API will only reject. The browser subscription
 *  itself stays; logging back in re-registers it. */
export function clearSavedPushEndpoint(): void {
  try { localStorage.removeItem(ENDPOINT_KEY); } catch { /* noop */ }
}

async function pushConfig(endpoint?: string | null): Promise<any> {
  const url = endpoint
    ? `/api/push?endpoint=${encodeURIComponent(endpoint)}` : "/api/push";
  return fetch(url, { cache: "no-store" }).then((r) => r.json());
}

async function registerSubscription(sub: PushSubscription): Promise<Response> {
  return fetch("/api/push", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "subscribe", subscription: sub.toJSON() }),
  });
}

export async function currentPushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const cfg = await pushConfig(sub?.endpoint);
    if (!cfg.configured) return "unconfigured";
    if (!sub || Notification.permission !== "granted") {
      // No live browser subscription: nothing is registered for
      // anyone on this device, whatever localStorage remembers.
      if (!sub) clearSavedPushEndpoint();
      return cfg.loggedIn ? "off" : "needs-login";
    }
    if (!cfg.loggedIn) {
      // A subscription exists but there is no session to own it:
      // alerts cannot be scheduled until login. Plain state, and
      // the saved endpoint goes so schedulePush stops 401ing.
      clearSavedPushEndpoint();
      return "needs-login";
    }
    if (cfg.subscription?.ownedByMe) {
      try { localStorage.setItem(ENDPOINT_KEY, sub.endpoint); } catch { /* noop */ }
      return "on";
    }
    if (cfg.subscription?.ownedByOther) {
      // This device's subscription belongs to another account.
      // Alerts are off for this account; do not claim the endpoint.
      clearSavedPushEndpoint();
      return "off";
    }
    // Logged in, browser subscription exists, server has no row
    // (enabled as a guest before, or the row was cleaned up):
    // register it for this account now instead of reporting "on"
    // for a subscription the server cannot send to.
    const res = await registerSubscription(sub);
    if (res.status === 401) { clearSavedPushEndpoint(); return "needs-login"; }
    if (!res.ok) { clearSavedPushEndpoint(); return "error"; }
    try { localStorage.setItem(ENDPOINT_KEY, sub.endpoint); } catch { /* noop */ }
    return "on";
  } catch { return "error"; }
}

/** Must be called from a user tap (iOS permission rule). */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  try {
    // Login first, permission prompt second: a guest must never
    // burn the one-shot browser permission on an enable the API
    // is guaranteed to reject.
    const cfg = await pushConfig();
    if (!cfg.configured || !cfg.publicKey) return "unconfigured";
    if (!cfg.loggedIn) return "needs-login";
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return permission === "denied" ? "denied" : "off";
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription())
      ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) as BufferSource,
      });
    const res = await registerSubscription(sub);
    if (res.status === 401) { clearSavedPushEndpoint(); return "needs-login"; }
    if (!res.ok) return "error";
    try { localStorage.setItem(ENDPOINT_KEY, sub.endpoint); } catch { /* noop */ }
    return "on";
  } catch { return "error"; }
}

export async function disablePush(): Promise<PushState> {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/push", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "unsubscribe", endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    clearSavedPushEndpoint();
  } catch { /* already off */ }
  return "off";
}

/** Register/move a timer's closed-app alert. Resolves null when
 *  push is off on this device (nothing was attempted); otherwise
 *  reports success or the failure so the timer UI can surface it
 *  instead of the baker assuming a closed-app alert is set. */
export function schedulePush(timerId: string, label: string,
    fireAtMs: number): Promise<SchedulePushResult> | null {
  const endpoint = savedEndpoint();
  if (!endpoint) return null;
  return fetch("/api/push", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "schedule", endpoint, timerId, label, fireAt: fireAtMs }),
    keepalive: true,
  }).then(async (res) => {
    if (res.ok) return { ok: true, status: res.status };
    const d = await res.json().catch(() => ({}));
    // Session gone or subscription no longer ours: stop trying
    // with this endpoint until login/enable re-registers it.
    if (res.status === 401 || res.status === 403 || res.status === 404)
      clearSavedPushEndpoint();
    return { ok: false, status: res.status,
      error: typeof d?.error === "string" ? d.error : undefined };
  }).catch(() => ({ ok: false,
    error: "Could not reach Baking Hub to set the closed-app alert." }));
}

export function cancelPush(timerId: string) {
  const endpoint = savedEndpoint();
  if (!endpoint) return;
  fetch("/api/push", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "cancel", endpoint, timerId }),
    keepalive: true,
  }).catch(() => {});
}
