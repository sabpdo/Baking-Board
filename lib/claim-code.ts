import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Claim codes: the proof that lets an existing unclaimed profile be
 * claimed. Two sources, both expiring and rotatable:
 *  - operator code: BAKING_CLAIM_CODE (or legacy CLAIM_CODE), with
 *    BAKING_CLAIM_CODE_EXPIRES_AT (ISO date) after which it stops
 *    working, and BAKING_CLAIM_CODE_PREVIOUS (+ its own
 *    _EXPIRES_AT) accepted during a rotation window so codes
 *    already handed out keep working until their stated expiry.
 *    An operator code with NO expiry set is treated as expiring
 *    90 days after... nothing trustworthy, so instead: it works,
 *    but health/docs say plainly to set an expiry. Rotation =
 *    set PREVIOUS to the old code with a near expiry, set the new
 *    code + expiry, redeploy.
 *  - per-profile code: SHA-256 hash on the baker row with
 *    claim_code_expires_at. A hash with no expiry does not work
 *    (fail closed); the schema migration grants legacy hashes one
 *    90-day window from the migration, then they must be rotated.
 * Codes are compared in constant time and never logged.
 */
export const CLAIM_CODE_LEGACY_DAYS = 90;

const eq = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const notExpired = (iso: string | undefined | null, now: Date): boolean => {
  if (!iso) return true;
  const t = Date.parse(iso);
  return Number.isFinite(t) && now.getTime() < t;
};

export function claimCodeConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.BAKING_CLAIM_CODE || env.CLAIM_CODE
    || env.BAKING_CLAIM_CODE_PREVIOUS);
}

/** True when an operator code exists but has no expiry recorded —
 *  surfaced in health/docs so rotation actually happens. */
export function claimCodeExpiryMissing(
    env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean((env.BAKING_CLAIM_CODE || env.CLAIM_CODE)
    && !env.BAKING_CLAIM_CODE_EXPIRES_AT);
}

export function claimCodeValid(
    given: unknown,
    row: { hash?: string | null; expiresAt?: string | Date | null;
      createdAt?: string | Date | null } = {},
    env: NodeJS.ProcessEnv = process.env,
    now: Date = new Date()): boolean {
  if (typeof given !== "string" || !given.trim()) return false;
  const code = given.trim();
  const current = env.BAKING_CLAIM_CODE || env.CLAIM_CODE;
  if (current && notExpired(env.BAKING_CLAIM_CODE_EXPIRES_AT, now)
      && eq(code, current)) return true;
  const previous = env.BAKING_CLAIM_CODE_PREVIOUS;
  if (previous && env.BAKING_CLAIM_CODE_PREVIOUS_EXPIRES_AT
      && notExpired(env.BAKING_CLAIM_CODE_PREVIOUS_EXPIRES_AT, now)
      && eq(code, previous)) return true;
  if (row.hash) {
    const expiry = row.expiresAt
      ? new Date(row.expiresAt).getTime() : NaN;
    if (Number.isFinite(expiry) && now.getTime() < expiry) {
      const digest = createHash("sha256").update(code).digest("hex");
      if (eq(digest, row.hash)) return true;
    }
  }
  return false;
}
