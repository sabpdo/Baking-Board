"use client";
/** Watch panel, split from app/page.tsx (audit Jan 2027 monolith):
 *  the Reels-style discovery feed + technique reels. */
import { useEffect, useRef, useState } from "react";
import type { Profile, Recipe } from "@/lib/types";
import { cleanCaption, matchesText, safeHttps, safePhoto,
  type DiscoverReel } from "./page-helpers";
import { BakingTraceInline } from "./BakingLoader";
import { AddToBookButton, BakingIcons, Icon, SafeImage,
  type AddState } from "./ui-shared";

/* ---------- Watch: Reels-style discovery feed, no overlay cards ---------- */
// Always rebuild the embed URL from the shortcode so stored URLs cannot
// send Sabrina to Instagram's full reel page. Instagram does not document
// an autoplay API for embeds; the canonical embed is therefore mounted
// only for the active reel with autoplay/muted/playsinline requested and
// the iframe Permissions Policy granting autoplay. If a trusted extractor
// supplies a direct videoUrl, Watch uses a native muted-autoplay player
// instead, which browsers do allow and which we can pause/unmute.
export const igShortcode = (u: string | null | undefined) =>
  u?.match(/instagram\.com\/(?:reel|p)\/([\w-]+)/)?.[1] ?? null;
