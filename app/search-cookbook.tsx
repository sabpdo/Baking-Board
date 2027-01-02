"use client";
/** Global search + print-cookbook sheet, split out of
 *  app/page.tsx (audit: monolith). Moved verbatim. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { BoardData, Idea, Profile, Recipe } from "@/lib/types";
import { difficultyOf, isMade, matchesText, plainSummary, safeHttps,
  safePhoto, type DiscoverReel } from "./page-helpers";
import { Backdrop, Icon, SafeImage, trapTab } from "./ui-shared";
import { displayIngredient } from "@/lib/ingredients";
import { cardTime } from "@/lib/recipe-time";
import { downloadPdf } from "@/lib/pdf";

/* ---------- one search everywhere (Ctrl/Cmd+K) ---------- */
export type SearchHit = { key: string; title: string; sub: string; img: string | null;
  act: () => void };
export function GlobalSearch({ recipes, techniques, ideas, onClose, onOpenRecipe, onWatch }: {
  recipes: Recipe[]; techniques: Recipe[];
  ideas: BoardData["ideas"]; onClose: () => void;
  onOpenRecipe: (id: number) => void; onWatch: () => void;
}) {
  const [q, setQ] = useState("");
  const [reels, setReels] = useState<DiscoverReel[]>([]);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { let live = true;
    fetch("/api/discover").then((r) => r.json())
      .then((d) => { if (live) setReels(d.reels ?? []); }).catch(() => {});
    return () => { live = false; }; }, []);
  const query = q.trim().toLowerCase();
  const match = (...fields: (string | null | undefined)[]) =>
    !query || query.split(/\s+/).every((w) =>
      fields.filter(Boolean).join(" ").toLowerCase().includes(w));
  const recipeHits: SearchHit[] = recipes
    .filter((r) => match(r.title, r.creator, r.category, r.tags.join(" "), r.summary, r.ingredients.join(" ")))
    .slice(0, query ? 8 : 5)
    .map((r) => ({ key: `r${r.id}`, title: r.title,
      sub: [r.creator, cardTime(r.timeText).label, difficultyOf(r)].filter(Boolean).join(" · "),
      img: r.imageUrl ?? null, act: () => onOpenRecipe(r.id) }));
  const techniqueHits: SearchHit[] = techniques
    .filter((r) => match(r.title, r.creator, r.tags.join(" "), r.summary))
    .slice(0, query ? 6 : 3)
    .map((r) => ({ key: `t${r.id}`, title: r.title, sub: r.creator,
      img: r.imageUrl ?? null, act: () => onOpenRecipe(r.id) }));
  const savedReelHits: SearchHit[] = recipes
    .filter((r) => (r.embedUrl || r.sourceUrl?.includes("instagram.com")) &&
      match(r.title, r.creator, r.tags.join(" ")))
    .slice(0, 4)
    .map((r) => ({ key: `s${r.id}`, title: r.title,
      sub: `${r.creator} · in your book`, img: r.imageUrl ?? null,
      act: () => onOpenRecipe(r.id) }));
  const discoverHits: SearchHit[] = reels
    .filter((r) => match(r.title, r.creator, r.caption, r.searchQuery))
    .slice(0, query ? 8 : 5)
    .map((r) => ({ key: `d${r.shortcode}`, title: r.title,
      sub: `${r.creator} · reel`, img: r.thumbnailUrl,
      act: () => { onWatch(); const u = safeHttps(r.url); if (u) window.open(u, "_blank", "noreferrer"); } }));
  const ideaHits: SearchHit[] = ideas
    .filter((i) => match(i.title, i.creator, i.tags.join(" "), i.summary))
    .slice(0, 4)
    .map((i) => ({ key: `i${i.id}`, title: i.title, sub: `${i.creator} · fresh idea`,
      img: i.imageUrl ?? null,
      act: () => { const u = safeHttps(i.sourceUrl); if (u) window.open(u, "_blank", "noreferrer"); onClose(); } }));
  const groups: { label: string; hits: SearchHit[] }[] = [
    { label: "Recipes", hits: recipeHits },
    { label: "Techniques", hits: techniqueHits },
    { label: "Reels", hits: [...savedReelHits, ...discoverHits].slice(0, 8) },
    { label: "Fresh ideas", hits: ideaHits },
  ].filter((g) => g.hits.length);
  const flat = groups.flatMap((g) => g.hits);
  useEffect(() => { setCursor(0); }, [q]);
  return (
    <div className="dialog-backdrop search-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="global-search" role="dialog" aria-modal="true" aria-labelledby="global-search-title" onKeyDown={(e) => trapTab(e, e.currentTarget)}>
        <h2 id="global-search-title" className="sr-only">Search everything</h2>
        <label className="global-search-box">
          <Icon name="search" />
          <input ref={inputRef} type="search" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Search recipes, techniques, reels…"
            aria-label="Search recipes, techniques and reels"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(flat.length - 1, c + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); }
              if (e.key === "Enter" && flat[cursor]) { e.preventDefault(); flat[cursor].act(); }
              if (e.key === "Escape") { e.stopPropagation(); onClose(); }
            }} />
          <button type="button" className="mini-btn" onClick={onClose}>Close</button>
        </label>
        <div className="global-search-results">
          {!flat.length && <p className="empty-note">Nothing matches “{q}” yet — try a flavor, a creator, or a bake.</p>}
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label}>
              <h3>{g.label}</h3>
              {g.hits.map((h) => {
                const idx = flat.indexOf(h);
                return (
                  <button key={h.key} type="button"
                    className={`search-hit${idx === cursor ? " cursor" : ""}`}
                    onMouseEnter={() => setCursor(idx)} onClick={h.act}>
                    <span className="search-hit-thumb">
                      {h.img ? <SafeImage src={h.img} label={h.title} loading="lazy" />
                        : <span className="media-initial">{h.title.charAt(0)}</span>}
                    </span>
                    <span className="search-hit-text">
                      <span className="search-hit-title">{h.title}</span>
                      <span className="search-hit-sub">{h.sub}</span>
                    </span>
                  </button>);
              })}
            </section>))}
        </div>
        <p className="global-search-foot">Arrow keys to move, Enter to open. Press Ctrl K anywhere to search.</p>
      </div>
    </div>);
}

