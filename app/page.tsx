"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BoardData, Profile, ProfileDB, Recipe } from "@/lib/types";
import BakingIcons from "./BakingIcons";
import BakingLoader, { BakingTraceInline } from "./BakingLoader";
import { DEFAULT_RATE, loadVoices, pauseSpeaking, previewVoice, resumeSpeaking,
  savedVoiceURI, saveVoiceURI, speakText, stopSpeaking } from "./voice";
import { downloadPdf } from "@/lib/pdf";
import { cleanIngredient, displayIngredient, missingIngredients, scaleAmount } from "@/lib/ingredients";

const KEY = "bakingProfilesV1";
const SESSION_KEY = "bakingHubSession"; // profile id, or "out" when logged out
const GUEST: Profile = { id: "guest", name: "Guest", emoji: "", pantry: [], favs: [], done: {}, ratings: {}, photos: {} };

/** Technique entries (browned butter method, piping, icing...) live in
 *  their own tab: excluded from Bake Today, recipe counts and the main
 *  grid, but still searchable and openable with step highlight. */
const isTechnique = (r: Recipe) =>
  r.category === "techniques" || r.tags.some((t) => t.toLowerCase() === "technique"); // same key as vanilla site: existing local profiles carry over

function loadDB(defaultPantry: string[]): ProfileDB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { const db = JSON.parse(raw) as ProfileDB; if (db.profiles?.length) return db; }
  } catch { /* fresh */ }
  return { activeId: "p1", profiles: [{ id: "p1", name: "Sabrina", emoji: "", pantry: defaultPantry, favs: [], done: {}, ratings: {}, photos: {} }] };
}

