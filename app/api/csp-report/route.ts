import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { logEvent } from "@/lib/rate-limit";
import { readBodyCapped } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

/**
 * CSP violation reports (report-uri + report-to). Log only, 204
 * always: browsers fire these unauthenticated and a report must
 * never become an error surface. Rate limited per IP, body capped,
 * and only directive + origin/path are logged — never a full URL,
 * whose query string could carry a token.
 */
const MAX_BYTES = 16_384;

const safePath = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  try {
    const u = new URL(v);
    return `${u.origin}${u.pathname}`.slice(0, 300);
  } catch {
    // Blocked URIs are often bare schemes ("inline", "eval", "data").
    return /^[a-z][a-z0-9+.-]{0,30}$/i.test(v) ? v : null;
  }
};
const clip = (v: unknown, max = 120) =>
  typeof v === "string" ? v.slice(0, max) : null;

export async function POST(req: Request) {
  const limit = await rateLimit(req, {
    bucket: "csp-report:ip", limit: 120, windowSeconds: 3600,
  }).catch(() => null);
  if (limit?.limited)
    return new NextResponse(null, { status: 429,
      headers: { "retry-after": String(limit.retryAfterSeconds) } });
  const raw = await readBodyCapped(req, MAX_BYTES).catch(() => null);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      // report-uri sends {"csp-report": {...}}; report-to sends an
      // array of {type, body} envelopes. Normalize both.
      const reports = Array.isArray(parsed)
        ? parsed.map((r) => r?.body ?? r)
        : [parsed?.["csp-report"] ?? parsed];
      for (const r of reports.slice(0, 10)) {
        if (!r || typeof r !== "object") continue;
        logEvent("csp_violation", {
          directive: clip(r["violated-directive"] ?? r.effectiveDirective),
          blocked: safePath(r["blocked-uri"] ?? r.blockedURL),
          document: safePath(r["document-uri"] ?? r.documentURL),
          disposition: clip(r.disposition, 20),
        });
      }
    } catch { /* malformed report: drop it, still 204 */ }
  }
  return new NextResponse(null, { status: 204 });
}
