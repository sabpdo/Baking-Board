"use client";
/** Shared UI pieces split out of app/page.tsx (audit: 6,913-line
 *  monolith): icons, welcome, dialogs, stars, safe image, install
 *  prompt, backdrop, step timers. Moved verbatim; behavior is
 *  unchanged. */
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
/* Decorative Three.js icons load after the recipe grid is
   interactive, keeping three (~140KB gz) out of the initial bundle. */
export const BakingIcons = dynamic(() => import("./BakingIcons"), { ssr: false,
  loading: () => <div className="baking-icons baking-icons-hero" aria-hidden="true" /> });
import type { MissingField } from "@/lib/import-checks";
import { componentOfIngredientLine } from "@/lib/recipe-text";
import { groupMethodSteps } from "@/lib/import-sections";
import { DURATION_RE, durationRange, fmtDuration, safePhoto } from "./page-helpers";

/** Missing-field highlights for import review / recipe editing.
 *  Derived from the current draft, so filling a field clears it.
 *  Values are never invented — blanks stay blank until Sabrina
 *  fills them from the source. */
export function MissingFieldsNote({ missing }: { missing: MissingField[] }) {
  if (!missing.length) return null;
  return (
    <div className="missing-fields" role="status">
      <strong>Still missing — fill only what the source shows:</strong>
      <ul>{missing.map((m, i) => <li key={`${m.field}-${i}`}>{m.message}</li>)}</ul>
    </div>);
}

/** Component boxes for the import preview: when extraction segmented
 *  a recipe (cake / soak / frosting), show each part in its own box
 *  for ingredients and method, updating live as the draft is edited.
 *  The textareas below stay the editable source of truth. */
export function ComponentPreview({ ingredients, method }:
  { ingredients: string; method: string }) {
  const ingLines = ingredients.split("\n").map((l) => l.trim()).filter(Boolean);
  const ingGroups: { comp: string | null; rows: string[] }[] = [];
  for (const line of ingLines) {
    const comp = componentOfIngredientLine(line);
    const clean = comp
      ? line.replace(/\s*\((?:for\s+)?(?:the\s+)?[^)]+\)\s*$/i, "").trim()
      : line;
    const last = ingGroups[ingGroups.length - 1];
    if (last && last.comp === comp) last.rows.push(clean);
    else ingGroups.push({ comp, rows: [clean] });
  }
  const methodGroups = groupMethodSteps(
    method.split("\n").map((l) => l.trim()).filter(Boolean));
  const hasIng = ingGroups.some((g) => g.comp);
  const hasMethod = methodGroups.some((g) => g.label);
  if (!hasIng && !hasMethod) return null;
  return (
    <div className="component-preview" aria-label="Recipe components">
      <h4>Components</h4>
      <div className="component-preview-cols">
        {hasIng && (
          <div>
            {ingGroups.map((g, gi) => (
              <section key={gi} className="component-box"
                aria-label={g.comp ? `For the ${g.comp}` : "Main ingredients"}>
                <h5>{g.comp ? `For the ${g.comp}` : "Main"}</h5>
                <ul>{g.rows.map((row, i) => <li key={i}>{row}</li>)}</ul>
              </section>))}
          </div>)}
        {hasMethod && (
          <div>
            {methodGroups.map((g, gi) => (
              <section key={gi} className="component-box method-box"
                aria-label={g.label ?? "Method"}>
                {g.label && <h5>{g.label}</h5>}
                <ol start={g.rows[0].i + 1}>
                  {g.rows.map((row) => <li key={row.i}>{row.text}</li>)}
                </ol>
              </section>))}
          </div>)}
      </div>
    </div>);
}

/** Recipe/idea photo with a cream drawn placeholder on load failure, so
 *  an expired or blocked image URL never shows a broken-image icon. */
