/* Baking Hub service worker: offline shell + timer notifications.
   Local notifications only — true push to a closed app needs Web Push
   with VAPID keys and a server sender, which is not set up (see README).
   Nothing here fakes that: timers alert while the app is open or in
   the background, and the in-page timer always shows the result. */
const CACHE = "baking-hub-v1";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg",
  "/pwa-icon/192", "/pwa-icon/512", "/data-a.json", "/data-b.json"];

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

  if (request.mode === "navigate") {
    // Network first so deploys land immediately; cached shell offline.
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put("/", copy));
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || Response.error())));
    return;
  }

  // Static assets + recipe data: cache first, refresh in background.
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
      icon: "/pwa-icon/192",
      badge: "/pwa-icon/192",
      tag: data.tag || "baking-timer",
      renotify: true,
      data: { url: "/" },
    }).catch(() => {}));
  }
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