const igEmbedUrl = (r: { url: string; embedUrl: string }) => {
  const code = igShortcode(r.url) ?? igShortcode(r.embedUrl);
  return code ? `https://www.instagram.com/reel/${code}/embed/?autoplay=1&muted=1&playsinline=1` : "";
};
const reelThemeOf = (r: DiscoverReel): string => {
  const t = `${r.searchQuery} ${r.title}`.toLowerCase();
  if (/technique/.test(t)) return "Techniques";
  if (/cheesecake/.test(t)) return "Cheesecake";
  if (/tiramisu|panna cotta|mousse|no-bake|no bake|chilled/.test(t)) return "Chilled";
  if (/brookie|blondie|brownie/.test(t)) return "Brownies & bars";
  if (/banana bread|zucchini bread|pumpkin bread|quick bread|loaf/.test(t)) return "Quick breads";
  if (/croissant|laminated|pastry|danish|puff/.test(t)) return "Pastry";
  if (/bun|bread|roll|brioche|shokupan|focaccia|sourdough/.test(t)) return "Breads & buns";
  if (/cookie|crinkle|shortbread|biscotti/.test(t)) return "Cookies";
  if (/tart|pie\b|galette/.test(t)) return "Tarts & pies";
  if (/muffin|scone|coffee cake/.test(t)) return "Muffins & scones";
  if (/cake|cupcake|bundt|sponge/.test(t)) return "Cakes";
  if (/macaron|meringue|pavlova/.test(t)) return "Meringues & macarons";
  return "Other bakes";
};
const WATCH_SEEN_KEY = "bakingWatchSeenV1";
function loadWatchSeen(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCH_SEEN_KEY) ?? "{}");
    const cutoff = Date.now() - 14 * 24 * 3600 * 1000;
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>)
      .filter(([, t]) => typeof t === "number" && t > cutoff)) as Record<string, number>;
  } catch { return {}; }
}
/** Everybody's technique reels from Watch, in the Techniques tab. */
export function TechniqueReels({ query, inBook, addState, onAdd, onClearSearch }: {
  query: string; inBook: (url: string) => boolean;
  addState: (url: string | null | undefined) => AddState;
  onAdd: (url: string, title?: string) => void;
  onClearSearch?: () => void;
}) {
  const [reels, setReels] = useState<DiscoverReel[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    fetch("/api/discover").then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!live) return;
      if (r.ok && Array.isArray(d.reels)) setReels(d.reels);
      else { setFailed(true); setReels([]); }
    }).catch(() => { if (live) { setFailed(true); setReels([]); } });
    return () => { live = false; };
  }, [nonce]);
  const q = query.trim().toLowerCase();
  const all = [...new Map((reels ?? []).map((r) => [r.shortcode, r] as const)).values()]
    .filter((r) => reelThemeOf(r) === "Techniques");
  const pool = all.filter((r) => !inBook(r.url)
    && (!q || `${r.title} ${r.creator} ${r.caption} ${r.searchQuery}`.toLowerCase().includes(q)));
  return (<>
    <div className="section-head techniques-head"><h2>More techniques from everybody</h2></div>
    {reels === null ? (
      <div className="empty-state" role="status">
        <BakingTraceInline label="Loading technique reels" />
        <p>Loading technique reels…</p></div>
    ) : failed ? (
      <div className="empty-state" role="alert">
        <p>Technique reels could not load. Your saved techniques above still work.</p>
        <button className="btn btn-primary" onClick={() => setNonce((n) => n + 1)}>Retry</button>
      </div>
    ) : !pool.length ? (
      <div className="empty-state"><BakingIcons variant="empty" />
        <p>{q ? `No technique reels match “${query.trim()}” — captions are searched too, so try a shorter word.`
          : all.length ? "Every technique reel here is already in your book."
          : "No technique reels right now — check back tomorrow."}</p>
        {q && onClearSearch &&
          <button className="btn" onClick={onClearSearch}>Clear search</button>}
      </div>
    ) : (<>
      <p className="count">{pool.length} technique reel{pool.length === 1 ? "" : "s"} — save one and it joins your techniques once added</p>
      <section className="grid">
        {pool.map((r) => (
          <article key={r.shortcode} className="card technique-reel-card">
            <div className="media">
              <SafeImage src={r.thumbnailUrl ?? `https://www.instagram.com/p/${r.shortcode}/media/?size=l`}
                className="card-img" label={r.title} loading="lazy" />
            </div>
            <div className="body">
              <p className="eyebrow">Technique reel</p>
              <h3 className="card-title">{r.title}</h3>
              <p className="meta byline">by {r.creator}</p>
              {r.caption && <p className="headnote">{r.caption}</p>}
              <div className="dialog-actions">
                {safeHttps(r.url) && <a className="btn" href={safeHttps(r.url)!} target="_blank" rel="noreferrer">Watch</a>}
                <AddToBookButton url={r.url} title={r.title} state={addState(r.url)} onAdd={onAdd} />
              </div>
            </div>
          </article>))}
      </section>
    </>)}
  </>);
}
export function WatchFeed({ query, saved, onOpen, addState, onAdd, onOpenSaved, loggedIn, me, updateMe, onRequireLogin, onClearSearch }: {
  query: string; saved: Recipe[]; onOpen: (id: number) => void;
  onOpenSaved: (url: string) => void;
  addState: (url: string | null | undefined) => AddState;
  onAdd: (url: string, title?: string) => void; loggedIn: boolean;
  me: Profile; updateMe: (fn: (p: Profile) => Profile) => void;
  onRequireLogin: () => void; onClearSearch?: () => void;
}) {
  const [collectionFilter, setCollectionFilter] = useState("");
  const [saveTarget, setSaveTarget] = useState("");
  const [newCollection, setNewCollection] = useState("");
  const [drag, setDrag] = useState<{ key: string; dx: number } | null>(null);
  const [toast, setToast] = useState("");
  const dragStart = useRef<{ x: number; y: number; key: string } | null>(null);
  const collections = me.reelCollections ?? [];
  const skipped = new Set(me.skippedReels ?? []);
  const [tab, setTab] = useState<"discover" | "saved">("discover");
  const [reels, setReels] = useState<DiscoverReel[] | null>(null);
  const watchQ = query;
  const [themeFilter, setThemeFilter] = useState("");
  // Snapshot of recently-watched reels at load: they sink to the end of
  // Discover instead of repeating. Recording during the session does
  // not reorder the feed under her.
  const [seenSnapshot] = useState<Record<string, number>>(() =>
    typeof window === "undefined" ? {} : loadWatchSeen());
  const [active, setActive] = useState(0);
  // Only the active reel's player is mounted. Native video autoplays muted
  // and can be paused/unmuted here. Instagram's cross-origin embed has no
  // documented autoplay/mute/pause API, so autoplay is requested in the
  // canonical embed URL + Permissions Policy, and pausing unmounts it —
  // the one reliable way to stop that player from here.
  const [pausedFor, setPausedFor] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/discover").then((r) => r.json())
      .then((d) => { if (live) setReels(d.reels ?? []); })
      .catch(() => { if (live) setReels([]); });
    return () => { live = false; };
  }, []);

  const savedReels: DiscoverReel[] = saved
    .filter((r) => r.embedUrl || r.sourceUrl?.includes("instagram.com"))
    .map((r) => {
      const code = igShortcode(r.sourceUrl) ?? igShortcode(r.embedUrl);
      return {
        shortcode: String(r.id),
        url: code ? `https://www.instagram.com/reel/${code}/` : (r.sourceUrl ?? ""),
        embedUrl: code ? `https://www.instagram.com/reel/${code}/embed/` : "",
        title: r.title,
        creator: r.creator, caption: r.summary, thumbnailUrl: r.imageUrl ?? null,
        searchQuery: r.category,
      };
    });
  const collectionUrls = new Set(collections.flatMap((c) => c.urls));
  const savedAll = [...savedReels,
    ...(reels ?? []).filter((r) => collectionUrls.has(r.url) &&
      !savedReels.some((x) => x.url === r.url))];
  const activeCollection = collections.find((c) => c.id === collectionFilter);
  const themes = [...new Set((reels ?? []).map(reelThemeOf))].sort();
  const discoverItems = (() => {
    let pool = (reels ?? []).filter((r) => !skipped.has(r.url));
    if (themeFilter) pool = pool.filter((r) => reelThemeOf(r) === themeFilter);
    if (watchQ.trim()) {
      // Searching means she wants those reels, seen or not: no sinking,
      // no saved mix, just matches in variety order.
      return pool.filter((r) => matchesText(watchQ, r.title, r.creator, r.caption, r.searchQuery, reelThemeOf(r)));
    }
    if (themeFilter) return pool;
    const fresh = pool.filter((r) => !seenSnapshot[r.url]);
    const seen = pool.filter((r) => seenSnapshot[r.url])
      .sort((a, b) => (seenSnapshot[a.url] ?? 0) - (seenSnapshot[b.url] ?? 0));
    // Creators she already saves from get spaced boosts, not a cluster.
    const savedCreators = new Set(savedAll.map((r) => r.creator.toLowerCase()).filter(Boolean));
    const boosted = fresh.filter((r) => savedCreators.has(r.creator.toLowerCase())).slice(0, 3);
    const rest = fresh.filter((r) => !boosted.includes(r));
    boosted.forEach((r, k) => rest.splice(Math.min(rest.length, 2 + k * 5), 0, r));
    // Mix in her saves/collections: 1 in 5 early, then 1 in 7, rotated
    // daily so the same save does not lead every day.
    const dayN = Math.floor(Date.now() / 86400000);
    const mixable = savedAll.filter((r) => !skipped.has(r.url) && r.url.includes("instagram.com"));
    const rotated = mixable.length
      ? [...mixable.slice(dayN % mixable.length), ...mixable.slice(0, dayN % mixable.length)] : [];
    const used = new Set(rest.map((r) => r.url));
    const mix = rotated.filter((r) => !used.has(r.url));
    const out: DiscoverReel[] = [];
    let di = 0, mi = 0;
    while (di < rest.length || mi < mix.length) {
      const block = out.length < 20 ? 4 : 6;
      for (let k = 0; k < block && di < rest.length; k++) out.push(rest[di++]);
      if (mi < mix.length) out.push(mix[mi++]);
      if (di >= rest.length) { while (mi < mix.length) out.push(mix[mi++]); break; }
    }
    return [...out, ...seen.filter((r) => !out.some((x) => x.url === r.url))];
  })();
  const savedItems = (activeCollection
    ? savedAll.filter((r) => activeCollection.urls.includes(r.url))
    : savedAll)
    .filter((r) => matchesText(watchQ, r.title, r.creator, r.caption, r.searchQuery));
  const items = tab === "discover" ? discoverItems : savedItems;

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(""), 6000); };
  const assignToCollection = (url: string, collectionId: string) => {
    if (!collectionId) return;
    updateMe((p) => ({ ...p, reelCollections: (p.reelCollections ?? []).map((c) =>
      c.id === collectionId && !c.urls.includes(url) ? { ...c, urls: [...c.urls, url] } : c) }));
  };
  const saveReel = (r: DiscoverReel, i: number) => {
    if (!loggedIn) { onRequireLogin(); return; }
    onAdd(r.url, r.title);
    assignToCollection(r.url, saveTarget);
    const name = collections.find((c) => c.id === saveTarget)?.name;
    showToast(name ? `Saved to ${name}` : "Saved to your recipe book");
    scrollTo(Math.min(items.length - 1, i + 1));
  };
  const skipReel = (r: DiscoverReel) => {
    if (!loggedIn) { onRequireLogin(); return; }
    updateMe((p) => ({ ...p, skippedReels: [...new Set([...(p.skippedReels ?? []), r.url])] }));
    showToast("Skipped — it will not show in Discover again");
  };
  const createCollection = () => {
    const name = newCollection.trim(); if (!name) return;
    if (!loggedIn) { onRequireLogin(); return; }
    const id = `c${Date.now().toString(36)}`;
    updateMe((p) => ({ ...p, reelCollections: [...(p.reelCollections ?? []), { id, name, urls: [] }] }));
    setNewCollection(""); setSaveTarget(id); setCollectionFilter(id);
    showToast(`Collection “${name}” created — saves will go there`);
  };

  useEffect(() => { setActive(0); setPausedFor(null); feedRef.current?.scrollTo({ top: 0 }); }, [tab, watchQ, themeFilter]);
  useEffect(() => {
    const root = feedRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => {
        if (e.isIntersecting) { const idx = Number((e.target as HTMLElement).dataset.i); if (Number.isFinite(idx)) setActive(idx); }
      }), { root, threshold: 0.6 });
    root.querySelectorAll(".reel").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items.length, tab]);

  // If the embed never loads (private/deleted/embed-disabled reel, or
  // Instagram refusing the frame), swap in a calm fallback card instead of
  // leaving a dead player whose only tap target leads to Instagram.
  const activeItem = items[active];
  const activeKey = activeItem ? `${tab}-${activeItem.shortcode}` : null;
  useEffect(() => {
    if (!activeKey || pausedFor === activeKey || loadedFor === activeKey) return;
    const t = setTimeout(() => setFailedFor(activeKey), 9000);
    return () => clearTimeout(t);
  }, [activeKey, pausedFor, loadedFor]);

  useEffect(() => { setSoundOn(false); }, [activeKey]);
  useEffect(() => {
    if (tab !== "discover" || !activeItem?.url) return;
    try {
      const seen = loadWatchSeen();
      seen[activeItem.url] = Date.now();
      const pruned = Object.fromEntries(Object.entries(seen)
        .sort((a, b) => b[1] - a[1]).slice(0, 200));
      localStorage.setItem(WATCH_SEEN_KEY, JSON.stringify(pruned));
    } catch { /* private mode: feed still works, just repeats sooner */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, tab]);
  const scrollTo = (i: number) => {
    const root = feedRef.current;
    const el = root?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    el?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <section className="watch-wrap">
      <h2 className="sr-only" tabIndex={-1} data-view-heading>Watch</h2>
      <div className="watch-head">
        <div className="segmented" role="tablist" aria-label="Watch feed">
          <button role="tab" aria-selected={tab === "discover"}
            className={tab === "discover" ? "on" : ""} onClick={() => setTab("discover")}>
            <Icon name="sparkle" /> Discover</button>
          <button role="tab" aria-selected={tab === "saved"}
            className={tab === "saved" ? "on" : ""} onClick={() => setTab("saved")}>
            <Icon name="bookmark" /> Your saves</button>
        </div>
        {tab === "discover" && themes.length > 1 && (
          <div className="watch-themes" role="group" aria-label="Filter reels by kind of bake">
            <button type="button" className={`chip-btn${!themeFilter ? " on" : ""}`}
              aria-pressed={!themeFilter} onClick={() => setThemeFilter("")}>All kinds</button>
            {themes.map((t) => (
              <button key={t} type="button" className={`chip-btn${themeFilter === t ? " on" : ""}`}
                aria-pressed={themeFilter === t}
                onClick={() => setThemeFilter(themeFilter === t ? "" : t)}>{t}</button>))}
          </div>)}
        {(watchQ.trim() || themeFilter) && (
          <p className="watch-note" role="status">{items.length} {items.length === 1 ? "reel" : "reels"}
            {watchQ.trim() ? ` matching “${watchQ.trim()}”` : ""}{themeFilter ? ` · ${themeFilter}` : ""}</p>)}
        {loggedIn && <div className="collection-bar" aria-label="Reel collections">
          <button type="button" className={`chip-btn${!collectionFilter ? " on" : ""}`}
            onClick={() => { setCollectionFilter(""); setSaveTarget(""); }}>All saves</button>
          {collections.map((c) => (
            <button key={c.id} type="button"
              className={`chip-btn${collectionFilter === c.id ? " on" : ""}`}
              onClick={() => { setCollectionFilter(c.id); setSaveTarget(c.id); if (tab === "discover") showToast(`Saves will go to ${c.name}`); }}>
              {c.name} <span className="n">{c.urls.length}</span></button>))}
          {activeCollection && (
            <button type="button" className="chip-btn danger-chip" onClick={() => {
              updateMe((p) => ({ ...p, reelCollections: (p.reelCollections ?? []).filter((c) => c.id !== activeCollection.id) }));
              setCollectionFilter(""); setSaveTarget("");
            }}>Delete “{activeCollection.name}”</button>)}
          <form className="collection-new" onSubmit={(e) => { e.preventDefault(); createCollection(); }}>
            <input type="text" value={newCollection} onChange={(e) => setNewCollection(e.target.value)}
              placeholder="New collection" aria-label="New collection name, e.g. Weekend bakes" />
            <button type="submit" className="btn"><Icon name="plus" /> Create</button>
          </form>
          {(me.skippedReels?.length ?? 0) > 0 && tab === "discover" && (
            <button type="button" className="chip-btn" onClick={() =>
              updateMe((p) => ({ ...p, skippedReels: [] }))}>
              Bring back {me.skippedReels!.length} skipped</button>)}
        </div>}
        {toast && <p className="watch-toast" role="status">{toast}</p>}
      </div>
      {tab === "discover" && reels === null ? (
        <div className="empty-state"><BakingTraceInline label="Finding reels" /><p>Finding today&apos;s reels…</p></div>
      ) : !items.length ? (
        <div className="empty-state"><BakingIcons variant="empty" />
          <p>{watchQ.trim() || themeFilter
              ? "No reels match that yet — try a shorter search or another kind."
              : tab === "discover" ? "No new reels right now — check back tomorrow."
              : "No saved reels yet — save one from Discover and it lands here."}</p>
          {(watchQ.trim() || themeFilter) &&
            <button className="btn" onClick={() => { onClearSearch?.(); setThemeFilter(""); }}>
              Clear search and kind</button>}
          {tab === "saved" && !watchQ.trim() && !themeFilter &&
            <button className="btn btn-primary" onClick={() => setTab("discover")}>
              Browse Discover reels</button>}
        </div>
      ) : (
        <div className="watch-feed" ref={feedRef} tabIndex={0} aria-label="Baking reels"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); scrollTo(Math.min(items.length - 1, active + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); scrollTo(Math.max(0, active - 1)); }
            if (tab === "discover" && items[active]) {
              if (e.key === "ArrowRight") { e.preventDefault(); saveReel(items[active], active); }
              if (e.key === "ArrowLeft") { e.preventDefault(); skipReel(items[active]); }
            }
          }}>
          {items.map((r, i) => {
            const state = addState(r.url);
            const isActive = i === active;
            const reelKey = `${tab}-${r.shortcode}`;
            const isPaused = pausedFor === reelKey;
            const embedSrc = igEmbedUrl(r);
            const embedFailed = failedFor === reelKey || !embedSrc;
            const showPlayer = isActive && !isPaused && !embedFailed;
            return (
              <article key={r.shortcode} data-i={i}
                className={`reel${isActive ? " active" : ""}${showPlayer ? " playing" : ""}`}
                aria-label={r.title}
                style={drag?.key === reelKey ? { transform: `translateX(${drag.dx}px)` } : undefined}
                onPointerDown={(e) => {
                  if (tab !== "discover") return;
                  if ((e.target as HTMLElement).closest("button,a,select,input,iframe")) return;
                  dragStart.current = { x: e.clientX, y: e.clientY, key: reelKey };
                }}
                onPointerMove={(e) => {
                  const st = dragStart.current;
                  if (!st || st.key !== reelKey) return;
                  const dx = e.clientX - st.x, dy = e.clientY - st.y;
                  if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.4)
                    setDrag({ key: reelKey, dx: Math.max(-160, Math.min(160, dx)) });
                }}
                onPointerUp={(e) => {
                  const st = dragStart.current; dragStart.current = null; setDrag(null);
                  if (!st || st.key !== reelKey || tab !== "discover") return;
                  const dx = e.clientX - st.x;
                  if (dx > 90) saveReel(r, i);
                  else if (dx < -90) skipReel(r);
                }}
                onPointerCancel={() => { dragStart.current = null; setDrag(null); }}>
                {drag?.key === reelKey && drag.dx > 24 && (
                  <span className="swipe-badge save"><Icon name="bookmark" filled /> Save</span>)}
                {drag?.key === reelKey && drag.dx < -24 && (
                  <span className="swipe-badge skip"><Icon name="x" /> Skip</span>)}
                <div className="reel-media">
                  {showPlayer && safeHttps(r.videoUrl)
                    ? <video key={reelKey} ref={videoRef} className="reel-video"
                        src={safeHttps(r.videoUrl) ?? undefined} poster={safePhoto(r.thumbnailUrl) ?? undefined}
                        autoPlay muted={!soundOn} loop playsInline preload="auto"
                        aria-label={`${r.title} — tap to pause or play`}
                        onCanPlay={() => setLoadedFor(reelKey)}
                        onError={() => setFailedFor(reelKey)}
                        onClick={() => {
                          const v = videoRef.current; if (!v) return;
                          if (v.paused) void v.play().catch(() => {}); else v.pause();
                        }} />
                    : showPlayer
                    ? /* sandbox without allow-popups/allow-top-navigation:
                         Instagram's header, footer and "Watch on Instagram"
                         links inside the embed cannot navigate Sabrina away. */
                      <iframe key={reelKey}
                        src={embedSrc}
                        title={`${r.title} — playing here`}
                        loading="eager" scrolling="no"
                        sandbox="allow-scripts allow-same-origin allow-presentation"
                        referrerPolicy="strict-origin-when-cross-origin"
                        onLoad={() => setLoadedFor(reelKey)}
                        allow="autoplay *; encrypted-media; picture-in-picture; fullscreen"
                        allowFullScreen />
                    : isActive && embedFailed && !isPaused
                      ? <div className="reel-fallback">
                          {r.thumbnailUrl
                            ? <SafeImage src={r.thumbnailUrl} label={r.title} />
                            : <span className="media-initial">{r.title.charAt(0)}</span>}
                          <p>This reel could not be embedded here.</p>
                          <a className="reel-fallback-open" href={safeHttps(r.url) ?? undefined}
                            target="_blank" rel="noreferrer">
                            <Icon name="external" /> Open in Instagram</a>
                          <button type="button" className="reel-fallback-retry"
                            onClick={() => { setFailedFor(null); setLoadedFor(null); }}>
                            Try loading it here again</button>
                        </div>
                      : r.thumbnailUrl
                        ? <SafeImage src={r.thumbnailUrl} label={r.title} />
                        : <span className="media-initial">{r.title.charAt(0)}</span>}
                </div>
                {showPlayer && loadedFor !== reelKey && (
                  <span className="reel-loading" role="status">Loading reel…</span>)}
                {isActive && isPaused && (
                  <button type="button" className="reel-play"
                    aria-label={`Play ${r.title}`}
                    onClick={() => { setLoadedFor(null); setPausedFor(null); }}>
                    <Icon name="play" filled /><span>Play reel</span>
                  </button>)}
                <div className="reel-bottom">
                  <p className="reel-creator">{r.creator}</p>
                  <h3>{r.title}</h3>
                  {cleanCaption(r.title, r.caption) && cleanCaption(r.title, r.caption) !== `${r.title}.` && <p className="reel-caption">{cleanCaption(r.title, r.caption)}</p>}
                  <div className="reel-actions">
                    {tab === "discover" ? (<>
                      <button type="button" className="add-book-btn reel-skip-btn"
                        onClick={() => skipReel(r)}><Icon name="x" /> Skip</button>
                      <button type="button" className={`add-book-btn${state === "added" ? " saved-open" : ""}`}
                        disabled={state === "queued"}
                        aria-label={state === "added" ? `In your book — open ${r.title}` : undefined}
                        title={state === "added" ? "Open the saved recipe" : undefined}
                        onClick={() => { if (state === "added") onOpenSaved(r.url); else saveReel(r, i); }}>
                        <Icon name={state === "add" ? "bookmark" : "check"} filled={state !== "add"} />
                        {state === "added" ? "In your book" : state === "queued" ? "Queued" : "Save reel"}</button>
                    </>) : (
                      <AddToBookButton url={r.url} title={r.title} state={state} onAdd={onAdd} onOpenSaved={() => onOpenSaved(r.url)} />)}
                    {loggedIn && collections.length > 0 && (
                      <label className="reel-collection-pick">Collection
                        <select aria-label={`Collection for ${r.title}`}
                          value={collections.find((c) => c.urls.includes(r.url))?.id ?? ""}
                          onChange={(e) => {
                            const id = e.target.value;
                            if (!loggedIn) { onRequireLogin(); return; }
                            updateMe((p) => ({ ...p, reelCollections: (p.reelCollections ?? []).map((c) => ({
                              ...c, urls: c.id === id
                                ? [...new Set([...c.urls, r.url])]
                                : c.urls.filter((u) => u !== r.url) })) }));
                            if (id) showToast(`Added to ${collections.find((c) => c.id === id)?.name}`);
                          }}>
                          <option value="">None</option>
                          {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select></label>)}
                  </div>
                  <a className="reel-open-ig" href={safeHttps(r.url) ?? undefined} target="_blank" rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}>
                    <Icon name="external" /> Open in Instagram</a>
                  {!loggedIn && state === "add" && <span className="reel-login-note">Log in to save reels and collections</span>}
                </div>
                <div className="reel-rail">
                  <button type="button" className="rail-btn" aria-pressed={isPaused}
                    aria-label={isPaused ? "Play reel" : "Pause reel"}
                    title={isPaused ? "Play reel" : "Pause reel"}
                    onClick={() => {
                      if (!isActive) { scrollTo(i); return; }
                      if (isPaused) { setLoadedFor(null); setPausedFor(null); }
                      else setPausedFor(reelKey);
                    }}>
                    <Icon name={isPaused || !isActive ? "play" : "pause"} filled /></button>
                  {isActive && safeHttps(r.videoUrl) && (
                    <button type="button" className="rail-btn" aria-pressed={soundOn}
                      aria-label={soundOn ? "Mute reel" : "Unmute reel"}
                      title={soundOn ? "Mute reel" : "Unmute reel"}
                      onClick={() => {
                        const next = !soundOn; setSoundOn(next);
                        const v = videoRef.current;
                        if (v) { v.muted = !next; if (next) void v.play().catch(() => {}); }
                      }}>
                      <Icon name={soundOn ? "volume" : "mute"} /></button>)}
                  <button type="button" className="rail-btn" disabled={i === 0}
                    aria-label="Previous reel" title="Previous reel"
                    onClick={() => scrollTo(i - 1)}>
                    <Icon name="chevronUp" /></button>
                  <button type="button" className="rail-btn" disabled={i === items.length - 1}
                    aria-label="Next reel" title="Next reel"
                    onClick={() => scrollTo(i + 1)}>
                    <Icon name="chevronDown" /></button>
                  <button type="button" className="rail-btn" disabled={state === "queued"}
                    aria-label={state === "added" ? `Saved — open ${r.title}` : "Save recipe"}
                    title={state === "added" ? "Open the saved recipe" : "Save recipe"}
                    onClick={() => { if (state === "added") onOpenSaved(r.url); else onAdd(r.url, r.title); }}>
                    <Icon name={state === "add" ? "bookmark" : "check"} filled={state !== "add"} /></button>
                  {tab === "saved" && (
                    <button type="button" className="rail-btn" aria-label="Open recipe" title="Open recipe"
                      onClick={() => { const id = Number(r.shortcode); if (Number.isFinite(id)) onOpen(id); else onOpenSaved(r.url); }}><Icon name="book" /></button>)}
                  <a className="rail-btn" href={safeHttps(r.url) ?? undefined} target="_blank" rel="noreferrer"
                    aria-label="Open in Instagram" title="Open in Instagram"><Icon name="external" /></a>
                </div>
              </article>);
          })}
        </div>)}
    </section>
  );
}
