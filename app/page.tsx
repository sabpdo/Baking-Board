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

  useEffect(() => {
    Promise.all(["/data-a.json", "/data-b.json"].map((u) => fetch(u).then((r) => r.json())))
      .then(([a, b]) => {
        const d: BoardData = { recipes: [...a.recipes, ...b.recipes], ideas: b.ideas, pantry: b.pantry };
        setData(d); setDb(loadDB(d.pantry ?? []));
      });
  }, []);
  useEffect(() => { if (db) try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { alert("Storage full — delete some bake photos."); } }, [db]);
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
          <button className="btn" onClick={() => setFavOnly(!favOnly)}>♥ Favorites</button>
          <button className="btn" onClick={() => setDoneOnly(!doneOnly)}>✓ Done</button>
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
      {sheet === "profile" && <ProfileSheet db={db} setDb={setDb} data={data} onClose={() => setSheet(null)} onOpen={(id) => { setSheet(null); setOpenId(id); }} />}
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
    <article className="card" onClick={onOpen} style={{ cursor: "pointer" }}>
      <div className={`media${r.embedUrl ? "" : " noembed"}`}>
        {r.embedUrl
          ? <iframe src={r.embedUrl} title={r.title} loading="lazy" scrolling="no" />
          : <span>{CAT_EMOJI[r.category] ?? "🍰"}</span>}
      </div>
      <div className="body">
        <h3>{r.groupLabel && group.length > 1 ? r.groupLabel : r.title}</h3>
        <p className="creator">{r.creator}{group.length > 1 ? ` · ${group.length} versions` : ""}{me.done[r.id] ? " · ✓ Done" : ""}</p>
        {rating && <p className="stars">{"★".repeat(Math.round(rating.avg))}{"☆".repeat(5 - Math.round(rating.avg))} <span className="who">({rating.n})</span></p>}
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

