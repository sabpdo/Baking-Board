import { dbConfigured, ensureSchema, sql } from "./db.ts";
import { canonicalQueueUrl } from "./deep-link-queue.ts";
import { decodeEntities } from "./import-sections.ts";
import { safeHttpsUrl } from "./validate.ts";
import type { Idea } from "./types.ts";

/** Daily-seeded Fresh Ideas (Neon), merged client-side with the
 *  original static ideas in public/data-b.json. Every idea points at
 *  a real source found by the daily seeding cron; nothing here is
 *  generated recipe content, so no amounts/times can be invented. */
export interface CleanIdea {
  title: string; creator: string; summary: string; tags: string[];
  sourceUrl: string; canonicalUrl: string;
  embedUrl: string | null; imageUrl: string | null;
}

const text = (v: unknown, max: number) =>
  decodeEntities(String(v ?? "")).replace(/\s+/g, " ").trim().slice(0, max);

export function cleanIdea(input: any): CleanIdea | null {
  const sourceUrl = canonicalQueueUrl(input?.sourceUrl ?? input?.url);
  const title = text(input?.title, 140);
  if (!sourceUrl || !title) return null;
  const tags = (Array.isArray(input?.tags) ? input.tags : [])
    .map((t: unknown) => text(t, 40).toLowerCase()).filter(Boolean)
    .filter((t: string, i: number, a: string[]) => a.indexOf(t) === i)
    .slice(0, 8);
  return {
    title,
    creator: text(input?.creator, 80),
    summary: text(input?.summary ?? input?.caption, 240),
    tags,
    sourceUrl,
    canonicalUrl: sourceUrl.replace(/\/$/, ""),
    embedUrl: safeHttpsUrl(input?.embedUrl),
    imageUrl: safeHttpsUrl(input?.imageUrl ?? input?.thumbnailUrl),
  };
}

/** Insert ideas deduped by canonical source URL (DB unique index).
 *  Returns how many were new. */
export async function insertIdeas(ideas: CleanIdea[]): Promise<number> {
  if (!dbConfigured() || !ideas.length) return 0;
  await ensureSchema();
  const q = sql();
  const rows = ideas.slice(0, 60);
  const values = rows.map((_, i) => {
    const b = i * 8;
    return `($${b + 1},$${b + 2},$${b + 3},$${b + 4}::jsonb,$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
  }).join(",");
  const params = rows.flatMap((r) => [
    r.title, r.creator, r.summary, JSON.stringify(r.tags),
    r.sourceUrl, r.canonicalUrl, r.embedUrl, r.imageUrl,
  ]);
  const inserted = await q.query(
    `INSERT INTO fresh_ideas
       (title, creator, summary, tags, source_url, canonical_url, embed_url, image_url)
     VALUES ${values}
     ON CONFLICT (canonical_url) DO NOTHING
     RETURNING id`, params);
  return (inserted as unknown[]).length;
}

/** Newest seeded ideas first. Ids are offset so they never collide
 *  with the static ideas (1..10) or recipe ids in favorites. */
export async function listIdeas(limit = 120): Promise<{ configured: boolean; ideas: Idea[] }> {
  if (!dbConfigured()) return { configured: false, ideas: [] };
  await ensureSchema();
  const q = sql();
  const rows = await q`
    SELECT id, title, creator, summary, tags, source_url, embed_url, image_url
    FROM fresh_ideas ORDER BY discovered_at DESC, id DESC LIMIT ${limit}`;
  return {
    configured: true,
    ideas: (rows as any[]).map((r) => ({
      id: 900000 + Number(r.id),
      title: r.title, creator: r.creator ?? "", summary: r.summary ?? "",
      tags: Array.isArray(r.tags) ? r.tags : [],
      sourceUrl: r.source_url, embedUrl: r.embed_url ?? null,
      imageUrl: r.image_url ?? null,
    })),
  };
}
