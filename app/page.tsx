"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BoardData, Profile, ProfileDB, Recipe } from "@/lib/types";
import BakingIcons from "./BakingIcons";
import { cleanIngredient, displayIngredient, missingIngredients, scaleAmount } from "@/lib/ingredients";

const KEY = "bakingProfilesV1"; // same key as vanilla site: existing local profiles carry over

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
  const [view, setView] = useState<"recipes" | "import" | "watch">("recipes");
  const [catOpen, setCatOpen] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [cloud, setCloud] = useState(false);

  useEffect(() => {
    Promise.all(["/data-a.json", "/data-b.json"].map((u) => fetch(u).then((r) => r.json())))
      .then(([a, b]) => {
        const d: BoardData = { recipes: [...a.recipes, ...b.recipes], ideas: b.ideas, pantry: b.pantry };
        setData(d); setDb(loadDB(d.pantry ?? []));
      });
  }, []);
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

  const me: Profile | undefined = db?.profiles.find((p) => p.id === db.activeId) ?? db?.profiles[0];
  const pantry = useMemo(() => new Set(me?.pantry ?? []), [me]);
  const updateMe = (fn: (p: Profile) => Profile) =>
    setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) => (p.id === me?.id ? fn(p) : p)) }));

  const allRecipes = useMemo(() => [...(data?.recipes ?? []), ...(me?.imported ?? [])], [data, me]);
  const groups = useMemo(() => {
    if (!data || !me) return [];
    const query = q.toLowerCase();
    const list = allRecipes.filter((r) =>
      (cat === "All" || r.category === cat) && (!tag || r.tags.includes(tag)) &&
      (!favOnly || me.favs.includes(r.id)) && (!doneOnly || me.done[r.id]) &&
      (!query || `${r.title} ${r.creator} ${r.tags.join(" ")} ${r.summary}`.toLowerCase().includes(query)));
    const m = new Map<string, Recipe[]>();
    for (const r of list) { const k = r.groupLabel || r.title; m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.values()];
  }, [data, me, q, cat, tag, favOnly, doneOnly, allRecipes]);

  if (!data || !db || !me) return <main className="loading"><p className="eyebrow">Baking Hub</p><p>Loading your recipes…</p></main>;
  const cats = ["All", ...new Set(allRecipes.map((r) => r.category))];
  const tags = [...new Set(allRecipes.flatMap((r) => r.tags))].slice(0, 24);
  const open = allRecipes.find((r) => r.id === openId) ?? null;
  const bakeToday = () => {
    const scored = allRecipes.map((r) => ({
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
        <p className="sub">{allRecipes.length} recipes — tiramisus, brown butter cookies, cakes &amp; more. Open any card for the full recipe, check your pantry, or let fate pick today&apos;s bake.</p>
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
                const inCat = c === "All" ? allRecipes : allRecipes.filter((r) => r.category === c);
                const preview = inCat.find((r) => r.imageUrl) ?? inCat[0];
                return (
                  <button key={c} role="menuitem" className={`cat-item${c === cat ? " on" : ""}`}
                    onClick={() => { setCat(c); setCatOpen(false); if (view === "import") setView("recipes"); }}>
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
          </nav>
        </div>
        <nav aria-label="Your stuff" className="toolbar-actions">
          <button onClick={() => setSheet("pantry")}>Pantry ({me.pantry.length})</button>
          <button className={favOnly ? "on" : ""} onClick={() => setFavOnly(!favOnly)}><HeartIcon filled={favOnly} /> Favorites</button>
          <button className={doneOnly ? "on" : ""} onClick={() => setDoneOnly(!doneOnly)}>✓ Done</button>
          <button className={showTags ? "on" : ""} onClick={() => setShowTags(!showTags)}>{showTags ? "Hide filters" : "More filters"}</button>
          <button onClick={() => setSheet("profile")}><span className="monogram">{me.name.charAt(0)}</span> {me.name} · bakers</button>
        </nav>
        {showTags && <nav aria-label="Tags">{tags.map((t) => (
          <button key={t} className={t === tag ? "on" : ""} onClick={() => setTag(tag === t ? "" : t)}>{t}</button>))}</nav>}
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
        {view === "import" ? (
          <ImportPanel me={me} updateMe={updateMe}
            onSaved={(id) => { setView("recipes"); setOpenId(id); }} />
        ) : view === "watch" ? (
          <WatchFeed groups={groups} pantry={pantry} onOpen={setOpenId} onClearFilters={clearFilters} />
        ) : (<>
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
      {sheet === "profile" && <ProfileSheet db={db} setDb={setDb} data={data} cloud={cloud} onClose={() => setSheet(null)} onOpen={(id) => { setSheet(null); setOpenId(id); }} />}
    </>
  );
}


/** Reel-style vertical snap feed. Real Instagram embeds (no fake video);
 *  only the reel in view (and its neighbours) load their iframe.
 *  Hover reveals summary + tags; click opens the recipe. */
function WatchFeed({ groups, pantry, onOpen, onClearFilters }: {
  groups: Recipe[][]; pantry: Set<string>; onOpen: (id: number) => void; onClearFilters: () => void;
}) {
  const items = groups.map((g) => g[0]);
  const [active, setActive] = useState(0);
  const [revealed, setRevealed] = useState<number | null>(null);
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
      <p className="count">Watch · {items.length} reels · scroll, hover or tap for tags, tap again to open the recipe</p>
      <div className="watch-feed" ref={feedRef}>
        {items.map((r, i) => {
          const miss = missingIngredients(r.ingredients, pantry);
          const near = Math.abs(i - active) <= 1;
          return (
            <article key={r.id} data-i={i} className={`reel${i === active ? " active" : ""}${revealed === r.id ? " revealed" : ""}`}
              onClick={() => {
                // Touch: first tap reveals summary/tags, second tap opens.
                if (window.matchMedia("(hover: none)").matches && revealed !== r.id) { setRevealed(r.id); return; }
                onOpen(r.id);
              }} tabIndex={0} role="button" aria-label={`Open ${r.title}`} aria-expanded={revealed === r.id}
              onKeyDown={(e) => { if (e.key === "Enter") onOpen(r.id); }}>
              <div className="reel-media">
                {r.imageUrl
                  ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.imageUrl} alt="" />
                  : r.embedUrl && near
                    ? <iframe src={r.embedUrl} title={r.title} loading="lazy" scrolling="no" tabIndex={-1} />
                    : <span className="media-initial">{r.title.charAt(0)}</span>}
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
  return (
    <article className="card" onClick={onOpen} tabIndex={0} role="button" aria-label={r.title}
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
        <span className="media-fade" aria-hidden="true" />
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
                    <button className="copy-btn" onClick={() => {
                      const blob = new Blob([`${r.title} — grocery list\n` + miss.map((m) => `- ${m}`).join("\n")], { type: "text/plain" });
                      const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
                      a.download = "grocery-list.txt"; a.click(); URL.revokeObjectURL(a.href);
                    }}>Download .txt</button>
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
  const [autoRead, setAutoRead] = useState(false); const [rate, setRate] = useState(1);
  useEffect(() => {
    (navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<{ release: () => void }> } })
      .wakeLock?.request("screen").then((w) => { wake.current = w; }).catch(() => {});
    return () => { wake.current?.release(); speechSynthesis?.cancel(); };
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
    if (autoRead) speakText(`Step ${n + 1}. ${r.method[n]}`, rate); else speechSynthesis?.cancel(); };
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
          <option value={0.8}>0.8×</option><option value={1}>1×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option>
        </select></label>
        {step < r.method.length - 1
          ? <button className="btn btn-primary" onClick={() => go(step + 1)}>Done — next →</button>
          : <button className="btn btn-primary" onClick={onExit}>Finished</button>}
      </div>
      <Assistant recipe={r} step={step} go={go} setTimerMins={(m) => addTimer(m, "Assistant")} />
    </div>
  );
}

/* ---------- read aloud (Web Speech API) ---------- */
function speakText(text: string, rate: number, onEnd?: () => void) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.rate = rate;
    if (onEnd) u.onend = onEnd;
    speechSynthesis.speak(u);
  } catch { onEnd?.(); }
}
function ListenButton({ recipe: r }: { recipe: Recipe }) {
  const [state, setState] = useState<"idle" | "playing" | "paused">("idle");
  const [rate, setRate] = useState(1);
  useEffect(() => () => { try { speechSynthesis.cancel(); } catch { /* noop */ } }, []);
  const play = () => {
    const parts = [r.title + ".", r.summary,
      "Ingredients. " + (r.ingredientsDetail?.length
        ? r.ingredientsDetail.map((i) => `${i.amount ?? ""} ${i.name}`).join(". ")
        : r.ingredients.join(". ")),
      ...r.method.map((s, i) => `Step ${i + 1}. ${s}`)];
    try {
      speechSynthesis.cancel();
      parts.forEach((t, i) => {
        const u = new SpeechSynthesisUtterance(t); u.rate = rate;
        if (i === parts.length - 1) u.onend = () => setState("idle");
        speechSynthesis.speak(u);
      });
      setState("playing");
    } catch { setState("idle"); }
  };
  return (
    <span className="listen-bar">
      {state === "idle" && <button className="btn btn-listen" onClick={play}>Listen to recipe</button>}
      {state === "playing" && <button className="btn btn-listen" onClick={() => { speechSynthesis.pause(); setState("paused"); }}>Pause</button>}
      {state === "paused" && <button className="btn btn-listen" onClick={() => { speechSynthesis.resume(); setState("playing"); }}>Resume</button>}
      {state !== "idle" && <button className="btn" onClick={() => { speechSynthesis.cancel(); setState("idle"); }}>Stop</button>}
      <label className="speed">Speed
        <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Reading speed">
          <option value={0.8}>0.8×</option><option value={1}>1×</option>
          <option value={1.25}>1.25×</option><option value={1.5}>1.5×</option>
        </select></label>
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
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "…" : "Ask"}</button>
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
        <button className="btn btn-primary" onClick={fromUrl} disabled={busy || !url.trim()}>{busy ? "Fetching…" : "Import from link"}</button>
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
      {status && <p className="import-status" role="status">{status}</p>}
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

function ProfileSheet({ db, setDb, data, cloud, onClose, onOpen }: {
  db: ProfileDB; setDb: (db: ProfileDB) => void; data: BoardData; cloud: boolean; onClose: () => void; onOpen: (id: number) => void;
}) {
  const [name, setName] = useState("");
  const me = db.profiles.find((p) => p.id === db.activeId) ?? db.profiles[0];
  const add = () => {
    if (!name.trim()) return;
    const p: Profile = { id: `p${Date.now()}`, name: name.trim(), emoji: "",
      pantry: [], favs: [], done: {}, ratings: {}, photos: {} };
    setDb({ activeId: p.id, profiles: [...db.profiles, p] }); setName("");
  };
  return (
    <Backdrop onClose={onClose}><div className="sheet">
      <button className="btn" onClick={onClose}>← Back</button>
      <h2>Bakers</h2>
      <p style={{ fontSize: ".92rem", opacity: .8 }}>{cloud ? "Synced to Neon — pantry, done, ratings, reviews and photos are shared across devices. Named profiles, no password yet." : "Profiles are device-local until Neon is connected — no password, not shared across phones yet."}</p>
      <div className="variant-row">{db.profiles.map((p) => (
        <button key={p.id} className={p.id === me.id ? "on" : ""} onClick={() => setDb({ ...db, activeId: p.id })}>
          <span className="monogram">{p.name.charAt(0)}</span> {p.name} · {Object.keys(p.done).length} done</button>))}</div>
      <form onSubmit={(e) => { e.preventDefault(); add(); }} style={{ display: "flex", gap: 8 }}>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="New baker name…"
          style={{ flex: 1, borderRadius: 999, border: "1px solid var(--line,#e8d9c4)", padding: "10px 16px" }} />
        <button className="btn btn-primary" type="submit">Add baker</button>
      </form>
      <div className="profile-grid">
        <div className="stat"><b>{Object.keys(me.done).length}</b>recipes done</div>
        <div className="stat"><b>{me.favs.length}</b>favorites</div>
        <div className="stat"><b>{Object.keys(me.ratings).length}</b>rated</div>
        <div className="stat"><b>{Object.values(me.photos).flat().length}</b>bake photos</div>
        <div className="stat"><b>{me.pantry.length}</b>pantry items</div>
      </div>
      <details className="local-note settings-note">
        <summary><b>Settings / setup</b></summary>
        <p style={{ margin: "8px 0" }}>One <b>OpenAI API key</b> unlocks full AI: recipe Q&amp;A + substitutions, voice walkthrough, nicer read-aloud, reel transcription, and photo import. Add it in <b>Vercel → your project → Settings → Environment Variables</b> as <code>OPENAI_API_KEY</code> (server-only), then redeploy. Never paste the key in chat or in this page. Without it, everything still works in local recipe mode.</p>
        <p style={{ margin: "8px 0" }}>Neon database: {cloud ? "connected ✓" : "not connected yet — profiles are device-local until DATABASE_URL is set in Vercel."}</p>
        <p style={{ margin: "8px 0 0" }}>Roadmap (not built yet): meal planning / calendar, cook-together sharing, grocery delivery handoff.</p>
      </details>
      <h3 style={{ fontFamily: "Fraunces,serif" }}>✓ {me.name}&apos;s bakes</h3>
      {Object.entries(me.done).map(([id, date]) => {
        const r = data.recipes.find((x) => x.id === Number(id)); if (!r) return null;
        return <p key={id}><button className="btn" onClick={() => onOpen(r.id)}>{r.title}</button> <span style={{ opacity: .7 }}>{date}</span></p>;
      })}
      {!Object.keys(me.done).length && <p>Nothing checked off yet — bake something!</p>}
      {db.profiles.length > 1 && (
        <button className="btn" style={{ marginTop: 16 }} onClick={() => {
          const profiles = db.profiles.filter((p) => p.id !== me.id);
          setDb({ profiles, activeId: profiles[0].id });
        }}>Delete {me.name}&apos;s profile</button>)}
    </div></Backdrop>
  );
}