function RecipeModal({ recipe: r, variants, me, db, pantry, updateMe, onSwitch, onClose }: {
  recipe: Recipe; variants: Recipe[]; me: Profile; db: ProfileDB; pantry: Set<string>;
  updateMe: (fn: (p: Profile) => Profile) => void; onSwitch: (id: number) => void; onClose: () => void;
}) {
  const [scale, setScale] = useState(1); const [checked, setChecked] = useState<Set<number>>(new Set());
  const [baking, setBaking] = useState(false); const [review, setReview] = useState(me.ratings[r.id]?.review ?? "");
  const miss = missingIngredients(r.ingredients, pantry);
  const detail = r.ingredientsDetail?.length ? r.ingredientsDetail : r.ingredients.map((name) => ({ amount: null, name }));
  const toggleDone = () => updateMe((p) => {
    const done = { ...p.done }; if (done[r.id]) delete done[r.id]; else done[r.id] = new Date().toISOString().slice(0, 10);
    return { ...p, done };
  });
  const rate = (stars: number) => updateMe((p) => ({ ...p, ratings: { ...p.ratings, [r.id]: { stars, review } } }));
  const saveReview = () => updateMe((p) => ({ ...p, ratings: { ...p.ratings, [r.id]: { stars: p.ratings[r.id]?.stars ?? 0, review } } }));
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
    <Backdrop onClose={onClose}><div className="sheet">
      <button className="btn" onClick={onClose}>← Back</button>
      <h2 style={{ fontFamily: "Fraunces,serif", fontSize: "2rem", margin: "14px 0 4px" }}>{r.title}</h2>
      <p className="creator">{r.creator}{r.timeText ? ` · ${r.timeText}` : ""}{r.yieldText ? ` · ${r.yieldText}` : ""}</p>
      <p>{r.summary}</p>
      {variants.length > 1 && <div className="variant-row">{variants.map((v) => (
        <button key={v.id} className={v.id === r.id ? "on" : ""} onClick={() => onSwitch(v.id)}>
          {v.variantNote || v.title}</button>))}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "12px 0" }}>
        <button className="btn btn-primary" onClick={() => setBaking(true)}>👩‍🍳 Baking mode</button>
        <button className="btn" onClick={() => updateMe((p) => ({ ...p, favs: p.favs.includes(r.id) ? p.favs.filter((f) => f !== r.id) : [...p.favs, r.id] }))}>
          {me.favs.includes(r.id) ? "♥ Favorited" : "♡ Favorite"}</button>
        <label className="btn" style={{ cursor: "pointer" }}>
          <input type="checkbox" checked={Boolean(me.done[r.id])} onChange={toggleDone} /> ✓ I&apos;ve made this{me.done[r.id] ? ` (${me.done[r.id]})` : ""}
        </label>
        {r.sourceUrl && <a className="btn" href={r.sourceUrl} target="_blank" rel="noreferrer">Original ↗</a>}
      </div>

      <h3 style={{ fontFamily: "Fraunces,serif", fontSize: "1.4rem" }}>Ingredients
        <span className="scale-row">{[0.5, 1, 2, 3].map((s) => (
          <button key={s} className={scale === s ? "on" : ""} onClick={() => setScale(s)}>{s}×</button>))}</span>
      </h3>
      <ul className="ingredients">
        {detail.map((ing, i) => { const d = displayIngredient(ing.name); return (
          <li key={i} className={checked.has(i) ? "done" : ""}>
            <label>
              <input type="checkbox" checked={checked.has(i)} onChange={() =>
                setChecked((prev) => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; })} />
              <span>{ing.amount && <span className="amt">{scaleAmount(ing.amount, scale)} </span>}
                {d.name}{d.note && <span className="note">, {d.note}</span>}</span>
            </label>
          </li>); })}
      </ul>
      <p className="need-get">{miss.length
        ? <><b>Need to get:</b> {miss.join(", ")}</> : <b>✓ You have everything in your pantry</b>}</p>

      <h3 style={{ fontFamily: "Fraunces,serif", fontSize: "1.4rem", marginTop: 26 }}>Method</h3>
      <ol className="method">{r.method.map((s, i) => <li key={i}>{s}</li>)}</ol>
      {r.notes && <p style={{ fontStyle: "italic" }}>{r.notes}</p>}

      <h3 style={{ fontFamily: "Fraunces,serif", fontSize: "1.4rem", marginTop: 26 }}>Rate &amp; review</h3>
      <div style={{ fontSize: "1.6rem", letterSpacing: 4 }}>
        {[1, 2, 3, 4, 5].map((s) => (
          <button key={s} onClick={() => rate(s)} aria-label={`${s} stars`}
            style={{ background: "none", border: 0, cursor: "pointer", fontSize: "1.6rem", color: (me.ratings[r.id]?.stars ?? 0) >= s ? "#d9930d" : "#cbb69c" }}>★</button>))}
      </div>
      <textarea value={review} onChange={(e) => setReview(e.target.value)} onBlur={saveReview}
        placeholder="Your review — tweaks, timing, would you bake again?" rows={3}
        style={{ width: "100%", borderRadius: 12, border: "1px solid var(--line,#e8d9c4)", padding: 12 }} />
      {db.profiles.filter((p) => p.ratings[r.id]?.review || p.ratings[r.id]?.stars).map((p) => (
        <div key={p.id} className="review"><b>{p.emoji} {p.name}</b>{" "}
          <span style={{ color: "#d9930d" }}>{"★".repeat(p.ratings[r.id].stars)}</span>
          <p style={{ margin: "4px 0" }}>{p.ratings[r.id].review}</p></div>))}

      <h3 style={{ fontFamily: "Fraunces,serif", fontSize: "1.4rem", marginTop: 26 }}>Bake photos</h3>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {db.profiles.flatMap((p) => (p.photos[r.id] ?? []).map((src, i) => (
          <figure key={`${p.id}-${i}`} style={{ margin: 0 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={`${p.name}'s bake`} style={{ width: 160, height: 160, objectFit: "cover", borderRadius: 14 }} />
            <figcaption style={{ fontSize: ".85rem" }}>{p.emoji} {p.name}</figcaption>
          </figure>)))}
      </div>
      <label className="btn" style={{ cursor: "pointer", marginTop: 12, display: "inline-block" }}>
        📸 Add your bake photo
        <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && addPhoto(e.target.files[0])} />
      </label>
    </div></Backdrop>
  );
}

function BakingMode({ recipe: r, onExit }: { recipe: Recipe; onExit: () => void }) {
  const [step, setStep] = useState(0); const wake = useRef<{ release: () => void } | null>(null);
  useEffect(() => {
    (navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<{ release: () => void }> } })
      .wakeLock?.request("screen").then((w) => { wake.current = w; }).catch(() => {});
    return () => { wake.current?.release(); speechSynthesis?.cancel(); };
  }, []);
  const speak = () => { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(r.method[step])); };
  return (
    <div className="bake-mode">
      <button className="btn" onClick={onExit}>← Exit baking mode</button>
      <h2 style={{ fontFamily: "Fraunces,serif" }}>{r.title}</h2>
      <p>Step {step + 1} of {r.method.length}</p>
      <div className="progress"><i style={{ width: `${((step + 1) / r.method.length) * 100}%` }} /></div>
      <p className="step">{r.method[step]}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}>← Prev</button>
        <button className="btn" onClick={speak}>🔊 Read aloud</button>
        {step < r.method.length - 1
          ? <button className="btn btn-primary" onClick={() => setStep(step + 1)}>Done — next →</button>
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

function ProfileSheet({ db, setDb, data, onClose, onOpen }: {
  db: ProfileDB; setDb: (db: ProfileDB) => void; data: BoardData; onClose: () => void; onOpen: (id: number) => void;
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
      <p style={{ fontSize: ".92rem", opacity: .8 }}>Profiles are device-local until Neon + auth are connected (see README) — no password, not shared across phones yet.</p>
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
