import { neon } from "@neondatabase/serverless";
import { createHash } from "crypto";

/**
 * Neon Postgres layer — activates when DATABASE_URL exists (connected in
 * Vercel). Real accounts live in lib/auth.ts: scrypt password hashes on
 * the bakers row + hashed session tokens. Named profiles created before
 * passwords existed are claimed in place (same row, no data loss).
 */
const connectionString = () =>
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.POSTGRES_PRISMA_URL;
export const dbConfigured = () => Boolean(connectionString());
export function sql() {
  const url = connectionString();
  if (!url) throw new Error("DATABASE_URL not set — Neon not connected yet");
  return neon(url);
}
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bakers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT DEFAULT '🍰',
  auth_user_id TEXT UNIQUE, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS pantry_items (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, ingredient TEXT,
  PRIMARY KEY (baker_id, ingredient));
CREATE TABLE IF NOT EXISTS favorites (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id BIGINT,
  PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS bakes_done (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id BIGINT,
  done_at DATE DEFAULT CURRENT_DATE, PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS ratings (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id BIGINT,
  stars INT CHECK (stars BETWEEN 1 AND 5), review TEXT DEFAULT '',
  PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS imported_recipes (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id BIGINT,
  recipe JSONB NOT NULL, PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS bake_photos (
  id SERIAL PRIMARY KEY, baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE,
  recipe_id BIGINT, url TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
-- Imported recipe ids are Date.now() timestamps (e.g. 1798578015392),
-- far beyond INT. favorites/bakes_done/ratings/bake_photos were INT,
-- so one done/fav/rating/photo on an imported recipe overflowed and
-- aborted the whole profile-save transaction: the tab showed Made 20 /
-- Uploaded 20 while the server stayed at 0 / 1, retrying forever.
-- Widen every recipe_id to BIGINT (no-op once widened).
ALTER TABLE favorites ALTER COLUMN recipe_id TYPE BIGINT;
ALTER TABLE bakes_done ALTER COLUMN recipe_id TYPE BIGINT;
ALTER TABLE ratings ALTER COLUMN recipe_id TYPE BIGINT;
ALTER TABLE bake_photos ALTER COLUMN recipe_id TYPE BIGINT;
CREATE TABLE IF NOT EXISTS extractor_queue (
  id TEXT PRIMARY KEY,
  url TEXT, source_text TEXT, photo_url TEXT, notes TEXT DEFAULT '',
  submitted_by_id TEXT NOT NULL, submitted_by_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','done','failed')),
  result_recipe JSONB, error TEXT,
  created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS extractor_queue_status_created_idx
  ON extractor_queue (status, created_at);
ALTER TABLE extractor_queue DROP CONSTRAINT IF EXISTS extractor_queue_status_check;
ALTER TABLE extractor_queue ADD CONSTRAINT extractor_queue_status_check
  CHECK (status IN ('pending','processing','done','failed','deleted'));
CREATE TABLE IF NOT EXISTS discover_reels (
  shortcode TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  embed_url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  creator TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  thumbnail_url TEXT,
  search_query TEXT NOT NULL DEFAULT '',
  discovered_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS discover_reels_discovered_idx
  ON discover_reels (discovered_at DESC);
CREATE TABLE IF NOT EXISTS fresh_ideas (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  creator TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_url TEXT NOT NULL,
  canonical_url TEXT NOT NULL UNIQUE,
  embed_url TEXT,
  image_url TEXT,
  discovered_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS fresh_ideas_discovered_idx
  ON fresh_ideas (discovered_at DESC);
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS bakers_email_unique_idx
  ON bakers (lower(email)) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  token_hash TEXT PRIMARY KEY,
  baker_id TEXT NOT NULL REFERENCES bakers(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS password_reset_tokens_baker_idx
  ON password_reset_tokens (baker_id);
CREATE TABLE IF NOT EXISTS password_reset_attempts (
  id SERIAL PRIMARY KEY, ip_hash TEXT NOT NULL, key_hash TEXT NOT NULL,
  attempted_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS password_reset_attempts_time_idx
  ON password_reset_attempts (attempted_at);
ALTER TABLE pantry_items ADD COLUMN IF NOT EXISTS expires_on DATE;
ALTER TABLE pantry_items ADD COLUMN IF NOT EXISTS quantity TEXT DEFAULT '';
ALTER TABLE ratings ADD COLUMN IF NOT EXISTS photo TEXT;
CREATE TABLE IF NOT EXISTS baker_sessions (
  token_hash TEXT PRIMARY KEY,
  baker_id TEXT NOT NULL REFERENCES bakers(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL);
CREATE INDEX IF NOT EXISTS baker_sessions_baker_idx ON baker_sessions (baker_id);
CREATE TABLE IF NOT EXISTS login_attempts (
  id SERIAL PRIMARY KEY, ip_hash TEXT NOT NULL, baker_id TEXT NOT NULL,
  attempted_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS login_attempts_ip_time_idx
  ON login_attempts (ip_hash, attempted_at);
CREATE TABLE IF NOT EXISTS baker_extras (
  baker_id TEXT PRIMARY KEY REFERENCES bakers(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  baker_id TEXT REFERENCES bakers(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS scheduled_pushes (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  timer_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT 'Timer',
  fire_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ, cancelled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS scheduled_pushes_due_idx
  ON scheduled_pushes (fire_at) WHERE sent_at IS NULL AND NOT cancelled;
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS claim_code_hash TEXT;
ALTER TABLE bakers ADD COLUMN IF NOT EXISTS claim_code_expires_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS bakers_name_lower_idx ON bakers (lower(name));
CREATE TABLE IF NOT EXISTS email_verify_tokens (
  token_hash TEXT PRIMARY KEY,
  baker_id TEXT NOT NULL REFERENCES bakers(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS email_verify_tokens_baker_idx
  ON email_verify_tokens (baker_id);
ALTER TABLE ratings ALTER COLUMN stars DROP NOT NULL;
ALTER TABLE ratings DROP CONSTRAINT IF EXISTS ratings_stars_check;
ALTER TABLE ratings ADD CONSTRAINT ratings_stars_check
  CHECK (stars IS NULL OR stars BETWEEN 1 AND 5);
ALTER TABLE extractor_queue ADD COLUMN IF NOT EXISTS canonical_url TEXT;
ALTER TABLE extractor_queue ADD COLUMN IF NOT EXISTS claim_token TEXT;
ALTER TABLE extractor_queue ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
ALTER TABLE extractor_queue ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;
ALTER TABLE extractor_queue ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE extractor_queue ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS extractor_queue_canonical_idx
  ON extractor_queue (canonical_url, status);
CREATE INDEX IF NOT EXISTS extractor_queue_submitter_idx
  ON extractor_queue (submitted_by_id, created_at DESC);
CREATE INDEX IF NOT EXISTS extractor_queue_done_idx
  ON extractor_queue (updated_at DESC) WHERE status = 'done';
CREATE INDEX IF NOT EXISTS extractor_queue_lease_idx
  ON extractor_queue (lease_expires_at) WHERE status = 'processing';
CREATE TABLE IF NOT EXISTS extractor_followers (
  queue_id TEXT NOT NULL REFERENCES extractor_queue(id) ON DELETE CASCADE,
  baker_id TEXT NOT NULL REFERENCES bakers(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (queue_id, baker_id));
CREATE INDEX IF NOT EXISTS extractor_followers_baker_idx
  ON extractor_followers (baker_id);
CREATE TABLE IF NOT EXISTS api_rate_limits (
  bucket TEXT NOT NULL, key_hash TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL, count INT NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, key_hash, window_start));
CREATE INDEX IF NOT EXISTS api_rate_limits_window_idx
  ON api_rate_limits (window_start);
ALTER TABLE baker_extras ADD COLUMN IF NOT EXISTS sync_version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT now();
CREATE INDEX IF NOT EXISTS push_subscriptions_baker_idx
  ON push_subscriptions (baker_id);
ALTER TABLE scheduled_pushes ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE scheduled_pushes ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
ALTER TABLE scheduled_pushes ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE scheduled_pushes ADD COLUMN IF NOT EXISTS claim_token TEXT;
CREATE INDEX IF NOT EXISTS scheduled_pushes_endpoint_idx
  ON scheduled_pushes (endpoint, timer_id);
CREATE TABLE IF NOT EXISTS push_dispatch_lease (
  id INT PRIMARY KEY CHECK (id = 1),
  owner TEXT, expires_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS favorites_recipe_idx ON favorites (recipe_id);
CREATE INDEX IF NOT EXISTS ratings_recipe_idx ON ratings (recipe_id);
CREATE INDEX IF NOT EXISTS bakes_done_recipe_idx ON bakes_done (recipe_id);
CREATE INDEX IF NOT EXISTS bake_photos_baker_recipe_idx
  ON bake_photos (baker_id, recipe_id);
CREATE INDEX IF NOT EXISTS imported_recipes_baker_idx
  ON imported_recipes (baker_id);
CREATE INDEX IF NOT EXISTS baker_sessions_expires_idx
  ON baker_sessions (expires_at);`;

/** One statement that bumps a baker's sync version (creating the
 *  extras row when absent) and mirrors the version into the JSON
 *  copy. Include it in the SAME transaction as any server-side
 *  change to that baker's profile rows (merge-account, snapshot
 *  merge, private copy, extractor-delete dependents) so a stale
 *  tab/device holding the old version conflicts and merges instead
 *  of whole-profile replacing the change away. */
export function bumpSyncVersionQuery(q: any, bakerId: string) {
  return q`INSERT INTO baker_extras (baker_id, data, sync_version)
    VALUES (${bakerId}, jsonb_build_object('syncVersion', 1), 1)
    ON CONFLICT (baker_id) DO UPDATE
      SET sync_version = baker_extras.sync_version + 1,
          data = jsonb_set(COALESCE(baker_extras.data, '{}'::jsonb),
            '{syncVersion}',
            to_jsonb(baker_extras.sync_version + 1))`;
}

let schemaReady: Promise<void> | null = null;
export function ensureSchema() {
  schemaReady ??= (async () => {
    const q = sql();
    /* Cold starts used to replay ~35 sequential DDL statements before
       any API could answer. A hash marker in the DB lets a cold
       instance confirm the current schema in one query; any edit to
       SCHEMA_SQL changes the hash and replays the full (idempotent)
       DDL once, then records the new hash. */
    const hash = createHash("sha256").update(SCHEMA_SQL).digest("hex");
    try {
      const rows = await q`SELECT value FROM baking_schema_meta WHERE key = 'schema_hash'`;
      if (rows[0]?.value === hash) return;
    } catch { /* meta table does not exist yet: full run below */ }
    /* All DDL runs in ONE transaction under an advisory lock, so two
       cold instances racing a schema change cannot interleave ALTERs
       or leave a half-applied schema behind. SCHEMA_SQL statements
       are split on semicolons, so the SQL above must never contain a
       semicolon inside a string, comment, or DO block. */
    const statements = SCHEMA_SQL.split(";").map(s => s.trim()).filter(Boolean);
    await q.transaction([
      q`SELECT pg_advisory_xact_lock(hashtext('baking-hub-schema'))`,
      ...statements.map((stmt) => q.query(stmt)),
      // One-time privacy cleanup (Dec 28, 2026): an apartment floor plan was
      // uploaded as a bake photo and shown publicly as Sabrina's cookbook
      // cover. Delete that exact stored image (matched by owner, recipe and
      // stored length) from both places it can live, so no direct copy of
      // the data URL remains in the database.
      q`DELETE FROM bake_photos WHERE baker_id = 'p1' AND recipe_id = 5 AND length(url) = 139571`,
      q`UPDATE ratings SET photo = NULL WHERE baker_id = 'p1' AND recipe_id = 5 AND length(photo) = 139571`,
      // Seed the typed sync_version column from the JSON copy once
      // per schema change (the column is authoritative afterwards).
      q`UPDATE baker_extras
         SET sync_version = GREATEST(sync_version,
           COALESCE((data->>'syncVersion')::bigint, 0))`,
      q`CREATE TABLE IF NOT EXISTS baking_schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      q`INSERT INTO baking_schema_meta (key, value) VALUES ('schema_hash', ${hash})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    ]);
    /* Unique lowercase username. Attempted outside the DDL
       transaction and allowed to fail (logged) when legacy duplicate
       names exist, so a data problem can never take every API down.
       Register/claim also serialize on an advisory lock + existence
       check, so uniqueness holds even while this index is absent. */
    /* Extractor dedupe, enforced by the database (not just a
       check-then-insert race): one active row per canonical URL.
       Legacy rows first get canonical_url backfilled from url and
       active duplicates collapsed onto the earliest/best row
       (followers moved, extras tombstoned), then the partial
       unique index is created. Allowed to fail (logged) like the
       username index so a data problem never downs every API;
       the POST handler also handles the conflict when it exists. */
    try {
      await q`UPDATE extractor_queue SET canonical_url = url
              WHERE canonical_url IS NULL AND url IS NOT NULL`;
      await q`WITH ranked AS (
                SELECT id, canonical_url,
                  first_value(id) OVER (
                    PARTITION BY canonical_url
                    ORDER BY CASE status WHEN 'done' THEN 0
                      WHEN 'processing' THEN 1 ELSE 2 END,
                      created_at ASC, id ASC) AS keeper,
                  row_number() OVER (
                    PARTITION BY canonical_url
                    ORDER BY CASE status WHEN 'done' THEN 0
                      WHEN 'processing' THEN 1 ELSE 2 END,
                      created_at ASC, id ASC) AS rn
                FROM extractor_queue
                WHERE canonical_url IS NOT NULL
                  AND status IN ('pending','processing','done'))
              INSERT INTO extractor_followers (queue_id, baker_id)
              SELECT r.keeper, q.submitted_by_id
              FROM ranked r JOIN extractor_queue q ON q.id = r.id
              WHERE r.rn > 1
                AND EXISTS (SELECT 1 FROM bakers b
                            WHERE b.id = q.submitted_by_id)
              ON CONFLICT DO NOTHING`;
      await q`WITH ranked AS (
                SELECT id,
                  row_number() OVER (
                    PARTITION BY canonical_url
                    ORDER BY CASE status WHEN 'done' THEN 0
                      WHEN 'processing' THEN 1 ELSE 2 END,
                      created_at ASC, id ASC) AS rn
                FROM extractor_queue
                WHERE canonical_url IS NOT NULL
                  AND status IN ('pending','processing','done'))
              UPDATE extractor_queue SET status = 'deleted',
                claim_token = NULL, lease_expires_at = NULL,
                updated_at = now()
              WHERE id IN (SELECT id FROM ranked WHERE rn > 1)`;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS extractor_queue_canonical_active_unique_idx
              ON extractor_queue (canonical_url)
              WHERE canonical_url IS NOT NULL
                AND status IN ('pending','processing','done')`;
    } catch (e) {
      console.info(JSON.stringify({ event: "extractor_canonical_unique_deferred",
        error: String(e).slice(0, 200) }));
    }
    /* Legacy per-profile claim codes: one 90-day window from this
       migration, recorded by marker so it never re-extends. After
       that a code must be rotated (new hash + expiry) to work. */
    try {
      const marker = await q`SELECT value FROM baking_schema_meta
        WHERE key = 'claim_code_expiry_backfill_v1'`;
      if (!marker.length) {
        await q`UPDATE bakers
                SET claim_code_expires_at = now() + interval '90 days'
                WHERE claim_code_hash IS NOT NULL
                  AND claim_code_expires_at IS NULL`;
        await q`INSERT INTO baking_schema_meta (key, value)
          VALUES ('claim_code_expiry_backfill_v1', 'done')
          ON CONFLICT (key) DO NOTHING`;
      }
    } catch (e) {
      console.info(JSON.stringify({ event: "claim_code_expiry_backfill_failed",
        error: String(e).slice(0, 200) }));
    }
    try {
      await q`CREATE UNIQUE INDEX IF NOT EXISTS bakers_name_lower_unique_idx
              ON bakers (lower(name))`;
    } catch (e) {
      console.info(JSON.stringify({ event: "username_unique_index_deferred",
        error: String(e).slice(0, 200) }));
    }
    /* Emails stored before verification existed were set by a
       logged-in baker who re-entered their password, so grandfather
       them as verified exactly once (marker row), never again:
       later unverified emails must prove themselves. */
    try {
      const marker = await q`SELECT value FROM baking_schema_meta
        WHERE key = 'email_verify_backfill_v1'`;
      if (!marker.length) {
        await q`UPDATE bakers SET email_verified_at = now()
          WHERE email IS NOT NULL AND email_verified_at IS NULL`;
        await q`INSERT INTO baking_schema_meta (key, value)
          VALUES ('email_verify_backfill_v1', 'done')
          ON CONFLICT (key) DO NOTHING`;
      }
    } catch (e) {
      console.info(JSON.stringify({ event: "email_verify_backfill_failed",
        error: String(e).slice(0, 200) }));
    }
  })()
    .catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}
