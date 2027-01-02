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

/* CSP: enforcing, with violations still reported to our own
   log-only endpoint. Tightened from the old report-only policy:
   connect-src is self + the one pinned OCR language-data host
   (was https:), fonts are self-hosted by next/font (no Google
   hosts), and worker/manifest/object/base/form/frame-ancestors
   are locked down. Remaining breadth, deliberately: img/media
   https: (imported recipe photos live on arbitrary https hosts;
   SafeImage + the image-optimizer allowlist gate what renders),
   frame-src for Instagram/TikTok/YouTube embeds, and
   script/style 'unsafe-inline' (Next hydration inline scripts;
   a nonce middleware is the next step). 'wasm-unsafe-eval' is
   required by the self-hosted Tesseract WASM core. The same
   policy is sent report-only as well so violation collection
   continues unchanged while enforcing. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "frame-src https://www.instagram.com https://www.tiktok.com https://www.youtube.com https://www.youtube-nocookie.com",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "report-uri /api/csp-report",
  "report-to csp-endpoint",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "Content-Security-Policy-Report-Only", value: CSP },
  { key: "Reporting-Endpoints", value: 'csp-endpoint="/api/csp-report"' },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy",
    value: "camera=(self), microphone=(self), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Self-hosted OCR assets (app/ocr route) read these locked files
  // at runtime; trace them into that function only.
  outputFileTracingIncludes: {
    "/ocr/[version]/[file]": [
      "./node_modules/tesseract.js/dist/worker.min.js",
      "./node_modules/tesseract.js-core/*.wasm.js",
      "./node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
    ],
  },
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
