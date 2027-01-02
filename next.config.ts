import type { NextConfig } from "next";

/* Image optimizer allowlist: our Blob store, Instagram media, and the
   known recipe-image CDNs the book/discovery actually use. No "**":
   the optimizer must not become an open proxy for arbitrary hosts.
   SafeImage falls back to the original URL when the optimizer
   rejects a host, so an unlisted imported photo still displays. */
const IMAGE_HOSTS = [
  "*.public.blob.vercel-storage.com",
  "www.instagram.com",
  "*.cdninstagram.com",
  "*.fbcdn.net",
  "www.themealdb.com",
  "img.spoonacular.com",
  "images.unsplash.com",
  "static1.squarespace.com",
  "cdn.prod.website-files.com",
  "images.squarespace-cdn.com",
  "lh3.googleusercontent.com",
];

/* Report-only CSP first: it logs violations without breaking embeds
   (Instagram/TikTok/YouTube iframes), fonts, or the service worker.
   Tighten to enforcing once reports are clean. The hard headers
   (nosniff, referrer, frame-ancestors via CSP + X-Frame-Options)
   apply immediately. */
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "frame-src https://www.instagram.com https://www.tiktok.com https://www.youtube.com https://www.youtube-nocookie.com",
  "connect-src 'self' https:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  /* Violations go to our own log-only endpoint (rate limited,
     query strings stripped) so the report-only policy can be
     tightened from real data. report-uri for older browsers,
     report-to + Reporting-Endpoints for current ones. */
  "report-uri /api/csp-report",
  "report-to csp-endpoint",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY },
  { key: "Reporting-Endpoints", value: 'csp-endpoint="/api/csp-report"' },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy",
    value: "camera=(self), microphone=(self), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  images: {
    remotePatterns: IMAGE_HOSTS.map((hostname) => ({
      protocol: "https" as const, hostname,
    })),
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 86400,
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      /* Recipe data only changes on deploy: brief HTTP cache so repeat
         loads and the service worker do not refetch 150KB every time. */
      { source: "/data-a.json", headers: [{ key: "Cache-Control", value: "public, max-age=60, stale-while-revalidate=86400" }] },
      { source: "/data-b.json", headers: [{ key: "Cache-Control", value: "public, max-age=60, stale-while-revalidate=86400" }] },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      { source: "/manifest.webmanifest", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }] },
      { source: "/icon.svg", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
      { source: "/favicon.svg", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
    ];
  },
};
export default nextConfig;
