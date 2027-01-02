/** Small TTL + LRU cache with single-flight fills (audit item 50).
 *
 *  Bake Today re-runs its whole pipeline (saved-book scoring, reel
 *  ranking, TheMealDB/Spoonacular fetches) on every request. The
 *  route can wrap that pipeline in this cache keyed by
 *  bakeTodayCacheKey(...): repeat visits within the TTL are served
 *  from memory, concurrent identical requests share one fill, and
 *  the entry cap keeps memory bounded. Pure logic — no I/O here. */

export interface ResultCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
  /** Cached value, or fill once (concurrent callers share the fill).
   *  A rejected fill is not cached. */
  getOrFill(key: string, fill: () => Promise<V>): Promise<V>;
  clear(): void;
  readonly size: number;
}

export function createResultCache<V>(opts: {
  ttlMs: number; maxEntries?: number; now?: () => number;
}): ResultCache<V> {
  const ttlMs = Math.max(0, opts.ttlMs);
  const maxEntries = Math.max(1, opts.maxEntries ?? 64);
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { value: V; expiresAt: number }>();
  const inflight = new Map<string, Promise<V>>();

  const get = (key: string): V | undefined => {
    const hit = entries.get(key);
    if (!hit) return undefined;
    if (now() >= hit.expiresAt) { entries.delete(key); return undefined; }
    // LRU touch.
    entries.delete(key);
    entries.set(key, hit);
    return hit.value;
  };
  const set = (key: string, value: V): void => {
    entries.delete(key);
    entries.set(key, { value, expiresAt: now() + ttlMs });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };
  return {
    get, set,
    async getOrFill(key, fill) {
      const hit = get(key);
      if (hit !== undefined) return hit;
      const pending = inflight.get(key);
      if (pending) return pending;
      const promise = (async () => {
        try {
          const value = await fill();
          set(key, value);
          return value;
        } finally {
          inflight.delete(key);
        }
      })();
      inflight.set(key, promise);
      return promise;
    },
    clear() { entries.clear(); inflight.clear(); },
    get size() { return entries.size; },
  };
}

/** Stable Bake Today cache key: normalized query, sorted/deduped
 *  interests + pantry + favs, rotation seed. Parameter order and
 *  casing never fragment the cache. */
export function bakeTodayCacheKey(params: {
  q?: string | null; interests?: string[]; pantry?: string[];
  favs?: (number | string)[]; seed?: string | null;
}): string {
  const normList = (xs: (string | number)[] | undefined) =>
    [...new Set((xs ?? []).map((x) => String(x).trim().toLowerCase()).filter(Boolean))]
      .sort().join(",");
  return [
    `q=${(params.q ?? "").trim().toLowerCase().replace(/\s+/g, " ")}`,
    `i=${normList(params.interests)}`,
    `p=${normList(params.pantry)}`,
    `f=${normList(params.favs)}`,
    `s=${(params.seed ?? "").trim()}`,
  ].join("|");
}