export function SafeImage({ src, alt = "", className, label, loading }: {
  src: string; alt?: string; className?: string; label?: string;
  loading?: "lazy" | "eager";
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [useOriginal, setUseOriginal] = useState(false);
  // A new src gets a fresh chance: without this, one optimizer
  // failure pinned every later photo in this slot to the original
  // URL (and a failed slot stayed failed for a different photo).
  useEffect(() => { setFailedSrc(null); setUseOriginal(false); }, [src]);
  /* Card photos are served resized (WebP/AVIF) by the Next image
     optimizer instead of full-size originals; any optimizer failure
     falls back to the original URL before the placeholder. */
  const safeSrc = safePhoto(src);
  const optimizable = !useOriginal && Boolean(safeSrc) && /^https:\/\//.test(safeSrc!)
    && !safeSrc!.includes("instagram.com/p/");
  const opt = (w: number) => `/_next/image?url=${encodeURIComponent(safeSrc!)}&w=${w}&q=75`;
  if (!safeSrc || failedSrc === src) {
    return (
      <span className={`img-fallback${className ? ` ${className}` : ""}`}
        role="img" aria-label={alt || label || "Recipe photo unavailable"}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14.5 3.5 20.5 9.5" />
          <path d="M13 5c-4.5 1-8 5.5-8.5 10-.2 2 1 3.5 3 3.2C12 17.7 16.5 14 17.5 9.5" />
          <path d="M14.8 6.8c-3 2.2-5.8 6-6.6 10" />
          <path d="M11.5 9.5c-1.8 2.4-3 5.4-3.2 8.2" />
        </svg>
        {label ? <b aria-hidden="true">{label.charAt(0).toUpperCase()}</b> : null}
      </span>);
  }
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img src={optimizable ? opt(640) : safeSrc!}
      srcSet={optimizable ? `${opt(384)} 384w, ${opt(640)} 640w, ${opt(828)} 828w` : undefined}
      sizes={optimizable ? "(max-width: 700px) 50vw, 420px" : undefined}
      alt={alt} className={className} loading={loading ?? "lazy"} decoding="async"
      fetchPriority={loading === "eager" ? "high" : undefined}
      onError={() => { if (optimizable) setUseOriginal(true); else setFailedSrc(src); }} />);
}

/* ---------- first-visit welcome ---------- */
export const WELCOME_FEATURES = [
  { icon: "bookmark", title: "Save", text: "Keep recipes and reels in one place." },
  { icon: "basket", title: "Shop", text: "Check your pantry and make a grocery list." },
  { icon: "whisk", title: "Bake", text: "Follow large steps with timers and read-aloud." },
  { icon: "play", title: "Watch", text: "Browse baking videos for ideas." },
] as const;

export function WelcomeScreen({ onClose, onLogin }: { onClose: () => void; onLogin: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    startRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  const onKeyDown = (e: import("react").KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? [])]
      .filter((el) => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="welcome-backdrop">
      <div ref={dialogRef} className="welcome-dialog" role="dialog" aria-modal="true"
        aria-labelledby="welcome-title" aria-describedby="welcome-intro"
        onKeyDown={onKeyDown}>
        <button type="button" className="welcome-close" onClick={onClose}
          aria-label="Close welcome screen"><Icon name="x" /></button>
        <h2 id="welcome-title"><span className="welcome-title-text">Welcome to Baking Hub!</span></h2>
        <p id="welcome-intro" className="welcome-intro">
          Find a recipe, check your ingredients, and bake it step by step.
        </p>
        <ul className="welcome-features">
          {WELCOME_FEATURES.map((feature) => (
            <li key={feature.title}>
              <span className="welcome-feature-icon" aria-hidden="true">
                <Icon name={feature.icon} />
              </span>
              <span>
                <strong>{feature.title}</strong>
                <span>{feature.text}</span>
              </span>
            </li>))}
        </ul>
        <div className="welcome-actions">
          <button ref={startRef} type="button" className="btn btn-primary welcome-start"
            onClick={onClose}>Start browsing</button>
          <button type="button" className="btn welcome-login" onClick={onLogin}>Log in</button>
        </div>
      </div>
    </div>);
}

