/* Baking Hub service worker: offline shell + timer notifications.
   Timer alerts arrive two ways: local messages from the page while it
   is open/background, and Web Push from the server when the app is
   fully closed (installed PWA + permission; see app/pushClient.ts). */
/* Bump on deploys that change client state handling: an open tab
   checks for a new worker on focus, and controllerchange reloads
   it onto the new code instead of running stale count/merge logic
   against fresh API data indefinitely. */
const CACHE = "baking-hub-v11";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg?v=2",
  "/pwa-icon/192?v=2", "/pwa-icon/512?v=2", "/data-a.json", "/data-b.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Account / queue / search APIs are always live, never cached.
  if (url.pathname.startsWith("/api/")) return;
  // Token-bearing URLs are never cached, in any form: a reset or
  // verify link in Cache Storage is a credential at rest, and its
  // page must never become the offline shell.
  const sensitive = url.pathname === "/reset-password"
    || url.pathname === "/verify-email"
    || [...url.searchParams.keys()].some((k) =>
      /token|code|password|secret|queue/i.test(k));
  if (sensitive) return;

  if (request.mode === "navigate") {
    // Network first so deploys land immediately; cached shell offline.
    event.respondWith(
      fetch(request)
        .then((res) => {
          // Only the plain home navigation becomes the offline
          // shell; never an error page, and never another route's
          // HTML wearing the home URL.
          if (res.ok && url.pathname === "/" && !url.search) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put("/", copy));
          }
          return res;
        })
        .catch(() => url.pathname === "/"
          ? caches.match("/").then((hit) => hit || Response.error())
          : Response.error()));
    return;
  }

  // Recipe data: network first so new content lands on this load,
  // cached copy only when offline.
  if (url.pathname === "/data-a.json" || url.pathname === "/data-b.json") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => caches.match(request).then((hit) => hit || Response.error())));
    return;
  }

  // Static assets: cache first, refresh in background — an
  // allowlist only, so arbitrary same-origin GETs (and anything
  // with a query string) never land in Cache Storage.
  const cacheable = !url.search && (
    url.pathname.startsWith("/_next/static/")
    || url.pathname.startsWith("/pwa-icon/")
    || url.pathname.startsWith("/ocr/")
    || ["/icon.svg", "/favicon.svg", "/manifest.webmanifest"]
      .includes(url.pathname));
  if (!cacheable) return;
  event.respondWith(
    caches.match(request).then((hit) => {
      const refresh = fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || refresh;
    }));
});

/* Timer alerts arrive as messages from the page when a timer finishes
   (the page owns the countdown). Showing them through the service
   worker lets them appear even when the tab is in the background. */
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "timer-done") {
    event.waitUntil(self.registration.showNotification(data.title || "Timer done", {
      body: data.body || "Your baking timer finished.",
      icon: "/pwa-icon/192?v=2",
      badge: "/pwa-icon/192?v=2",
      tag: data.tag || "baking-timer",
      renotify: true,
      data: { url: "/" },
    }).catch(() => {}));
  }
});

/* Closed-app timer alert, sent by the server at the timer's end. */
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* plain text */ }
  event.waitUntil(self.registration.showNotification(data.title || "Timer done", {
    body: data.body || "Your baking timer finished — back to the oven.",
    icon: "/pwa-icon/192?v=2",
    badge: "/pwa-icon/192?v=2",
    tag: data.tag || "baking-timer",
    renotify: true,
    vibrate: [220, 110, 220],
    data: { url: data.url || "/" },
  }));
});

/* Push service rotated the subscription: re-subscribe and tell the
   server, so closed-app alerts keep working. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    try {
      const cfg = await fetch("/api/push", { cache: "no-store" }).then((r) => r.json());
      if (!cfg.publicKey) return;
      const padding = "=".repeat((4 - (cfg.publicKey.length % 4)) % 4);
      const raw = atob((cfg.publicKey + padding).replace(/-/g, "+").replace(/_/g, "/"));
      const key = Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
      const sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: key });
      await fetch("/api/push", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "subscribe", subscription: sub.toJSON() }) });
    } catch { /* next app open re-checks subscription state */ }
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow((event.notification.data && event.notification.data.url) || "/");
    }));
});
