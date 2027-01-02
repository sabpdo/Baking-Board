import { createHmac, randomUUID } from "node:crypto";
import { dbConfigured, ensureSchema, sql } from "@/lib/db";

/**
 * DB-backed fixed-window rate limits (serverless instances are
 * ephemeral, so in-memory counters reset per cold start and cannot
 * protect paid APIs). One atomic upsert per check against
 * api_rate_limits; falls back to a per-instance counter only when no
 * database is configured. Keys are HMACs: raw IPs/user ids are never
 * stored.
 */

export function clientIp(req: Request): string {
  // Platform headers first: Vercel sets x-vercel-forwarded-for /
  // x-real-ip itself and overwrites client-supplied values.
  const platform = req.headers.get("x-vercel-forwarded-for")
    || req.headers.get("x-real-ip");
  if (platform) return platform.split(",")[0].trim();
  // Generic fallback (local dev / other hosts): first XFF entry.
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

const hmacKey = () =>
  process.env.RATE_LIMIT_HMAC_SECRET
  || process.env.CRON_SECRET
  || process.env.EXTRACTOR_ADMIN_TOKEN
  // Server-only secret already present wherever the DB is; deriving
  // from it keeps IP hashes non-reversible without new config.
  || process.env.DATABASE_URL
  || "baking-hub-rate-limit-v1";

export const hmacId = (value: string): string =>
  createHmac("sha256", hmacKey()).update(value).digest("hex").slice(0, 40);

export const ipKey = (req: Request): string => hmacId(`ip:${clientIp(req)}`);

export interface RateLimitResult {
  limited: boolean;
  retryAfterSeconds: number;
  count: number;
}

const memory = new Map<string, { windowStart: number; count: number }>();

function memoryLimit(bucket: string, key: string, limit: number,
    windowSeconds: number): RateLimitResult {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const id = `${bucket}:${key}:${windowStart}`;
  const entry = memory.get(id) ?? { windowStart, count: 0 };
  entry.count++;
  memory.set(id, entry);
  if (memory.size > 5000) {
    for (const [k, v] of memory) if (v.windowStart < windowStart) memory.delete(k);
  }
  return {
    limited: entry.count > limit, count: entry.count,
    retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000)),
  };
}

/**
 * Count one hit against `bucket` for this caller. Pass userId to
 * limit per account, omit for per-IP; call twice (user + IP) where
 * both caps matter. Fixed windows: the counter resets on the window
 * boundary, which is fine for abuse caps.
 */
export async function rateLimit(req: Request, opts: {
  bucket: string; limit: number; windowSeconds: number; userId?: string | null;
}): Promise<RateLimitResult> {
  const key = opts.userId ? hmacId(`user:${opts.userId}`) : ipKey(req);
  if (!dbConfigured())
    return memoryLimit(opts.bucket, key, opts.limit, opts.windowSeconds);
  try {
    await ensureSchema();
    const rows = await sql()`
      INSERT INTO api_rate_limits (bucket, key_hash, window_start, count)
      VALUES (${opts.bucket}, ${key},
        to_timestamp(floor(extract(epoch FROM now()) / ${opts.windowSeconds}) * ${opts.windowSeconds}), 1)
      ON CONFLICT (bucket, key_hash, window_start)
      DO UPDATE SET count = api_rate_limits.count + 1
      RETURNING count,
        GREATEST(1, ceil(extract(epoch FROM
          (window_start + (${opts.windowSeconds} || ' seconds')::interval - now()))))::int
          AS retry_after`;
    const count = rows[0]?.count ?? 1;
    return {
      limited: count > opts.limit, count,
      retryAfterSeconds: rows[0]?.retry_after ?? opts.windowSeconds,
    };
  } catch {
    // A limiter outage must not take the API down with it; the
    // per-instance fallback still blunts abuse.
    return memoryLimit(opts.bucket, key, opts.limit, opts.windowSeconds);
  }
}

/** Per-user AND per-IP caps; limited when either trips. */
export async function rateLimitUserAndIp(req: Request, opts: {
  bucket: string; userId: string;
  userLimit: number; ipLimit: number; windowSeconds: number;
}): Promise<RateLimitResult> {
  const [byUser, byIp] = await Promise.all([
    rateLimit(req, { bucket: `${opts.bucket}:user`, limit: opts.userLimit,
      windowSeconds: opts.windowSeconds, userId: opts.userId }),
    rateLimit(req, { bucket: `${opts.bucket}:ip`, limit: opts.ipLimit,
      windowSeconds: opts.windowSeconds }),
  ]);
  return byUser.limited ? byUser : byIp;
}

export const newRequestId = (): string => randomUUID().slice(0, 8);

/** Structured log line with a request id; never logs secrets/bodies. */
export function logEvent(event: string, fields: Record<string, unknown> = {}): string {
  const requestId = typeof fields.requestId === "string"
    ? fields.requestId : newRequestId();
  console.info(JSON.stringify({ event, requestId, ...fields }));
  return requestId;
}