export default function Home() {
  const [data, setData] = useState<BoardData | null>(null);
  const [db, setDb] = useState<ProfileDB | null>(null);
  const [q, setQ] = useState(""); const [cat, setCat] = useState("All");
  const [tag, setTag] = useState(""); const [favOnly, setFavOnly] = useState(false);
  const [doneOnly, setDoneOnly] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [sheet, setSheet] = useState<null | "pantry" | "profile">(null);
  const [pick, setPick] = useState<Recipe | null>(null);
  const [view, setView] = useState<"recipes" | "import" | "watch" | "techniques" | "extractor">("recipes");
  const [extracted, setExtracted] = useState<Recipe[]>([]);
  const [catOpen, setCatOpen] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [cloud, setCloud] = useState(false);
  const [loggedIn, setLoggedIn] = useState(true);

  useEffect(() => {
    Promise.all(["/data-a.json", "/data-b.json"].map((u) => fetch(u).then((r) => r.json())))
      .then(([a, b]) => {
        const d: BoardData = { recipes: [...a.recipes, ...b.recipes], ideas: b.ideas, pantry: b.pantry };
        setData(d);
        const loaded = loadDB(d.pantry ?? []);
        try {
          const session = localStorage.getItem(SESSION_KEY);
          if (session === "out") setLoggedIn(false);
          else if (session && loaded.profiles.some((p) => p.id === session))
            loaded.activeId = session;
        } catch { /* session stays default */ }
        setDb(loaded);
      });
  }, []);
  // Done extractor-queue recipes join the grid.
  useEffect(() => { let live = true;
    fetch("/api/extractor").then(r => r.json()).then(d => { if (live && d.configured) setExtracted(d.recipes ?? []); }).catch(() => {});
    return () => { live = false; }; }, []);
  useEffect(() => { if (db) try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { alert("Storage full — delete some bake photos."); } }, [db]);
  // Neon sync: cloud profiles win, local-only bakers kept; saves debounced.
  useEffect(() => { if (!db || cloud) return; let live = true;
    fetch("/api/state").then(r => r.json()).then(s => { if (!live || !s.configured) return; setCloud(true);
      if (s.profiles?.length) setDb(prev => prev && ({ ...prev, profiles: [...s.profiles, ...prev.profiles.filter(p => !s.profiles.some((c: Profile) => c.id === p.id))] }));
    }).catch(() => {}); return () => { live = false; }; }, [!!db]); // eslint-disable-line
  useEffect(() => { if (!db || !cloud) return; const t = setTimeout(() =>
    fetch("/api/state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ profiles: db.profiles }) }).catch(() => {}), 800);
    return () => clearTimeout(t); }, [db, cloud]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpenId(null); setSheet(null); setCatOpen(false); } };
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest(".cat-menu")) setCatOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown); };
  }, []);

  const account: Profile | undefined = db?.profiles.find((p) => p.id === db.activeId) ?? db?.profiles[0];
  const me: Profile | undefined = !db ? undefined : loggedIn ? account : GUEST;
  const logIn = (id: string) => {
    setLoggedIn(true);
    try { localStorage.setItem(SESSION_KEY, id); } catch { /* noop */ }
    setDb((prev) => prev && ({ ...prev, activeId: id }));
  };
  const logOut = () => {
    setLoggedIn(false); setSheet(null); setFavOnly(false); setDoneOnly(false);
    try { localStorage.setItem(SESSION_KEY, "out"); } catch { /* noop */ }
  };
  const requireLogin = () => { setSheet("profile"); };
  const pantry = useMemo(() => new Set(me?.pantry ?? []), [me]);
  const updateMe = (fn: (p: Profile) => Profile) => {
    if (!loggedIn) { requireLogin(); return; }
    setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) => (p.id === account?.id ? fn(p) : p)) }));
  };

  const allRecipes = useMemo(() => {
    const seen = new Set<number>(); const out: Recipe[] = [];
    for (const r of [...(data?.recipes ?? []), ...(me?.imported ?? []), ...extracted])
      if (!seen.has(r.id)) { seen.add(r.id); out.push(r); }
    return out;
  }, [data, me, extracted]);
  const recipesOnly = useMemo(() => allRecipes.filter((r) => !isTechnique(r)), [allRecipes]);
  const techniques = useMemo(() => allRecipes.filter(isTechnique), [allRecipes]);
  const groups = useMemo(() => {
    if (!data || !me) return [];
    const query = q.toLowerCase();
    // Techniques tab lists techniques; searching surfaces them anywhere;
    // otherwise the main grid / Watch stay recipes-only.
    const base = view === "techniques" ? techniques : query ? allRecipes : recipesOnly;
    const list = base.filter((r) =>
      (cat === "All" || r.category === cat) && (!tag || r.tags.includes(tag)) &&
      (!favOnly || me.favs.includes(r.id)) && (!doneOnly || me.done[r.id]) &&
      (!query || `${r.title} ${r.creator} ${r.tags.join(" ")} ${r.summary}`.toLowerCase().includes(query)));
    const m = new Map<string, Recipe[]>();
    for (const r of list) { const k = r.groupLabel || r.title; m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.values()];
  }, [data, me, q, cat, tag, favOnly, doneOnly, allRecipes, recipesOnly, techniques, view]);

  if (!data || !db || !me) return <BakingLoader />;
  const cats = ["All", ...new Set(recipesOnly.map((r) => r.category))];
  const tags = [...new Set(recipesOnly.flatMap((r) => r.tags))].slice(0, 24);
  const open = allRecipes.find((r) => r.id === openId) ?? null;
  const bakeToday = () => {
    const scored = recipesOnly.map((r) => ({
      r, s: (me.favs.includes(r.id) ? 3 : 0) + (me.done[r.id] ? -4 : 0)
        - missingIngredients(r.ingredients, pantry).length + Math.random() * 4,
    })).sort((a, b) => b.s - a.s);
    setPick(scored[0].r); window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const clearFilters = () => { setQ(""); setCat("All"); setTag(""); setFavOnly(false); setDoneOnly(false); };
  const activeFilters: { key: string; label: string; clear: () => void }[] = [
    ...(q.trim() ? [{ key: "q", label: `Search: \u201c${q.trim()}\u201d`, clear: () => setQ("") }] : []),
    ...(cat !== "All" ? [{ key: "cat", label: cat[0].toUpperCase() + cat.slice(1), clear: () => setCat("All") }] : []),
    ...(tag ? [{ key: "tag", label: tag, clear: () => setTag("") }] : []),
    ...(favOnly ? [{ key: "fav", label: "Favorites", clear: () => setFavOnly(false) }] : []),
    ...(doneOnly ? [{ key: "done", label: "Done", clear: () => setDoneOnly(false) }] : []),
  ];

  return (
    <>
      <header className="hero">
        <BakingIcons variant="hero" />
        <div className="hero-inner">
        <p className="eyebrow">Sabrina&apos;s saved recipes</p>
        <h1>Baking Hub</h1>
        <p className="sub">{recipesOnly.length} recipes and {techniques.length} techniques — tiramisus, brown butter cookies, cakes &amp; more. Open any card for the full recipe, check your pantry, or let fate pick today&apos;s bake.</p>
        <div className="bar">
          <label className="search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" placeholder="Search flavor, creator, recipe…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <button className="btn btn-primary" onClick={bakeToday}>Bake today</button>
          <button className={`btn${view === "import" ? " on" : ""}`} onClick={() => setView(view === "import" ? "recipes" : "import")}>Import a recipe</button>
        </div>
      </div></header>

      <div className="toolbar"><div className="toolbar-inner">
        <div className="toolbar-main">
          <div className={`cat-menu${catOpen ? " open" : ""}`}
            onMouseEnter={() => { if (window.matchMedia("(hover: hover)").matches) setCatOpen(true); }}
            onMouseLeave={() => { if (window.matchMedia("(hover: hover)").matches) setCatOpen(false); }}>
            <button className="cat-trigger" aria-haspopup="true" aria-expanded={catOpen}
              onClick={() => setCatOpen(!catOpen)}>
              {cat === "All" ? "All recipes" : cat[0].toUpperCase() + cat.slice(1)}
              <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
            </button>
            <div className="cat-panel" role="menu" aria-label="Recipe types">
              {cats.map((c) => {
                const inCat = c === "All" ? recipesOnly : recipesOnly.filter((r) => r.category === c);
                const preview = inCat.find((r) => r.imageUrl) ?? inCat[0];
                return (
                  <button key={c} role="menuitem" className={`cat-item${c === cat ? " on" : ""}`}
                    onClick={() => { setCat(c); setCatOpen(false); if (view === "import" || view === "techniques") setView("recipes"); }}>
                    <span className="cat-thumb">
                      {preview?.imageUrl
                        ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={preview.imageUrl} alt="" />
                        : <span className="media-initial">{(c === "All" ? "A" : c.charAt(0).toUpperCase())}</span>}
                    </span>
                    <span className="cat-text">
                      <span className="cat-name">{c === "All" ? "All recipes" : c[0].toUpperCase() + c.slice(1)}
                        <span className="n">{inCat.length}</span></span>
                      {preview && <span className="cat-example">{preview.groupLabel || preview.title}</span>}
                    </span>
                  </button>);
              })}
            </div>
          </div>
          <nav aria-label="View" className="view-tabs">
            <button className={view === "recipes" ? "on" : ""} onClick={() => setView("recipes")}>Recipes</button>
            <button className={view === "watch" ? "on" : ""} onClick={() => setView("watch")}>Watch</button>
            <button className={view === "techniques" ? "on" : ""} onClick={() => setView("techniques")}>Techniques <span className="n">{techniques.length}</span></button>
            <button className={view === "extractor" ? "on" : ""} onClick={() => setView("extractor")}>Extractor</button>
          </nav>
        </div>
        <nav aria-label="Your stuff" className="toolbar-actions">
          <button onClick={() => loggedIn ? setSheet("pantry") : requireLogin()}>Pantry{loggedIn ? ` (${me.pantry.length})` : ""}</button>
          <button className={favOnly ? "on" : ""} onClick={() => loggedIn ? setFavOnly(!favOnly) : requireLogin()}><HeartIcon filled={favOnly} /> Favorites</button>
          <button className={doneOnly ? "on" : ""} onClick={() => loggedIn ? setDoneOnly(!doneOnly) : requireLogin()}>✓ Done</button>
          <button className={showTags ? "on" : ""} onClick={() => setShowTags(!showTags)}>{showTags ? "Hide filters" : "More filters"}</button>
          {loggedIn ? (<>
            <button onClick={() => setSheet("profile")}><span className="monogram">{me.name.charAt(0)}</span> {me.name} · account</button>
            <button onClick={logOut}>Log out</button>
          </>) : (
            <button className="login-btn" onClick={() => setSheet("profile")}>Log in</button>
          )}
        </nav>
        {showTags && <nav aria-label="Tags">{tags.map((t) => (
          <button key={t} className={t === tag ? "on" : ""} onClick={() => setTag(tag === t ? "" : t)}>{t}</button>))}</nav>}
        {!loggedIn && (
          <p className="logged-out-note">Browsing as a guest — recipes and techniques are open.
            <button onClick={() => setSheet("profile")}>Log in</button>
            for your pantry, favorites, ratings and the extractor queue.</p>)}
        {activeFilters.length > 0 && (
          <div className="active-filters" aria-label="Active filters">
            <span className="active-filters-label">Filtered by</span>
            {activeFilters.map((f) => (
              <button key={f.key} className="filter-pill" onClick={f.clear}
                aria-label={`Remove filter ${f.label}`}>{f.label}<span aria-hidden="true">×</span></button>))}
            <button className="clear-filters" onClick={clearFilters}>Clear all filters</button>
          </div>)}
      </div></div>

      <main>
        {view === "extractor" ? (
          <ExtractorPanel me={me} loggedIn={loggedIn} onRequireLogin={requireLogin} onOpen={setOpenId}
            onExtracted={(recipes) => setExtracted(recipes)} />
        ) : view === "import" ? (
          <ImportPanel me={me} updateMe={updateMe}
            onSaved={(id) => { setView("recipes"); setOpenId(id); }} />
        ) : view === "watch" ? (
          <WatchFeed groups={groups} pantry={pantry} onOpen={setOpenId} onClearFilters={clearFilters} />
        ) : view === "techniques" ? (<>
          <div className="section-head techniques-head">
            <h2>Techniques</h2>
            <p>Methods worth mastering — browned butter, piping, icing. Kept out of Bake Today;
              open one and tap a step to highlight it, one at a time.</p>
          </div>
          <p className="count">{groups.length} technique{groups.length === 1 ? "" : "s"}</p>
          <section className="grid">
            {groups.map((g) => <RecipeCard key={g[0].id} group={g} me={me} pantry={pantry} db={db}
              onOpen={() => setOpenId(g[0].id)} />)}
          </section>
          {!groups.length && <div className="empty-state"><BakingIcons variant="empty" /><p>No techniques match those filters.</p><button className="btn" onClick={clearFilters}>Clear all filters</button></div>}
        </>) : (<>
        {pick && (
          <section className="pick-card" onClick={() => setOpenId(pick.id)}>
            <p className="eyebrow">Bake today</p><h2>{pick.title}</h2>
            <p>{pick.summary}</p>
            <span className="need">{missingIngredients(pick.ingredients, pantry).length
              ? `Need to get: ${missingIngredients(pick.ingredients, pantry).join(", ")}` : "✓ You have everything"}</span>
          </section>)}
        <p className="count">{groups.length} recipe{groups.length === 1 ? "" : "s"}{favOnly ? " · favorites" : ""}{doneOnly ? " · done" : ""}</p>
        <section className="grid">
          {groups.map((g) => <RecipeCard key={g[0].id} group={g} me={me} pantry={pantry} db={db}
            onOpen={() => setOpenId(g[0].id)} />)}
        </section>
        {!groups.length && <div className="empty-state"><BakingIcons variant="empty" /><p>Nothing matches those filters.</p><button className="btn" onClick={clearFilters}>Clear all filters</button></div>}

        <div className="section-head"><h2>Fresh ideas</h2><p>Seasonal picks matched to your taste — not from your saves.</p></div>
        <section className="grid">
          {data.ideas.map((i) => (
            <article key={i.id} className="card idea-card"><div className="body">
              <h3>{i.title}</h3><p className="creator">{i.creator}</p>
              <p className="summary">{i.summary}</p><p className="why">{i.whyFits}</p>
              <div className="chips">{i.tags.map((t) => <span key={t} className="chip">{t}</span>)}</div>
              {i.sourceUrl && <a href={i.sourceUrl} target="_blank" rel="noreferrer">See the recipe ↗</a>}
            </div></article>))}
        </section>
        </>)}
      </main>
      <footer><p>Baking Hub · Sabrina&apos;s saved recipes, from Instagram</p></footer>

      {open && <RecipeModal recipe={open} variants={allRecipes.filter((r) => r.groupLabel && r.groupLabel === open.groupLabel)}
        me={me} db={db} pantry={pantry} updateMe={updateMe}
        onSwitch={setOpenId} onClose={() => setOpenId(null)} />}
      {sheet === "pantry" && <PantrySheet data={data} me={me} updateMe={updateMe} onClose={() => setSheet(null)} />}
      {sheet === "profile" && <ProfileSheet db={db} setDb={setDb} data={data} cloud={cloud} loggedIn={loggedIn} onLogIn={logIn} onLogOut={logOut} onClose={() => setSheet(null)} onOpen={(id) => { setSheet(null); setOpenId(id); }} />}
    </>
  );
}


/** Reel-style vertical snap feed. The reel in view mounts its Instagram
 *  embed with autoplay requested (allow="autoplay"); Instagram may still
 *  require a tap inside the embed — then the play overlay is the honest
 *  fallback, never a fake video. Neighbours stay unmounted. */
