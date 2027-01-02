"use client";
/**
 * Closed-app timer alerts via Web Push.
 * The subscription is per device (works for guests and logged-in
 * bakers alike). Timer schedules are registered server-side when a
 * timer starts/resumes/moves, and cancelled on pause/delete, so the
 * alert fires even after the app is fully closed.
 * iOS: Web Push only works from the installed home-screen app
 * (iOS 16.4+) and permission must come from a tap — the timer UI
 * walks through that instead of failing silently.
 */
const ENDPOINT_KEY = "baking-hub-push-endpoint";

export type PushState =
  | "checking" | "unsupported" | "needs-install" | "off"
  | "denied" | "on" | "unconfigured" | "error";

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

export async function currentPushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  try {
    const cfg = await fetch("/api/push", { cache: "no-store" }).then((r) => r.json());
    if (!cfg.configured) return "unconfigured";
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === "granted") {
      try { localStorage.setItem(ENDPOINT_KEY, sub.endpoint); } catch { /* noop */ }
      return "on";
    }
    return "off";
  } catch { return "error"; }
}

/** Must be called from a user tap (iOS permission rule). */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return permission === "denied" ? "denied" : "off";
    const cfg = await fetch("/api/push", { cache: "no-store" }).then((r) => r.json());
    if (!cfg.configured || !cfg.publicKey) return "unconfigured";
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription())
      ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) as BufferSource,
      });
    const res = await fetch("/api/push", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "subscribe", subscription: sub.toJSON() }),
    });
    // 401/429 from the now-authenticated push API land here as a
    // plain error state; the timer UI labels it, in-page alerts work.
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
    localStorage.removeItem(ENDPOINT_KEY);
  } catch { /* already off */ }
  return "off";
}

/** Register/move a timer's closed-app alert. No-op if push is off. */
export function schedulePush(timerId: string, label: string, fireAtMs: number) {
  const endpoint = savedEndpoint();
  if (!endpoint) return;
  fetch("/api/push", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "schedule", endpoint, timerId, label, fireAt: fireAtMs }),
    keepalive: true,
  }).catch(() => { /* in-page alert still fires */ });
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
