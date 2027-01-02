import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";
import { ipKey } from "@/lib/rate-limit";

/**
 * Real baker accounts (Dec 26, 2026).
 * - Passwords: scrypt (node:crypto) with a per-account random salt,
 *   stored as `scrypt$N$r$p$saltB64$hashB64`. Never plaintext.
 * - Sessions: random 32-byte token in an httpOnly cookie; only its
 *   SHA-256 hash is stored in Neon (`baker_sessions`), 30-day expiry.
 * - Existing named profiles (Sabrina, Ben, ...) keep every row they
 *   already have: claiming a profile only sets `password_hash` on the
 *   same `bakers` row, so pantry/favorites/ratings/photos stay put.
 * - Login rate limit: failed attempts recorded in `login_attempts`
 *   (IP stored hashed); 8 failures / 15 min per account+IP or
 *   25 / 15 min per IP locks further tries until the window passes.
 */
export const SESSION_COOKIE = "baking_session";
const SESSION_DAYS = 30;

const scryptAsync = promisify(scrypt) as (
  password: string, salt: Buffer, keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const hash = await scryptAsync(password, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

/** A real scrypt hash of a random throwaway password. Verifying
 *  against it costs the same as a real account, so login timing
 *  cannot distinguish "no such account / unclaimed" (previously an
 *  instant reply) from "wrong password" (a full scrypt). */
const DUMMY_HASH =
  "scrypt$16384$8$1$P/+03QvGrd7ZL6iwse85ug==$eKjOyR5tWytj78KJuqfrYog4AnJiMz9Yy4Si8cvc3MmSD0haio1C1PtqYsxkmu/fkkv0M4QWJuhuhimYaNh82g==";
export async function verifyPasswordDummy(password: string): Promise<false> {
  await verifyPassword(password, DUMMY_HASH).catch(() => false);
  return false;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  try {
    const expected = Buffer.from(hashB64, "base64");
    const [N, R, P] = [Number(n), Number(r), Number(p)];
    // Params come from our own rows, but cap them anyway: a crafted
    // stored hash must not turn one login into a memory/CPU bomb.
    if (!(N >= 1024 && N <= 65536 && R >= 1 && R <= 16 && P >= 1 && P <= 4
        && expected.length >= 16 && expected.length <= 128)) return false;
    const actual = await scryptAsync(password, Buffer.from(saltB64, "base64"),
      expected.length, { N, r: R, p: P });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
/** HMAC of the platform-supplied client IP (lib/rate-limit.ts):
 *  stored attempt rows cannot be reversed to an address, and a
 *  client-spoofed x-forwarded-for cannot mint fresh identities on
 *  Vercel, which overwrites the platform headers. */
export const ipHash = (req: Request) => ipKey(req);

export function sessionCookie(token: string, maxAgeSeconds = SESSION_DAYS * 86400): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}
export const clearSessionCookie = () => sessionCookie("", 0);

function cookieToken(req: Request): string | null {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE && rest.length) return rest.join("=");
  }
  return null;
}

export interface SessionBaker { id: string; name: string; email: string | null; emailVerified?: boolean }

/** The logged-in baker for this request, or null for a guest. */
export async function sessionBaker(req: Request): Promise<SessionBaker | null> {
  if (!dbConfigured()) return null;
  const token = cookieToken(req);
  if (!token) return null;
  try {
    await ensureSchema();
    const rows = await sql()`
      SELECT b.id, b.name, b.email, b.email_verified_at FROM baker_sessions s
      JOIN bakers b ON b.id = s.baker_id
      WHERE s.token_hash = ${tokenHash(token)} AND s.expires_at > now()
      LIMIT 1`;
    return rows.length
      ? { id: rows[0].id, name: rows[0].name, email: rows[0].email ?? null, emailVerified: Boolean(rows[0].email_verified_at) }
      : null;
  } catch { return null; }
}

/** Create a session row and return the cookie value to send back. */
export async function createSession(bakerId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const q = sql();
  await q`DELETE FROM baker_sessions WHERE expires_at <= now()`;
  await q`INSERT INTO baker_sessions (token_hash, baker_id, expires_at)
    VALUES (${tokenHash(token)}, ${bakerId}, now() + (${SESSION_DAYS} || ' days')::interval)`;
  return sessionCookie(token);
}

export async function destroySession(req: Request): Promise<void> {
  const token = cookieToken(req);
  if (!token || !dbConfigured()) return;
  try { await sql()`DELETE FROM baker_sessions WHERE token_hash = ${tokenHash(token)}`; }
  catch { /* cookie is cleared regardless */ }
}

/** True when this account+IP (or the IP alone) has failed too often lately. */
export async function loginRateLimited(req: Request, bakerId: string): Promise<boolean> {
  const ip = ipHash(req);
  const rows = await sql()`
    SELECT
      count(*) FILTER (WHERE baker_id = ${bakerId})::int AS per_account,
      count(*)::int AS per_ip
    FROM login_attempts
    WHERE ip_hash = ${ip} AND attempted_at > now() - interval '15 minutes'`;
  return (rows[0]?.per_account ?? 0) >= 8 || (rows[0]?.per_ip ?? 0) >= 25;
}

export async function recordLoginFailure(req: Request, bakerId: string): Promise<void> {
  const q = sql();
  await q`INSERT INTO login_attempts (ip_hash, baker_id) VALUES (${ipHash(req)}, ${bakerId})`;
  await q`DELETE FROM login_attempts WHERE attempted_at < now() - interval '1 day'`;
}

export async function clearLoginFailures(req: Request, bakerId: string): Promise<void> {
  await sql()`DELETE FROM login_attempts WHERE ip_hash = ${ipHash(req)} AND baker_id = ${bakerId}`;
}