function WatchFeed({ groups, pantry, onOpen, onClearFilters }: {
  groups: Recipe[][]; pantry: Set<string>; onOpen: (id: number) => void; onClearFilters: () => void;
}) {
  const items = groups.map((g) => g[0]);
  const [active, setActive] = useState(0);
  const [revealed, setRevealed] = useState<number | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = feedRef.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => {
        if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i));
      }),
      { root, threshold: 0.6 });
    root.querySelectorAll(".reel").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items.length]);
  if (!items.length)
    return <div className="empty-state"><BakingIcons variant="empty" /><p>Nothing to watch with those filters.</p><button className="btn" onClick={onClearFilters}>Clear all filters</button></div>;
  return (
    <section className="watch-wrap">
      <p className="count">Watch · {items.length} reels · scroll to autoplay the reel in view, tap Tags for details</p>
      <div className="watch-feed" ref={feedRef}>
        {items.map((r, i) => {
          const miss = missingIngredients(r.ingredients, pantry);
          return (
            <article key={r.id} data-i={i} className={`reel${i === active ? " active" : ""}${revealed === r.id ? " revealed" : ""}${playing === r.id ? " playing" : ""}`}
              tabIndex={0} aria-label={r.title}
              onKeyDown={(e) => { if (e.key === "Enter") onOpen(r.id); }}>
              <div className="reel-media">
                {r.embedUrl && i === active
                  ? <iframe key={`play-${r.id}-${playing === r.id}`}
                      src={`${r.embedUrl}${r.embedUrl.includes("?") ? "&" : "?"}autoplay=1`}
                      title={r.title} loading="eager" scrolling="no"
                      allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen />
                  : r.imageUrl
                    ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.imageUrl} alt="" />
                    : <span className="media-initial">{r.title.charAt(0)}</span>}
                {r.embedUrl && i === active && playing !== r.id && (
                  <button type="button" className="reel-play" aria-label={`Play ${r.title}`}
                    onClick={() => setPlaying(r.id)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                    <span>Play reel</span>
                  </button>)}
              </div>
              <div className="reel-shade" aria-hidden="true" />
              <div className="reel-info">
                <p className="reel-cat">{r.category}{r.timeText ? ` · ${r.timeText}` : ""}</p>
                <h3>{r.groupLabel || r.title}</h3>
                <p className="reel-creator">{r.creator}</p>
                <div className="reel-reveal">
                  <p className="reel-summary">{r.summary}</p>
                  <div className="chips">{r.tags.slice(0, 5).map((t) => <span key={t} className="chip">{t}</span>)}</div>
                  <p className="reel-need">{miss.length ? `Need: ${miss.slice(0, 4).join(", ")}` : "Can make now"}</p>
                  <span className="reel-open">
                    <button className="reel-open-btn" onClick={(e) => { e.stopPropagation(); onOpen(r.id); }}>Open recipe</button>
                    {r.sourceUrl && (
                      <a href={r.sourceUrl} target="_blank" rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}>Watch original ↗</a>)}
                  </span>
                </div>
              </div>
              <button className="reel-tags-btn" aria-expanded={revealed === r.id}
                onClick={(e) => { e.stopPropagation(); setRevealed(revealed === r.id ? null : r.id); }}>
                {revealed === r.id ? "Hide tags" : "Tags"}</button>
              <span className="reel-index">{i + 1} / {items.length}</span>
            </article>);
        })}
      </div>
    </section>
  );
}

function HeartIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg className="heart-icon" viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8">
      <path d="M12 20.5C7 16.5 3.5 13.2 3.5 9.6 3.5 6.9 5.5 5 8 5c1.7 0 3.2.9 4 2.2C12.8 5.9 14.3 5 16 5c2.5 0 4.5 1.9 4.5 4.6 0 3.6-3.5 6.9-8.5 10.9Z" />
    </svg>);
}

function avgRating(db: ProfileDB, id: number) {
  const rs = db.profiles.map((p) => p.ratings[id]?.stars).filter(Boolean) as number[];
  return rs.length ? { avg: rs.reduce((a, b) => a + b, 0) / rs.length, n: rs.length } : null;
}

function RecipeCard({ group, me, pantry, db, onOpen }: { group: Recipe[]; me: Profile; pantry: Set<string>; db: ProfileDB; onOpen: () => void }) {
  const r = group[0]; const miss = missingIngredients(r.ingredients, pantry);
  const rating = avgRating(db, r.id);
  const [revealed, setRevealed] = useState(false);
  return (
    <article className={`card${revealed ? " revealed" : ""}`} tabIndex={0} role="button"
      aria-label={r.title} aria-expanded={revealed}
      onClick={() => {
        // Touch: first tap reveals the hover preview, second tap opens.
        if (window.matchMedia("(hover: none)").matches && !revealed) { setRevealed(true); return; }
        onOpen();
      }}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}>
      <div className={`media${r.embedUrl || r.imageUrl ? "" : " noembed"}`}>
        {r.imageUrl
          ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.imageUrl} alt="" className="card-img" />
          : r.embedUrl
          ? <iframe src={r.embedUrl} title={r.title} loading="lazy" scrolling="no" tabIndex={-1} />
          : <span className="media-initial">{r.title.charAt(0)}</span>}
        <span className="badge">{r.category}</span>
        {group.length > 1 && <span className="badge versions">{group.length} versions</span>}
        {me.done[r.id] && <span className="badge done-badge">✓ Done</span>}
        {me.favs.includes(r.id) && <span className="badge fav-badge" aria-label="Favorite"><HeartIcon filled /></span>}
        {r.imported && <span className="badge imported-badge">Imported</span>}
        {r.imageUrl && r.sourceUrl && (
          <span className="image-credit">Photo: {(() => { try { return new URL(r.sourceUrl).hostname.replace(/^www\./, ""); } catch { return r.creator; } })()}</span>)}
        <span className="media-fade" aria-hidden="true" />
        <span className="card-hover-preview" aria-hidden="true">
          <span className="card-hover-summary">{r.summary}</span>
          <span className="card-hover-tags">{r.tags.slice(0, 5).map((t) => <span key={t}>{t}</span>)}</span>
          <span className="card-hover-open">Open recipe</span>
        </span>
      </div>
      <div className="body">
        <h3>{r.groupLabel && group.length > 1 ? r.groupLabel : r.title}</h3>
        <p className="meta">{r.creator}{r.timeText ? ` · ${r.timeText}` : ""}</p>
        {rating && <p className="stars">{"★".repeat(Math.round(rating.avg))}{"☆".repeat(5 - Math.round(rating.avg))} <span className="who">{rating.avg.toFixed(1)} ({rating.n})</span></p>}
        <p className="summary">{r.summary}</p>
        <p className={`need${miss.length ? "" : " ok"}`}>{miss.length
          ? `Need: ${miss.slice(0, 4).join(", ")}${miss.length > 4 ? ` +${miss.length - 4} more` : ""}` : "✓ Can make now"}</p>
        <div className="chips">{r.tags.slice(0, 4).map((t) => <span key={t} className="chip">{t}</span>)}</div>
      </div>
    </article>
  );
}