/* ---------- print cookbook: pick recipes, cream editorial PDF ---------- */
export function CookbookSheet({ recipes, me, loggedIn, onClose, backLabel }: {
  recipes: Recipe[]; me: Profile; loggedIn: boolean; onClose: () => void;
  backLabel: string;
}) {
  const [title, setTitle] = useState(`${me.name === "Guest" ? "My" : `${me.name}'s`} Baking Book`);
  const [filter, setFilter] = useState("");
  // Quick chips filter the list; they never auto-select recipes.
  // Clicking the active chip again undoes the filter.
  const [quick, setQuick] = useState<"" | "favs" | "made">("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const shown = recipes.filter((r) =>
    (quick !== "favs" || me.favs.includes(r.id)) &&
    (quick !== "made" || !!me.done[r.id]) &&
    (!filter.trim() ||
    `${r.title} ${r.creator} ${r.category} ${r.tags.join(" ")}`.toLowerCase()
      .includes(filter.trim().toLowerCase())));
  const toggle = (id: number) => setPicked((prev) => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const chosen = recipes.filter((r) => picked.has(r.id));
  const make = () => {
    const lines: import("@/lib/pdf").PdfLine[] = [
      { text: "In this book", size: 18, bold: true, gap: 6 },
      ...chosen.map((r, i) => ({ text: `${i + 1}.  ${r.title} — ${r.creator}` })),
    ];
    for (const r of chosen) {
      const detail = r.ingredientsDetail?.length ? r.ingredientsDetail
        : r.ingredients.map((name) => ({ amount: null, name }));
      lines.push(
        { pageBreak: true },
        { text: r.category.toUpperCase(), size: 10, bold: true, gap: 2 },
        { text: r.title, size: 26, bold: true, gap: 4 },
        { text: `by ${r.creator}${r.timeText ? ` · ${r.timeText}` : ""}${r.yieldText ? ` · ${r.yieldText}` : ""} · ${difficultyOf(r)}`,
          size: 11, italic: true, gap: 6 },
        ...(r.summary ? [{ text: r.summary, italic: true, gap: 8 }] : []),
        { text: "Ingredients", size: 16, bold: true, gap: 4 },
        ...detail.map((ing) => ({ text: `-  ${ing.amount ? `${ing.amount} ` : ""}${displayIngredient(ing.name).name}` })),
        { spacer: 10 },
        { text: "Method", size: 16, bold: true, gap: 4 },
        ...r.method.map((stepText, i) => ({ text: `${i + 1}.  ${stepText}`, gap: 5 })),
        ...(r.notes ? [{ spacer: 6 }, { text: "Notes", size: 16, bold: true, gap: 4 }, { text: r.notes }] : []),
        { rule: true },
        { text: `Source: ${r.creator}${r.sourceUrl ? ` · ${r.sourceUrl}` : ""}`, size: 10 },
      );
    }
    downloadPdf(title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "cookbook",
      title, lines, { cover: { title,
        subtitle: `${chosen.length} recipe${chosen.length === 1 ? "" : "s"} from Baking Hub`,
        note: new Date().toLocaleDateString(undefined,
          { year: "numeric", month: "long", day: "numeric" }) } });
  };
  return (
    <Backdrop onClose={onClose}><div className="sheet cookbook-sheet">
      <div className="sheet-top">
        <button className="btn" onClick={onClose}>{backLabel}</button>
        <button type="button" className="icon-btn sheet-close" aria-label="Close cookbook"
          onClick={onClose}><Icon name="x" /> Close</button>
      </div>
      <h2>Make a cookbook</h2>
      <div className="cookbook-controls">
        <label className="field-label">Book title
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="field-label">Find a recipe
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)}
            placeholder="Search your book…" /></label>
      </div>
      <div className="cookbook-quick">
        {loggedIn && <>
        <button type="button" aria-pressed={quick === "favs"}
          className={`chip-btn${quick === "favs" ? " on" : ""}`}
          onClick={() => setQuick(quick === "favs" ? "" : "favs")}>
          My favorites ({me.favs.length})</button>
        <button type="button" aria-pressed={quick === "made"}
          className={`chip-btn${quick === "made" ? " on" : ""}`}
          onClick={() => setQuick(quick === "made" ? "" : "made")}>
          Ones I have made ({recipes.filter((r) => me.done[r.id]).length})</button>
        </>}
        <button type="button" className="chip-btn" onClick={() =>
          setPicked(new Set(shown.map((r) => r.id)))}>Select shown</button>
        <button type="button" className="chip-btn" onClick={() => setPicked(new Set())}>Clear</button>
      </div>
      <ul className="cookbook-list">
        {shown.map((r) => (
          <li key={r.id}>
            <label>
              <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
              <span className="cookbook-thumb">
                {r.imageUrl ? <SafeImage src={r.imageUrl} label={r.title} loading="lazy" />
                  : <span className="media-initial">{r.title.charAt(0)}</span>}
              </span>
              <span className="cookbook-item-text">
                <span>{r.title}</span>
                <span className="meta">{[r.creator, cardTime(r.timeText).label, difficultyOf(r)].filter(Boolean).join(" · ")}</span>
              </span>
            </label>
          </li>))}
      </ul>
      {!shown.length && <p className="empty-note">{quick === "favs"
          ? "No favorites to pick yet — save a recipe first, or clear this filter."
          : quick === "made" ? "Nothing made to pick yet — clear this filter to see every recipe."
          : filter.trim() ? `No recipes match “${filter.trim()}” — try a shorter search.`
          : "No recipes here yet."}
          {(quick || filter.trim()) &&
            <button type="button" className="text-link"
              onClick={() => { setQuick(""); setFilter(""); }}>Clear filters</button>}</p>}
      <div className="cookbook-foot">
        <span>{chosen.length} recipe{chosen.length === 1 ? "" : "s"} picked</span>
        <button type="button" className="btn btn-primary" disabled={!chosen.length} onClick={make}>
          <Icon name="download" /> Download cookbook PDF</button>
      </div>
    </div></Backdrop>);
}