/* ---------- drawn SVG icons (one consistent set, no emoji) ---------- */
export const ICON_PATHS: Record<string, import("react").ReactNode> = {
  book: <><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.7A1.7 1.7 0 0 0 5 19.7Z" /><path d="M5 19.5A1.5 1.5 0 0 1 6.5 18H19v3H6.5A1.5 1.5 0 0 1 5 19.5Z" /></>,
  play: <path d="M8 5.5v13l11-6.5Z" />,
  pause: <><path d="M7 5v14M17 5v14" /></>,
  chevronUp: <path d="m5 15 7-7 7 7" />,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  whisk: <><path d="M14.5 3.5 20.5 9.5" /><path d="M13 5c-4.5 1-8 5.5-8.5 10-.2 2 1 3.5 3 3.2C12 17.7 16.5 14 17.5 9.5" /><path d="M14.8 6.8c-3 2.2-5.8 6-6.6 10" /><path d="M11.5 9.5c-1.8 2.4-3 5.4-3.2 8.2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  jar: <><path d="M8 3h8M9 3v3H7.5A1.5 1.5 0 0 0 6 7.5v11A2.5 2.5 0 0 0 8.5 21h7A2.5 2.5 0 0 0 18 18.5v-11A1.5 1.5 0 0 0 16.5 6H15V3" /><path d="M6 12h12" /></>,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  sliders: <><path d="M5 7h9M18 7h1M5 17h3M12 17h7" /><circle cx="16" cy="7" r="2.2" /><circle cx="10" cy="17" r="2.2" /></>,
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M5 20.5c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5" /></>,
  sparkle: <path d="M12 3.5 13.8 9l5.7 3-5.7 3L12 20.5 10.2 15 4.5 12l5.7-3Z" />,
  printer: <><path d="M7 8V3.5h10V8" /><rect x="4" y="8" width="16" height="8" rx="2" /><path d="M7 13h10v7.5H7Z" /></>,
  download: <><path d="M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5" /><path d="M4.5 19.5h15" /></>,
  external: <><path d="M14 5h5v5M19 5l-7.5 7.5" /><path d="M19 14v4.5A1.5 1.5 0 0 1 17.5 20h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10" /></>,
  refresh: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.8 3.8v4h-4" /></>,
  volume: <><path d="M4 10v4h3.5L12 18V6L7.5 10Z" /><path d="M15.5 9.5a4 4 0 0 1 0 5M18 7a7.5 7.5 0 0 1 0 10" /></>,
  mute: <><path d="M4 10v4h3.5L12 18V6L7.5 10Z" /><path d="m15.5 10 5 5m0-5-5 5" /></>,
  bookmark: <path d="M6.5 3.5h11V21L12 16.8 6.5 21Z" />,
  basket: <><path d="M5 9h14l-1.4 10.2a2 2 0 0 1-2 1.8H8.4a2 2 0 0 1-2-1.8Z" /><path d="M8.5 9 12 3.5 15.5 9M9 13v4M12 13v4M15 13v4" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  star: <path d="m12 4 2.3 4.9 5.4.7-4 3.7 1 5.3-4.7-2.6-4.7 2.6 1-5.3-4-3.7 5.4-.7Z" />,
  x: <path d="m6 6 12 12M18 6 6 18" />,
  trash: <><path d="M4.5 6.5h15M9.5 6V4h5v2M6.5 6.5l1 13h9l1-13" /><path d="M10 10.5v6M14 10.5v6" /></>,
  pencil: <><path d="M4.5 19.5 5.6 15 16.8 3.8a1.8 1.8 0 0 1 2.5 0l.9.9a1.8 1.8 0 0 1 0 2.5L9 18.4Z" /><path d="m14.5 6 3.5 3.5" /></>,
  camera: <><rect x="3.5" y="7" width="17" height="13" rx="2.5" /><circle cx="12" cy="13.5" r="3.6" /><path d="M8.5 7 10 4.5h4L15.5 7" /></>,
  image: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="m5 17.5 4.5-4.5 3 3L16 12.5l3 3" /></>,
  upload: <><path d="M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5" /><path d="M4.5 19.5h15" /></>,
  rotate: <><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20.2 3.5v4h-4" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20 20-3.8-3.8" /></>,
  compass: <><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5Z" /></>,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>,
};
export function Icon({ name, filled = false }: { name: string; filled?: boolean }) {
  return (
    <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round">{ICON_PATHS[name]}</svg>);
}

export type AddState = "add" | "queued" | "added";
export function AddToBookButton({ url, title, state, onAdd, onOpenSaved, compact = false, label }: {
  url: string; title?: string; state: AddState;
  onAdd: (url: string, title?: string) => void;
  /** Saved already: pressing it opens the recipe on this site. */
  onOpenSaved?: () => void; compact?: boolean; label?: string;
}) {
  const canOpen = state === "added" && Boolean(onOpenSaved);
  return (
    <button type="button" disabled={state === "queued" || (state === "added" && !canOpen)}
      className={`add-book-btn${compact ? " compact" : ""} state-${state}${canOpen ? " saved-open" : ""}`}
      aria-label={state === "added" ? (canOpen ? `Saved — open ${title ?? "recipe"}` : "Saved")
        : state === "queued" ? "Queued" : (label ?? "Save recipe")}
      title={canOpen ? "Open the saved recipe" : undefined}
      onClick={(e) => { e.stopPropagation(); if (canOpen) onOpenSaved!(); else onAdd(url, title); }}>
      <Icon name={state === "add" ? "bookmark" : "check"} filled={state !== "add"} />
      {state === "added" ? "Saved" : state === "queued" ? "Queued" : (label ?? "Save recipe")}
    </button>);
}


/* ---------- custom confirm dialog ---------- */
export function ConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: {
  title: string; body: string; confirmLabel: string;
  onConfirm: () => void; onCancel: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { confirmRef.current?.focus(); }, []); // Cancel is first focus target below
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="dialog" role="alertdialog" aria-modal="true"
        aria-labelledby="confirm-dialog-title" aria-describedby="confirm-dialog-body"
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } trapTab(e, e.currentTarget); }}>
        <h3 id="confirm-dialog-title">{title}</h3><p id="confirm-dialog-body">{body}</p>
        <div className="dialog-actions">
          <button type="button" ref={confirmRef} className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-danger" onClick={onConfirm}>
            <Icon name="trash" /> {confirmLabel}</button>
        </div>
      </div>
    </div>);
}

