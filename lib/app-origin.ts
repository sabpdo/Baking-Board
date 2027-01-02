/**
 * Trusted public origin for anything carrying a secret or a
 * credential link (push dispatch token, password-reset/verify
 * links). The request's own Host/origin is attacker-controlled on
 * a spoofed request, so it is only ever used when it exactly
 * matches an allowlisted origin: APP_URL, Vercel's production /
 * deployment URLs from the environment, the production domain,
 * or localhost in development. Anything else falls back to the
 * configured/production origin — a token is never POSTed to, and
 * a reset link never points at, a request-derived host.
 */
export const PRODUCTION_ORIGIN = "https://baking-inspiration-board.vercel.app";

const normalize = (v: string | undefined): string | null => {
  if (!v?.trim()) return null;
  const withScheme = /^https?:\/\//i.test(v.trim())
    ? v.trim() : `https://${v.trim()}`;
  try { return new URL(withScheme).origin; } catch { return null; }
};

export function allowedOrigins(): string[] {
  const out = [
    normalize(process.env.APP_URL),
    normalize(process.env.VERCEL_PROJECT_PRODUCTION_URL),
    normalize(process.env.VERCEL_URL),
    PRODUCTION_ORIGIN,
  ].filter((x): x is string => Boolean(x));
  if (process.env.NODE_ENV !== "production")
    out.push("http://localhost:3000", "http://127.0.0.1:3000");
  return [...new Set(out)];
}

/** Origin to put in emailed links: configured first, then the
 *  request origin only when allowlisted, else production. */
export function appOrigin(req: Request): string {
  const configured = normalize(process.env.APP_URL)
    ?? normalize(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (configured) return configured;
  try {
    const reqOrigin = new URL(req.url).origin;
    if (allowedOrigins().includes(reqOrigin)) return reqOrigin;
  } catch { /* fall through */ }
  return PRODUCTION_ORIGIN;
}

/** Origin a secret-bearing server-to-server call may go to, or
 *  null when the request origin is not allowlisted (skip the call;
 *  the backup sweep covers it). Never a request-derived host. */
export function trustedDispatchOrigin(req: Request): string | null {
  try {
    const reqOrigin = new URL(req.url).origin;
    return allowedOrigins().includes(reqOrigin) ? reqOrigin : null;
  } catch { return null; }
}