function Backdrop({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  return <div className="sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>{children}</div>;
}

/** Rough US->metric for amounts that don't already carry metric: cups/tbsp/tsp/oz. */
function toMetric(amount: string): string {
  if (/\b(ml|g|kg)\b/i.test(amount)) return amount;
  return amount
    .replace(/([\d.]+)\s*cups?\b/gi, (_, n) => `${Math.round(parseFloat(n) * 240)} ml`)
    .replace(/([\d.]+)\s*(tbsp|tablespoons?)\b/gi, (_, n) => `${Math.round(parseFloat(n) * 15)} ml`)
    .replace(/([\d.]+)\s*(tsp|teaspoons?)\b/gi, (_, n) => `${Math.round(parseFloat(n) * 5)} ml`)
    .replace(/([\d.]+)\s*oz\b/gi, (_, n) => `${Math.round(parseFloat(n) * 28)} g`);
}

function RecipeModal({ recipe: r, variants, me, db, pantry, updateMe, onSwitch, onClose }: {
  recipe: Recipe; variants: Recipe[]; me: Profile; db: ProfileDB; pantry: Set<string>;
  updateMe: (fn: (p: Profile) => Profile) => void; onSwitch: (id: number) => void; onClose: () => void;
}) {
  const [scale, setScale] = useState(1); const [checked, setChecked] = useState<Set<number>>(new Set());
  const [baking, setBaking] = useState(false); const [review, setReview] = useState(me.ratings[r.id]?.review ?? "");
  const [metric, setMetric] = useState(false); const [copied, setCopied] = useState(false);
  const [activeStep, setActiveStep] = useState<number | null>(null);
  const miss = missingIngredients(r.ingredients, pantry);
  const detail = r.ingredientsDetail?.length ? r.ingredientsDetail : r.ingredients.map((name) => ({ amount: null, name }));
  const rating = avgRating(db, r.id);
  const toggleDone = () => updateMe((p) => {
    const done = { ...p.done }; if (done[r.id]) delete done[r.id]; else done[r.id] = new Date().toISOString().slice(0, 10);
    return { ...p, done };
  });
  const rate = (stars: number) => updateMe((p) => ({ ...p, ratings: { ...p.ratings, [r.id]: { stars, review } } }));
  const saveReview = () => updateMe((p) => ({ ...p, ratings: { ...p.ratings, [r.id]: { stars: p.ratings[r.id]?.stars ?? 0, review } } }));
  const copyList = () => { navigator.clipboard?.writeText(miss.join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {}); };
  const addPhoto = (file: File) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement("canvas"); const s = Math.min(1, 900 / img.width);
      c.width = img.width * s; c.height = img.height * s;
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL("image/jpeg", 0.82); URL.revokeObjectURL(url);
      updateMe((p) => ({ ...p, photos: { ...p.photos, [r.id]: [...(p.photos[r.id] ?? []), dataUrl] },
        done: { ...p.done, [r.id]: p.done[r.id] ?? new Date().toISOString().slice(0, 10) } }));
    }; img.src = url;
  };
  useEffect(() => {
    if (activeStep === null || baking) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT") return;
      if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); setActiveStep(Math.min(r.method.length - 1, activeStep + 1)); }
      if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); setActiveStep(Math.max(0, activeStep - 1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeStep, baking, r.method.length]);
  if (baking) return <Backdrop onClose={onClose}><BakingMode recipe={r} initialStep={activeStep ?? 0} onExit={() => setBaking(false)} /></Backdrop>;
  return (
    <Backdrop onClose={onClose}><div className="sheet recipe-sheet">
      <div className="sheet-top no-print">
        <button className="icon-btn" onClick={onClose}>← All recipes</button>
        <div className="sheet-top-actions">
          <button className={`icon-btn${me.favs.includes(r.id) ? " faved" : ""}`}
            onClick={() => updateMe((p) => ({ ...p, favs: p.favs.includes(r.id) ? p.favs.filter((f) => f !== r.id) : [...p.favs, r.id] }))}>
            {me.favs.includes(r.id) ? <><HeartIcon filled /> Saved</> : <><HeartIcon /> Save</>}</button>
          <button className="icon-btn" onClick={() => window.print()}>Print</button>
          <button className="icon-btn" onClick={() => downloadPdf(
            r.title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), r.title, [
              { text: `${r.creator}${r.timeText ? ` · ${r.timeText}` : ""}${r.yieldText ? ` · ${r.yieldText}` : ""}`, size: 11, gap: 6 },
              ...(r.summary ? [{ text: r.summary, gap: 8 }] : []),
              { text: "Ingredients", size: 16, bold: true, gap: 4 },
              ...detail.map((ing) => ({ text: `-  ${ing.amount ? `${metric ? toMetric(scaleAmount(ing.amount, scale)) : scaleAmount(ing.amount, scale)} ` : ""}${displayIngredient(ing.name).name}` })),
              ...(miss.length ? [{ text: "Need to get", size: 16, bold: true, gap: 4 },
                ...miss.map((m) => ({ text: `-  ${m}` }))] : []),
              { text: "Method", size: 16, bold: true, gap: 4 },
              ...r.method.map((stepText, i) => ({ text: `${i + 1}.  ${stepText}`, gap: 4 })),
              ...(r.notes ? [{ text: "Notes", size: 16, bold: true, gap: 4 }, { text: r.notes }] : []),
              { rule: true },
              { text: `Baking Hub${r.sourceUrl ? ` · Source: ${r.sourceUrl}` : ""}`, size: 10 },
            ])}>Download PDF</button>
          {r.sourceUrl && <a className="icon-btn link-btn" href={r.sourceUrl} target="_blank" rel="noreferrer">Original ↗</a>}
        </div>
      </div>

      <p className="eyebrow">{r.category}{variants.length > 1 ? ` · ${variants.length} versions` : ""}</p>
      <h2 className="recipe-title">{r.title}</h2>
      <p className="meta byline">by {r.creator}
        {rating && <span className="stars"> · {"★".repeat(Math.round(rating.avg))} {rating.avg.toFixed(1)} ({rating.n})</span>}
        {me.done[r.id] && <span className="done-tag"> · ✓ made {me.done[r.id]}</span>}</p>
      <p className="headnote">{r.summary}</p>

      <div className={`recipe-hero${r.embedUrl || r.imageUrl ? "" : " noembed"}`}>
        {r.imageUrl
          ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.imageUrl} alt={r.title} className="hero-img" />
          : r.embedUrl
          ? <iframe src={r.embedUrl} title={r.title} loading="lazy" scrolling="no" />
          : <span className="media-initial">{r.title.charAt(0)}</span>}
      </div>

      <dl className="stat-strip">
        <div><dt>Time</dt><dd>{r.timeText ?? "—"}</dd></div>
        <div><dt>Yield</dt><dd>{r.yieldText ?? "—"}</dd></div>
        <div><dt>Pantry</dt><dd>{miss.length ? `${miss.length} to get` : "✓ all set"}</dd></div>
        <div><dt>Steps</dt><dd>{r.method.length}</dd></div>
      </dl>

      {variants.length > 1 && (
        <div className="versions no-print"><span>Versions</span>{variants.map((v) => (
          <button key={v.id} className={v.id === r.id ? "on" : ""} onClick={() => onSwitch(v.id)}>
            {v.variantNote || v.title}</button>))}</div>)}

      <div className="action-bar no-print">
        <button className="btn btn-primary btn-bake" onClick={() => setBaking(true)}>Start baking mode</button>
        <ListenButton recipe={r} />
        <label className={`done-pill${me.done[r.id] ? " on" : ""}`}>
          <input type="checkbox" checked={Boolean(me.done[r.id])} onChange={toggleDone} />
          ✓ I&apos;ve made this{me.done[r.id] ? ` (${me.done[r.id]})` : ""}
        </label>
      </div>

      <div className="recipe-cols">
        <aside className="ingredients-col">
          <h3>Ingredients
            <span className="scale no-print" role="group" aria-label="Scale recipe">{[0.5, 1, 2, 3].map((s) => (
              <button key={s} className={scale === s ? "on" : ""} onClick={() => setScale(s)}>{s}×</button>))}</span>
            <span className="scale no-print" role="group" aria-label="Units">
              <button className={!metric ? "on" : ""} onClick={() => setMetric(false)}>US</button>
              <button className={metric ? "on" : ""} onClick={() => setMetric(true)}>Metric</button>
            </span>
          </h3>
          {checked.size > 0 && <p className="ing-progress no-print">{checked.size} of {detail.length} gathered
            <button onClick={() => setChecked(new Set())}>reset</button></p>}
          <ul className="ingredients">
            {detail.map((ing, i) => { const d = displayIngredient(ing.name);
              const amt = ing.amount ? scaleAmount(ing.amount, scale) : null; return (
              <li key={i} className={checked.has(i) ? "done" : ""}>
                <label>
                  <input type="checkbox" checked={checked.has(i)} onChange={() =>
                    setChecked((prev) => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />
                  <span>{amt && <span className="amt">{metric ? toMetric(amt) : amt} </span>}
                    {d.name}{d.note && <span className="note">, {d.note}</span>}</span>
                </label>
              </li>); })}
          </ul>
          <div className={`need-box${miss.length ? "" : " ok"}`}>
            {miss.length
              ? <><b>Need to get</b><span>{miss.join(", ")}</span>
                  <span className="grocery-actions no-print">
                    <button className="copy-btn" onClick={copyList}>{copied ? "✓ Copied" : "Copy grocery list"}</button>
                    <button className="copy-btn" onClick={() => downloadPdf("grocery-list", `${r.title} — grocery list`, [
                      { text: "Need to get", size: 15, bold: true, gap: 4 },
                      ...miss.map((m) => ({ text: `-  ${m}` })),
                      { rule: true },
                      { text: `Source: ${r.creator}${r.sourceUrl ? ` · ${r.sourceUrl}` : ""}`, size: 10 },
                    ])}>Download PDF</button>
                  </span></>
              : <b>✓ You have everything in your pantry</b>}
          </div>
        </aside>

        <section className="method-col">
          <h3>Method</h3>
          <p className="method-hint no-print">Select a step to highlight it — arrow keys move, one at a time.</p>
          {activeStep !== null && (
            <div className="step-bar no-print">
              <span>Step {activeStep + 1} of {r.method.length}</span>
              <button className="icon-btn" disabled={activeStep === 0}
                onClick={() => setActiveStep(activeStep - 1)}>← Prev</button>
              <button className="icon-btn" disabled={activeStep === r.method.length - 1}
                onClick={() => setActiveStep(activeStep + 1)}>Next →</button>
              <button className="icon-btn" onClick={() => speakText(`Step ${activeStep + 1}. ${r.method[activeStep]}`, 1)}>Read this step</button>
              <button className="icon-btn" onClick={() => setBaking(true)}>Baking mode from here</button>
              <button className="icon-btn" onClick={() => setActiveStep(null)}>Show all</button>
            </div>)}
          <ol className={`method${activeStep !== null ? " focusing" : ""}`}>
            {r.method.map((s, i) => (
              <li key={i} tabIndex={0} role="button" aria-pressed={activeStep === i}
                className={activeStep === i ? "active" : ""}
                onClick={() => setActiveStep(activeStep === i ? null : i)}
                onKeyDown={(e) => { if (e.key === "Enter") setActiveStep(activeStep === i ? null : i); }}>
                {s}</li>))}
          </ol>
          {r.notes && <p className="notes">{r.notes}</p>}
          {r.extractionSource && <p className="source-note">Recipe text from {r.extractionSource}.</p>}
        </section>
      </div>

      <section className="review-box no-print">
        <h3>Rate &amp; review</h3>
        <div className="star-input" role="group" aria-label="Your rating">
          {[1, 2, 3, 4, 5].map((s) => (
            <button key={s} onClick={() => rate(s)} aria-label={`${s} stars`}
              className={(me.ratings[r.id]?.stars ?? 0) >= s ? "lit" : ""}>★</button>))}
        </div>
        <textarea value={review} onChange={(e) => setReview(e.target.value)} onBlur={saveReview}
          placeholder="Your review — tweaks, timing, would you bake again?" rows={3} />
        {db.profiles.filter((p) => p.ratings[r.id]?.review || p.ratings[r.id]?.stars).map((p) => (
          <div key={p.id} className="review">
            <div className="rhead"><span><span className="monogram">{p.name.charAt(0)}</span> {p.name}</span>
              <span className="rstars">{"★".repeat(p.ratings[r.id].stars)}{"☆".repeat(5 - p.ratings[r.id].stars)}</span></div>
            {p.ratings[r.id].review && <p>{p.ratings[r.id].review}</p>}
          </div>))}
      </section>

      <section className="photos-box no-print">
        <h3>Bake photos</h3>
        <div className="photo-grid">
          {db.profiles.flatMap((p) => (p.photos[r.id] ?? []).map((src, i) => (
            <figure key={`${p.id}-${i}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={`${p.name}'s bake`} />
              <figcaption><span className="monogram">{p.name.charAt(0)}</span> {p.name}</figcaption>
            </figure>)))}
        </div>
        {!db.profiles.some((p) => p.photos[r.id]?.length) &&
          <p className="empty-note">No bake photos yet — yours could be first.</p>}
        <label className="btn upload-label">
          Add your bake photo
          <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && addPhoto(e.target.files[0])} />
        </label>
      </section>
    </div></Backdrop>
  );
}