export function StarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="star-picker" role="radiogroup"
      aria-label={value ? `Your rating: ${value} of 5 stars` : "Your rating: no stars"}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n}
          aria-label={`${n} star${n === 1 ? "" : "s"}${value === n ? " — tap again for no stars" : ""}`}
          className={value >= n ? "lit" : ""}
          onClick={() => onChange(value === n ? 0 : n)}>
          <Icon name="star" filled={value >= n} /></button>))}
      {value > 0 && (
        <button type="button" className="mini-btn star-clear"
          onClick={() => onChange(0)}>No stars</button>)}
      {value === 0 && <span className="star-none">No stars — a review or photo alone is fine</span>}
    </div>);
}
export function Stars({ value }: { value: number }) {
  return <span className="stars-row" aria-label={`${value} out of 5 stars`}>
    {[1, 2, 3, 4, 5].map((n) => <Icon key={n} name="star" filled={value >= n} />)}</span>;
}


export function HeartIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg className="heart-icon" viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M12 20.5C7 16.5 3.5 13.2 3.5 9.6 3.5 6.9 5.5 5 8 5c1.7 0 3.2.9 4 2.2C12.8 5.9 14.3 5 16 5c2.5 0 4.5 1.9 4.5 4.6 0 3.6-3.5 6.9-8.5 10.9Z" />
    </svg>);
}


