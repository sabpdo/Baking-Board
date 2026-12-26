"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BoardData, Profile, ProfileDB, Recipe } from "@/lib/types";
import { cleanIngredient, displayIngredient, missingIngredients, scaleAmount } from "@/lib/ingredients";

const EMOJIS = ["🍰", "🧁", "🍪", "🥐", "🍮", "🍩", "🎂", "🥧"];
const CAT_EMOJI: Record<string, string> = { tiramisu: "🍮", cookies: "🍪", cakes: "🍰", breads: "🍞", techniques: "🧁", savory: "🥐" };
const KEY = "bakingProfilesV1"; // same key as vanilla site: existing local profiles carry over

function loadDB(defaultPantry: string[]): ProfileDB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { const db = JSON.parse(raw) as ProfileDB; if (db.profiles?.length) return db; }
  } catch { /* fresh */ }
  return { activeId: "p1", profiles: [{ id: "p1", name: "Sabrina", emoji: "🍰", pantry: defaultPantry, favs: [], done: {}, ratings: {}, photos: {} }] };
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
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpenId(null); setSheet(null); } };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  }, []);

  const me: Profile | undefined = db?.profiles.find((p) => p.id === db.activeId) ?? db?.profiles[0];
  const pantry = useMemo(() => new Set(me?.pantry ?? []), [me]);
  const updateMe = (fn: (p: Profile) => Profile) =>
    setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) => (p.id === me?.id ? fn(p) : p)) }));

  const groups = useMemo(() => {
    if (!data || !me) return [];
    const query = q.toLowerCase();
    const list = data.recipes.filter((r) =>
      (cat === "All" || r.category === cat) && (!tag || r.tags.includes(tag)) &&
      (!favOnly || me.favs.includes(r.id)) && (!doneOnly || me.done[r.id]) &&
      (!query || `${r.title} ${r.creator} ${r.tags.join(" ")} ${r.summary}`.toLowerCase().includes(query)));
    const m = new Map<string, Recipe[]>();
    for (const r of list) { const k = r.groupLabel || r.title; m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m.values()];
  }, [data, me, q, cat, tag, favOnly, doneOnly]);

  if (!data || !db || !me) return <main style={{ padding: 40 }}><p>Loading your saves…</p></main>;
  const cats = ["All", ...new Set(data.recipes.map((r) => r.category))];
  const tags = [...new Set(data.recipes.flatMap((r) => r.tags))].slice(0, 24);
  const open = data.recipes.find((r) => r.id === openId) ?? null;
  const bakeToday = () => {
    const scored = data.recipes.map((r) => ({
      r, s: (me.favs.includes(r.id) ? 3 : 0) + (me.done[r.id] ? -4 : 0)
        - missingIngredients(r.ingredients, pantry).length + Math.random() * 4,
    })).sort((a, b) => b.s - a.s);
    setPick(scored[0].r); window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <>
      <header className="hero"><div className="hero-inner">
        <p className="eyebrow">Sabrina&apos;s saved recipes · from Instagram</p>
        <h1>The Baking<br /><em>Inspiration Board</em></h1>
        <p className="sub">{data.recipes.length} saved recipes — tiramisus, brown butter cookies, cakes &amp; more. Tap any card for the full recipe, check your pantry, or let fate pick today&apos;s bake.</p>
        <div className="bar">
          <label className="search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" placeholder="Search flavor, creator, recipe…" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <button className="btn btn-primary" onClick={bakeToday}>🎲 Bake today</button>
          <button className="btn" onClick={() => setSheet("pantry")}>🧺 Pantry</button>
          <button className={`btn${favOnly ? " on" : ""}`} onClick={() => setFavOnly(!favOnly)}>♥ Favorites</button>
          <button className={`btn${doneOnly ? " on" : ""}`} onClick={() => setDoneOnly(!doneOnly)}>✓ Done</button>
          <button className="btn btn-profile" onClick={() => setSheet("profile")}>{me.emoji} {me.name}</button>
        </div>
      </div></header>

      <div className="toolbar"><div className="toolbar-inner">
        <nav aria-label="Categories">{cats.map((c) => (
          <button key={c} className={c === cat ? "on" : ""} onClick={() => setCat(c)}>
            {CAT_EMOJI[c] ? `${CAT_EMOJI[c]} ` : ""}{c === "All" ? "All recipes" : c[0].toUpperCase() + c.slice(1)}
            <span className="n">{c === "All" ? data.recipes.length : data.recipes.filter((r) => r.category === c).length}</span>
          </button>))}</nav>
        <nav aria-label="Tags">{tags.map((t) => (
          <button key={t} className={t === tag ? "on" : ""} onClick={() => setTag(tag === t ? "" : t)}>{t}</button>))}</nav>
      </div></div>

      <main>
        {pick && (
          <section className="pick-card" onClick={() => setOpenId(pick.id)}>
            <p className="eyebrow">🎲 Bake today</p><h2>{pick.title}</h2>
            <p>{pick.summary}</p>
            <span className="need">{missingIngredients(pick.ingredients, pantry).length
              ? `Need to get: ${missingIngredients(pick.ingredients, pantry).join(", ")}` : "✓ You have everything"}</span>
          </section>)}
        <p className="count">{groups.length} recipe{groups.length === 1 ? "" : "s"}{favOnly ? " · favorites" : ""}{doneOnly ? " · done" : ""}</p>
        <section className="grid">
          {groups.map((g) => <RecipeCard key={g[0].id} group={g} me={me} pantry={pantry} db={db}
            onOpen={() => setOpenId(g[0].id)} />)}
        </section>
        {!groups.length && <p className="count">Nothing matches — clear a filter or two.</p>}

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
      </main>
      <footer><p>Baked with ♥ from Sabrina&apos;s Instagram saves · Next.js + TypeScript</p></footer>

      {open && <RecipeModal recipe={open} variants={data.recipes.filter((r) => r.groupLabel && r.groupLabel === open.groupLabel)}
        me={me} db={db} pantry={pantry} updateMe={updateMe}
        onSwitch={setOpenId} onClose={() => setOpenId(null)} />}
      {sheet === "pantry" && <PantrySheet data={data} me={me} updateMe={updateMe} onClose={() => setSheet(null)} />}
      {sheet === "profile" && <ProfileSheet db={db} setDb={setDb} data={data} cloud={cloud} onClose={() => setSheet(null)} onOpen={(id) => { setSheet(null); setOpenId(id); }} />}
    </>
  );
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
      <div className={`media${r.embedUrl ? "" : " noembed"}`}>
        {r.embedUrl
          ? <iframe src={r.embedUrl} title={r.title} loading="lazy" scrolling="no" tabIndex={-1} />
          : <span>{CAT_EMOJI[r.category] ?? "🍰"}</span>}
        <span className="badge">{CAT_EMOJI[r.category] ?? "🍰"} {r.category}</span>
        {group.length > 1 && <span className="badge versions">{group.length} versions</span>}
        {me.done[r.id] && <span className="badge done-badge">✓ Done</span>}
        {me.favs.includes(r.id) && <span className="badge fav-badge" aria-label="Favorite">♥</span>}
        <span className="media-fade" aria-hidden="true" />
      </div>
      <div className="body">
        <h3>{r.groupLabel && group.length > 1 ? r.groupLabel : r.title}</h3>
        <p className="meta">{r.creator}{r.timeText ? ` · ⏱ ${r.timeText}` : ""}</p>
        {rating && <p className="stars">{"★".repeat(Math.round(rating.avg))}{"☆".repeat(5 - Math.round(rating.avg))} <span className="who">{rating.avg.toFixed(1)} ({rating.n})</span></p>}
        <p className="summary">{r.summary}</p>
        <p className={`need${miss.length ? "" : " ok"}`}>{miss.length
          ? `🧺 Need: ${miss.slice(0, 4).join(", ")}${miss.length > 4 ? ` +${miss.length - 4} more` : ""}` : "✓ Can make now"}</p>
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
  if (baking) return <Backdrop onClose={onClose}><BakingMode recipe={r} onExit={() => setBaking(false)} /></Backdrop>;
  return (
    <Backdrop onClose={onClose}><div className="sheet recipe-sheet">
      <div className="sheet-top no-print">
        <button className="icon-btn" onClick={onClose}>← All recipes</button>
        <div className="sheet-top-actions">
          <button className={`icon-btn${me.favs.includes(r.id) ? " faved" : ""}`}
            onClick={() => updateMe((p) => ({ ...p, favs: p.favs.includes(r.id) ? p.favs.filter((f) => f !== r.id) : [...p.favs, r.id] }))}>
            {me.favs.includes(r.id) ? "♥ Saved" : "♡ Save"}</button>
          <button className="icon-btn" onClick={() => window.print()}>🖨 Print</button>
          {r.sourceUrl && <a className="icon-btn link-btn" href={r.sourceUrl} target="_blank" rel="noreferrer">Original ↗</a>}
        </div>
      </div>

      <p className="eyebrow">{CAT_EMOJI[r.category] ?? "🍰"} {r.category}{variants.length > 1 ? ` · ${variants.length} versions` : ""}</p>
      <h2 className="recipe-title">{r.title}</h2>
      <p className="meta byline">by {r.creator}
        {rating && <span className="stars"> · {"★".repeat(Math.round(rating.avg))} {rating.avg.toFixed(1)} ({rating.n})</span>}
        {me.done[r.id] && <span className="done-tag"> · ✓ made {me.done[r.id]}</span>}</p>
      <p className="headnote">{r.summary}</p>

      <div className={`recipe-hero${r.embedUrl ? "" : " noembed"}`}>
        {r.embedUrl
          ? <iframe src={r.embedUrl} title={r.title} loading="lazy" scrolling="no" />
          : <span>{CAT_EMOJI[r.category] ?? "🍰"}</span>}
      </div>

      <dl className="stat-strip">
        <div><dt>⏱ Time</dt><dd>{r.timeText ?? "—"}</dd></div>
        <div><dt>🍽 Yield</dt><dd>{r.yieldText ?? "—"}</dd></div>
        <div><dt>🧺 Pantry</dt><dd>{miss.length ? `${miss.length} to get` : "✓ all set"}</dd></div>
        <div><dt>📋 Steps</dt><dd>{r.method.length}</dd></div>
      </dl>

      {variants.length > 1 && (
        <div className="versions no-print"><span>Versions</span>{variants.map((v) => (
          <button key={v.id} className={v.id === r.id ? "on" : ""} onClick={() => onSwitch(v.id)}>
            {v.variantNote || v.title}</button>))}</div>)}

      <div className="action-bar no-print">
        <button className="btn btn-primary btn-bake" onClick={() => setBaking(true)}>👩‍🍳 Start baking mode</button>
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
              ? <><b>🧺 Need to get</b><span>{miss.join(", ")}</span>
                  <button className="copy-btn no-print" onClick={copyList}>{copied ? "✓ Copied" : "Copy list"}</button></>
              : <b>✓ You have everything in your pantry</b>}
          </div>
        </aside>

        <section className="method-col">
          <h3>Method</h3>
          <ol className="method">{r.method.map((s, i) => <li key={i}>{s}</li>)}</ol>
          {r.notes && <p className="notes">💡 {r.notes}</p>}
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
            <div className="rhead"><span>{p.emoji} {p.name}</span>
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
              <figcaption>{p.emoji} {p.name}</figcaption>
            </figure>)))}
        </div>
        {!db.profiles.some((p) => p.photos[r.id]?.length) &&
          <p className="empty-note">No bake photos yet — yours could be first 📸</p>}
        <label className="btn upload-label">
          📸 Add your bake photo
          <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && addPhoto(e.target.files[0])} />
        </label>
      </section>
    </div></Backdrop>
  );
}