function BakingMode({ recipe: r, onExit, initialStep = 0 }: { recipe: Recipe; onExit: () => void; initialStep?: number }) {
  const [step, setStep] = useState(Math.min(initialStep, Math.max(0, r.method.length - 1))); const wake = useRef<{ release: () => void } | null>(null);
  const [timers, setTimers] = useState<{ id: number; label: string; left: number }[]>([]);
  const [autoRead, setAutoRead] = useState(false); const [rate, setRate] = useState(DEFAULT_RATE);
  useEffect(() => {
    (navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<{ release: () => void }> } })
      .wakeLock?.request("screen").then((w) => { wake.current = w; }).catch(() => {});
    return () => { wake.current?.release(); stopSpeaking(); };
  }, []);
  useEffect(() => {
    if (!timers.some((t) => t.left > 0)) return;
    const iv = setInterval(() => setTimers((ts) => ts.map((t) => {
      if (t.left === 1) speakText(`${t.label} timer done!`, 1);
      return { ...t, left: Math.max(0, t.left - 1) };
    })), 1000);
    return () => clearInterval(iv);
  }, [timers.length]); // eslint-disable-line
  const addTimer = (mins: number, label?: string) =>
    setTimers((ts) => [...ts, { id: Date.now() + Math.random(), label: label ?? `Step ${step + 1}`, left: mins * 60 }]);
  const speak = () => speakText(`Step ${step + 1}. ${r.method[step]}`, rate);
  const go = (n: number) => { setStep(n);
    if (autoRead) speakText(`Step ${n + 1}. ${r.method[n]}`, rate); else stopSpeaking(); };
  const minsInStep = [...r.method[step].matchAll(/(\d+)\s*(?:-|–|to)?\s*\d*\s*(minutes?|mins?|hours?|hrs?)\b/gi)]
    .map((m) => Math.min(180, parseInt(m[1]) * (/h/i.test(m[2]) ? 60 : 1))).filter((n) => n > 0);
  const timerMins = [...new Set(minsInStep)].slice(0, 3);
  return (
    <div className="bake-mode">
      <button className="btn bake-exit" onClick={onExit}>← Exit baking mode</button>
      <h2>{r.title}</h2>
      <p className="step-count">Step {step + 1} of {r.method.length}</p>
      <div className="progress"><i style={{ width: `${((step + 1) / r.method.length) * 100}%` }} /></div>
      <p className="step">{r.method[step]}</p>
      <div className="timer-row">
        {timerMins.map((m) => <button key={m} className="btn" onClick={() => addTimer(m)}>Start {m} min timer</button>)}
        {timers.map((t) => (
          <span key={t.id} className={`timer-clock${t.left === 0 ? " done" : ""}`}>
            {t.left === 0 ? `${t.label} done!` : `${t.label} ${Math.floor(t.left / 60)}:${String(t.left % 60).padStart(2, "0")}`}
            <button className="timer-x" aria-label="Clear timer"
              onClick={() => setTimers((ts) => ts.filter((x) => x.id !== t.id))}>✕</button>
          </span>))}
      </div>
      <ol className="step-list" aria-label="All steps">
        {r.method.map((st, i) => (
          <li key={i} className={i === step ? "current" : i < step ? "done" : ""}
            onClick={() => go(i)}>{st}</li>))}
      </ol>
      <div className="bake-nav">
        <button className="btn" disabled={step === 0} onClick={() => go(step - 1)}>← Prev</button>
        <button className="btn btn-listen" onClick={speak}>Read this step</button>
        <label className="auto-read"><input type="checkbox" checked={autoRead}
          onChange={(e) => { setAutoRead(e.target.checked); if (e.target.checked) speakText(`Step ${step + 1}. ${r.method[step]}`, rate); }} />
          Auto-read steps</label>
        <label className="speed">Speed <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Reading speed">
          <option value={0.8}>0.8×</option><option value={0.95}>0.95× natural</option><option value={1.1}>1.1×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option>
        </select></label>
        <VoicePicker />
        {step < r.method.length - 1
          ? <button className="btn btn-primary" onClick={() => go(step + 1)}>Done — next →</button>
          : <button className="btn btn-primary" onClick={onExit}>Finished</button>}
      </div>
      <Assistant recipe={r} step={step} go={go} setTimerMins={(m) => addTimer(m, "Assistant")} />
    </div>
  );
}

/* ---------- read aloud: ranked natural voices + OpenAI TTS (app/voice.ts) ---------- */
function VoicePicker() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [uri, setUri] = useState<string>("");
  useEffect(() => { loadVoices().then((v) => {
    setVoices(v.slice(0, 14));
    setUri(savedVoiceURI() ?? v[0]?.voiceURI ?? "");
  }); }, []);
  if (!voices.length) return null;
  return (
    <span className="voice-picker">
      <label className="speed">Voice
        <select value={uri} aria-label="Reading voice" onChange={(e) => {
          setUri(e.target.value); saveVoiceURI(e.target.value);
          const v = voices.find((x) => x.voiceURI === e.target.value);
          if (v) previewVoice(v);
        }}>
          {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>)}
        </select></label>
      <button type="button" className="btn" onClick={() => {
        const v = voices.find((x) => x.voiceURI === uri); if (v) previewVoice(v);
      }}>Preview voice</button>
    </span>);
}
function ListenButton({ recipe: r }: { recipe: Recipe }) {
  const [state, setState] = useState<"idle" | "playing" | "paused">("idle");
  const [rate, setRate] = useState(DEFAULT_RATE);
  useEffect(() => () => stopSpeaking(), []);
  const play = () => {
    const parts = [r.title + ".", r.summary,
      "Ingredients. " + (r.ingredientsDetail?.length
        ? r.ingredientsDetail.map((i) => `${i.amount ?? ""} ${i.name}`).join(". ")
        : r.ingredients.join(". ")),
      ...r.method.map((s, i) => `Step ${i + 1}. ${s}`)];
    setState("playing");
    const speakPart = (i: number) => {
      if (i >= parts.length) { setState("idle"); return; }
      speakText(parts[i], rate, () => speakPart(i + 1));
    };
    speakPart(0);
  };
  return (
    <span className="listen-bar">
      {state === "idle" && <button className="btn btn-listen" onClick={play}>Listen to recipe</button>}
      {state === "playing" && <button className="btn btn-listen" onClick={() => { pauseSpeaking(); setState("paused"); }}>Pause</button>}
      {state === "paused" && <button className="btn btn-listen" onClick={() => { resumeSpeaking(); setState("playing"); }}>Resume</button>}
      {state !== "idle" && <button className="btn" onClick={() => { stopSpeaking(); setState("idle"); }}>Stop</button>}
      <label className="speed">Speed
        <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Reading speed">
          <option value={0.8}>0.8×</option><option value={0.95}>0.95× natural</option>
          <option value={1.1}>1.1×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option>
        </select></label>
      <VoicePicker />
    </span>
  );
}