export function trapTab(e: import("react").KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== "Tab" || !root) return;
  const els = [...root.querySelectorAll<HTMLElement>(
    'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null);
  if (!els.length) return;
  const first = els[0], last = els[els.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}
let sheetScrollLocks = 0;
export function Backdrop({ onClose, children }: { onClose: () => void; children: import("react").ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<Element | null>(null);
  const [labelId, setLabelId] = useState<string | undefined>(undefined);
  useEffect(() => {
    prevFocus.current = document.activeElement;
    const sheet = ref.current?.querySelector<HTMLElement>(".sheet");
    // Name the dialog from its own heading (aria-labelledby), so a
    // screen reader announces "Sabrina's pantry", not just "dialog".
    const heading = sheet?.querySelector<HTMLElement>("h2");
    if (heading) {
      if (!heading.id) heading.id = `sheet-title-${Math.random().toString(36).slice(2, 8)}`;
      setLabelId(heading.id);
    }
    if (sheet && !sheet.contains(document.activeElement)) {
      sheet.tabIndex = -1; sheet.focus({ preventScroll: true });
    }
    // Scroll lock (ref-counted: sheets can stack over a recipe).
    sheetScrollLocks += 1;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      sheetScrollLocks = Math.max(0, sheetScrollLocks - 1);
      if (!sheetScrollLocks) document.body.style.overflow = prevOverflow;
      (prevFocus.current as HTMLElement | null)?.focus?.({ preventScroll: true });
    };
  }, []);
  return <div ref={ref} className="sheet-backdrop" role="dialog" aria-modal="true"
    aria-labelledby={labelId}
    onKeyDown={(e) => trapTab(e, ref.current)}
    onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>{children}</div>;
}

/* ---------- install prompt (PWA) ---------- */
export type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
export function InstallPrompt() {
  const [deferred, setDeferred] = useState<InstallEvent | null>(null);
  const [show, setShow] = useState(false);
  const [ios, setIos] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem("bakingInstallDismissed")) return;
      const standalone = window.matchMedia("(display-mode: standalone)").matches
        || (navigator as Navigator & { standalone?: boolean }).standalone;
      if (standalone) return;
      if (/iphone|ipad|ipod/i.test(navigator.userAgent)) { setIos(true); setShow(true); }
    } catch { /* no storage */ }
    const onPrompt = (e: Event) => { e.preventDefault(); setDeferred(e as InstallEvent); setShow(true); };
    const onInstalled = () => setShow(false);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled); };
  }, []);
  if (!show) return null;
  const dismiss = () => { setShow(false);
    try { localStorage.setItem("bakingInstallDismissed", "1"); } catch { /* noop */ } };
  return (
    <aside className="install-card" aria-label="Install Baking Hub">
      <span className="install-mark" aria-hidden="true"><Icon name="whisk" /></span>
      <div className="install-text">
        <h3>Keep Baking Hub on your home screen</h3>
        {ios && <p>Share, then “Add to Home Screen”.</p>}
      </div>
      <div className="install-actions">
        {!ios && deferred && (
          <button type="button" className="btn btn-primary" onClick={async () => {
            await deferred.prompt();
            const choice = await deferred.userChoice.catch(() => null);
            if (choice?.outcome === "accepted") setShow(false); else dismiss();
          }}>Install</button>)}
        <button type="button" className="btn" onClick={dismiss}>Not now</button>
      </div>
    </aside>);
}

/** Step text with each written duration as a tap-to-start timer. */
export function StepText({ text, onTimer }: { text: string;
  onTimer?: (sec: number, label: string, lowSec?: number, highSec?: number,
    occurrence?: number) => void }) {
  const parts: import("react").ReactNode[] = [];
  let last = 0; let k = 0; let occurrence = 0;
  for (const m of text.matchAll(DURATION_RE)) {
    const i = m.index ?? 0;
    if (i > last) parts.push(text.slice(last, i));
    const { low, high } = durationRange(m);
    const sec = Math.round((low + high) / 2);
    const occ = high >= 10 ? occurrence++ : -1;
    parts.push(onTimer && high >= 10
      ? <button key={k++} type="button" className="inline-timer"
          aria-label={`Set a timer for ${m[0]}`}
          title={`Set a timer for ${m[0]}`}
          onClick={(e) => { e.stopPropagation();
            onTimer(sec, fmtDuration(sec), low, high, occ); }}>
          <Icon name="clock" /> {m[0]}</button>
      : <span key={k++}>{m[0]}</span>);
    last = i + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
