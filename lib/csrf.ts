import { allowedOrigins } from "./app-origin.ts";

/**
 * CSRF origin check for cookie-authenticated mutations. The session
 * cookie is SameSite=Lax, which already stops most cross-site POSTs;
 * this is the second wall: a browser mutation must arrive from our
 * own origin. Browsers always send Origin on POST/fetch mutations
 * (and Sec-Fetch-Site on navigations/fetches), so:
 *  - Sec-Fetch-Site: cross-site / same-site -> reject (a sibling
 *    subdomain is still not us)
 *  - Origin present -> must be an allowlisted origin
 *  - no Origin but Referer present -> Referer's origin must match
 *  - neither -> non-browser caller (cron/curl); those endpoints
 *    still require their token/session, so allow the origin check
 *    to pass and let auth decide.
 * Token-authenticated admin/cron routes do not call this: a custom
 * header token is itself CSRF-proof.
 */
export function csrfOriginOk(req: Request): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase()))
    return true;
  const site = req.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return false;
  const allowed = allowedOrigins();
  const origin = req.headers.get("origin");
  if (origin) {
    try { return allowed.includes(new URL(origin).origin); }
    catch { return false; }
  }
  const referer = req.headers.get("referer");
  if (referer) {
    try { return allowed.includes(new URL(referer).origin); }
    catch { return false; }
  }
  return true;
}