/* ---------- local recipe brain (works without an AI key) ---------- */
function localAnswer(qRaw: string, r: Recipe, step: number): { text: string; action?: "next" | "prev" | "repeat" | number } {
  const q = qRaw.toLowerCase();
  if (/\b(next|continue|done|finished this)\b/.test(q)) return { text: "", action: "next" };
  if (/\b(back|previous|prev)\b/.test(q)) return { text: "", action: "prev" };
  if (/\b(repeat|again|what was that)\b/.test(q)) return { text: "", action: "repeat" };
  const timer = q.match(/timer(?: for)?\s*(\d+)\s*(min|hour)/);
  if (timer) { const m = parseInt(timer[1]) * (timer[2] === "hour" ? 60 : 1);
    return { text: `Timer set for ${m} minutes.`, action: m }; }
  const detail = r.ingredientsDetail?.length ? r.ingredientsDetail : r.ingredients.map((name) => ({ amount: null, name }));
  if (/ingredient|what do i need|shopping/.test(q))
    return { text: "You'll need: " + detail.map((i) => `${i.amount ?? ""} ${i.name}`).join(", ") + "." };
  const howMuch = q.match(/how much (.+?)(?:\?|$)/);
  const needle = (howMuch?.[1] ?? q).replace(/^(the|of)\s+/, "").trim();
  const hit = detail.find((i) => needle.length > 2 && i.name.toLowerCase().includes(needle.split(" ").pop() ?? needle));
  if (hit && (howMuch || /much|amount/.test(q)))
    return { text: `${hit.name}: ${hit.amount ?? "amount not stated in the recipe"}.` };
  if (/substitut|instead of|replace|swap|no /.test(q))
    return { text: "Common swaps: butter \u2194 coconut oil, buttermilk = milk + 1 tbsp lemon juice, egg = 1 tbsp ground flax + 3 tbsp water." };
  if (/how long|time|temperature|temp|degrees|oven/.test(q)) {
    const bits = r.method.filter((s) => /\d+\s*(°|degrees|minutes|mins|hours)/i.test(s));
    return { text: (r.timeText ? `Total time: ${r.timeText}. ` : "") + (bits.length ? bits.join(" ") : "No time/temperature stated in the steps.") };
  }
  if (/step|where am i|what now/.test(q)) return { text: `Step ${step + 1} of ${r.method.length}: ${r.method[step]}` };
  return { text: `Local recipe mode \u2014 I answer from the recipe itself. Try: "next", "repeat", "how much flour?", "ingredients", or "timer 20 minutes". You're on step ${step + 1}: ${r.method[step]}` };
}

function Assistant({ recipe: r, step, go, setTimerMins }: {
  recipe: Recipe; step: number; go: (n: number) => void; setTimerMins: (m: number) => void;
}) {
  const [msgs, setMsgs] = useState<{ who: "you" | "ai"; text: string }[]>([]);
  const [input, setInput] = useState(""); const [busy, setBusy] = useState(false);
  const [aiMode, setAiMode] = useState<string | null>(null);
  const ask = async (raw: string) => {
    const q = raw.trim(); if (!q || busy) return;
    setInput(""); setMsgs((m) => [...m, { who: "you", text: q }]); setBusy(true);
    const local = localAnswer(q, r, step);
    const act = () => {
      if (local.action === "next") go(Math.min(r.method.length - 1, step + 1));
      else if (local.action === "prev") go(Math.max(0, step - 1));
      else if (typeof local.action === "number") setTimerMins(local.action);
    };
    // navigation/timer commands stay instant + local; questions try full AI first
    if (local.action === "next" || local.action === "prev" || local.action === "repeat" || typeof local.action === "number") {
      act();
      const text = local.text || (local.action === "repeat" ? r.method[step]
        : `Step ${(local.action === "next" ? Math.min(r.method.length - 1, step + 1) : Math.max(0, step - 1)) + 1}: ${r.method[local.action === "next" ? Math.min(r.method.length - 1, step + 1) : Math.max(0, step - 1)]}`);
      setMsgs((m) => [...m, { who: "ai", text }]); speakText(text, 1); setBusy(false); return;
    }
    try {
      const res = await fetch("/api/ai", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, recipe: r, step }) });
      const d = await res.json();
      if (d.configured && d.answer) {
        setAiMode(`Full AI (${d.provider})`);
        setMsgs((m) => [...m, { who: "ai", text: d.answer }]); speakText(d.answer, 1);
      } else {
        setAiMode("Local recipe mode");
        setMsgs((m) => [...m, { who: "ai", text: local.text }]); speakText(local.text, 1);
      }
    } catch {
      setMsgs((m) => [...m, { who: "ai", text: local.text }]); speakText(local.text, 1);
    }
    setBusy(false);
  };
  const mic = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setMsgs((m) => [...m, { who: "ai", text: "Voice input isn't supported in this browser — type instead, or use Chrome/Safari." }]); return; }
    const rec = new SR(); rec.lang = "en-US"; rec.interimResults = false;
    rec.onresult = (e: any) => ask(e.results[0][0].transcript);
    rec.onerror = () => setMsgs((m) => [...m, { who: "ai", text: "Didn't catch that — try again or type." }]);
    rec.start();
  };
  return (
    <section className="assistant" aria-label="Baking assistant">
      <h3>Talk me through it</h3>
      <p className="assistant-note">{aiMode ?? "Ask by voice or text — “next”, “how much flour?”, “timer 20 minutes”."}</p>
      <div className="assistant-chips">
        {["Next step", "Repeat", "Ingredients", "How long?"].map((c) => (
          <button key={c} className="btn" onClick={() => ask(c)}>{c}</button>))}
      </div>
      {msgs.length > 0 && <div className="assistant-log">
        {msgs.slice(-6).map((m, i) => <p key={i} className={m.who}><b>{m.who === "you" ? "You" : "Hub"}:</b> {m.text}</p>)}
      </div>}
      <form className="assistant-form" onSubmit={(e) => { e.preventDefault(); ask(input); }}>
        <button type="button" className="btn btn-mic" onClick={mic} aria-label="Ask by voice">Voice</button>
        <input value={input} onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about this recipe…" aria-label="Ask about this recipe" />
        <button className="btn btn-primary" type="submit" disabled={busy} aria-label={busy ? "Thinking" : "Ask"}>{busy ? <BakingTraceInline label="Thinking" /> : "Ask"}</button>
      </form>
    </section>
  );
}

/* ---------- import recipes from anywhere ---------- */
function parsePasted(text: string): { title: string; ingredients: string[]; method: string[] } {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const title = lines[0]?.slice(0, 90) ?? "Imported recipe";
  const ingAt = lines.findIndex((l) => /^ingredients?:?$/i.test(l));
  const stepAt = lines.findIndex((l) => /^(instructions?|method|directions?|steps?):?$/i.test(l));
  const looksIng = (l: string) => /^([\d½⅓⅔¼¾⅛]|[-•*])/.test(l) && l.length < 90;
  let ingredients: string[] = [], method: string[] = [];
  if (ingAt >= 0 || stepAt >= 0) {
    ingredients = lines.slice(ingAt + 1, stepAt > ingAt ? stepAt : undefined).filter((l) => !/^(ingredients?|instructions?|method):?$/i.test(l));
    method = stepAt >= 0 ? lines.slice(stepAt + 1) : [];
  } else {
    ingredients = lines.slice(1).filter(looksIng);
    method = lines.slice(1).filter((l) => !looksIng(l) && l.length > 40);
  }
  return { title, ingredients: ingredients.map((l) => l.replace(/^[-•*]\s*/, "")),
    method: method.map((l) => l.replace(/^\d+[.)]\s*/, "")) };
}

