import { NextResponse } from "next/server";
import { sessionBaker, type SessionBaker } from "@/lib/auth";
import { logEvent, newRequestId, type RateLimitResult } from "@/lib/rate-limit";

/**
 * Small shared route helpers: generic client errors (internals go to
 * logs with a request id, never to the response), session gating for
 * paid/abusable endpoints, and 429s with Retry-After.
 */

export function jsonError(message: string, status: number,
    extra: Record<string, unknown> = {}, requestId = newRequestId()) {
  const res = NextResponse.json({ error: message, requestId, ...extra }, { status });
  res.headers.set("x-request-id", requestId);
  return res;
}

/** Log the real error server-side; return a generic client error. */
export function serverError(event: string, e: unknown,
    message = "Something went wrong on the server. Try again in a little while.") {
  const requestId = logEvent(event, {
    error: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : "unknown",
  });
  return jsonError(message, 500, {}, requestId);
}

export function tooManyRequests(result: RateLimitResult,
    message = "Too many requests — wait a little and try again.") {
  const res = jsonError(message, 429, { retryAfterSeconds: result.retryAfterSeconds });
  res.headers.set("retry-after", String(result.retryAfterSeconds));
  return res;
}

/** The logged-in baker or a ready-to-return 401. Paid APIs and any
 *  endpoint that fetches user URLs require a session. */
export async function requireSession(req: Request,
    message = "Log in first."): Promise<
    { me: SessionBaker; response?: undefined }
    | { me?: undefined; response: NextResponse }> {
  const me = await sessionBaker(req).catch(() => null);
  if (!me) return { response: jsonError(message, 401) };
  return { me };
}

export { readBodyCapped } from "./body-cap.ts";
import { readBodyCapped } from "./body-cap.ts";

/** Read a JSON body with a byte cap; null when unreadable/oversized. */
export async function readJsonBody(req: Request,
    maxBytes = 1_000_000): Promise<Record<string, unknown> | null> {
  const raw = await readBodyCapped(req, maxBytes);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw || "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed : null;
  } catch { return null; }
}
