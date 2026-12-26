import { neon } from "@neondatabase/serverless";

/**
 * Neon Postgres layer — ready, activates automatically once Sabrina connects
 * the Neon database resource in Vercel (adds DATABASE_URL). Until then the
 * app runs in local-profile mode (browser localStorage, clearly labeled,
 * NOT secure auth). Auth plan: Neon Managed Better Auth (or Clerk) on top
 * of these tables — see README. Never fake security before that exists.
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
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id INT,
  PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS bakes_done (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id INT,
  done_at DATE DEFAULT CURRENT_DATE, PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS ratings (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id INT,
  stars INT CHECK (stars BETWEEN 1 AND 5), review TEXT DEFAULT '',
  PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS imported_recipes (
  baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE, recipe_id BIGINT,
  recipe JSONB NOT NULL, PRIMARY KEY (baker_id, recipe_id));
CREATE TABLE IF NOT EXISTS bake_photos (
  id SERIAL PRIMARY KEY, baker_id TEXT REFERENCES bakers(id) ON DELETE CASCADE,
  recipe_id INT, url TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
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
  ON discover_reels (discovered_at DESC);`;

let schemaReady: Promise<void> | null = null;
export function ensureSchema() {
  schemaReady ??= (async () => { const q = sql(); for (const stmt of SCHEMA_SQL.split(";").map(s => s.trim()).filter(Boolean)) await q.query(stmt); })();
  return schemaReady;
}