function ImportPanel({ me, updateMe, onSaved }: {
  me: Profile; updateMe: (fn: (p: Profile) => Profile) => void; onSaved: (id: number) => void;
}) {
  const [url, setUrl] = useState(""); const [paste, setPaste] = useState("");
  const [status, setStatus] = useState(""); const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<null | { title: string; creator: string; summary: string;
    ingredients: string; method: string; imageUrl: string | null; sourceUrl: string | null;
    timeText: string | null; yieldText: string | null }>(null);
  const fromUrl = async () => {
    setBusy(true); setStatus("Fetching…");
    try {
      const res = await fetch("/api/import", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }) });
      const d = await res.json();
      if (!res.ok) { setStatus(d.error ?? "Import failed — paste the text below instead."); setBusy(false); return; }
      const r = d.recipe;
      const parsed = r.ingredients.length || r.method.length ? null : parsePasted(r.rawText || "");
      setDraft({ title: r.title, creator: r.creator, summary: r.summary ?? "",
        ingredients: (r.ingredients.length ? r.ingredients : parsed?.ingredients ?? []).join("\n"),
        method: (r.method.length ? r.method : parsed?.method ?? []).join("\n"),
        imageUrl: r.imageUrl, sourceUrl: r.sourceUrl, timeText: r.timeText, yieldText: r.yieldText });
      setStatus(d.structured ? "✓ Found a structured recipe — check it over, then save."
        : "No structured recipe on that page — I prefilled what I could; edit before saving.");
    } catch { setStatus("Couldn't fetch that link — paste the caption/text below instead."); }
    setBusy(false);
  };
  const fromPaste = () => {
    const p = parsePasted(paste);
    setDraft({ title: p.title, creator: "Imported by " + me.name, summary: "",
      ingredients: p.ingredients.join("\n"), method: p.method.join("\n"),
      imageUrl: null, sourceUrl: url || null, timeText: null, yieldText: null });
    setStatus("✓ Parsed — check it over, then save.");
  };
  const save = () => {
    if (!draft) return;
    const id = Date.now();
    const ings = draft.ingredients.split("\n").map((l) => l.trim()).filter(Boolean);
    const recipe: Recipe = {
      id, title: draft.title || "Imported recipe", creator: draft.creator || "Imported",
      category: "imported", summary: draft.summary, tags: ["imported"],
      ingredients: ings,
      ingredientsDetail: ings.map((line) => {
        const m = line.match(/^([\d½⅓⅔¼¾⅛][\d\s/½⅓⅔¼¾⅛.]*\s*(?:cups?|tbsp|tsp|tablespoons?|teaspoons?|g|kg|ml|oz|lb|pinch|cloves?|cans?|sticks?)?)\s+(.+)$/i);
        return m ? { amount: m[1].trim(), name: m[2].trim() } : { amount: null, name: line };
      }),
      method: draft.method.split("\n").map((l) => l.trim()).filter(Boolean),
      notes: null, yieldText: draft.yieldText, timeText: draft.timeText,
      sourceUrl: draft.sourceUrl, embedUrl: null, featured: false,
      groupLabel: null, variantNote: null, extractionSource: "import", sortOrder: 999,
      imageUrl: draft.imageUrl, imported: true,
    };
    updateMe((p) => ({ ...p, imported: [...(p.imported ?? []), recipe] }));
    onSaved(id);
  };
  return (
    <section className="import-panel">
      <h2>Import a recipe</h2>
      <p className="sub">From anywhere — a recipe site, Substack, or an Instagram reel. Link first; if the site blocks fetching (Instagram often does), paste the caption instead. Imported recipes get baking mode, read-aloud and the assistant too.</p>
      <div className="import-row">
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste a recipe / reel / Substack link…" aria-label="Recipe link" />
        <button className="btn btn-primary" onClick={fromUrl} disabled={busy || !url.trim()}>{busy ? <><BakingTraceInline label="Fetching recipe" /> Fetching</> : "Import from link"}</button>
      </div>
      <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={6}
        placeholder={"…or paste the caption / recipe text here.\nTip: lines under “Ingredients” and “Instructions” parse best."}
        aria-label="Paste recipe text" />
      <div className="import-row">
        <button className="btn" onClick={fromPaste} disabled={!paste.trim()}>Parse pasted text</button>
        <label className="btn upload-label">Import from photo
          <input type="file" accept="image/*" hidden onChange={async (e) => {
            const f = e.target.files?.[0]; if (!f) return;
            setBusy(true); setStatus("Reading photo…");
            const dataUrl = await new Promise<string>((res) => { const rd = new FileReader();
              rd.onload = () => res(String(rd.result)); rd.readAsDataURL(f); });
            try {
              const res = await fetch("/api/import-photo", { method: "POST",
                headers: { "content-type": "application/json" }, body: JSON.stringify({ imageDataUrl: dataUrl }) });
              const d = await res.json();
              if (d.configured && d.recipe) {
                setDraft({ title: d.recipe.title ?? "", creator: "Photo import", summary: d.recipe.summary ?? "",
                  ingredients: (d.recipe.ingredients ?? []).join("\n"), method: (d.recipe.method ?? []).join("\n"),
                  imageUrl: null, sourceUrl: null, timeText: d.recipe.timeText ?? null, yieldText: d.recipe.yieldText ?? null });
                setStatus("✓ Read from photo — check it over, then save.");
              } else setStatus(d.hint ?? d.error ?? "Photo import unavailable — paste the text instead.");
            } catch { setStatus("Photo import failed — paste the text instead."); }
            setBusy(false);
          }} /></label>
        <button className="btn" onClick={() => setDraft({ title: "", creator: "Imported by " + me.name, summary: "",
          ingredients: "", method: "", imageUrl: null, sourceUrl: null, timeText: null, yieldText: null })}>Write one manually</button>
      </div>
      {status && <p className="import-status" role="status">{busy && <BakingTraceInline label={status} />}{status}</p>}
      {draft && (
        <div className="import-draft">
          <h3>Preview — edit anything</h3>
          {draft.imageUrl && /* eslint-disable-next-line @next/next/no-img-element */
            <img src={draft.imageUrl} alt="" className="import-img" />}
          <label>Title<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Creator / source<input value={draft.creator} onChange={(e) => setDraft({ ...draft, creator: e.target.value })} /></label>
          <label>Summary<textarea rows={2} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} /></label>
          <label>Ingredients (one per line)<textarea rows={8} value={draft.ingredients}
            onChange={(e) => setDraft({ ...draft, ingredients: e.target.value })} /></label>
          <label>Method (one step per line)<textarea rows={8} value={draft.method}
            onChange={(e) => setDraft({ ...draft, method: e.target.value })} /></label>
          <button className="btn btn-primary btn-bake" onClick={save} disabled={!draft.title.trim()}>Save to Baking Hub</button>
        </div>)}
      {(me.imported?.length ?? 0) > 0 && (
        <p className="import-status">You have {me.imported!.length} imported recipe{me.imported!.length === 1 ? "" : "s"} — they show in the grid with an “Imported” badge, saved to your profile.</p>)}
    </section>
  );
}

function PantrySheet({ data, me, updateMe, onClose }: { data: BoardData; me: Profile; updateMe: (fn: (p: Profile) => Profile) => void; onClose: () => void }) {
  const [custom, setCustom] = useState("");
  const all = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of data.recipes) for (const i of new Set(r.ingredients.map(cleanIngredient)))
      counts.set(i, (counts.get(i) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80);
  }, [data]);
  const toggle = (ing: string) => updateMe((p) => ({
    ...p, pantry: p.pantry.map(cleanIngredient).includes(ing)
      ? p.pantry.filter((x) => cleanIngredient(x) !== ing) : [...p.pantry, ing] }));
  return (
    <Backdrop onClose={onClose}><div className="sheet">
      <button className="btn" onClick={onClose}>← Back</button>
      <h2 style={{ fontFamily: "Fraunces,serif" }}>{me.name}&apos;s pantry</h2>
      <p>Tap what you have at home — cards update with what you still need to get. ({me.pantry.length} items)</p>
      <div className="variant-row">{all.map(([ing, n]) => (
        <button key={ing} className={me.pantry.map(cleanIngredient).includes(ing) ? "on" : ""} onClick={() => toggle(ing)}>
          {ing} <span style={{ opacity: .65 }}>{n}</span></button>))}</div>
      <form onSubmit={(e) => { e.preventDefault(); if (custom.trim()) { toggle(cleanIngredient(custom)); setCustom(""); } }}
        style={{ display: "flex", gap: 8 }}>
        <input type="text" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Add ingredient…"
          style={{ flex: 1, borderRadius: 999, border: "1px solid var(--line,#e8d9c4)", padding: "10px 16px" }} />
        <button className="btn btn-primary" type="submit">Add</button>
      </form>
    </div></Backdrop>
  );
}

