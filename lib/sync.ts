import type { Profile } from "./types.ts";

/** Durable profile-sync contract.
 * Server is source of truth. A local edit is not "saved" until the
 * server acknowledges the exact account, a newer sync version, and
 * the counts it stored. Until then the edit stays in an on-device
 * pending queue and is retried (online/focus/timer/manual). */
export interface ProfileCounts { done: number; imported: number; favs: number; ratings: number; photos: number }
export interface SaveAck { saved?: unknown; syncVersion?: unknown; counts?: Partial<ProfileCounts> }
export interface PendingSave { profile: Profile; baseVersion: number; queuedAt: string; attempts: number }

export function profileCounts(p: Profile): ProfileCounts {
  const deleted = new Set((p.deletedImportedIds ?? []).filter(Number.isFinite).map(Number));
  return {
    done: Object.entries(p.done ?? {}).slice(0, 2000)
      .filter(([, at]) => /^\d{4}-\d{2}-\d{2}/.test(String(at))).length,
    imported: (p.imported ?? []).slice(0, 500)
      .filter((r) => r && Number.isFinite(r.id) && r.title && !deleted.has(Number(r.id))).length,
    favs: new Set((p.favs ?? []).slice(0, 2000).filter(Number.isFinite).map(Number)).size,
    ratings: Object.values(p.ratings ?? {}).slice(0, 2000)
      .filter((r) => r && r.stars >= 1 && r.stars <= 5).length,
    photos: Object.values(p.photos ?? {}).slice(0, 500)
      .reduce((n, urls) => n + (urls ?? []).slice(0, 20)
        .filter((u) => typeof u === "string" && u.length < 2_000_000).length, 0),
  };
}
export function ackMatches(ack: SaveAck, profile: Profile, baseVersion: number): boolean {
  if (ack.saved !== profile.id) return false;
  if (typeof ack.syncVersion !== "number" || ack.syncVersion <= baseVersion) return false;
  const want = profileCounts(profile);
  return (Object.keys(want) as (keyof ProfileCounts)[])
    .every((k) => ack.counts?.[k] === want[k]);
}
export const pendingKey = (id: string) => `bakingPendingSaveV1:${id}`;
export function parsePending(raw: string | null, id: string): PendingSave | null {
  try {
    const v = JSON.parse(raw ?? "null") as PendingSave | null;
    return v?.profile?.id === id && typeof v.baseVersion === "number" ? v : null;
  } catch { return null; }
}
/** Exponential-ish retry cadence, capped; never gives up silently. */
export const retryDelayMs = (attempts: number) =>
  Math.min(60_000, 2_000 * 2 ** Math.min(Math.max(attempts, 0), 5));
