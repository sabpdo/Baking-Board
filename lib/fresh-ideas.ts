import { dbConfigured, ensureSchema, sql } from "./db.ts";
import { canonicalQueueUrl } from "./deep-link-queue.ts";
import { decodeEntities } from "./import-sections.ts";
import { safeEmbedUrl, safeImageUrl } from "./validate.ts";
import { validatePublicUrl } from "./ssrf.ts";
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

/** Plain text only: markup and control characters never land in
 *  storage, and overlong fields are rejected by cleanIdea instead
 *  of being silently truncated into a different claim. */
const text = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = decodeEntities(v)
    .replace(/<[^>]*>/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ").trim();
  return t.length > max ? null : t;
};

export function cleanIdea(input: any): CleanIdea | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const sourceUrl = canonicalQueueUrl(input.sourceUrl ?? input.url);
  const title = text(input.title, 140);
  const creator = text(input.creator ?? "", 80);
  const summary = text(input.summary ?? input.caption ?? "", 240);
  // A real idea names the bake, who made it, and one plain line
  // about it. Missing/overlong/markup-only fields reject the item
  // outright — nothing is padded, guessed, or cut mid-claim.
  if (!sourceUrl || !title || title.length < 3 || !creator || !summary)
    return null;
  // https on a public host only: no http downgrade, no private or
  // loopback source planted by a cron payload.
  try {
    if (validatePublicUrl(sourceUrl).protocol !== "https:") return null;
  } catch { return null; }
  if (!Array.isArray(input.tags ?? [])) return null;
  const rawTags = (input.tags ?? []) as unknown[];
  if (rawTags.length > 8) return null;
  const tags: string[] = [];
  for (const raw of rawTags) {
    const t = text(raw, 40)?.toLowerCase();
    if (!t) return null;
    if (!tags.includes(t)) tags.push(t);
  }
  // Embeds only from allowlisted video hosts; images only https
  // (or an http image CDN upgraded by safeImageUrl). A present but
  // invalid URL rejects the idea instead of silently dropping to
  // a different-looking card.
  const embedUrl = input.embedUrl == null ? null : safeEmbedUrl(input.embedUrl);
  if (input.embedUrl != null && !embedUrl) return null;
  const rawImage = input.imageUrl ?? input.thumbnailUrl;
  const imageUrl = rawImage == null ? null : safeImageUrl(rawImage);
  if (rawImage != null && !imageUrl) return null;
  return {
    title,
    creator,
    summary,
    tags,
    sourceUrl,
    canonicalUrl: sourceUrl.replace(/\/$/, ""),
    embedUrl,
    imageUrl,
  };
}

/** One INSERT statement for a batch of ideas (deduped by canonical
 *  source URL), as a query object so callers can run it inside a
 *  larger transaction (daily-seed atomicity). Throws past the cap
 *  instead of silently truncating the batch. */
export function insertIdeasQuery(q: any, ideas: CleanIdea[]) {
  if (ideas.length > 60)
    throw new Error(`insertIdeas: ${ideas.length} ideas exceeds the 60 cap`);
  const rows = ideas;
  const values = rows.map((_, i) => {
    const b = i * 8;
    return `($${b + 1},$${b + 2},$${b + 3},$${b + 4}::jsonb,$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
  }).join(",");
  const params = rows.flatMap((r) => [
    r.title, r.creator, r.summary, JSON.stringify(r.tags),
    r.sourceUrl, r.canonicalUrl, r.embedUrl, r.imageUrl,
  ]);
  return q.query(
    `INSERT INTO fresh_ideas
       (title, creator, summary, tags, source_url, canonical_url, embed_url, image_url)
     VALUES ${values}
     ON CONFLICT (canonical_url) DO NOTHING
     RETURNING id`, params);
}

/** Insert ideas deduped by canonical source URL (DB unique index).
 *  Returns how many were new. */
export async function insertIdeas(ideas: CleanIdea[]): Promise<number> {
  if (!dbConfigured() || !ideas.length) return 0;
  await ensureSchema();
  const inserted = await insertIdeasQuery(sql(), ideas);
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