function ProfileSheet({ db, setDb, data, cloud, loggedIn, onLogIn, onLogOut, onClose, onOpen }: {
  db: ProfileDB; setDb: (db: ProfileDB) => void; data: BoardData; cloud: boolean;
  loggedIn: boolean; onLogIn: (id: string) => void; onLogOut: () => void;
  onClose: () => void; onOpen: (id: number) => void;
}) {
  const [name, setName] = useState("");
  const me = db.profiles.find((p) => p.id === db.activeId) ?? db.profiles[0];
  const add = () => {
    if (!name.trim()) return;
    const p: Profile = { id: `p${Date.now()}`, name: name.trim(), emoji: "",
      pantry: [], favs: [], done: {}, ratings: {}, photos: {} };
    setDb({ activeId: p.id, profiles: [...db.profiles, p] }); setName("");
    onLogIn(p.id);
  };
  const doneCount = Object.keys(me.done).length;
  const photoCount = Object.values(me.photos).flat().length;
  const rated = Object.values(me.ratings).filter((r) => r.stars > 0);
  const avgRating = rated.length ? (rated.reduce((a, r) => a + r.stars, 0) / rated.length).toFixed(1) : "—";
  const bakes = Object.entries(me.done)
    .map(([id, date]) => ({ date, recipe: data.recipes.find((x) => x.id === Number(id)) }))
    .filter((b) => b.recipe)
    .sort((a, b) => b.date.localeCompare(a.date));
  const stats: [string | number, string][] = [
    [doneCount, doneCount === 1 ? "recipe done" : "recipes done"],
    [me.favs.length, "favorites"],
    [avgRating, rated.length ? `avg. rating · ${rated.length} rated` : "avg. rating"],
    [photoCount, "bake photos"],
    [me.pantry.length, "pantry items"],
  ];
  return (
    <Backdrop onClose={onClose}><div className="sheet account-sheet">
      <div className="account-top">
        <button className="btn" onClick={onClose}>← Back</button>
        <span className="account-top-actions">
          <span className="account-sync">{cloud ? "Synced to Neon" : "On this device"}</span>
          {loggedIn && <button className="btn" onClick={onLogOut}>Log out</button>}
        </span>
      </div>

      <header className="account-header">
        <span className="account-avatar" aria-hidden="true">{me.name.trim().charAt(0).toUpperCase() || "B"}</span>
        <div className="account-id">
          <p className="eyebrow">{loggedIn ? "Baking Hub account" : "Log in to Baking Hub"}</p>
          <h2>{loggedIn ? me.name : "Who is baking?"}</h2>
          <p className="account-sub">
            {!loggedIn
              ? "Pick your baker profile to log in. Named profiles only — no password, so anyone with this link can switch. Your pantry, favorites, ratings and extractor queue are saved per baker."
              : doneCount === 0
              ? "No bakes checked off yet — your first one starts the streak."
              : `${doneCount} ${doneCount === 1 ? "bake" : "bakes"} done · ${me.favs.length} favorites saved`}
            {" · "}{cloud
              ? "Pantry, ratings and photos sync across devices. Named profile, no password yet."
              : "Saved on this device only, no password yet."}
          </p>
        </div>
      </header>

      <dl className="account-stats" aria-label={`${me.name}'s baking stats`}>
        {stats.map(([value, label]) => (
          <div className="account-stat" key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>

      <section className="account-section" aria-labelledby="account-bakers">
        <div className="account-section-head">
          <h3 id="account-bakers">Bakers</h3>
          <span>{loggedIn ? "Switch account" : "Tap a baker to log in"}</span>
        </div>
        <div className="account-bakers">
          {db.profiles.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === me.id}
              className={`account-baker${p.id === me.id ? " on" : ""}`}
              onClick={() => onLogIn(p.id)}>
              <span className="monogram" aria-hidden="true">{p.name.trim().charAt(0).toUpperCase()}</span>
              <span className="account-baker-name">{p.name}</span>
              <span className="account-baker-meta">{Object.keys(p.done).length} done{loggedIn && p.id === me.id ? " · logged in" : " · log in"}</span>
            </button>
          ))}
        </div>
        <form className="account-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <label className="sr-only" htmlFor="new-baker-name">New baker name</label>
          <input id="new-baker-name" type="text" value={name} onChange={(e) => setName(e.target.value)}
            placeholder="New baker name" autoComplete="off" />
          <button className="btn btn-primary" type="submit" disabled={!name.trim()}>Add baker</button>
        </form>
      </section>

      <section className="account-section" aria-labelledby="account-bakes">
        <div className="account-section-head">
          <h3 id="account-bakes">{me.name}&apos;s bakes</h3>
          <span>{bakes.length ? "Most recent first" : "Nothing here yet"}</span>
        </div>
        {bakes.length ? (
          <ul className="account-bakes">
            {bakes.map(({ date, recipe }) => (
              <li key={recipe!.id}>
                <button type="button" onClick={() => onOpen(recipe!.id)}>
                  <span className="account-bake-title">{recipe!.title}</span>
                  <span className="account-bake-meta">
                    {me.ratings[recipe!.id]?.stars ? `${me.ratings[recipe!.id].stars} / 5 · ` : ""}{date}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="account-empty">Nothing checked off yet. Open a recipe, bake it, and tap
            “I&apos;ve made this” — it will show up here with the date.</p>
        )}
      </section>

      <details className="account-settings settings-note">
        <summary>Settings / setup</summary>
        <p>One <b>OpenAI API key</b> unlocks full AI: recipe Q&amp;A and substitutions, voice
          walkthrough, nicer read-aloud, reel transcription, and photo import. Add it in
          <b> Vercel → your project → Settings → Environment Variables</b> as
          <code> OPENAI_API_KEY</code> (server-only), then redeploy. Never paste the key in chat
          or in this page. Without it, everything still works in local recipe mode.</p>
        <p>Neon database: {cloud ? "connected." : "not connected yet — profiles are device-local until DATABASE_URL is set in Vercel."}</p>
        <p>Roadmap (not built yet): meal planning / calendar, cook-together sharing, grocery delivery handoff.</p>
      </details>

      {db.profiles.length > 1 && (
        <div className="account-danger">
          <div>
            <h3>Delete this profile</h3>
            <p>Removes {me.name}&apos;s pantry, favorites, ratings and photos. This cannot be undone.</p>
          </div>
          <button className="btn account-delete" type="button" onClick={() => {
            if (!window.confirm(`Delete ${me.name}'s profile? This cannot be undone.`)) return;
            const profiles = db.profiles.filter((p) => p.id !== me.id);
            setDb({ profiles, activeId: profiles[0].id });
          }}>Delete profile</button>
        </div>
      )}
    </div></Backdrop>
  );
}

/* ---------- extractor queue (Crystal processes every 3 hours) ---------- */
type QueueItem = {
  id: string; url: string | null; text: string | null; photoUrl: string | null;
  notes: string; submittedByName: string;
  status: "pending" | "processing" | "done" | "failed";
  resultRecipe: Recipe | null; error: string | null; createdAt: string;
};

function ExtractorPanel({ me, loggedIn, onRequireLogin, onOpen, onExtracted }: {
  me: Profile; loggedIn: boolean; onRequireLogin: () => void;
  onOpen: (id: number) => void; onExtracted: (recipes: Recipe[]) => void;
}) {
  const [url, setUrl] = useState(""); const [text, setText] = useState("");
  const [photoUrl, setPhotoUrl] = useState(""); const [notes, setNotes] = useState("");
  const [items, setItems] = useState<QueueItem[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false); const [status, setStatus] = useState("");

  const refresh = async () => {
    try {
      const d = await (await fetch("/api/extractor")).json();
      setConfigured(Boolean(d.configured));
      setItems(d.items ?? []);
      if (d.configured) onExtracted(d.recipes ?? []);
    } catch { setConfigured(false); }
  };
  useEffect(() => { refresh(); }, []); // eslint-disable-line

  const submit = async () => {
    setBusy(true); setStatus("");
    try {
      const res = await fetch("/api/extractor", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: url.trim() || undefined, text: text.trim() || undefined,
          photoUrl: photoUrl.trim() || undefined, notes: notes.trim() || undefined,
          profileId: me.id, profileName: me.name }) });
      const d = await res.json();
      if (!res.ok) { setStatus(d.error ?? "Could not queue that — check the link and try again."); }
      else {
        setStatus(d.message ?? "Queued. Crystal checks the extractor queue every 3 hours; the recipe will appear in Recipes when it is done.");
        setUrl(""); setText(""); setPhotoUrl(""); setNotes("");
        await refresh();
      }
    } catch { setStatus("Could not reach the queue — try again in a moment."); }
    setBusy(false);
  };

  return (
    <section className="extractor-panel">
      <div className="section-head techniques-head">
        <h2>Extractor</h2>
        <p>Paste a reel, recipe link, caption text, or photo link. It goes into
          {` ${me.name}'s`} queue and Crystal extracts it into a full Baking Hub
          recipe — checked every 3 hours, then it appears in Recipes.</p>
      </div>

      <div className="extractor-form">
        <label>Reel or recipe link
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.instagram.com/reel/…" autoComplete="off" /></label>
        <label>Or paste the caption / recipe text
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)}
            placeholder="Paste the full caption here if the link is private or blocked" /></label>
        <label>Photo link (optional)
          <input type="url" value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)}
            placeholder="https://… link to a photo of the recipe" autoComplete="off" /></label>
        <label>Notes for Crystal (optional)
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. make it eggless, this is a technique not a recipe" /></label>
        <div className="import-row">
          <button className="btn btn-primary" onClick={() => loggedIn ? submit() : onRequireLogin()}
            disabled={busy || configured === false || (loggedIn && !url.trim() && !text.trim() && !photoUrl.trim())}>
            {busy ? <><BakingTraceInline label="Queueing" /> Queueing</> : loggedIn ? "Add to extractor queue" : "Log in to use the extractor"}</button>
          <button className="btn" onClick={refresh} disabled={busy}>Refresh queue</button>
        </div>
        {configured === false && <p className="import-status" role="status">
          The queue needs Neon connected (DATABASE_URL in Vercel) before it can save submissions.</p>}
        {status && <p className="import-status" role="status">{busy && <BakingTraceInline label={status} />}{status}</p>}
      </div>

      <div className="account-section-head extractor-queue-head">
        <h3>Queue</h3><span>{items.length ? `${items.length} submitted` : "Nothing queued yet"}</span>
      </div>
      {items.length ? (
        <ul className="extractor-queue">
          {items.map((item) => (
            <li key={item.id} className="extractor-item">
              <span className={`queue-status queue-${item.status}`}>{item.status}</span>
              <span className="extractor-item-main">
                {item.status === "done" && item.resultRecipe
                  ? <button type="button" className="extractor-done-link"
                      onClick={() => onOpen(item.resultRecipe!.id)}>{item.resultRecipe.title}</button>
                  : <span className="extractor-item-title">
                      {item.url ?? item.photoUrl ?? (item.text ? item.text.slice(0, 90) : "Untitled submission")}</span>}
                <span className="extractor-item-meta">
                  {item.submittedByName} · {new Date(item.createdAt).toLocaleDateString()}
                  {item.notes ? ` · ${item.notes}` : ""}
                  {item.status === "failed" && item.error ? ` · ${item.error}` : ""}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="account-empty">Nothing in the queue. Paste a reel above and it will
          show here as pending until Crystal extracts it.</p>
      )}
    </section>
  );
}