/* ---------- pantry for guests: explain first, then login ---------- */
export function PantryGuestSheet({ onClose, onLogin, backLabel }: { onClose: () => void; onLogin: () => void; backLabel: string }) {
  return (
    <Backdrop onClose={onClose}><div className="sheet pantry-guest-sheet">
      <div className="sheet-top">
        <h2>Pantry</h2>
        <button className="btn" onClick={onClose}>{backLabel}</button>
      </div>
      <p className="pantry-guest-lead">Keep a list of the ingredients you already have at home.
        Baking Hub then shows which recipes you can make, what is missing,
        and what to put on your grocery list.</p>
      <ul className="pantry-guest-points">
        <li><Icon name="jar" /><span><b>Track what you have</b> — flour, eggs, butter, the open bag of chocolate chips.</span></li>
        <li><Icon name="basket" /><span><b>Shop from a recipe</b> — missing ingredients become your grocery list.</span></li>
        <li><Icon name="clock" /><span><b>Use things up</b> — add amounts and use-by dates, and recipes that use expiring ingredients come first.</span></li>
      </ul>
      <p className="pantry-guest-note">Your pantry is saved to your account, so it is there on every device.
        Browsing recipes stays open to everyone.</p>
      <div className="pantry-guest-actions">
        <button className="btn btn-primary" onClick={onLogin}>Log in to use Pantry</button>
        <button className="btn" onClick={onClose}>Keep browsing</button>
      </div>
    </div></Backdrop>
  );
}