function BakingMode({ recipe: r, onExit }: { recipe: Recipe; onExit: () => void }) {
  const [step, setStep] = useState(0); const wake = useRef<{ release: () => void } | null>(null);
  const [secsLeft, setSecsLeft] = useState<number | null>(null);
  useEffect(() => {
    (navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<{ release: () => void }> } })
      .wakeLock?.request("screen").then((w) => { wake.current = w; }).catch(() => {});
    return () => { wake.current?.release(); speechSynthesis?.cancel(); };
  }, []);
  useEffect(() => {
    if (secsLeft === null) return;
    if (secsLeft <= 0) { try { speechSynthesis.speak(new SpeechSynthesisUtterance("Timer done!")); } catch { /* no TTS */ } return; }
    const t = setTimeout(() => setSecsLeft(secsLeft - 1), 1000);
    return () => clearTimeout(t);
  }, [secsLeft]);
  const speak = () => { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(r.method[step])); };
  const go = (n: number) => { setStep(n); setSecsLeft(null); speechSynthesis?.cancel(); };
  const minsInStep = [...r.method[step].matchAll(/(\d+)\s*(?:-|–|to)?\s*\d*\s*(minutes?|mins?|hours?|hrs?)\b/gi)]
    .map((m) => Math.min(180, parseInt(m[1]) * (/h/i.test(m[2]) ? 60 : 1))).filter((n) => n > 0);
  const timerMins = [...new Set(minsInStep)].slice(0, 3);
  const mmss = secsLeft !== null ? `${Math.floor(secsLeft / 60)}:${String(secsLeft % 60).padStart(2, "0")}` : null;
  return (
    <div className="bake-mode">
      <button className="btn bake-exit" onClick={onExit}>← Exit baking mode</button>
      <h2>{r.title}</h2>
      <p className="step-count">Step {step + 1} of {r.method.length}</p>
      <div className="progress"><i style={{ width: `${((step + 1) / r.method.length) * 100}%` }} /></div>
      <p className="step">{r.method[step]}</p>
      {(timerMins.length > 0 || secsLeft !== null) && (
        <div className="timer-row">
          {secsLeft === null
            ? timerMins.map((m) => <button key={m} className="btn" onClick={() => setSecsLeft(m * 60)}>⏲ {m} min timer</button>)
            : <><span className={`timer-clock${secsLeft === 0 ? " done" : ""}`}>{secsLeft === 0 ? "⏰ Done!" : `⏲ ${mmss}`}</span>
                <button className="btn" onClick={() => setSecsLeft(null)}>Clear</button></>}
        </div>)}
      <div className="bake-nav">
        <button className="btn" disabled={step === 0} onClick={() => go(step - 1)}>← Prev</button>
        <button className="btn" onClick={speak}>🔊 Read aloud</button>
        {step < r.method.length - 1
          ? <button className="btn btn-primary" onClick={() => go(step + 1)}>Done — next →</button>
          : <button className="btn btn-primary" onClick={onExit}>🎉 Finished!</button>}
      </div>
    </div>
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
      <h2 style={{ fontFamily: "Fraunces,serif" }}>🧺 {me.name}&apos;s pantry</h2>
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
    const p: Profile = { id: `p${Date.now()}`, name: name.trim(), emoji: EMOJIS[db.profiles.length % EMOJIS.length],
      pantry: [], favs: [], done: {}, ratings: {}, photos: {} };
    setDb({ activeId: p.id, profiles: [...db.profiles, p] }); setName("");
  };
  return (
    <Backdrop onClose={onClose}><div className="sheet">
      <button className="btn" onClick={onClose}>← Back</button>
      <h2 style={{ fontFamily: "Fraunces,serif" }}>👤 Bakers</h2>
      <p style={{ fontSize: ".92rem", opacity: .8 }}>{cloud ? "Synced to Neon — pantry, done, ratings, reviews and photos are shared across devices. Named profiles, no password yet." : "Profiles are device-local until Neon is connected — no password, not shared across phones yet."}</p>
      <div className="variant-row">{db.profiles.map((p) => (
        <button key={p.id} className={p.id === me.id ? "on" : ""} onClick={() => setDb({ ...db, activeId: p.id })}>
          {p.emoji} {p.name} · {Object.keys(p.done).length} done</button>))}</div>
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
