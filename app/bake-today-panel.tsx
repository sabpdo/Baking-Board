"use client";
/** Bake Today panel, split out of app/page.tsx (audit: monolith).
 *  Props are the boundary; moved verbatim. Pantry/favorites travel
 *  in the POST body, never the URL. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Profile, Recipe } from "@/lib/types";
import { apiMsg, cardSummary, cardTags, cleanCaption, plainSummary,
  safeHttps, useItUp } from "./page-helpers";
import { AddToBookButton, BakingIcons, Icon, SafeImage, type AddState } from "./ui-shared";
import { BakingTraceInline } from "./BakingLoader";
import { cardTime } from "@/lib/recipe-time";

/* ---------- Bake Today: search recipes + reels, add only on click ---------- */
export type BakeResult = {
  kind: "saved" | "reel" | "web"; id: string; title: string; creator: string;
  summary: string; tags: string[]; imageUrl: string | null; sourceUrl: string | null;
  source: string; timeText: string | null; rating: number | null;
  ratingCount: number | null; likes: number | null; recipeId?: number;
};
export function BakeTodayPanel({ query, onQuery, me, pantry, loggedIn, recipes, interests, onOpen, addState, onAdd, onOpenSaved }: {
  query: string; onQuery: (q: string) => void; me: Profile; pantry: Set<string>; loggedIn: boolean; recipes: Recipe[]; interests: string[];
  onOpen: (id: number) => void;
  onOpenSaved: (url: string) => void;
  addState: (url: string | null | undefined) => AddState;
  onAdd: (url: string, title?: string) => void;
}) {
  const q = query;
  const [results, setResults] = useState<BakeResult[] | null>(null);
  const [links, setLinks] = useState<{ name: string; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [searched, setSearched] = useState("");
  const [loadError, setLoadError] = useState("");
  const [fromCache, setFromCache] = useState(false);
  // Daily rotation + Refresh bumps: picks change every day and on
  // demand instead of always leading with the same recipe.
  const [seed, setSeed] = useState(() => new Date().toISOString().slice(0, 10));

  const loadSeq = useRef(0);
  const load = async (query: string) => {
    const seq = ++loadSeq.current;
    setBusy(true);
    // Query, pantry and favorites go in the POST body, never the
    // URL (logs/history/referers) and never in the localStorage key
    // in plain text — the cache key is a hash of the request.
    const requestBody = { q: query, seed,
      pantry: [...pantry].slice(0, 30), favs: me.favs, interests };
    let hash = 2166136261;
    for (const c of JSON.stringify(requestBody)) {
      hash ^= c.charCodeAt(0); hash = Math.imul(hash, 16777619);
    }
    const cacheKey = `bakingHubBakeTodayV2:${(hash >>> 0).toString(36)}`;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) ?? "null");
      if (cached?.results?.length && seq === loadSeq.current) {
        setResults(cached.results); setLinks(cached.links ?? []);
        setSearched(query); setFromCache(true);
      }
    } catch { /* no cache */ }
    try {
      const res = await fetch("/api/bake-today", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody) });
      const d = await res.json().catch(() => ({}));
      if (seq !== loadSeq.current) return; // stale response, newer search wins
      if (!res.ok) {
        setLoadError(apiMsg(res.status, d, "Picks could not load — try again."));
        setResults((prev) => prev ?? []);
        return;
      }
      setLoadError(""); setFromCache(false);
      setResults(d.results ?? []); setLinks(d.searchLinks ?? []); setSearched(query);
      try { localStorage.setItem(cacheKey, JSON.stringify(
        { at: Date.now(), results: d.results ?? [], links: d.searchLinks ?? [] })); }
      catch { /* storage full: picks still show */ }
    } catch {
      if (seq === loadSeq.current) {
        setLoadError("Picks could not load — check your connection and try again.");
        setResults((prev) => prev ?? []);
      }
    }
    if (seq === loadSeq.current) setBusy(false);
  };
  useEffect(() => { const t = setTimeout(() => load(q.trim()), 350); return () => clearTimeout(t); }, [q, seed]); // eslint-disable-line

  return (
    <section className="today-panel">
      <div className="section-head today-head">
        <h2 tabIndex={-1} data-view-heading>What do you want to bake?</h2>
        <button type="button" className="btn" disabled={busy}
          onClick={() => setSeed(`${new Date().toISOString().slice(0, 10)}-${Date.now()}`)}>
          <Icon name="refresh" /> Show different picks</button>
      </div>
      {loggedIn && (() => {
        const picks = useItUp(recipes, me, 3).filter((x) => x.expiring.length);
        if (!picks.length) return null;
        return (
          <section className="use-up" aria-label="Use it up before it expires">
            <div className="use-up-head">
              <h3>Use it up</h3>
              <span>Before these expire: {[...new Set(picks.flatMap((x) => x.expiring))].join(", ")}</span>
            </div>
            <div className="use-up-grid">
              {picks.map(({ recipe: r, matched, missing, expiring }) => (
                <button key={r.id} type="button" className="use-up-card" onClick={() => onOpen(r.id)}>
                  <span className="use-up-title">{r.title}</span>
                  <span className="use-up-meta">Uses {matched.length} from your pantry
                    {" · "}uses up {expiring.join(", ")}</span>
                  <span className="use-up-missing">{missing.length
                    ? `Still need: ${missing.slice(0, 4).join(", ")}${missing.length > 4 ? ` +${missing.length - 4} more` : ""}`
                    : "You have everything"}</span>
                </button>))}
            </div>
          </section>);
      })()}
      <div className="today-chips" aria-label="Popular searches">
        {["brown butter cookies", "tiramisu", "matcha", "ube", "lemon cake", "banana bread"].map((c) => (
          <button key={c} type="button" className="chip-btn" onClick={() => onQuery(c)}>{c}</button>))}
      </div>
      {loadError && (
        <p className="account-empty" role="alert">{loadError}
          {fromCache ? " Showing picks saved on this device." : ""}
          <button type="button" className="text-link" onClick={() => void load(q.trim())}>Retry</button></p>)}
      {busy && results === null ? (
        <div className="empty-state"><BakingTraceInline label="Searching" /><p>Looking through recipes and reels…</p></div>
      ) : results && !results.length ? (
        <div className="empty-state"><BakingIcons variant="empty" />
          <p>{searched ? `Nothing matched “${searched}”. Try a flavor or a bake — “matcha”, “cookies”, “lemon”.`
            : "No picks right now — try a flavor or a bake."}</p>
          {searched && <button className="btn" onClick={() => onQuery("")}>Clear search</button>}</div>
      ) : (
        <section className="grid today-grid">
          {(results ?? []).map((r) => (
            <article key={r.id} className="card today-card"
              onClick={() => { if (r.kind === "saved" && r.recipeId) onOpen(r.recipeId); }}>
              <div className={`media${r.imageUrl ? "" : " noembed"}`}>
                {r.imageUrl
                  ? <SafeImage src={r.imageUrl} className="card-img" label={r.title} loading="lazy" />
                  : <span className="media-initial">{r.title.charAt(0)}</span>}
                <span className={`badge${r.kind === "reel" ? " badge-reel" : ""}`}>{r.kind === "saved" ? (loggedIn ? "Your book" : "Sabrina's pick") : r.kind === "reel" ? "Reel" : r.source}</span>
              </div>
              <div className="body">
                <h3 className="card-title">{r.kind === "saved" && r.recipeId
                  ? <button type="button" className="card-title-btn"
                      aria-label={`${r.title}. ${[r.creator, cardTime(r.timeText).label].filter(Boolean).join(". ")}`}
                      onClick={(e) => { e.stopPropagation(); onOpen(r.recipeId!); }}>{r.title}</button>
                  : r.title}</h3>
                <p className="meta">{[r.creator, cardTime(r.timeText).label].filter(Boolean).join(" · ")}
                  {r.rating ? ` · Score ${r.rating.toFixed(1)}/5${r.ratingCount ? ` (${r.ratingCount.toLocaleString()} reviews)` : ""}${r.likes ? ` · ${r.likes.toLocaleString()} likes` : ""}` : ""}</p>
                {cardSummary(r.title, r.summary) && <p className="summary">{cardSummary(r.title, r.summary)}</p>}
                {cardTags(r.title, r.tags).length > 0 &&
                  <div className="chips">{cardTags(r.title, r.tags).slice(0, 4).map((t) => <span key={t} className="chip">{t}</span>)}</div>}
                <div className="idea-actions">
                  {r.kind === "saved" && r.recipeId
                    ? <button type="button" className="add-book-btn compact state-added"
                        onClick={(e) => { e.stopPropagation(); onOpen(r.recipeId!); }}>
                        <Icon name="book" /> Open recipe</button>
                    : r.sourceUrl && (
                      <AddToBookButton url={r.sourceUrl} title={r.title} compact
                        label="Save recipe" state={addState(r.sourceUrl)} onAdd={onAdd}
                        onOpenSaved={() => onOpenSaved(r.sourceUrl!)} />)}
                  {r.sourceUrl && r.kind !== "saved" && (
                    <a className="text-link" href={safeHttps(r.sourceUrl) ?? undefined} target="_blank" rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}>View source <Icon name="external" /></a>)}
                </div>
                {!loggedIn && r.kind !== "saved" && <p className="reel-login-note">Log in to add recipes.</p>}
              </div>
            </article>))}
        </section>)}
      {links.length > 0 && (
        <p className="today-links">Search more:
          {links.map((l) => (
            <a key={l.name} href={safeHttps(l.url) ?? undefined} target="_blank" rel="noreferrer">{l.name} <Icon name="external" /></a>))}
        </p>)}
    </section>
  );
}
