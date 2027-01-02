"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BoardData, Profile, ProfileDB, Recipe } from "@/lib/types";
import dynamic from "next/dynamic";
/* Decorative Three.js icons load after the recipe grid is interactive,
   keeping three (~140KB gz) out of the initial bundle. */
const BakingIcons = dynamic(() => import("./BakingIcons"), { ssr: false,
  loading: () => <div className="baking-icons baking-icons-hero" aria-hidden="true" /> });
import { useTimers } from "./TimerSystem";
import { clearSavedPushEndpoint } from "./pushClient";
import { useKeepAwake } from "./keepAwake";
import BakingLoader, { BakingTraceInline } from "./BakingLoader";
import { DEFAULT_RATE, loadVoices, pauseSpeaking, previewVoice, resumeSpeaking,
  savedVoiceURI, saveVoiceURI, speakText, stopSpeaking } from "./voice";
import { downloadPdf } from "@/lib/pdf";
import { repairProfile, repairRecipes } from "@/lib/sanitize";
import ErrorBoundary from "./ErrorBoundary";
import { cleanIngredient, displayIngredient, missingIngredients, pantryHas, scaleAmount, scaleAmountInfo, scaleMethodText, scaleYield, toMetricAmount } from "@/lib/ingredients";
import { cardTime, durationAdjective } from "@/lib/recipe-time";
import { ingredientsForSteps } from "@/lib/step-ingredients";
import { MAX_PHOTOS, REQUEST_BUDGET_CHARS, VISION_STEPS, cleanOcrText,
  formatBytes, isHeic, labeledTimeYield, lowResolutionNote,
  photoFileProblem } from "@/lib/photo-prep";
import { decodePhoto, renderForOcr, renderForVision } from "./photo-client";
import { PdfImportError, isPdfFile, readPdf } from "./pdf-client";
import { missingImportFields, type MissingField } from "@/lib/import-checks";
import { componentOfIngredientLine, parsePastedRecipe as parsePasted } from "@/lib/recipe-text";
import { groupVersions, sameItem, versionKey } from "@/lib/versions";
import { groupMethodSteps } from "@/lib/import-sections";
import { localCopyAddsData, normalizeEmail, sameBakerName,
  siblingHoldsMeaningfulData, welcomeGreeting } from "@/lib/account";
import { toolsForRecipe } from "@/lib/recipe-tools";
import { groceryLines } from "@/lib/grocery";
import { rankIdeas } from "@/lib/recommend";
import { COMMON_TOOLS, toolStatus } from "@/lib/pantry-tools";
import { deleteOwnRecipe, isOwnRecipe } from "@/lib/own-recipes";
import { existingQueueStatus, parseQueueDeepLink,
  stripQueueParams } from "@/lib/deep-link-queue";
import { loadedToastMessage, newlyLoaded,
  parseQueueLoadedState } from "@/lib/queue-loaded";
import { ackMatches, applyPhotoReplacements, chunkItems, countsMatch,
  describeSyncFailure, MAX_CHUNK_BYTES, parsePending, payloadProblem,
  pendingKey, profileBackup, retryDelayMs, scanPending,
  splitProfile, type PhotoReplacement } from "@/lib/sync";

/* ---- shared frontend guards (audit: https-only links/photos,
   plain API errors, truncation warnings) ---- */
/** Only https links are rendered as hrefs. Anything else (http,
 *  javascript:, data:, protocol-relative) becomes no link at all. */
const safeHttps = (u: string | null | undefined): string | null => {
  if (!u) return null;
  try { const url = new URL(u); return url.protocol === "https:" ? url.toString() : null; }
  catch { return null; }
};
/** Known recipe-image CDNs (mirrors lib/validate IMAGE_UPGRADE_HOSTS
 *  and next.config IMAGE_HOSTS): http on one of these upgrades to
 *  https instead of dropping the photo; http anywhere else is out. */
const IMAGE_UPGRADE_HOSTS = [
  "public.blob.vercel-storage.com", "instagram.com", "cdninstagram.com",
  "fbcdn.net", "themealdb.com", "spoonacular.com", "images.unsplash.com",
  "squarespace.com", "images.squarespace-cdn.com",
  "cdn.prod.website-files.com", "lh3.googleusercontent.com",
];
/** Photos: https, same-origin paths, blob previews, and the data-URL
 *  bake/profile photos this app itself stores. Nothing else renders. */
const safePhoto = (u: string | null | undefined): string | null => {
  if (!u) return null;
  if (/^data:image\/(png|jpe?g|webp|gif);/i.test(u)) return u;
  if (u.startsWith("blob:")) return u;
  if (u.startsWith("/") && !u.startsWith("//")) return u;
  const https = safeHttps(u);
  if (https) return https;
  try {
    const url = new URL(u);
    if (url.protocol === "http:" && IMAGE_UPGRADE_HOSTS.some(
        (h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) {
      url.protocol = "https:";
      return url.toString();
    }
  } catch { /* not a URL */ }
  return null;
};
/** Plain words for the statuses the backend now returns: paid APIs
 *  need login (401), a save can conflict (409), and rate limits are
 *  a wait, not a failure (429). Server text is only a fallback. */
/** On-device OCR assets: worker + WASM core are self-hosted from
 *  our origin at the pinned tesseract.js 7.0.0 (app/ocr route) —
 *  no CDN code or data: language data is self-hosted too. */
const OCR_OPTIONS = {
  workerPath: "/ocr/7.0.0/worker.min.js",
  corePath: "/ocr/7.0.0",
  langPath: "/ocr/7.0.0",
  workerBlobURL: false,
};
const apiMsg = (status: number, d: any, fallback: string): string =>
  status === 401 ? "Log in to do that — your draft and recipes stay as they are."
  : status === 409 ? "That changed somewhere else first. Refresh, check it, then try again."
  : status === 429 ? "Too many tries just now — wait a minute, then try again."
  : (typeof d?.error === "string" && d.error.trim() ? d.error : fallback);
/** Warnings the extractor/import APIs may attach (truncation, unread
 *  bits). Shown plainly; never silently dropped. */
const warningsOf = (d: any): string[] => {
  const raw = [...(Array.isArray(d?.warnings) ? d.warnings : []),
    ...(Array.isArray(d?.recipe?.warnings) ? d.recipe.warnings : [])];
  const out = raw.filter((w: unknown) => typeof w === "string" && w.trim())
    .map((w: string) => w.trim());
  if (d?.truncated || d?.recipe?.truncated)
    out.unshift("Part of the source was cut off before it could be read — check the end of the ingredients and method against the original.");
  return [...new Set(out)];
};
const queueAge = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return "queued just now";
  if (mins < 60) return `queued ${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `queued ${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  return `queued ${days} day${days === 1 ? "" : "s"} ago`;
};
/** /api/state paginates profiles: pagination.nextOffset is the
 *  next page's ?profileOffset= (null on the last page). Follow it
 *  (bounded) and hand callers one merged payload, same shape as
 *  before — stopping at page one silently dropped every baker
 *  past the first 200, including possibly the logged-in one. */
/* Delta polling state: the summary stamp + ETags from the last
 * full payloads, so the 45s poll (guest or logged in) usually
 * transfers only the small summary and answers 304/unchanged
 * instead of re-downloading every profile and finished recipe. */
let lastStateStamp: string | null = null;
let lastFullState: any = null;
let summaryEtag: string | null = null;
let stateEtag: string | null = null;
let extractorEtag: string | null = null;
let discoverEtag: string | null = null;

async function fetchAllState(forceFull = false): Promise<any> {
  if (!forceFull && lastFullState) {
    try {
      const res = await fetch("/api/state?view=summary", {
        headers: summaryEtag ? { "if-none-match": summaryEtag } : undefined,
      });
      if (res.status === 304) return lastFullState;
      if (res.ok) {
        summaryEtag = res.headers.get("etag") ?? summaryEtag;
        const summary = await res.json().catch(() => null);
        if (summary?.publicStamp
            && summary.publicStamp === lastStateStamp
            && (summary.me?.id ?? null) === (lastFullState.me?.id ?? null))
          return lastFullState;
        if (summary?.publicStamp) lastStateStamp = summary.publicStamp;
      }
    } catch { /* fall through to the full fetch */ }
  }
  let url = "/api/state";
  let merged: any = null;
  for (let page = 0; page < 25; page++) {
    const res = await fetch(url, {
      headers: page === 0 && stateEtag && !forceFull
        ? { "if-none-match": stateEtag } : undefined,
    }).catch(() => null);
    if (!res) return merged ?? lastFullState;
    if (res.status === 304 && page === 0 && lastFullState)
      return lastFullState;
    if (page === 0) stateEtag = res.headers.get("etag") ?? stateEtag;
    const d = await res.json().catch(() => null);
    if (!d) return merged;
    if (!merged) merged = { ...d, profiles: [...(d.profiles ?? [])] };
    else {
      const seen = new Set(merged.profiles.map((x: Profile) => x.id));
      for (const prof of d.profiles ?? []) if (!seen.has(prof.id)) merged.profiles.push(prof);
      if (d.me && !merged.me) merged.me = d.me;
    }
    const nextOffset = d.pagination?.nextOffset;
    if (typeof nextOffset === "number") {
      url = `/api/state?profileOffset=${nextOffset}`;
      continue;
    }
    const cursor = d.nextCursor ?? d.cursor ?? null;
    if (!cursor || d.hasMore === false) break;
    url = `/api/state?cursor=${encodeURIComponent(String(cursor))}`;
  }
  if (merged?.configured) {
    lastFullState = merged;
    // Learn the stamp for the next poll without blocking on it.
    fetch("/api/state?view=summary").then(async (res) => {
      if (!res.ok) return;
      summaryEtag = res.headers.get("etag") ?? summaryEtag;
      const summary = await res.json().catch(() => null);
      if (summary?.publicStamp) lastStateStamp = summary.publicStamp;
    }).catch(() => {});
  }
  return merged;
}

/** Download a portable JSON backup of my profile (bakes, favorites,
 *  ratings, photos, uploads). The escape hatch if sync ever breaks:
 *  nothing here depends on the server answering. */
function downloadProfileBackup(me: Profile) {
  const blob = new Blob([JSON.stringify(
    profileBackup(me, new Date().toISOString()), null, 2)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `baking-hub-backup-${me.name}-${
    new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Missing-field highlights for import review / recipe editing.
 *  Derived from the current draft, so filling a field clears it.
 *  Values are never invented — blanks stay blank until Sabrina
 *  fills them from the source. */
function MissingFieldsNote({ missing }: { missing: MissingField[] }) {
  if (!missing.length) return null;
  return (
    <div className="missing-fields" role="status">
      <strong>Still missing — fill only what the source shows:</strong>
      <ul>{missing.map((m, i) => <li key={`${m.field}-${i}`}>{m.message}</li>)}</ul>
    </div>);
}
const missingClass = (missing: MissingField[], field: MissingField["field"]) =>
  missing.some((m) => m.field === field) ? "field-missing" : undefined;

/** Ingredient lines -> detail, preserving the component named by a
 *  "(for the frosting)" qualifier so grouping and step matching can
 *  tell cake sugar from frosting sugar. */
function detailFromLines(ings: string[]) {
  return ings.map((line) => {
    const component = componentOfIngredientLine(line);
    const clean = component
      ? line.replace(/\s*\((?:for\s+)?(?:the\s+)?[^)]+\)\s*$/i, "").trim() : line;
    const m = clean.match(/^([\d½⅓⅔¼¾⅛][\d\s/½⅓⅔¼¾⅛.]*\s*(?:cups?|tbsp|tsp|tablespoons?|teaspoons?|g|kg|ml|oz|lb|pinch|cloves?|cans?|sticks?)?)\s+(.+)$/i);
    return m ? { amount: m[1].trim(), name: m[2].trim(), component }
      : { amount: null, name: clean, component };
  });
}
/** Component of a detail row: explicit field, else its parenthetical. */
const detailComponent = (d: { name: string; component?: string | null }) =>
  d.component ?? componentOfIngredientLine(d.name);

/** Component boxes for the import preview: when extraction segmented
 *  a recipe (cake / soak / frosting), show each part in its own box
 *  for ingredients and method, updating live as the draft is edited.
 *  The textareas below stay the editable source of truth. */
function ComponentPreview({ ingredients, method }:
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

const KEY = "bakingProfilesV1";
const SESSION_KEY = "bakingHubSession"; // profile id, or "out" when logged out
const WELCOME_KEY = "bakingHubWelcomeSeenV1";
// A ?queue= deep link waiting for login (this tab only): survives a
// refresh while the login sheet is up, cleared once queued/already.
const PENDING_QUEUE_KEY = "bakingHubPendingQueueV1";
const GUEST: Profile = { id: "guest", name: "Guest", emoji: "", pantry: [], favs: [], done: {}, ratings: {}, photos: {} };
/** Rating/reviewing a recipe means you made it (Sabrina, Dec 30):
 *  made = checked off OR rated/reviewed, everywhere — filter,
 *  counts, badges, profile Bakes. Older ratings saved before
 *  saveReview also wrote a done date count too. */
const isMade = (p: Profile, id: number) => Boolean(p.done[id]
  || (p.ratings[id]?.stars ?? 0) > 0
  || p.ratings[id]?.review?.trim() || p.ratings[id]?.photo);
const madeIds = (p: Profile) => [...new Set([
  ...Object.keys(p.done).map(Number),
  ...Object.keys(p.ratings).map(Number).filter((id) => isMade(p, id))])];
/** Recipe/idea photo with a cream drawn placeholder on load failure, so
 *  an expired or blocked image URL never shows a broken-image icon. */
function SafeImage({ src, alt = "", className, label, loading }: {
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


/** Technique entries (browned butter method, piping, icing...) live in
 *  their own tab: excluded from Bake Today, recipe counts and the main
 *  grid, but still searchable and openable with step highlight. */
const isTechnique = (r: Recipe) =>
  r.category === "techniques" || r.tags.some((t) => t.toLowerCase() === "technique"); // same key as vanilla site: existing local profiles carry over

/** Flavor filter options. Matched against title, tags, summary and
 *  ingredients, so a flavor counts even when it is not a tag. Only
 *  flavors present in the book are offered. */
const FLAVORS = [
  "matcha", "chocolate", "brown butter", "strawberry", "coffee", "espresso",
  "pumpkin", "earl grey", "coconut", "banana", "cinnamon",
  "miso", "mango", "pandan", "ube", "black sesame", "lemon", "caramel",
  "peanut butter", "raspberry", "honey", "ginger", "hojicha", "taro",
  "sweet potato", "apple", "orange",
];
function hasFlavor(r: Recipe, flavor: string): boolean {
  const hay = `${r.title} ${r.tags.join(" ")} ${r.summary} ${r.ingredients.join(" ")}`
    .toLowerCase().replace(/[-_]/g, " ").replace(/browned/g, "brown");
  return hay.includes(flavor);
}
const TIME_FILTERS: { value: string; label: string; max?: number }[] = [
  { value: "30", label: "30 min or less total", max: 30 },
  { value: "60", label: "1 hr or less total", max: 60 },
  { value: "120", label: "2 hr or less total", max: 120 },
  { value: "missing", label: "Total not listed" },
];
function matchesTime(r: Recipe, value: string): boolean {
  if (!value) return true;
  const t = cardTime(r.timeText);
  if (value === "missing") return t.missingTotal;
  const max = TIME_FILTERS.find((f) => f.value === value)?.max;
  return max !== undefined && t.totalMinutes !== null && t.totalMinutes <= max;
}

function loadDB(defaultPantry: string[]): ProfileDB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const db = JSON.parse(raw) as ProfileDB;
      // Repair every on-device profile: one malformed field (old
      // app version, hand-edited storage) must not crash the book
      // or wedge sync on every load.
      const profiles = (Array.isArray(db.profiles) ? db.profiles : [])
        .map((p) => repairProfile(p)?.profile)
        .filter((p): p is Profile => Boolean(p));
      if (profiles.length)
        return { activeId: profiles.some((p) => p.id === db.activeId)
          ? db.activeId : profiles[0].id, profiles };
    }
  } catch { /* fresh */ }
  return { activeId: "p1", profiles: [{ id: "p1", name: "Sabrina", emoji: "", pantry: defaultPantry, favs: [], done: {}, ratings: {}, photos: {} }] };
}

/** Union-merge the on-device copy of a profile into the server copy.
 *  Used at login/claim so edits made before passwords existed (or on
 *  this device) are never lost; the server copy wins on conflicts. */
function mergeProfile(server: Profile, local?: Profile,
    opts?: { localAvatarWins?: boolean }): Profile {
  if (!local) return server;
  const photos: Record<number, string[]> = { ...local.photos };
  for (const [id, urls] of Object.entries(server.photos))
    photos[Number(id)] = [...new Set([...(photos[Number(id)] ?? []), ...urls])];
  // Privacy cleanup: never resurrect the deleted floor-plan upload from
  // an on-device copy (Sabrina, recipe 5, exact stored length).
  if (server.id === "p1" && photos[5])
    photos[5] = photos[5].filter((u) => u.length !== 139571);
  // Deleted own uploads stay deleted: tombstones union from both
  // copies and win over a stale on-device imported list (and over
  // the orphan favorite/done/rating/photos that went with it).
  const deletedImportedIds = [...new Set([
    ...(local.deletedImportedIds ?? []), ...(server.deletedImportedIds ?? [])])];
  const deleted = new Set(deletedImportedIds);
  const imported = [...(local.imported ?? [])].filter((r) => !deleted.has(r.id));
  for (const r of server.imported ?? [])
    if (!deleted.has(r.id) && !imported.some((x) => x.id === r.id)) imported.push(r);
  const withoutDeleted = <T,>(rec: Record<number, T>): Record<number, T> =>
    Object.fromEntries(Object.entries(rec).filter(([id]) => !deleted.has(Number(id))));
  return { ...server,
    pantry: [...new Set([...local.pantry, ...server.pantry])],
    tools: [...new Set([...(local.tools ?? []), ...(server.tools ?? [])])],
    pantryMeta: { ...(local.pantryMeta ?? {}), ...(server.pantryMeta ?? {}) },
    favs: [...new Set([...local.favs, ...server.favs])].filter((id) => !deleted.has(id)),
    done: withoutDeleted({ ...local.done, ...server.done }),
    ratings: withoutDeleted({ ...local.ratings, ...server.ratings }),
    checkedIngredients: withoutDeleted(
      { ...(local.checkedIngredients ?? {}), ...(server.checkedIngredients ?? {}) }),
    deletedImportedIds,
    reelCollections: [...(local.reelCollections ?? []),
      ...(server.reelCollections ?? []).filter((c) => !(local.reelCollections ?? []).some((x) => x.id === c.id))],
    skippedReels: [...new Set([...(local.skippedReels ?? []), ...(server.skippedReels ?? [])])],
    followingCookbooks: [...new Set([...(local.followingCookbooks ?? []), ...(server.followingCookbooks ?? [])])],
    likedCookbooks: [...new Set([...(local.likedCookbooks ?? []), ...(server.likedCookbooks ?? [])])],
    // Server photo wins once claimed (so removing it sticks);
    // a photo added on this device before claiming carries over.
    // But a pending/conflict merge carries this tab's unsaved edit:
    // its avatar (set or removed) must win, or a 409 merge silently
    // dropped a just-added profile photo (Dec 29, 2026).
    avatarUrl: opts?.localAvatarWins ? local.avatarUrl ?? null
      : server.avatarUrl ?? (server.claimed ? null : local.avatarUrl ?? null),
    caption: server.caption ?? local.caption ?? "",
    photos: withoutDeleted(photos), imported };
}

const readPending = (id: string) => {
  try { return parsePending(localStorage.getItem(pendingKey(id)), id); }
  catch { return null; }
};
/** Queued saves for ANY account on this device. A pending entry
 *  whose account is logged out used to be invisible (the banner
 *  required loggedIn), so the tab holding the only copy of the
 *  history looked synced. */
const scanAllPending = () => {
  try {
    return scanPending(Object.keys(localStorage)
      .map((k) => [k, localStorage.getItem(k)] as [string, string | null]));
  } catch { return []; }
};
/** Delete one of my own added recipes (uploaded, or imported through
 *  the extractor queue) from my profile, tombstone included. See
 *  lib/own-recipes. Only ever applied to the logged-in baker's own
 *  profile, and only after isOwnRecipe says the recipe is theirs. */
const deleteOwnImported = deleteOwnRecipe;

/** Server half of deleting an extractor-queue import: the queue row
 *  becomes a tombstone so the recipe leaves everyone's book and no
 *  stale feed brings it back. The API only honors the submitter.
 *  Resolves true when the server confirmed the deletion. */
async function deleteExtractorRecipe(r: Recipe): Promise<boolean> {
  try {
    const res = await fetch("/api/extractor", { method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ extractorId: r.extractorId, recipeId: r.id }) });
    return res.ok;
  } catch { return false; }
}

/** Rescue a split identity: the same baker can exist twice — a
 *  local/default profile ("Sabrina", p1) holding the real history
 *  and a claimed account ("sabrinado") that is empty on the server.
 *  Same-id merging never joins them, so the logged-in account showed
 *  0 bakes while 22 sat under the other profile, and the load-time
 *  merge then discarded the local copy. When a local profile's name
 *  matches the logged-in baker's (one is a prefix of the other) and
 *  it holds data the server copy does not, union-merge it into mine
 *  and drop the duplicate. A local copy that is only the sanitized
 *  public echo of the server profile (the usual fresh-tab case:
 *  one rating, no done/pantry) must NOT rescue: it merged nothing,
 *  dropped the real other account from the UI, and hid the
 *  merge-accounts offer, so the empty account looked like data loss.
 *  A differently-named baker on a shared device is never touched. */
function rescueSplitIdentity(profiles: Profile[], mineId: string,
    localProfiles: Profile[], serverProfiles: Profile[] = profiles): Profile[] {
  const mine = profiles.find((p) => p.id === mineId);
  if (!mine) return profiles;
  const siblings = localProfiles.filter((p) =>
    p.id !== mineId && sameBakerName(p.name, mine.name) &&
    localCopyAddsData(p, serverProfiles.find((sp) => sp.id === p.id)));
  if (!siblings.length) return profiles;
  let merged = mine;
  for (const sib of siblings) merged = mergeProfile(merged, sib);
  const drop = new Set(siblings.map((p) => p.id));
  return profiles.filter((p) => !drop.has(p.id))
    .map((p) => p.id === mineId ? merged : p);
}

/** Pantry use-it-up: recipes using the most of what is on hand,
 *  weighted toward ingredients expiring within a week. */
function useItUp(recipes: Recipe[], me: Profile, limit = 6) {
  const pantryClean = me.pantry.map(cleanIngredient);
  const daysLeft = (ing: string) => {
    const exp = me.pantryMeta?.[ing]?.expires;
    if (!exp) return null;
    return Math.ceil((new Date(exp + "T12:00:00").getTime() - Date.now()) / 86400000);
  };
  const has = (clean: string) => pantryHas(clean, pantryClean);
  return recipes.filter((r) => !isTechnique(r)).map((r) => {
    const ings = [...new Set(r.ingredients.map(cleanIngredient).filter(Boolean))];
    const matched = ings.filter(has);
    const missing = ings.filter((i) => !has(i));
    const expiring = matched.filter((i) => { const d = daysLeft(i); return d !== null && d <= 7; });
    const coverage = ings.length ? matched.length / ings.length : 0;
    const score = expiring.length * 4 + matched.length * 1.5 + coverage * 6 - missing.length * 0.4
      + (me.favs.includes(r.id) ? 1 : 0);
    return { recipe: r, matched, missing, expiring, coverage, score, daysLeft };
  }).filter((x) => x.matched.length >= 2 || x.expiring.length >= 1)
    .sort((a, b) => b.score - a.score).slice(0, limit);
}

export default function Home() {
  const { openManualTimer } = useTimers();
  const [data, setData] = useState<BoardData | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadSlow, setLoadSlow] = useState(false);
  const [returning, setReturning] = useState(false);
  const [viewAnnounce, setViewAnnounce] = useState("");
  const [db, setDb] = useState<ProfileDB | null>(null);
  const [q, setQ] = useState(""); const [cat, setCat] = useState("All");
  const [tag, setTag] = useState(""); const [favOnly, setFavOnly] = useState(false);
  const [timeFilter, setTimeFilter] = useState(""); const [difficulty, setDifficulty] = useState("");
  const [doneOnly, setDoneOnly] = useState(false);
  const [mineOnly, setMineOnly] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [deleteCardTarget, setDeleteCardTarget] = useState<Recipe | null>(null);
  const [sheet, setSheet] = useState<null | "pantry" | "pantryGuest" | "profile">(null);
  // Back-button context: where a recipe was opened from, so its back
  // button returns there (profile/pantry/search) with a matching
  // label instead of always claiming "All recipes" and dropping the
  // sheet the baker came from.
  const [recipeReturn, setRecipeReturn] = useState<null | "profile" | "pantry" | "search">(null);
  const [profileReturn, setProfileReturn] = useState<null | "pantryGuest">(null);
  const [view, setView] = useState<"recipes" | "today" | "add" | "watch" | "discover" | "techniques">("recipes");
  const [queueStatus, setQueueStatus] = useState<Record<string, string>>({});
  const [extracted, setExtracted] = useState<Recipe[]>([]); const [extractedReady, setExtractedReady] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [cookbookOpen, setCookbookOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [heroIconsReady, setHeroIconsReady] = useState(false);
  useEffect(() => {
    // Three.js hero is decoration: never let it compete with the
    // recipe grid on a phone, a slow/save-data connection, or for
    // reduced-motion visitors — the static hero stands on its own.
    const conn = (navigator as any).connection;
    if (window.matchMedia("(max-width: 760px)").matches
        || window.matchMedia("(prefers-reduced-motion: reduce)").matches
        || conn?.saveData
        || /(^|-)2g$/.test(conn?.effectiveType ?? "")) return;
    // Floor of 1.5s: requestIdleCallback alone fires almost at once
    // while data is still loading, so the chunk still competed.
    let idleId: number | undefined;
    const t = setTimeout(() => {
      if (window.requestIdleCallback)
        idleId = window.requestIdleCallback(() => setHeroIconsReady(true), { timeout: 2000 });
      else setHeroIconsReady(true);
    }, 1500);
    return () => { clearTimeout(t);
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId); };
  }, []);
  const [showTags, setShowTags] = useState(false);
  const [cloud, setCloud] = useState(false); // accounts configured on the server
  const [loggedIn, setLoggedIn] = useState(false);
  // False until /api/state answers: a ?queue= deep link must not
  // prompt a logged-in baker to log in just because auth is loading.
  const [authReady, setAuthReady] = useState(false);
  const [pendingQueue, setPendingQueue] =
    useState<{ url: string; source: string | null } | null>(null);
  const [queueToast, setQueueToast] =
    useState<{ msg: string; action?: "login" | "retry" | "view";
      recipeId?: number } | null>(null);
  const queueBusyRef = useRef(false); // one deep-link POST per load
  const queuePromptedRef = useRef<string | null>(null);
  const queueToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [meId, setMeId] = useState<string | null>(null);
  // A failed profile save used to be silent: this tab kept showing
  // its local counts (Made 20, Your uploaded 20) while every fresh
  // tab read the older server copy (Made 0, 1 upload), with nothing
  // saying why. Surface it and keep retrying instead.
  // Exact sync status for the banner (HTTP status + server error),
  // never a generic "could not save".
  const [syncErrorMsg, setSyncErrorMsg] = useState<string | null>(null);
  // Queued changes on this device for an account that is not the
  // logged-in one (or logged out entirely): name to log in as.
  const [pendingOther, setPendingOther] = useState<string | null>(null);
  const [syncNonce, setSyncNonce] = useState(0);
  const [syncOkNonce, setSyncOkNonce] = useState(0);
  const [splitNoteDismissed, setSplitNoteDismissed] = useState(false);
  // Sync baseline: JSON of my profile as last known on the server.
  // A fresh tab must never auto-save on load — the whole-profile POST
  // replaces everything server-side, so a tab that loaded before
  // another tab/device saved (fresh tab showing 0 made while the
  // other shows 20) would clobber the newer copy with its stale one.
  // Only a real local change (mine != baseline) is saved.
  const syncedRef = useRef<string | null>(null);
  const syncVersionRef = useRef(0);
  const saveAttemptsRef = useRef(0);
  const dbRef = useRef<ProfileDB | null>(null);
  const authRef = useRef({ cloud: false, loggedIn: false, meId: null as string | null });
  const lastLocalWriteRef = useRef<string | null>(null);
  const refreshRef = useRef<(() => void) | null>(null);
  const feedRefreshRef = useRef<(() => void) | null>(null);
  const lastRefreshRef = useRef(0);
  // Phone tab row: the five view tabs scroll sideways in one row, so
  // track which edges still hide tabs and show a fade + arrow there.
  // Without it Discover/Techniques sit off-screen with no hint.
  const tabsRef = useRef<HTMLElement>(null);
  const [tabsHint, setTabsHint] = useState({ left: false, right: false });
  const updateTabsHint = () => {
    const el = tabsRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = { left: el.scrollLeft > 4, right: max - el.scrollLeft > 4 };
    setTabsHint((prev) => prev.left === next.left && prev.right === next.right ? prev : next);
  };
  useEffect(() => {
    updateTabsHint();
    const el = tabsRef.current;
    if (!el) return;
    const ro = new ResizeObserver(updateTabsHint);
    ro.observe(el);
    window.addEventListener("resize", updateTabsHint);
    document.fonts?.ready.then(updateTabsHint).catch(() => {});
    return () => { ro.disconnect(); window.removeEventListener("resize", updateTabsHint); };
  }, [view, loggedIn, data]); // eslint-disable-line
  // Keep the active tab visible in the scrolling row (e.g. landing on
  // Techniques from search while the row is scrolled to Recipes).
  useEffect(() => {
    const el = tabsRef.current;
    const on = el?.querySelector<HTMLElement>("button.on");
    if (!el || !on) return;
    const left = on.offsetLeft, right = left + on.offsetWidth;
    if (left < el.scrollLeft + 8 || right > el.scrollLeft + el.clientWidth - 44)
      el.scrollTo({ left: Math.max(0, left - 12),
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [view]);

  useEffect(() => {
    const t = setTimeout(() => setLoadSlow(true), 8000);
    try {
      // Compact hero after the first visit (welcome seen / visited).
      setReturning(Boolean(localStorage.getItem(WELCOME_KEY)
        || localStorage.getItem("bakingHubVisitedV1")));
      localStorage.setItem("bakingHubVisitedV1", "1");
    } catch { /* storage unavailable: full hero */ }
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    /* Start the account-state request alongside the recipe data instead
       of after it: the merge below is unchanged, only the waterfall goes. */
    const stateP = fetchAllState().catch(() => null);
    Promise.all([
      ...["/data-a.json", "/data-b.json"].map((u) => fetch(u).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })),
      // Daily-seeded Fresh Ideas from Neon; failure just means the
      // static ideas below still show.
      fetch("/api/ideas").then((r) => r.ok ? r.json() : { ideas: [] }).catch(() => ({ ideas: [] })),
    ])
      .then(([a, b, seeded]) => {
        const cleanIdeas = (list: any) => (Array.isArray(list) ? list : []).filter((i: any) =>
            i && typeof i.title === "string" && Number.isFinite(i.id))
            .map((i: any) => ({ ...i, tags: Array.isArray(i.tags) ? i.tags : [],
              creator: typeof i.creator === "string" ? i.creator : "",
              summary: typeof i.summary === "string" ? i.summary : "" }));
        // Seeded ideas first (newest), static originals after;
        // dedupe by source URL, then title.
        const ideaSeen = new Set<string>();
        const mergedIdeas = [...cleanIdeas(seeded?.ideas), ...cleanIdeas(b.ideas)]
          .filter((i: any) => {
            const key = String(i.sourceUrl ?? "").toLowerCase().replace(/\/$/, "")
              || `title:${i.title.toLowerCase()}`;
            if (ideaSeen.has(key)) return false;
            ideaSeen.add(key);
            return true;
          });
        const d: BoardData = {
          recipes: repairRecipes([...(a.recipes ?? []), ...(b.recipes ?? [])],
            { requireId: true, max: 2000 }).recipes,
          ideas: mergedIdeas,
          pantry: Array.isArray(b.pantry)
            ? b.pantry.filter((x: unknown) => typeof x === "string") : [] };
        setData(d);
        const loaded = loadDB(d.pantry ?? []);
        setDb(loaded);
        // Accounts: the session cookie decides who is logged in. Guests
        // browse freely; pantry/favorites/reviews belong to the account.
        stateP.then((s) => {
          if (!s) { setAuthReady(true); return; }
          if (!s.configured) {
            // No database (local dev): fall back to named local profiles.
            try {
              const session = localStorage.getItem(SESSION_KEY);
              if (session !== "out") {
                setLoggedIn(true);
                if (session && loaded.profiles.some((p) => p.id === session))
                  setDb((prev) => prev && ({ ...prev, activeId: session }));
              }
            } catch { setLoggedIn(true); }
            setAuthReady(true);
            return;
          }
          setCloud(true);
          const serverProfiles: Profile[] = (Array.isArray(s.profiles) ? s.profiles : [])
            .map((p: unknown) => repairProfile(p)?.profile)
            .filter((p: Profile | undefined): p is Profile => Boolean(p));
          const serverMine = s.me ? serverProfiles.find((sp) => sp.id === s.me.id) : undefined;
          syncedRef.current = serverMine ? JSON.stringify(serverMine) : null;
          syncVersionRef.current = serverMine?.syncVersion ?? 0;
          const pending = s.me ? readPending(s.me.id) : null;
          if (pending) setSyncErrorMsg(
            "Queued changes on this device have not synced yet — retrying automatically. Do not clear browser data.");
          const other = scanAllPending().find((p) => p.profile.id !== s.me?.id);
          setPendingOther(other ? other.profile.name : null);
          setDb((prev) => {
            if (!prev) return prev;
            const merged = serverProfiles.map((sp) => {
              const local = prev.profiles.find((p) => p.id === sp.id);
              // Merge the on-device copy only for my own account or a
              // profile nobody has claimed yet; a claimed profile's
              // private data comes from the server alone.
              const mergedLocal = (s.me?.id === sp.id || !sp.claimed) ? mergeProfile(sp, local) : sp;
              return pending && sp.id === s.me?.id ? mergeProfile(mergedLocal, pending.profile, { localAvatarWins: true }) : mergedLocal;
            });
            const localOnly = prev.profiles.filter(
              (p) => !serverProfiles.some((sp) => sp.id === p.id));
            const all = [...merged, ...localOnly];
            return { activeId: s.me?.id ?? prev.activeId,
              profiles: s.me ? rescueSplitIdentity(all, s.me.id, prev.profiles, serverProfiles) : all };
          });
          setMeId(s.me?.id ?? null);
          setLoggedIn(Boolean(s.me));
          setAuthReady(true);
        });
      }).catch(() => { setLoadFailed(true); setAuthReady(true); });
  }, []);
  // Done extractor-queue recipes join the grid. Refreshed on
  // navigation and on a timer too — a long-lived tab used to show
  // yesterday's queue until a manual reload.
  const refreshFeeds = (deferDiscover = false) => {
    // Delta polling: revalidate with the last ETag; a 304 means the
    // queue and finished recipes are unchanged, so nothing re-renders.
    fetch("/api/extractor", {
      headers: extractorEtag ? { "if-none-match": extractorEtag } : undefined,
    }).then(async (r) => {
        if (r.status === 304) return null;
        extractorEtag = r.headers.get("etag") ?? extractorEtag;
        return r.json();
      })
      .then(d => {
        if (!d?.configured) return;
        setExtracted(repairRecipes(d.recipes ?? [],
          { requireId: true, keepOwner: true, max: 1000 }).recipes);
        // Pop up once when a recipe I queued finishes loading.
        // Deduped per baker on this device (lib/queue-loaded); the
        // first poll is a silent baseline so old recipes stay quiet.
        const bakerId = authRef.current.meId;
        if (!bakerId || !Array.isArray(d.items)) return;
        try {
          const key = `baking-queue-loaded-v1:${bakerId}`;
          const { loaded, next } = newlyLoaded(
            parseQueueLoadedState(localStorage.getItem(key)), d.items);
          localStorage.setItem(key, JSON.stringify(next));
          if (loaded.length) {
            const recipeId = loaded[0].resultRecipe?.id;
            showQueueToast(loadedToastMessage(loaded),
              typeof recipeId === "number" ? "view" : undefined, recipeId);
          }
        } catch { /* storage unavailable: grid still updates */ }
      })
      .catch(() => {}).finally(() => setExtractedReady(true));
    const loadDiscover = () => fetch("/api/discover", {
        headers: discoverEtag ? { "if-none-match": discoverEtag } : undefined,
      }).then(async (r) => {
        if (r.status === 304) return null;
        discoverEtag = r.headers.get("etag") ?? discoverEtag;
        return r.json();
      })
      .then(d => { if (d?.queue) setQueueStatus(d.queue); }).catch(() => {});
    /* On first load the Watch queue map must not compete with the
       recipe data / account state; later refreshes stay immediate. */
    if (deferDiscover) setTimeout(loadDiscover, 1500); else loadDiscover();
  };
  feedRefreshRef.current = refreshFeeds;
  useEffect(() => { refreshFeeds(true); }, []); // eslint-disable-line

  /* Deep link: /?queue=<encoded reel/recipe URL>&source=sabjen
   * queues that link once, as soon as the baker is logged in. The
   * params are stripped immediately (refresh/back never re-queues);
   * a guest keeps the pending link in sessionStorage, gets the login
   * sheet, and it queues right after login. No secret involved. */
  const showQueueToast = (msg: string,
    action?: "login" | "retry" | "view", recipeId?: number) => {
    setQueueToast({ msg, action, recipeId });
    if (queueToastTimerRef.current) clearTimeout(queueToastTimerRef.current);
    // Retry stays until tapped/dismissed; the rest fade on their own.
    if (action !== "retry")
      queueToastTimerRef.current = setTimeout(() => setQueueToast(null), action ? 14000 : 9000);
  };
  const clearPendingQueue = () => {
    setPendingQueue(null);
    queuePromptedRef.current = null;
    try { sessionStorage.removeItem(PENDING_QUEUE_KEY); } catch { /* noop */ }
  };
  const queueDeepLink = async (pending: { url: string; source: string | null }) => {
    const finish = (msg: string) => {
      clearPendingQueue(); showQueueToast(msg); refreshFeeds();
    };
    try {
      // Check first, POST second: my queue rows + done extractor
      // recipes, the public queue-status map, and the book itself.
      // If a check fails, the server dedupes the POST anyway.
      const [ex, disc] = await Promise.all([
        fetch("/api/extractor", { cache: "no-store" })
          .then((r) => r.json()).catch(() => ({})),
        fetch("/api/discover", { cache: "no-store" })
          .then((r) => r.json()).catch(() => ({})),
      ]);
      const existing = existingQueueStatus(pending.url, {
        items: ex.items ?? [], recipes: ex.recipes ?? [],
        queueMap: disc.queue ?? {},
        bookUrls: [...(data?.recipes ?? []).flatMap((r) => [r.sourceUrl, r.embedUrl]),
          ...(data?.ideas ?? []).map((i) => i.sourceUrl)],
      });
      if (existing === "done") {
        finish("Already in your book — that recipe is already here.");
        return;
      }
      if (existing) {
        setQueueStatus((prev) => ({ ...prev, [pending.url]: existing }));
        finish("Already in the queue — it will appear in Recipes when it is ready.");
        return;
      }
      showQueueToast("Queueing that recipe…");
      const res = await fetch("/api/extractor", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: pending.url,
          notes: pending.source
            ? `Queued from ${pending.source} deep link` : "Queued from deep link" }) });
      const d = await res.json().catch(() => ({}));
      if (res.status === 401) {
        // Session expired between load and POST: back to guest, the
        // effect below re-prompts and queues after the next login.
        queuePromptedRef.current = null;
        setLoggedIn(false); setMeId(null);
        return;
      }
      if (!res.ok) {
        showQueueToast(apiMsg(res.status, d, "Could not queue that link — try again."), "retry");
        return;
      }
      if (d.duplicate) {
        const status = d.item?.status as string | undefined;
        if (status) setQueueStatus((prev) => ({ ...prev, [pending.url]: status }));
        finish(status === "done"
          ? "Already in your book — that recipe is already here."
          : "Already in the queue — it will appear in Recipes when it is ready.");
        return;
      }
      setQueueStatus((prev) => ({ ...prev, [pending.url]: "pending" }));
      finish("Queued — it will appear in Recipes when it is ready.");
    } catch {
      showQueueToast("Could not reach the queue — try again.", "retry");
    }
  };
  const retryQueueDeepLink = () => {
    if (!pendingQueue || queueBusyRef.current) return;
    queueBusyRef.current = true;
    void queueDeepLink(pendingQueue)
      .finally(() => { queueBusyRef.current = false; });
  };
  const dismissQueueToast = () => {
    // Hiding the login/status toast keeps the pending link (logging
    // in later still queues it); dismissing a retry cancels it.
    if (queueToast?.action === "retry") clearPendingQueue();
    setQueueToast(null);
  };
  // On load: read the deep link (or a pending one from before a
  // refresh during login), strip the params, remember it.
  useEffect(() => {
    try {
      const link = parseQueueDeepLink(window.location.search);
      if (link) {
        window.history.replaceState(null, "", stripQueueParams(
          window.location.pathname, window.location.search, window.location.hash));
        if (!link.url) {
          clearPendingQueue();
          showQueueToast("That queue link does not look like a valid recipe link.");
          return;
        }
        const pending = { url: link.url, source: link.source };
        try { sessionStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(pending)); }
        catch { /* in-memory pending still works for this load */ }
        setPendingQueue(pending);
        return;
      }
      const saved = sessionStorage.getItem(PENDING_QUEUE_KEY);
      if (saved) {
        const p = JSON.parse(saved) as { url?: unknown; source?: unknown };
        const restored = typeof p.url === "string"
          ? parseQueueDeepLink(`?queue=${encodeURIComponent(p.url)}`) : null;
        if (restored?.url)
          setPendingQueue({ url: restored.url,
            source: typeof p.source === "string" ? p.source : null });
        else sessionStorage.removeItem(PENDING_QUEUE_KEY);
      }
    } catch { /* storage/history unavailable: nothing to queue */ }
  }, []); // eslint-disable-line
  // Act on the pending link once auth is known: guests get the login
  // sheet (once per link), logged-in bakers queue it (once per load).
  useEffect(() => {
    if (!pendingQueue || !authReady) return;
    if (!loggedIn) {
      if (queuePromptedRef.current !== pendingQueue.url) {
        queuePromptedRef.current = pendingQueue.url;
        showQueueToast(
          "Log in to queue this recipe — it will be added right after.", "login");
        setSheet("profile");
      }
      return;
    }
    if (queueBusyRef.current) return;
    queueBusyRef.current = true;
    setSheet((prev) => prev === "profile" ? null : prev);
    void queueDeepLink(pendingQueue)
      .finally(() => { queueBusyRef.current = false; });
  }, [pendingQueue, authReady, loggedIn]); // eslint-disable-line
  useEffect(() => { dbRef.current = db;
    // Never write the pre-auth local copy back: a fresh tab would
    // overwrite the tab holding unsaved history (Made/uploaded 20)
    // with its sanitized echo before the server merge runs.
    if (db && authReady) try { const raw = JSON.stringify(db);
      lastLocalWriteRef.current = raw; localStorage.setItem(KEY, raw);
    } catch { setQueueToast({ msg: "Storage full — delete some bake photos." }); } }, [db, authReady]);
  useEffect(() => { authRef.current = { cloud, loggedIn, meId }; }, [cloud, loggedIn, meId]);
  // Save only my own profile, only while logged in. Guests and other
  // bakers' profiles are never written from this device.
  useEffect(() => {
    if (!db || !cloud || !loggedIn || !meId) return;
    const mine = db.profiles.find((p) => p.id === meId);
    if (!mine) return;
    const raw = JSON.stringify(mine);
    if (raw === syncedRef.current) {
      setSyncErrorMsg(null);
      // Server already holds exactly this profile (e.g. a queued
      // save landed before a reload): the queue entry is done.
      try { localStorage.removeItem(pendingKey(meId)); } catch { /* noop */ }
      return;
    }
    // Queue BEFORE sending: closing/offline/crash cannot lose it.
    // Cleared only on a verified server ack (account+version+counts).
    let baseVersion = syncVersionRef.current;
    const queuePending = () => {
      try { localStorage.setItem(pendingKey(meId), JSON.stringify(
        { profile: mine, baseVersion, queuedAt: new Date().toISOString(),
          attempts: saveAttemptsRef.current })); }
      catch { setSyncErrorMsg("This device could not store the queued save (storage full). Keep this tab open and delete some bake photos."); }
    };
    queuePending();
    let saving = false;
    const fail = (step: string, status: number, serverError?: string) => {
      saveAttemptsRef.current += 1;
      setSyncErrorMsg(describeSyncFailure(step, status, serverError));
    };
    const post = async (body: unknown, keepalive: boolean) => {
      const text = JSON.stringify(body);
      // Preflight: never send a piece big enough to die silently at
      // Vercel's 4.5MB edge limit (the Dec 29 sync failure).
      const problem = payloadProblem(text.length);
      if (problem) throw new Error(
        `Save stopped before sending: ${problem}. ` +
        "Your changes stay queued on this device — download a backup " +
        "from the banner, then reload Baking Hub.");
      // Browsers cap keepalive bodies at ~64KB; a bigger keepalive
      // fetch fails outright, so only small saves use it.
      const r = await fetch("/api/state", { method: "POST",
        keepalive: keepalive && text.length < 60_000,
        headers: { "content-type": "application/json" }, body: text });
      const ack = await r.json().catch(() => ({} as any));
      return { r, ack };
    };
    const mergeConflict = async (ack: any) => {
      // Another tab/device saved first: union-merge server truth
      // with this tab's edits (tombstones respected in mergeProfile),
      // then the effect re-saves the union. The richer tab wins;
      // nothing downgrades to the poorer copy.
      const s = await fetchAllState(true);
      const serverMine = (s.profiles as Profile[] | undefined)?.find((sp) => sp.id === meId);
      if (serverMine) {
        syncedRef.current = JSON.stringify(serverMine);
        syncVersionRef.current = serverMine.syncVersion ?? ack.syncVersion ?? baseVersion;
        setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) =>
          p.id === meId ? mergeProfile(serverMine, mine, { localAvatarWins: true }) : p) }));
      }
      setSyncErrorMsg(describeSyncFailure("Save", 409, ack.error));
    };
    const succeed = (version: number,
        replacements?: PhotoReplacement[]) => {
      // Photos may have moved to Blob: rewrite local data URLs to
      // the hosted URLs the ack named, so this tab, other tabs and
      // the server all hold the same small profile.
      const canonical = applyPhotoReplacements(mine, replacements);
      syncedRef.current = JSON.stringify(canonical);
      syncVersionRef.current = version;
      saveAttemptsRef.current = 0; setSyncErrorMsg(null);
      setSyncOkNonce((n) => n + 1);
      if (replacements?.length) setDb((prev) => prev && ({ ...prev,
        profiles: prev.profiles.map((p) => p.id === meId
          ? applyPhotoReplacements(p, replacements) : p) }));
      try { const q = readPending(meId);
        if (q && JSON.stringify(q.profile) === raw)
          localStorage.removeItem(pendingKey(meId)); } catch { /* noop */ }
    };
    const save = async (keepalive = false) => {
      if (saving || raw === syncedRef.current) return;
      saving = true;
      try {
        if (raw.length <= MAX_CHUNK_BYTES) {
          const { r, ack } = await post({ profile: mine, baseVersion }, keepalive);
          if (r.status === 409) { await mergeConflict(ack); return; }
          if (r.ok && ackMatches(ack, mine, baseVersion)) succeed(ack.syncVersion, ack.photoReplacements);
          else fail("Save", r.status, ack.error ??
            (r.ok ? "The server acknowledgement did not match this tab's counts." : undefined));
          return;
        }
        // Oversized (photo data URLs): slim core first, verified by
        // its own ack, then photos in chunks under the limit, each
        // acked. A single whole-profile POST this big is rejected
        // 413 at Vercel's edge and never reaches the server.
        const { core, items } = splitProfile(mine);
        const chunks = chunkItems(items);
        const coreRes = await post(
          { mode: "core", profile: core, baseVersion }, keepalive);
        if (coreRes.r.status === 409) { await mergeConflict(coreRes.ack); return; }
        if (!coreRes.r.ok || !ackMatches(coreRes.ack, core, baseVersion)) {
          fail("Save (core profile)", coreRes.r.status, coreRes.ack.error ??
            (coreRes.r.ok ? "The server acknowledgement did not match the core counts." : undefined));
          return;
        }
        // Core landed: rebase the queue entry so a reload retries
        // from the new version instead of conflicting with itself.
        baseVersion = coreRes.ack.syncVersion;
        syncVersionRef.current = baseVersion;
        queuePending();
        setSyncErrorMsg(`Core profile saved. Uploading photos in ${chunks.length} chunk${chunks.length === 1 ? "" : "s"}…`);
        let lastAck: any = coreRes.ack;
        const replacements: PhotoReplacement[] =
          [...(coreRes.ack.photoReplacements ?? [])];
        for (let i = 0; i < chunks.length; i++) {
          const { r, ack } = await post({ mode: "chunk",
            expectVersion: baseVersion, items: chunks[i] }, false);
          if (r.status === 409) { await mergeConflict(ack); return; }
          if (!r.ok || ack.saved !== meId || ack.applied !== chunks[i].length) {
            fail(`Photo upload ${i + 1} of ${chunks.length}`, r.status,
              ack.error ?? (r.ok ? "The server did not confirm every photo in this chunk." : undefined));
            return;
          }
          lastAck = ack;
          replacements.push(...(ack.photoReplacements ?? []));
        }
        if (countsMatch(lastAck, mine)) succeed(baseVersion, replacements);
        else fail("Save", 200,
          "The server counts after uploading photos do not match this tab yet.");
      } catch (e) {
        fail("Save", 0, e instanceof Error ? e.message : undefined);
      } finally { saving = false; }
    };
    const t = setTimeout(() => { void save(); }, 800);
    const retry = setInterval(() => { void save(); }, retryDelayMs(saveAttemptsRef.current));
    const onFocus = () => { void save(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    // Tab closing / switching away inside the debounce window must not
    // lose the edit (the next fresh tab would then read the old copy).
    const onHide = () => { if (document.visibilityState === "hidden") void save(true); };
    document.addEventListener("visibilitychange", onHide);
    return () => { clearTimeout(t); clearInterval(retry);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      document.removeEventListener("visibilitychange", onHide); };
  }, [db, cloud, loggedIn, meId, syncNonce]);
  // Cross-tab / cross-device sync: another tab's local write, or
  // returning to this tab, pulls the newest copy in — but only while
  // this tab has no unsaved edit of its own to protect.
  useEffect(() => {
    const cleanMine = () => {
      const { cloud: c, loggedIn: l, meId: id } = authRef.current;
      if (!c || !l || !id || !dbRef.current) return null;
      const mine = dbRef.current.profiles.find((p) => p.id === id);
      return mine && JSON.stringify(mine) === syncedRef.current ? id : null;
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key !== KEY || !e.newValue || e.newValue === lastLocalWriteRef.current) return;
      if (!cleanMine() && authRef.current.loggedIn) return;
      try { const next = JSON.parse(e.newValue) as ProfileDB;
        if (next.profiles?.length) setDb(next); } catch { /* ignore */ }
    };
    const refetch = async () => {
      const { cloud: c, loggedIn: l, meId: id } = authRef.current;
      if (!c) return;
      // Logged in with an unsaved edit: never overwrite it. Guests
      // and clean tabs always take the newest server copy, so other
      // bakers' new reviews/photos show up without a reload.
      if (l && !cleanMine()) return;
      try {
        const s = await fetchAllState();
        if (!s.configured || !s.profiles?.length) return;
        if (l && s.me?.id !== id) return;
        const serverMine = l
          ? (s.profiles as Profile[]).find((sp) => sp.id === id) : undefined;
        if (l && (!serverMine || JSON.stringify(serverMine) === syncedRef.current)) {
          // My profile is current, but other bakers may not be.
          setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) =>
            p.id === id ? p
              : (s.profiles as Profile[]).find((sp) => sp.id === p.id) ?? p) }));
          return;
        }
        if (l && !cleanMine()) return; // an edit landed while fetching
        if (serverMine) { syncedRef.current = JSON.stringify(serverMine); syncVersionRef.current = serverMine.syncVersion ?? syncVersionRef.current; }
        setDb((prev) => {
          if (!prev) return prev;
          const all = [
            ...(s.profiles as Profile[]),
            ...prev.profiles.filter((p) => !(s.profiles as Profile[]).some((sp) => sp.id === p.id)),
          ];
          return { ...prev, profiles: id
            ? rescueSplitIdentity(all, id, prev.profiles) : all };
        });
      } catch { /* offline: keep showing the local copy */ }
    };
    // Navigation and a 45s visible-tab timer refresh everything,
    // throttled so rapid tab-hopping doesn't hammer the APIs.
    const refreshAll = () => {
      const now = Date.now();
      if (now - lastRefreshRef.current < 10_000) return;
      lastRefreshRef.current = now;
      void refetch();
      feedRefreshRef.current?.();
    };
    refreshRef.current = refreshAll;
    const onVisible = () => { if (document.visibilityState === "visible") refreshAll(); };
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refreshAll();
    }, 45_000);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  const [updateReady, setUpdateReady] = useState(false);
  // Service worker: offline shell + background timer alerts.
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      // Auto-refresh to new deploys: check for a new worker whenever
      // the tab regains focus, and reload once when it takes over
      // (not on first install, when there is nothing to replace) —
      // but never over an unsaved draft. A dirty form field, an open
      // dialog/sheet, or a saved import draft defers the reload to
      // an "update ready" banner the baker taps when ready.
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloading = false;
      const hasUnsavedDraft = () => {
        try {
          if (localStorage.getItem("bakingHubImportDraftV1")) return true;
        } catch { /* storage unavailable */ }
        if (document.querySelector('[role="dialog"], .sheet')) return true;
        return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          "input, textarea")].some((el) =>
          el.type !== "search" && !el.closest(".search") && el.value.trim()
          && el.value !== el.defaultValue);
      };
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!hadController || reloading) return;
        if (hasUnsavedDraft()) { setUpdateReady(true); return; }
        reloading = true; window.location.reload();
      });
      navigator.serviceWorker.register("/sw.js").then((reg) => {
        const check = () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); };
        window.addEventListener("focus", check);
        document.addEventListener("visibilitychange", check);
        setInterval(check, 60 * 60 * 1000);
      }).catch(() => {});
    }
  }, []);
  // First visit only. A directly linked recipe never gets the welcome
  // screen over it, and that visit does not count as seeing it.
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      // A ?queue= deep link (params already stripped, pending link in
      // sessionStorage) also skips welcome: login/queue comes first.
      const directRecipe = ["recipe", "recipeId", "id", "r", "queue"].some((k) => params.has(k))
        || /(?:^|[#&/])recipe(?:=|\/|$)/i.test(window.location.hash)
        || Boolean(sessionStorage.getItem(PENDING_QUEUE_KEY));
      if (!directRecipe && !localStorage.getItem(WELCOME_KEY)) setWelcomeOpen(true);
    } catch { /* storage unavailable: skip rather than nag every load */ }
  }, []);
  const closeWelcome = (then?: () => void) => {
    try { localStorage.setItem(WELCOME_KEY, "1"); } catch { /* noop */ }
    setWelcomeOpen(false);
    then?.();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearchOpen((v) => !v); }
      if (e.key === "Escape") {
        // Close only the topmost layer (render order: cookbook >
        // welcome > search > sheet > recipe > menus), so Esc from
        // profile-over-recipe returns to the recipe, not the grid.
        if (cookbookOpen) setCookbookOpen(false);
        else if (welcomeOpen) closeWelcome();
        else if (searchOpen) setSearchOpen(false);
        else if (sheet) closeSheet();
        else if (openId !== null) closeRecipeViaBack();
        else setAccountOpen(false);
      } };
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest(".account-menu")) setAccountOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown); };
  });

  const account: Profile | undefined =
    db?.profiles.find((p) => p.id === (cloud && meId ? meId : db.activeId)) ?? db?.profiles[0];
  const me: Profile | undefined = !db ? undefined : loggedIn ? account : GUEST;
  // Called after the server confirms login / claim / register.
  const onAuth = async (id: string) => {
    setMeId(id); setLoggedIn(true);
    // Push ownership is per account: let the timer footer
    // re-reconcile this device's subscription for the new session.
    try { window.dispatchEvent(new Event("baking-auth-changed")); } catch { /* noop */ }
    try { localStorage.setItem(SESSION_KEY, id); } catch { /* noop */ }
    setDb((prev) => prev && ({ ...prev, activeId: id }));
    try {
      const s = await fetchAllState();
      if (s.configured && s.profiles?.length) {
        const serverMine = (s.profiles as Profile[]).find((sp) => sp.id === id);
        syncedRef.current = serverMine ? JSON.stringify(serverMine) : null;
        syncVersionRef.current = serverMine?.syncVersion ?? 0;
        const pending = readPending(id);
        if (pending) setSyncErrorMsg(
          "Queued changes on this device have not synced yet — retrying automatically. Do not clear browser data.");
        setPendingOther(scanAllPending()
          .find((p) => p.profile.id !== id)?.profile.name ?? null);
        setDb((prev) => {
          if (!prev) return prev;
          const all = [
            ...(s.profiles as Profile[]).map((sp) =>
              sp.id === id ? mergeProfile(mergeProfile(sp, prev.profiles.find((p) => p.id === id)), pending?.profile, { localAvatarWins: Boolean(pending) }) : sp),
            ...prev.profiles.filter((p) => !(s.profiles as Profile[]).some((sp) => sp.id === p.id)),
          ];
          return { activeId: id, profiles: rescueSplitIdentity(all, id, prev.profiles) };
        }); }
    } catch { /* local copy still shows */ }
  };
  const logInLocal = (id: string) => { // no-database fallback only
    setLoggedIn(true);
    try { localStorage.setItem(SESSION_KEY, id); } catch { /* noop */ }
    setDb((prev) => prev && ({ ...prev, activeId: id }));
  };
  const logOut = async () => {
    // The saved push endpoint belongs to the account logging out:
    // forget it so guest timers never schedule against it (the
    // browser subscription itself re-registers on next login).
    clearSavedPushEndpoint();
    try { window.dispatchEvent(new Event("baking-auth-changed")); } catch { /* noop */ }
    if (cloud) { try { await fetch("/api/auth", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "logout" }) }); } catch { /* cookie expires anyway */ } }
    setLoggedIn(false); setMeId(null); syncedRef.current = null; setSheet(null);
    setSyncErrorMsg(null);
    setPendingOther(scanAllPending()[0]?.profile.name ?? null);
    setFavOnly(false); setDoneOnly(false); setMineOnly(false);
    try { localStorage.setItem(SESSION_KEY, "out"); } catch { /* noop */ }
    // Clear my private data from this device; the account keeps it all.
    if (cloud && meId) setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) =>
      p.id === meId ? { ...p, pantry: [], pantryMeta: {}, tools: [], favs: [], done: {}, imported: [], deletedImportedIds: [], checkedIngredients: {}, reelCollections: [], skippedReels: [], followingCookbooks: [], likedCookbooks: [] } : p) }));
  };
  const requireLogin = () => { setSheet("profile"); };
  const viewLabel = { recipes: "All recipes", today: "Bake today", watch: "Watch",
    discover: "Discover", techniques: "Techniques", add: "Add a recipe" }[view];
  const openRecipe = (id: number) => { setRecipeReturn(null); setOpenId(id); };
  const openRecipeFrom = (from: "profile" | "pantry" | "search") => (id: number) => {
    setSheet(null); setSearchOpen(false); setRecipeReturn(from); setOpenId(id); };
  const closeRecipe = () => {
    setOpenId(null);
    if (recipeReturn === "search") setSearchOpen(true);
    else if (recipeReturn) setSheet(recipeReturn);
    setRecipeReturn(null); };
  // Browser Back closes an open recipe instead of leaving the site.
  const recipeHistoryRef = useRef(false);
  useEffect(() => {
    if (openId === null) return;
    if (!recipeHistoryRef.current) {
      window.history.pushState({ bakingRecipe: openId }, "");
      recipeHistoryRef.current = true;
    }
    const onPop = () => { recipeHistoryRef.current = false; closeRecipe(); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId !== null]);
  const closeRecipeViaBack = () => {
    if (recipeHistoryRef.current) window.history.back();
    else closeRecipe();
  };
  const closeSheet = () => {
    const back = sheet === "profile" ? profileReturn : null;
    setSheet(back); setProfileReturn(null); };
  const recipeBackLabel = recipeReturn === "profile" ? "← Back to profile"
    : recipeReturn === "pantry" ? "← Back to pantry"
    : recipeReturn === "search" ? "← Back to search"
    : `← ${viewLabel}`;
  const sheetBackLabel = openId !== null ? "← Back to recipe"
    : profileReturn === "pantryGuest" && sheet === "profile" ? "← Back to pantry"
    : `← ${viewLabel}`;
  const pantry = useMemo(() => new Set(me?.pantry ?? []), [me]);
  const updateMe = (fn: (p: Profile) => Profile) => {
    if (!loggedIn) { requireLogin(); return; }
    setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) => (p.id === account?.id ? fn(p) : p)) }));
  };

  // Delete one of my own added recipes from a card: extractor imports
  // are tombstoned on the server first (so they leave everyone's book
  // and cannot resurface), then my profile drops it with its marks.
  const deleteOwnFromCard = async (r: Recipe) => {
    setDeleteCardTarget(null);
    if (!isOwnRecipe(r, me)) return;
    if (r.extractorId && !(await deleteExtractorRecipe(r))) {
      setQueueToast({ msg: "Could not delete that recipe just now — try again in a little while." });
      return;
    }
    setExtracted((prev) => prev.filter((x) => x.id !== r.id));
    updateMe((p) => deleteOwnImported(p, r.id));
  };

  // My uploads, minus anything I deleted (a stale local copy may
  // still list a deleted upload until the next merge).
  const myUploadedIds = new Set([
    ...(me?.imported ?? []).map((r) => r.id),
    ...extracted.filter((r) => loggedIn && r.ownerId === me?.id).map((r) => r.id),
  ].filter((id) => !(me?.deletedImportedIds ?? []).includes(id)));
  const allRecipes = useMemo(() => {
    const seen = new Set<number>(); const out: Recipe[] = [];
    const mine = (me?.imported ?? [])
      .filter((r) => !(me?.deletedImportedIds ?? []).includes(r.id));
    // Other bakers' uploads are public on their profile and openable,
    // but they do not join the main grid (see recipesOnly below).
    const others = (db?.profiles ?? [])
      .filter((p) => p.id !== me?.id)
      .flatMap((p) => (p.imported ?? [])
        .filter((r) => !(p.deletedImportedIds ?? []).includes(r.id)));
    // My deleted extractor imports stay hidden even if this tab's
    // extractor feed predates the deletion.
    const liveExtracted = extracted
      .filter((r) => !(me?.deletedImportedIds ?? []).includes(r.id));
    for (const r of [...(data?.recipes ?? []), ...mine, ...others, ...liveExtracted])
      if (!seen.has(r.id)) { seen.add(r.id); out.push(r); }
    return out;
  }, [data, db, me, extracted]);
  // Extractor-queue imports are finished public recipes and belong in
  // the grid (Imported badge and all); only another baker's direct
  // uploads stay profile-only.
  const inMainGrid = (r: Recipe) =>
    !r.imported || Boolean(r.extractorId) || myUploadedIds.has(r.id);
  const recipesOnly = useMemo(() => allRecipes.filter((r) => !isTechnique(r) && inMainGrid(r)),
    [allRecipes]); // eslint-disable-line
  const techniques = useMemo(() => allRecipes.filter((r) => isTechnique(r) && inMainGrid(r)),
    [allRecipes]); // eslint-disable-line
  const groups = useMemo(() => {
    if (!data || !me) return [];
    const query = q.toLowerCase();
    // Techniques tab lists techniques; searching surfaces them anywhere;
    // otherwise the main grid / Watch stay recipes-only.
    const base = view === "techniques" ? techniques : query ? [...recipesOnly, ...techniques] : recipesOnly;
    const list = base.filter((r) =>
      (cat === "All" || r.category === cat) && (!tag || hasFlavor(r, tag)) &&
      matchesTime(r, timeFilter) && (!difficulty || difficultyOf(r) === difficulty) &&
      (!favOnly || me.favs.includes(r.id)) && (!doneOnly || isMade(me, r.id)) &&
      (!mineOnly || myUploadedIds.has(r.id) || (view === "techniques" && me.favs.includes(r.id))) &&
      (!query || `${r.title} ${r.groupLabel ?? ""} ${r.creator} ${r.tags.join(" ")} ${r.summary}`.toLowerCase().includes(query)));
    // Versions only for the same exact item (see lib/versions):
    // distinct bakes that share a broad label stay separate cards.
    return groupVersions(list);
  }, [data, me, q, cat, tag, timeFilter, difficulty, favOnly, doneOnly, mineOnly, allRecipes, recipesOnly, techniques, view]);

  // Split identity still unmerged on the server: another account
  // with a matching name may hold this baker's earlier bakes and
  // uploads, so this account's counts can look near-empty next to a
  // tab that merged local history. The note by the filter chips
  // says so, without showing the other account's private numbers.
  // Dismissal is per account pair on this device; merging the
  // accounts also dismisses it (see the profile merge form).
  // Gate on the sibling actually holding history mine lacks (p1
  // holds one shared rating — an echo, not a split identity), and
  // never while a local sync is pending: then the richer local
  // same-account history is the issue, and the sync banner (not a
  // password merge) is the fix.
  const splitSiblingId = loggedIn && cloud && db && me && !syncErrorMsg && !pendingOther
    ? db.profiles.find((p) => p.id !== me.id && sameBakerName(p.name, me.name)
        && siblingHoldsMeaningfulData(p, me))?.id : undefined;
  const splitNoteKey = splitSiblingId && me
    ? `bakingSplitNoteDismissed:${me.id}:${splitSiblingId}` : "";
  useEffect(() => {
    try { setSplitNoteDismissed(Boolean(splitNoteKey &&
      localStorage.getItem(splitNoteKey))); }
    catch { setSplitNoteDismissed(false); }
  }, [splitNoteKey]);

  const updateBannerEl = updateReady && (
    <div className="queue-toast" role="status">
      <span>A Baking Hub update is ready. Your draft is kept as it is — reload when you are ready.</span>
      <button type="button" onClick={() => window.location.reload()}>Reload now</button>
      <button type="button" aria-label="Dismiss update notice"
        onClick={() => setUpdateReady(false)}>×</button>
    </div>);
  const queueToastEl = queueToast && (
    <div className="queue-toast" role={/could not|failed|unavailable|too many|log in to/i.test(queueToast.msg) ? "alert" : "status"}>
      <span>{queueToast.msg}</span>
      {queueToast.action === "login" &&
        <button type="button" onClick={() => setSheet("profile")}>Log in</button>}
      {queueToast.action === "retry" && pendingQueue &&
        <button type="button" onClick={retryQueueDeepLink}>Try again</button>}
      {queueToast.action === "view" && queueToast.recipeId != null &&
        <button type="button" onClick={() => {
          setView("recipes"); openRecipe(queueToast.recipeId!);
          dismissQueueToast();
        }}>View</button>}
      <button type="button" aria-label="Dismiss" onClick={dismissQueueToast}>×</button>
    </div>);
  if (!data || !db || !me) return (<>
    {/* Loading shell, not a gate: the page shape (title, search,
        tabs, card skeletons) is here from the first paint, with a
        plain Retry if it takes too long or fails. */}
    <header className="hero hero-compact">
      <div className="hero-inner">
        <h1 className="logo" aria-label="Baking Hub"><span className="logo-word">Baking <em>Hub</em></span></h1>
        <div className="bar hero-search-bar" aria-hidden="true">
          <span className="skeleton skeleton-search" />
        </div>
      </div>
    </header>
    <main aria-busy={!loadFailed}>
      {loadFailed ? (
        <div className="empty-state" role="alert">
          <p>Your recipes could not load. Check your connection and try again.</p>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>Retry</button>
        </div>
      ) : (<>
        <p className="count" role="status">Loading your recipes…</p>
        <div className="grid" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="card skeleton-card">
              <span className="skeleton skeleton-media" />
              <span className="skeleton skeleton-line wide" />
              <span className="skeleton skeleton-line" />
            </div>))}
        </div>
        {loadSlow && (
          <div className="empty-state" role="alert">
            <p>This is taking longer than usual. Your recipes are still on their way.</p>
            <button className="btn btn-primary" onClick={() => window.location.reload()}>Retry</button>
          </div>)}
      </>)}
    </main>
    {updateBannerEl}
    {queueToastEl}
    {welcomeOpen && <WelcomeScreen onClose={() => closeWelcome()}
      onLogin={() => closeWelcome(() => setSheet("profile"))} />}
  </>);
  // Filter counts count grouped cards (versions collapse into one
  // card) over the same base list the grid uses — searching surfaces
  // techniques in the grid, so counts must include them too, or a
  // chip count disagrees with the cards under it. Category/time/
  // difficulty/flavor counts apply every other active filter.
  // The personal chips (Favorites / Made / Your uploaded) are the
  // exception: each shows its own total within the search/category
  // context, never narrowed by the other personal toggles. Narrowing
  // them made "Made 20" collapse to "Made 0" the moment "Your
  // uploaded" was tapped, which read as the bakes vanishing; the
  // grid count line and active-filter pills show the intersection.
  const groupCount = (dimension: "cat" | "time" | "difficulty" | "flavor" | "done" | "mine" | "fav",
    predicate: (r: Recipe) => boolean) => {
    const query = q.toLowerCase();
    const personal = dimension === "fav" || dimension === "done" || dimension === "mine";
    const base = query ? [...recipesOnly, ...techniques] : recipesOnly;
    const keys = new Set<string>();
    for (const r of base) {
      if (!predicate(r)) continue;
      if (dimension !== "cat" && cat !== "All" && r.category !== cat) continue;
      if (dimension !== "flavor" && tag && !hasFlavor(r, tag)) continue;
      if (dimension !== "time" && !matchesTime(r, timeFilter)) continue;
      if (dimension !== "difficulty" && difficulty && difficultyOf(r) !== difficulty) continue;
      if (!personal && favOnly && !me.favs.includes(r.id)) continue;
      if (!personal && doneOnly && !isMade(me, r.id)) continue;
      if (!personal && mineOnly && !myUploadedIds.has(r.id)) continue;
      if (query && !`${r.title} ${r.groupLabel ?? ""} ${r.creator} ${r.tags.join(" ")} ${r.summary}`
        .toLowerCase().includes(query)) continue;
      keys.add(versionKey(r.title));
    }
    return keys.size;
  };
  const cats = [...new Set(recipesOnly.map((r) => r.category))]
    .sort((a, b) => groupCount("cat", (r) => r.category === b)
      - groupCount("cat", (r) => r.category === a));
  const flavors = FLAVORS
    .map((f) => ({ value: f, count: groupCount("flavor", (r) => hasFlavor(r, f)) }))
    .filter((f) => f.count > 0)
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, 18);
  // Personal chip counts are stable totals for this account within
  // the current search/category context (see groupCount): tapping
  // "Your uploaded" shows exactly uploadedCount cards, and Made /
  // Favorites keep showing their totals instead of collapsing.
  // Bar counts = profile counts, same definition everywhere
  // (Dec 30: they didn't match — bar version-grouped/grid-only,
  // profile raw). Distinct recipes: made (incl. rated), favorites,
  // uploaded, whether or not still in the main grid.
  const favCount = loggedIn ? new Set(me.favs).size : 0;
  const madeCount = loggedIn ? madeIds(me).length : 0;
  const uploadedCount = loggedIn ? myUploadedIds.size : 0;
  const myTechniqueCount = loggedIn
    ? techniques.filter((r) => myUploadedIds.has(r.id) || me.favs.includes(r.id)).length : 0;
  // Fresh ideas, organized: ranked shelves from favorites / made /
  // ratings / pantry when logged in, theme shelves for guests.
  // Ideas already saved to the book drop out entirely.
  const freshSections = rankIdeas(data.ideas, recipesOnly, loggedIn ? me : null);
  const splitSibling = splitSiblingId
    ? db.profiles.find((p) => p.id === splitSiblingId) : undefined;
  const groupedFilterCount =
    (cat !== "All" ? 1 : 0) + (timeFilter ? 1 : 0) + (difficulty ? 1 : 0) + (tag ? 1 : 0);
  const clearGroupedFilters = () => {
    setCat("All"); setTimeFilter(""); setDifficulty(""); setTag("");
  };
  const open = allRecipes.find((r) => r.id === openId) ?? null;
  const bakeToday = () => { setView("today"); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const clearFilters = () => { setQ(""); clearGroupedFilters(); setFavOnly(false); setDoneOnly(false); setMineOnly(false); };
  const shortcodeOf = (u: string | null | undefined) => u?.match(/instagram\.com\/(?:reel|p)\/([\w-]+)/)?.[1] ?? null;
  const savedRecipeForUrl = (url: string | null | undefined) => {
    if (!url) return undefined;
    const code = shortcodeOf(url);
    return allRecipes.find((r) => r.sourceUrl === url ||
      (code && (shortcodeOf(r.sourceUrl) === code || shortcodeOf(r.embedUrl) === code)));
  };
  const inBook = (url: string | null | undefined) => Boolean(savedRecipeForUrl(url));
  // Pressing "Saved" anywhere opens that recipe on this site.
  const openSavedRecipe = (url: string | null | undefined) => {
    const recipe = savedRecipeForUrl(url);
    if (recipe) openRecipe(recipe.id);
  };
  const addState = (url: string | null | undefined): "add" | "queued" | "added" => {
    if (!url) return "add";
    if (inBook(url) || queueStatus[url] === "done") return "added";
    if (queueStatus[url] === "pending" || queueStatus[url] === "processing") return "queued";
    return "add";
  };
  const addToBook = async (url: string, title?: string) => {
    if (!loggedIn) { requireLogin(); return; }
    if (addState(url) !== "add") return;
    setQueueStatus((prev) => ({ ...prev, [url]: "pending" }));
    try {
      const res = await fetch("/api/extractor", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, notes: title ? `From Watch/Bake Today: ${title}` : undefined }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQueueStatus((prev) => { const n = { ...prev }; delete n[url]; return n; });
        showQueueToast(apiMsg(res.status, d, "Could not save that recipe — try again."),
          res.status === 401 ? "login" : undefined);
      }
      else if (d.duplicate) setQueueStatus((prev) => ({ ...prev, [url]: d.item?.status ?? "pending" }));
    } catch {
      setQueueStatus((prev) => { const n = { ...prev }; delete n[url]; return n; });
      showQueueToast("Could not reach Baking Hub to save that — check your connection and try again.");
    }
  };
  const activeFilters: { key: string; label: string; clear: () => void }[] = [
    ...(q.trim() ? [{ key: "q", label: `Search: \u201c${q.trim()}\u201d`, clear: () => setQ("") }] : []),
    ...(cat !== "All" ? [{ key: "cat", label: cat[0].toUpperCase() + cat.slice(1), clear: () => setCat("All") }] : []),
    ...(timeFilter ? [{ key: "time",
      label: TIME_FILTERS.find((f) => f.value === timeFilter)?.label ?? timeFilter,
      clear: () => setTimeFilter("") }] : []),
    ...(difficulty ? [{ key: "difficulty", label: difficulty, clear: () => setDifficulty("") }] : []),
    ...(tag ? [{ key: "tag", label: tag, clear: () => setTag("") }] : []),
    ...(favOnly ? [{ key: "fav", label: "Favorites", clear: () => setFavOnly(false) }] : []),
    ...(doneOnly ? [{ key: "done", label: "Made", clear: () => setDoneOnly(false) }] : []),
    ...(mineOnly ? [{ key: "mine", label: "Your uploaded", clear: () => setMineOnly(false) }] : []),
  ];

  // Tab switches land at the top of the new view: from deep in the
  // recipe grid, Discover/Watch headings would otherwise sit far
  // above the viewport and look like nothing happened.
  const goView = (v: typeof view) => {
    // Recipe filters belong to Recipes/Techniques only. Leaving for
    // Watch (or Today/Discover/Add) closes the filter panel so it
    // cannot linger over a feed it does not apply to.
    if (v !== "recipes" && v !== "techniques") setShowTags(false);
    setView(v);
    setViewAnnounce({ recipes: "Recipes", today: "Bake today", watch: "Watch",
      discover: "Discover", techniques: "Techniques", add: "Add a recipe" }[v]);
    refreshRef.current?.(); // navigation never shows stale data
    // Double rAF: the hero shrinks on non-recipe views, so wait for
    // that layout, then land keyboard/screen-reader focus on the
    // new view heading instead of leaving it on the tab.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.querySelector(".toolbar")?.scrollIntoView({ block: "start" });
      document.querySelector<HTMLElement>("[data-view-heading]")
        ?.focus({ preventScroll: true });
    }));
  };
  const searchPlaceholder =
    view === "discover" ? "Search cookbooks and bakes…"
    : view === "watch" ? "Search reels…"
    : view === "techniques" ? "Search techniques…"
    : "Search recipes, techniques, reels…";

  return (
    <>
      <header className={`hero${view !== "recipes" || returning ? " hero-compact" : ""}`}>
        {heroIconsReady
          ? <BakingIcons variant="hero" />
          : <div className="baking-icons baking-icons-hero" aria-hidden="true" />}
        <div className="hero-inner">
        <h1 className="logo" aria-label="Baking Hub">
          <svg className="logo-mark" viewBox="0 0 64 64" aria-hidden="true">
            <circle cx="32" cy="32" r="30" className="logo-badge" />
            <path className="logo-whisk" d="M32 12c7 6 10 12 10 19a10 10 0 1 1-20 0c0-7 3-13 10-19Z" />
            <path className="logo-whisk" d="M32 12c3 6 4.5 12 4.5 19a4.5 10 0 1 1-9 0C27.5 24 29 18 32 12Z" />
            <path className="logo-handle" d="M32 41v11" />
            <circle cx="47" cy="15" r="4" className="logo-cherry" />
          </svg>
          <span className="logo-word">Baking <em>Hub</em></span>
        </h1>
        <div className="bar hero-search-bar">
          <label className="search hero-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" placeholder={searchPlaceholder} value={q}
              aria-label={searchPlaceholder.replace("…", "")}
              onChange={(e) => setQ(e.target.value)} />
            {q && (
              <button type="button" className="search-clear" aria-label="Clear search"
                onClick={(e) => { setQ("");
                  e.currentTarget.closest("label")?.querySelector("input")?.focus(); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>)}
            <button type="button" className="search-kbd" onClick={() => setSearchOpen(true)}
              aria-label="Open search everything">Ctrl K</button>
          </label>
        </div>
      </div></header>

      <p className="sr-only" role="status" aria-live="polite">{viewAnnounce}</p>
      <div className="toolbar"><div className="toolbar-inner">
        <div className="nav-primary">
          <div className={`view-tabs-wrap${tabsHint.left ? " can-left" : ""}${tabsHint.right ? " can-right" : ""}`}>
          <nav aria-label="View" className="view-tabs" ref={tabsRef} onScroll={updateTabsHint}>
            <button className={view === "recipes" ? "on" : ""} aria-current={view === "recipes" ? "page" : undefined} onClick={() => goView("recipes")}>Recipes</button>
            <button className={view === "today" ? "on" : ""} aria-current={view === "today" ? "page" : undefined} onClick={() => goView("today")}>Bake today</button>
            <button className={view === "watch" ? "on" : ""} aria-current={view === "watch" ? "page" : undefined} onClick={() => goView("watch")}>Watch</button>
            <button className={view === "discover" ? "on" : ""} aria-current={view === "discover" ? "page" : undefined} onClick={() => goView("discover")}>Discover</button>
            <button className={view === "techniques" ? "on" : ""} aria-current={view === "techniques" ? "page" : undefined} onClick={() => goView("techniques")}>Techniques</button>
          </nav>
          {tabsHint.right && (
            <button type="button" className="view-tabs-more" aria-label="Show more tabs"
              onClick={() => tabsRef.current?.scrollBy({ left: 180,
                behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
            </button>)}
          </div>
          <div className="nav-primary-right">
            <button className={`btn btn-primary nav-add${view === "add" ? " on" : ""}`}
              aria-current={view === "add" ? "page" : undefined} onClick={() => goView("add")}>
              <Icon name="plus" /> Add
            </button>
            {loggedIn ? (
              <div className={`account-menu${accountOpen ? " open" : ""}`}>
                <button className="account-trigger" aria-haspopup="true" aria-expanded={accountOpen}
                  aria-label={`Account menu for ${me.name}`}
                  onClick={() => setAccountOpen(!accountOpen)}
                  onKeyDown={(e) => { if (e.key === "Escape") setAccountOpen(false); }}>
                  <span className="monogram">{safePhoto(me.avatarUrl)
                    ? <img src={safePhoto(me.avatarUrl)!} alt="" /> : me.name.charAt(0)}</span>
                  <span className="account-name">{me.name}</span>
                  <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
                {accountOpen && (
                  <div className="account-panel" aria-label={`Account for ${me.name}`}
                    onKeyDown={(e) => { if (e.key === "Escape") setAccountOpen(false); }}>
                    <button type="button" onClick={() => { setAccountOpen(false); setSheet("profile"); }}>
                      <Icon name="user" /> Profile</button>
                    <button type="button" onClick={() => { setAccountOpen(false); logOut(); }}>
                      Log out</button>
                  </div>)}
              </div>
            ) : (
              <button className="login-btn" onClick={() => setSheet("profile")}><Icon name="user" /> Log in</button>
            )}
          </div>
        </div>
      </div></div>

      {/* Secondary row, filters and guest note live outside the sticky
          toolbar so an open filter panel scrolls with the page instead
          of being trapped inside a taller-than-viewport sticky header. */}
      <div className="toolbar-extras"><div className="toolbar-inner">
        <div className="nav-secondary">
          {(view === "recipes" || view === "techniques") && (<>
          <nav aria-label="Recipe filters" className="nav-filters">
            <button className={showTags || groupedFilterCount ? "on" : ""} aria-expanded={showTags}
              onClick={() => setShowTags(!showTags)}><Icon name="sliders" /> Filters{groupedFilterCount ? <span className="n">{groupedFilterCount}</span> : null}</button>
            {loggedIn && (<>
            <button className={favOnly ? "on" : ""} aria-pressed={favOnly} onClick={() => setFavOnly(!favOnly)}><HeartIcon filled={favOnly} /> Favorites{view === "recipes" ? <span className="n">{favCount}</span> : null}</button>
            <button className={doneOnly ? "on" : ""} aria-pressed={doneOnly} onClick={() => setDoneOnly(!doneOnly)}><Icon name="check" /> Made{view === "recipes" ? <span className="n">{madeCount}</span> : null}</button>
            <button className={mineOnly ? "on" : ""} aria-pressed={mineOnly} onClick={() => setMineOnly(!mineOnly)}><Icon name="upload" /> {view === "techniques" ? "My techniques" : "Your uploaded"}<span className="n">{view === "techniques" ? myTechniqueCount : uploadedCount}</span></button>
            </>)}
          </nav></>)}
          <nav aria-label="My kitchen" className="nav-kitchen">
            <span className="nav-group-label">My kitchen</span>
            <button onClick={() => loggedIn ? setSheet("pantry") : setSheet("pantryGuest")}><Icon name="jar" /> Pantry{loggedIn && me.pantry.length ? <span className="n">{me.pantry.length}</span> : null}</button>
            <button onClick={() => setCookbookOpen(true)}><Icon name="printer" /> Cookbook</button>
            <button onClick={openManualTimer}><Icon name="clock" /> Timer</button>
          </nav>
        </div>
        {syncErrorMsg && (
          <div className="account-split-note" role="alert">
            <p>Your changes are queued on this device and have not synced yet.
              Counts in this tab may differ from other tabs until they do.
              Do not clear browser data.</p>
            <details className="tech-details">
              <summary>Technical details</summary>
              <p>{syncErrorMsg}</p>
            </details>
            <button onClick={() => setSyncNonce((n) => n + 1)}>Retry now</button>
            {loggedIn && me && (
              <button onClick={() => downloadProfileBackup(me)}>
                Download backup</button>)}
          </div>)}
        {pendingOther && (
          <p className="account-split-note" role="status">
            Queued changes on this device for {pendingOther} have not
            synced. Log in as {pendingOther} on this device to sync
            them — do not clear browser data.
            <button onClick={() => setSheet("profile")}>Log in</button>
          </p>)}
        {splitSibling && !splitNoteDismissed &&
          (view === "recipes" || view === "techniques") && (
          <p className="account-split-note" role="note">
            Counts above are for {me.name}. Another account named{" "}
            {splitSibling.name} may hold your earlier bakes and uploads,
            so they are not counted here yet.
            <button onClick={() => setSheet("profile")}>Merge accounts</button>
            <button onClick={() => {
              try { localStorage.setItem(splitNoteKey, "1"); } catch { /* noop */ }
              setSplitNoteDismissed(true);
            }}>Dismiss</button>
            <span>If another tab or device shows more, open Baking Hub
              there while logged in as {me.name} so it can sync, then
              refresh here.</span>
          </p>)}
        {showTags && (view === "recipes" || view === "techniques") && (
          <section className="filter-panel" aria-label="Recipe filters">
            <div className="filter-panel-head">
              <h2>Filters</h2>
              <button type="button" className="filter-clear-all" onClick={clearGroupedFilters}
                disabled={!groupedFilterCount}>Clear all</button>
            </div>
            <div className="filter-groups">
              <div className="filter-group" role="group" aria-label="Type">
                <h3 className="filter-legend">Type</h3>
                <div className="filter-options">
                  <button type="button" className={cat === "All" ? "on" : ""} aria-pressed={cat === "All"}
                    onClick={() => { setCat("All"); if (view !== "recipes") setView("recipes"); }}>All types</button>
                  {cats.map((c) => (
                    <button key={c} type="button" className={cat === c ? "on" : ""} aria-pressed={cat === c}
                      onClick={() => { setCat(cat === c ? "All" : c); if (view !== "recipes") setView("recipes"); }}>
                      {c[0].toUpperCase() + c.slice(1)}
                      <span className="n">{groupCount("cat", (r) => r.category === c)}</span>
                    </button>))}
                </div>
              </div>
              <div className="filter-group" role="group" aria-label="Time">
                <h3 className="filter-legend">Time</h3>
                <div className="filter-options">
                  <button type="button" className={!timeFilter ? "on" : ""} aria-pressed={!timeFilter}
                    onClick={() => setTimeFilter("")}>Any time</button>
                  {TIME_FILTERS.map((f) => (
                    <button key={f.value} type="button" className={timeFilter === f.value ? "on" : ""}
                      aria-pressed={timeFilter === f.value}
                      onClick={() => setTimeFilter(timeFilter === f.value ? "" : f.value)}>
                      {f.label}
                      <span className="n">{groupCount("time", (r) => matchesTime(r, f.value))}</span>
                    </button>))}
                </div>
              </div>
              <div className="filter-group" role="group" aria-label="Difficulty">
                <h3 className="filter-legend">Difficulty</h3>
                <div className="filter-options">
                  <button type="button" className={!difficulty ? "on" : ""} aria-pressed={!difficulty}
                    onClick={() => setDifficulty("")}>Any difficulty</button>
                  {["Easy", "Moderate", "A project"].map((d) => (
                    <button key={d} type="button" className={difficulty === d ? "on" : ""}
                      aria-pressed={difficulty === d}
                      onClick={() => setDifficulty(difficulty === d ? "" : d)}>
                      {d}
                      <span className="n">{groupCount("difficulty", (r) => difficultyOf(r) === d)}</span>
                    </button>))}
                </div>
              </div>
              <div className="filter-group" role="group" aria-label="Flavor">
                <h3 className="filter-legend">Flavor</h3>
                <div className="filter-options">
                  <button type="button" className={!tag ? "on" : ""} aria-pressed={!tag}
                    onClick={() => setTag("")}>Any flavor</button>
                  {flavors.map((f) => (
                    <button key={f.value} type="button" className={tag === f.value ? "on" : ""}
                      aria-pressed={tag === f.value}
                      onClick={() => setTag(tag === f.value ? "" : f.value)}>
                      {f.value}<span className="n">{f.count}</span>
                    </button>))}
                </div>
              </div>
            </div>
          </section>)}
        {!loggedIn && (
          <p className="logged-out-note">Guest mode:
            <button onClick={() => setSheet("profile")}>Log in</button>
            for pantry, favorites and ratings.</p>)}
        {/* Active-filter pills are recipe-feed UI: never on Watch,
            Bake today, Discover or Add, even when filters are set. */}
        {(view === "recipes" || view === "techniques") && activeFilters.length > 0 && (
          <div className="active-filters" aria-label="Active filters">
            <span className="active-filters-label">Filtered by</span>
            {activeFilters.map((f) => (
              <button key={f.key} className="filter-pill" onClick={f.clear}
                aria-label={`Remove filter ${f.label}`}>{f.label}<span aria-hidden="true">×</span></button>))}
            <button className="clear-filters" onClick={clearFilters}>Clear all filters</button>
          </div>)}
      </div></div>

      <main>
       <ErrorBoundary key={view} label="That view did not load">
        {loggedIn && (() => {
          const soon = me.pantry.map(cleanIngredient)
            .map((ing) => ({ ing, exp: me.pantryMeta?.[ing]?.expires }))
            .filter((x) => x.exp)
            .map((x) => ({ ...x, days: Math.ceil((new Date(x.exp + "T12:00:00").getTime() - Date.now()) / 86400000) }))
            .filter((x) => x.days <= 7).sort((a, b) => a.days - b.days);
          if (!soon.length) return null;
          return (
            <button type="button" className="expiry-banner" onClick={() => setSheet("pantry")}>
              <Icon name="clock" />
              <span><b>Use soon:</b> {soon.map((x) =>
                `${x.ing} (${x.days < 0 ? "past its date" : x.days === 0 ? "today" : x.days === 1 ? "tomorrow" : `in ${x.days} days`})`).join(", ")}
</span>
            </button>);
        })()}
        {view === "today" ? (
          <BakeTodayPanel query={q} onQuery={setQ} me={me} pantry={pantry} loggedIn={loggedIn} recipes={recipesOnly}
            interests={[...new Set(recipesOnly.filter((r) => me.favs.includes(r.id))
              .flatMap((r) => [r.category, ...r.tags]))].slice(0, 10)}
            onOpen={openRecipe} addState={addState} onAdd={addToBook} onOpenSaved={openSavedRecipe} />
        ) : view === "add" ? (<>
          <ImportPanel me={me} updateMe={updateMe} loggedIn={loggedIn}
            onRequireLogin={requireLogin}
            onSaved={(id) => { setView("recipes"); openRecipe(id); }} />
          <ExtractorPanel me={me} loggedIn={loggedIn} onRequireLogin={requireLogin} onOpen={openRecipe}
            onExtracted={(recipes, append) => setExtracted((prev) => append
              ? [...new Map([...prev, ...recipes]
                  .map((r) => [r.extractorId ?? r.id, r] as const)).values()]
              : recipes)} queueOnly />
        </>) : view === "watch" ? (
          <WatchFeed query={q} saved={recipesOnly} onOpen={openRecipe} addState={addState} onAdd={addToBook} onOpenSaved={openSavedRecipe} loggedIn={loggedIn} me={me} updateMe={updateMe} onRequireLogin={requireLogin} onClearSearch={() => setQ("")} />
        ) : view === "discover" ? (
          <DiscoverCookbooks query={q} db={db} me={me} recipes={allRecipes} loggedIn={loggedIn}
            updateMe={updateMe} onRequireLogin={requireLogin} onOpen={openRecipe}
            onClearSearch={() => setQ("")} />
        ) : view === "techniques" ? (<>
          <div className="section-head techniques-head">
            <h2 tabIndex={-1} data-view-heading>Techniques</h2>
            <div className="segmented" role="group" aria-label="Whose techniques">
              <button type="button" aria-pressed={!mineOnly} className={!mineOnly ? "on" : ""}
                onClick={() => setMineOnly(false)}>Everybody</button>
              <button type="button" aria-pressed={mineOnly} className={mineOnly ? "on" : ""}
                onClick={() => loggedIn ? setMineOnly(true) : requireLogin()}>
                My techniques{loggedIn ? ` (${myTechniqueCount})` : ""}</button>
            </div>
          </div>
          <p className="count">{groups.length} technique{groups.length === 1 ? "" : "s"}{mineOnly ? " · yours (uploaded or favorited)" : " · everybody"}</p>
          <section className="grid">
            {groups.map((g) => <RecipeCard key={g[0].id} group={g} me={me} pantry={pantry} db={db}
              onOpen={() => openRecipe(g[0].id)}
              onDeleteOwn={loggedIn ? setDeleteCardTarget : undefined} />)}
          </section>
          {!groups.length && <div className="empty-state"><BakingIcons variant="empty" />
            <p>{mineOnly && !loggedIn ? "Log in to see your techniques."
              : mineOnly ? "No techniques of yours yet — favorite or upload one and it shows here."
              : q.trim() ? `No techniques match “${q.trim()}” — try a shorter search, or check the technique reels below.`
              : "No techniques match those filters."}</p>
            {mineOnly && !loggedIn
              ? <button className="btn btn-primary" onClick={requireLogin}>Log in</button>
              : <button className="btn" onClick={clearFilters}>Clear search and filters</button>}
          </div>}
          {!mineOnly && <TechniqueReels query={q} inBook={inBook} addState={addState} onAdd={addToBook}
            onClearSearch={() => setQ("")} />}
        </>) : (<>
        <div className="grid-head">
          <h2 tabIndex={-1} data-view-heading>Recipes</h2>
          <p className="count">{extractedReady ? groups.length : "…"} recipe{groups.length === 1 ? "" : "s"}{favOnly ? " · favorites" : ""}{doneOnly ? " · made" : ""}{mineOnly ? " · your uploaded" : ""}</p>
        </div>
        <section className="grid">
          {groups.map((g, gi) => <RecipeCard key={g[0].id} group={g} me={me} pantry={pantry} db={db}
            priority={gi < 2}
            onOpen={() => openRecipe(g[0].id)}
            onDeleteOwn={loggedIn ? setDeleteCardTarget : undefined} />)}
        </section>
        {!groups.length && <div className="empty-state"><BakingIcons variant="empty" />
          <p>{favOnly ? "No favorites match — tap Save on a recipe and it will show here."
            : doneOnly ? "Nothing made matches yet — bake one and tap “I've made this”."
            : mineOnly ? "You have not uploaded a recipe that matches — add one and it shows here."
            : q.trim() ? `Nothing matches “${q.trim()}” — try a flavor, a creator, or a shorter search.`
            : "Nothing matches those filters."}</p>
          <span className="empty-actions">
            <button className="btn" onClick={clearFilters}>Clear search and filters</button>
            {mineOnly && <button className="btn btn-primary" onClick={() => goView("add")}>Add a recipe</button>}
          </span>
        </div>}

        {!q && !favOnly && !doneOnly && !mineOnly && cat === "All" && !tag && !timeFilter && !difficulty && freshSections.length > 0 && (<>
        <div className="section-head"><h2>{loggedIn ? "Fresh ideas for you" : "Fresh ideas"}</h2>
          <p>{loggedIn ? "Sorted by your favorites, bakes and pantry — not scrambled." : "Grouped so you can browse by mood."}</p></div>
        {freshSections.map((section) => (
          <section key={section.title} className="fresh-section" aria-label={section.title}>
            <div className="fresh-subhead"><h3>{section.title}</h3><span>{section.note}</span></div>
            <div className="grid">
              {section.items.map((r) => { const i = r.idea; return (
            <article key={i.id} className="card idea-card">
              <div className={`media${i.imageUrl ? "" : " noembed"}`}>
                {i.imageUrl
                  ? <SafeImage src={i.imageUrl} alt={i.title} className="card-img" label={i.title} loading="lazy" />
                  : <span className="media-initial">{i.title.charAt(0)}</span>}
                {i.imageUrl && i.imageCredit && <span className="image-credit">Photo: {i.imageCredit}</span>}
              </div>
              <div className="body">
              <h3 className="card-title">{i.title}</h3><p className="creator">{i.creator}</p>
              {r.why && <p className="why">{r.why}</p>}
              {cardSummary(i.title, i.summary) && <p className="summary">{cardSummary(i.title, i.summary)}</p>}
              {cardTags(i.title, i.tags).length > 0 &&
                <div className="chips">{cardTags(i.title, i.tags).map((t) => <span key={t} className="chip">{t}</span>)}</div>}
              <div className="idea-actions">
                {i.sourceUrl && <AddToBookButton url={i.sourceUrl} title={i.title} state={addState(i.sourceUrl)} onAdd={addToBook} onOpenSaved={() => openSavedRecipe(i.sourceUrl)} compact />}
                {i.sourceUrl && <a className="text-link" href={safeHttps(i.sourceUrl) ?? undefined} target="_blank" rel="noreferrer">See the recipe <Icon name="external" /></a>}
              </div>
            </div></article>
              ); })}
            </div>
          </section>))}
        </>)}
        </>)}
      </ErrorBoundary>
      </main>
      {/* Phone bottom tab bar: the five pinned destinations stay
          reachable in every view, above the safe-area inset. */}
      <nav className="mobile-tabbar" aria-label="Main">
        <button type="button" aria-current={view === "discover" ? "page" : undefined}
          className={view === "discover" ? "on" : ""} onClick={() => goView("discover")}>
          <Icon name="compass" /><span>Discover</span></button>
        <button type="button" aria-current={view === "techniques" ? "page" : undefined}
          className={view === "techniques" ? "on" : ""} onClick={() => goView("techniques")}>
          <Icon name="whisk" /><span>Techniques</span></button>
        <button type="button" onClick={() => loggedIn ? setSheet("pantry") : setSheet("pantryGuest")}>
          <Icon name="jar" /><span>Pantry</span></button>
        <button type="button" onClick={() => setCookbookOpen(true)}>
          <Icon name="printer" /><span>Cookbook</span></button>
        <button type="button" onClick={openManualTimer}>
          <Icon name="clock" /><span>Timer</span></button>
      </nav>
      <InstallPrompt />
      <footer><p>Baking Hub</p><button type="button" className="footer-how" onClick={() => setWelcomeOpen(true)}>How it works</button></footer>

      {deleteCardTarget && isOwnRecipe(deleteCardTarget, me) && (
        <ConfirmDialog title="Delete this recipe?"
          body={`"${deleteCardTarget.title}" is a recipe you added. It will be removed from your book, along with your rating and bake photos for it. This cannot be undone.`}
          confirmLabel="Delete recipe"
          onConfirm={() => void deleteOwnFromCard(deleteCardTarget)}
          onCancel={() => setDeleteCardTarget(null)} />)}
      {open && <RecipeModal key={open.id} recipe={open} variants={allRecipes.filter((r) => sameItem(r, open))}
        me={me} db={db} pantry={pantry} updateMe={updateMe} loggedIn={loggedIn} onRequireLogin={requireLogin}
        onSwitch={setOpenId} backLabel={recipeBackLabel} onClose={closeRecipeViaBack}
        onNotify={(msg) => setQueueToast({ msg })} />}
      {sheet === "pantry" && <PantrySheet data={data} me={me} recipes={allRecipes} updateMe={updateMe}
        backLabel={sheetBackLabel}
        onClose={closeSheet} onOpen={openRecipeFrom("pantry")} />}
      {sheet === "pantryGuest" && <PantryGuestSheet backLabel={sheetBackLabel}
        onClose={closeSheet}
        onLogin={() => { setProfileReturn("pantryGuest"); setSheet("profile"); }} />}
      {sheet === "profile" && <ProfileSheet db={db} setDb={setDb} data={data} recipes={allRecipes} loggedIn={loggedIn}
        cloud={cloud} meId={meId} onAuth={onAuth} onLogInLocal={logInLocal} onLogOut={logOut}
        backLabel={sheetBackLabel}
        onClose={closeSheet} onOpen={openRecipeFrom("profile")}
        syncOkNonce={syncOkNonce}
        onNotify={(msg) => setQueueToast({ msg })} />}
      {searchOpen && <GlobalSearch recipes={recipesOnly} techniques={techniques} ideas={data.ideas}
        onClose={() => setSearchOpen(false)}
        onOpenRecipe={openRecipeFrom("search")}
        onWatch={() => { setSearchOpen(false); goView("watch"); }} />}
      {welcomeOpen && <WelcomeScreen onClose={() => closeWelcome()}
        onLogin={() => closeWelcome(() => setSheet("profile"))} />}
      {cookbookOpen && <CookbookSheet recipes={recipesOnly} me={me} loggedIn={loggedIn}
        backLabel={`← ${viewLabel}`} onClose={() => setCookbookOpen(false)} />}
      {updateBannerEl}
    {queueToastEl}
    </>
  );
}



/* ---------- first-visit welcome ---------- */
const WELCOME_FEATURES = [
  { icon: "bookmark", title: "Save", text: "Keep recipes and reels in one place." },
  { icon: "basket", title: "Shop", text: "Check your pantry and make a grocery list." },
  { icon: "whisk", title: "Bake", text: "Follow large steps with timers and read-aloud." },
  { icon: "play", title: "Watch", text: "Browse baking videos for ideas." },
] as const;

function WelcomeScreen({ onClose, onLogin }: { onClose: () => void; onLogin: () => void }) {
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

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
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
const ICON_PATHS: Record<string, React.ReactNode> = {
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
function Icon({ name, filled = false }: { name: string; filled?: boolean }) {
  return (
    <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round">{ICON_PATHS[name]}</svg>);
}


/** Plain one-sentence description for cards: first sentence only,
 *  filler adjectives stripped. Seed summaries are already written this
 *  way; this keeps imported/web/extractor summaries plain too. */
function plainSummary(raw: string | null | undefined): string {
  let t = String(raw ?? "").replace(/\s+/g, " ").trim();
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  if (m && m[0].length >= 20) t = m[0];
  t = t.replace(/\b(pillowy|fragrant|silky|decadent|luscious|heavenly|dreamy|irresistible|melt-in-your-mouth|delicious|amazing|ultimate|perfect)\s+/gi, "")
    .replace(/\s+([,.])/g, "$1").replace(/,\s*,/g, ",").replace(/\s{2,}/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

const labelWords = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean));
/** Summary that only repeats the title adds nothing on a card. */
function cardSummary(title: string, raw: string | null | undefined): string {
  const summary = plainSummary(raw);
  const a = [...labelWords(title)].join(" ");
  const b = [...labelWords(summary)].join(" ");
  return !b || a === b || b === `${a} recipe` ? "" : summary;
}
/** Drop tag chips whose words are all already in the title. */
function cardTags(title: string, tags: string[]): string[] {
  const titleWords = labelWords(title);
  const seen = new Set<string>();
  return tags.filter((t) => {
    if (t.toLowerCase() === "imported") return false; // badge already says it
    const words = [...labelWords(t)].filter((w) => w !== "recipe");
    const key = words.join(" ");
    if (!words.length || seen.has(key) || words.every((w) => titleWords.has(w))) return false;
    seen.add(key);
    return true;
  });
}

/** Inspiration-only: most ingredients have no quantities, so scaling and
 *  unit conversion would be pretending. Label it and hide those tools. */
const isInspiration = (r: Recipe) => {
  const d = r.ingredientsDetail ?? [];
  if (isTechnique(r)) return false;
  if (!d.length) return r.ingredients.length > 0;
  return d.filter((x) => x.amount).length / d.length < 0.5;
};

/** Watch caption: one plain line about the bake. Raw AI captions that
 *  describe the creator, stop mid-sentence, or run long are replaced
 *  with a line built from the title. */
function cleanCaption(title: string, caption: string | null | undefined): string {
  const c = String(caption ?? "").replace(/\s+/g, " ").trim();
  const bad = !c || c.length > 110
    || /\b(hair|wearing|outfit|dress|shirt|smiling|woman|man|girl|guy|creator|demonstrat\w*|tutorial|step-by-step|short-form|video|hands|kitchen|close-up|on-screen)\b/i.test(c)
    || !/[.!?]$/.test(c);
  if (!bad) return plainSummary(c);
  const t = title.replace(/\s+/g, " ").trim();
  return t ? `${t.charAt(0).toUpperCase() + t.slice(1)}.` : "";
}

type AddState = "add" | "queued" | "added";
function AddToBookButton({ url, title, state, onAdd, onOpenSaved, compact = false, label }: {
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

const matchesText = (q: string, ...parts: (string | null | undefined)[]) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = parts.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
};

/* ---------- Discover: other bakers' public profiles ---------- */
// A baker's public profile: caption, ratings/reviews/bake photos,
// favorites, their uploaded recipes, and who they follow. Pantry,
// done dates, checked ingredients, collections, and notes stay
// private (the state API does not send them for other bakers).
function DiscoverCookbooks({ query, db, me, recipes, loggedIn, updateMe, onRequireLogin, onOpen, onClearSearch }: {
  query: string; db: ProfileDB; me: Profile; recipes: Recipe[]; loggedIn: boolean;
  updateMe: (fn: (p: Profile) => Profile) => void;
  onRequireLogin: () => void; onOpen: (id: number) => void;
  onClearSearch?: () => void;
}) {
  const [openCookbookId, setOpenCookbookId] = useState<string | null>(null);
  const [bakerTab, setBakerTab] = useState<"bakes" | "favorites" | "uploads">("bakes");
  const openBaker = (id: string) => {
    const c = cookbooks.find((x) => x.owner.id === id);
    setBakerTab(c && !c.entries.length ? (c.favorites.length ? "favorites" : "uploads") : "bakes");
    setOpenCookbookId(id);
  };
  const discoverQ = query;
  // null = still loading (skeleton, never a fake 0); error is its
  // own state with Retry, also never shown as 0 followers.
  const [counts, setCounts] =
    useState<Record<string, { followers: number; likes: number }> | null>(null);
  const [countsError, setCountsError] = useState(false);
  const [countsNonce, setCountsNonce] = useState(0);
  const [toast, setToast] = useState("");
  useEffect(() => {
    let live = true;
    setCountsError(false);
    fetch("/api/cookbooks").then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!live) return;
      if (r.ok && d.counts) setCounts(d.counts);
      else setCountsError(true);
    }).catch(() => { if (live) setCountsError(true); });
    return () => { live = false; };
  }, [countsNonce]);
  const byId = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);
  const cookbooks = [...new Map(db.profiles.map((p) => [p.id, p] as const)).values()]
    .filter((p) => p.id !== "guest" && (!loggedIn || p.id !== me.id))
    .map((owner) => {
      const ids = [...new Set([
        ...Object.keys(owner.ratings).map(Number),
        ...Object.keys(owner.photos).map(Number),
      ])].filter((id) => byId.has(id));
      const entries = ids.map((id) => ({
        recipe: byId.get(id)!,
        rating: owner.ratings[id],
        photos: owner.photos[id] ?? [],
      })).sort((a, b) =>
        Number(Boolean(b.photos.length)) - Number(Boolean(a.photos.length)) ||
        (b.rating?.stars ?? 0) - (a.rating?.stars ?? 0));
      const reviewCount = entries.filter((e) => e.rating?.review?.trim()).length;
      const photoCount = entries.reduce((n, e) => n + e.photos.length, 0);
      const favorites = [...new Set(owner.favs ?? [])]
        .map((id) => byId.get(id)).filter((r): r is Recipe => Boolean(r));
      const uploads = [...new Map((owner.imported ?? []).map((r) => [r.id, r] as const)).values()]
        .filter((r) => !(owner.deletedImportedIds ?? []).includes(r.id))
        .slice().sort((a, b) => b.id - a.id);
      // Cover from the recipe's own photo, never a user's uploaded bake
      // photo (an uploaded floor plan once became the public cover).
      const cover = entries.find((e) => e.recipe.imageUrl)?.recipe.imageUrl ?? null;
      return { owner, entries, reviewCount, photoCount, cover, favorites, uploads };
    })
    .filter((c) => c.entries.length > 0 || c.favorites.length > 0 || c.uploads.length > 0)
    .sort((a, b) => b.entries.length - a.entries.length || a.owner.name.localeCompare(b.owner.name));
  const entryMatches = (e: (typeof cookbooks)[number]["entries"][number], ownerName: string) =>
    matchesText(discoverQ, e.recipe.title, e.recipe.groupLabel, e.recipe.creator,
      e.recipe.category, (e.recipe.tags ?? []).join(" "), e.rating?.review, ownerName);
  const visibleCookbooks = discoverQ.trim()
    ? cookbooks.map((c) => ({ ...c, entries: c.entries.filter((e) => entryMatches(e, c.owner.name)) }))
        .filter((c) => c.entries.length || matchesText(discoverQ, c.owner.name)
          || [...c.favorites, ...c.uploads].some((r) => matchesText(discoverQ, r.title)))
    : cookbooks;
  const selected = cookbooks.find((c) => c.owner.id === openCookbookId) ?? null;
  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(""), 6000); };
  const toggleList = (key: "followingCookbooks" | "likedCookbooks", id: string, label: string) => {
    if (!loggedIn) { onRequireLogin(); return; }
    const active = (me[key] ?? []).includes(id);
    updateMe((p) => ({ ...p, [key]: active
      ? (p[key] ?? []).filter((x) => x !== id)
      : [...new Set([...(p[key] ?? []), id])] }));
    setCounts((prev) => {
      if (!prev) return prev;
      const cur = prev[id] ?? { followers: 0, likes: 0 };
      const field = key === "followingCookbooks" ? "followers" : "likes";
      return { ...prev, [id]: { ...cur, [field]: Math.max(0, cur[field] + (active ? -1 : 1)) } };
    });
    showToast(active ? `Removed ${label}` : label === "follow" ? "Following this cookbook" : "Liked this cookbook");
  };
  const saveRecipe = (recipe: Recipe) => {
    if (!loggedIn) { onRequireLogin(); return; }
    if (me.favs.includes(recipe.id)) { onOpen(recipe.id); return; }
    updateMe((p) => ({ ...p, favs: [...new Set([...p.favs, recipe.id])] }));
    showToast(`Saved ${recipe.title} to your book`);
  };
  // IG-style avatar: gradient ring, photo if the baker added one,
  // otherwise their initial. Public bits only, as everywhere here.
  const bakerAvatar = (owner: Profile, size: "sm" | "lg" = "sm") => (
    <span className={`baker-avatar baker-avatar-${size}`} aria-hidden="true">
      <span className="baker-avatar-inner">
        {safePhoto(owner.avatarUrl)
          ? <img src={safePhoto(owner.avatarUrl)!} alt="" />
          : owner.name.trim().charAt(0).toUpperCase() || "B"}
      </span>
    </span>);
  const socialButtons = (owner: Profile) => {
    const following = (me.followingCookbooks ?? []).includes(owner.id);
    const liked = (me.likedCookbooks ?? []).includes(owner.id);
    const c = counts?.[owner.id];
    return (
      <div className="cookbook-social">
        <button type="button" className={`follow-btn${following ? " on" : ""}`} aria-pressed={following}
          onClick={() => toggleList("followingCookbooks", owner.id, "follow")}>
          <Icon name="user" /> {following ? "Following" : "Follow"}{c?.followers ? ` · ${c.followers}` : ""}
        </button>
        <button type="button" className={`like-btn${liked ? " on" : ""}`} aria-pressed={liked}
          onClick={() => toggleList("likedCookbooks", owner.id, "like")}>
          <HeartIcon filled={liked} /> {liked ? "Liked" : "Like"}{c?.likes ? ` · ${c.likes}` : ""}
        </button>
      </div>);
  };

  if (selected) {
    const { owner } = selected;
    const entries = discoverQ.trim()
      ? selected.entries.filter((e) => entryMatches(e, owner.name)) : selected.entries;
    const followers = counts?.[owner.id]?.followers;
    const reviewed = entries.filter((e) => e.rating?.review?.trim());
    return (
      <section className="discover-wrap" aria-label={`${owner.name}'s cookbook`}>
        <button type="button" className="text-link discover-back" onClick={() => setOpenCookbookId(null)}>
          ← All bakers</button>
        <div className="baker-profile-head">
          {bakerAvatar(owner, "lg")}
          <dl className="baker-stats" aria-label={`${owner.name}'s stats`}>
            <div><dd>{selected.entries.length}</dd><dt>{selected.entries.length === 1 ? "bake" : "bakes"}</dt></div>
            <div><dd>{selected.favorites.length}</dd><dt>{selected.favorites.length === 1 ? "favorite" : "favorites"}</dt></div>
            <div><dd>{selected.uploads.length}</dd><dt>{selected.uploads.length === 1 ? "upload" : "uploads"}</dt></div>
            <div><dd>{countsError ? "—" : followers === undefined
              ? <span className="skeleton skeleton-count" role="status" aria-label="Loading follower count" />
              : followers}</dd>
              <dt>{followers === 1 ? "follower" : "followers"}</dt></div>
          </dl>
        </div>
        <div className="baker-profile-id">
          <h2>{owner.name}</h2>
          {owner.caption && <p className="baker-caption">{owner.caption}</p>}
          {(owner.followingCookbooks?.length ?? 0) > 0 && (
            <p>Following {owner.followingCookbooks!.length}{" "}
              {owner.followingCookbooks!.length === 1 ? "baker" : "bakers"}</p>)}
          {socialButtons(owner)}
        </div>
        {toast && <p className="watch-toast" role="status">{toast}</p>}
        <div className="profile-tabs baker-tabs" role="group" aria-label={`${owner.name}'s profile`}>
          {([["bakes", "Bakes", selected.entries.length],
             ["favorites", "Favorites", selected.favorites.length],
             ["uploads", "Uploads", selected.uploads.length]] as const)
            .map(([value, label, n]) => (
              <button key={value} type="button" aria-pressed={bakerTab === value}
                className={bakerTab === value ? "on" : ""}
                onClick={() => setBakerTab(value)}>
                {label}{n ? <span className="n">{n}</span> : null}</button>))}
        </div>
        {bakerTab !== "bakes" ? (
          (bakerTab === "favorites" ? selected.favorites : selected.uploads).length ? (
          <div className="baker-grid" aria-label={`${owner.name}'s ${bakerTab}`}>
            {(bakerTab === "favorites" ? selected.favorites : selected.uploads).map((recipe) => (
              <div key={recipe.id} className="baker-tile">
                <button type="button" className="baker-tile-main" onClick={() => onOpen(recipe.id)}
                  aria-label={recipe.title}>
                  {recipe.imageUrl
                    ? <SafeImage src={recipe.imageUrl} label={recipe.title} loading="lazy" />
                    : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                  <span className="baker-tile-meta"><strong>{recipe.title}</strong></span>
                </button>
                <button type="button" className="baker-tile-save" onClick={() => saveRecipe(recipe)}
                  aria-label={me.favs.includes(recipe.id)
                    ? `${recipe.title} is saved — open recipe`
                    : `Save ${recipe.title} to my book`}>
                  <Icon name={me.favs.includes(recipe.id) ? "check" : "bookmark"}
                    filled={me.favs.includes(recipe.id)} />
                </button>
              </div>))}
          </div>
          ) : (
          <div className="empty-state"><BakingIcons variant="empty" />
            <p>{owner.name} has no {bakerTab} yet.</p></div>)
        ) : !entries.length ? (
          <div className="empty-state"><BakingIcons variant="empty" />
            <p>{owner.name} has not shared any reviews or bake photos yet.</p></div>
        ) : (<>
          <div className="baker-grid" aria-label={`${owner.name}'s bakes`}>
            {entries.map(({ recipe, rating, photos }) => (
              <div key={recipe.id} className="baker-tile">
                <button type="button" className="baker-tile-main" onClick={() => onOpen(recipe.id)}
                  aria-label={`${recipe.title}${rating?.stars ? `, rated ${rating.stars} of 5` : ""}`}>
                  {photos[0] || recipe.imageUrl
                    ? <SafeImage src={photos[0] ?? recipe.imageUrl!} label={recipe.title} loading="lazy" />
                    : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                  <span className="baker-tile-meta">
                    <strong>{recipe.title}</strong>
                    {rating?.stars ? <Stars value={rating.stars} /> : null}
                  </span>
                </button>
                <button type="button" className="baker-tile-save" onClick={() => saveRecipe(recipe)}
                  aria-label={me.favs.includes(recipe.id)
                    ? `${recipe.title} is saved — open recipe`
                    : `Save ${recipe.title} to my book`}>
                  <Icon name={me.favs.includes(recipe.id) ? "check" : "bookmark"}
                    filled={me.favs.includes(recipe.id)} />
                </button>
              </div>))}
          </div>
          {reviewed.length > 0 && (
            <div className="baker-reviews">
              <h3>{owner.name}&apos;s reviews</h3>
              {reviewed.map(({ recipe, rating }) => (
                <button key={recipe.id} type="button" className="baker-review"
                  onClick={() => onOpen(recipe.id)}>
                  <strong>{recipe.title}</strong>
                  {rating?.stars ? <span className="discover-stars">
                    <Stars value={rating.stars} /></span> : null}
                  <span className="discover-review">“{rating!.review.trim()}”</span>
                </button>))}
            </div>)}
        </>)}
      </section>);
  }

  // Feed: public bakes (ratings, reviews, bake photos) from bakers
  // you follow. Nothing private is read here — the state API only
  // sends those public bits for other bakers, and entries are matched
  // to the shared recipe collection, so another baker's imported
  // recipes never surface. Ratings/photos carry no timestamps in the
  // data model, so the feed leads with photo bakes, then top rated,
  // rather than pretending to be chronological.
  const followingIds = new Set(me.followingCookbooks ?? []);
  const feedItemsRaw = cookbooks
    .filter((c) => followingIds.has(c.owner.id))
    .flatMap((c) => c.entries.map((e) => ({ owner: c.owner, ...e })))
    .filter((e) => !discoverQ.trim() || entryMatches(e, e.owner.name))
    .sort((a, b) =>
      Number(Boolean(b.photos.length)) - Number(Boolean(a.photos.length)) ||
      (b.rating?.stars ?? 0) - (a.rating?.stars ?? 0) ||
      a.owner.name.localeCompare(b.owner.name));
  const feedItems = [...new Map(feedItemsRaw.map((e) =>
    [`${e.owner.id}-${e.recipe.id}`, e] as const)).values()];
  const feed = (
    <section className="follow-feed" aria-label="Bakes from bakers you follow">
      <div className="account-section-head">
        <h3>From bakers you follow</h3>
        <span>{loggedIn && followingIds.size
          ? `Following ${followingIds.size} ${followingIds.size === 1 ? "baker" : "bakers"}`
          : "Public bakes only"}</span>
      </div>
      {!loggedIn ? (
        <p className="account-empty">Browsing cookbooks is open to everyone.{" "}
          <button type="button" className="text-link" onClick={onRequireLogin}>Log in</button>{" "}
          to follow bakers and see their bakes here.</p>
      ) : !followingIds.size ? (
        <p className="account-empty">You are not following anyone yet. Tap Follow on a
          baker below and their public bakes will show up here.</p>
      ) : !feedItems.length ? (
        <p className="account-empty">No public bakes from the bakers you follow
          {discoverQ.trim() ? " match that search" : " yet"}.</p>
      ) : (
        <div className="discover-entry-list">
          {feedItems.map(({ owner, recipe, rating, photos }) => (
            <article key={`${owner.id}-${recipe.id}`} className="discover-entry feed-entry">
              <button type="button" className="discover-entry-main" onClick={() => onOpen(recipe.id)}>
                <span className="discover-entry-cover">
                  {photos[0] || recipe.imageUrl
                    ? <SafeImage src={photos[0] ?? recipe.imageUrl!} label={recipe.title} loading="lazy" />
                    : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                </span>
                <span className="discover-entry-text">
                  <span className="feed-owner">
                    {bakerAvatar(owner)} {owner.name} baked</span>
                  <strong>{recipe.title}</strong>
                  {rating?.stars ? <span className="discover-stars">
                    <Stars value={rating.stars} /></span> : null}
                  {rating?.review?.trim() && <span className="discover-review">“{rating.review.trim()}”</span>}
                  {photos.length > 1 && <span>{photos.length} bake photos</span>}
                </span>
              </button>
              <span className="feed-actions">
                <button type="button" className="btn discover-save" onClick={() => saveRecipe(recipe)}>
                  <Icon name={me.favs.includes(recipe.id) ? "check" : "bookmark"} filled={me.favs.includes(recipe.id)} />
                  {me.favs.includes(recipe.id) ? "Saved" : "Save to my book"}</button>
                <button type="button" className="btn" onClick={() => openBaker(owner.id)}>
                  {owner.name}&apos;s cookbook</button>
                {socialButtons(owner)}
              </span>
            </article>))}
        </div>)}
    </section>);

  return (
    <section className="discover-wrap" aria-label="Discover cookbooks">
      <div className="section-head discover-head">
        <h2 tabIndex={-1} data-view-heading>Discover bakers</h2>
      </div>
      {visibleCookbooks.length > 0 && (
        <div className="baker-stories" aria-label="Bakers">
          {visibleCookbooks.map(({ owner }) => (
            <button key={owner.id} type="button" className="baker-story"
              onClick={() => openBaker(owner.id)}
              aria-label={`Open ${owner.name}'s cookbook`}>
              {bakerAvatar(owner)}
              <span>{owner.name}</span>
            </button>))}
        </div>)}
      {countsError && (
        <p className="account-empty" role="alert">Follower and like counts could not load.
          <button type="button" className="text-link"
            onClick={() => setCountsNonce((n) => n + 1)}>Retry</button></p>)}
      {feed}
      {toast && <p className="watch-toast" role="status">{toast}</p>}
      {discoverQ.trim() && (
        <p className="watch-note" role="status">
          {visibleCookbooks.reduce((n, c) => n + c.entries.length, 0)} matching {visibleCookbooks.reduce((n, c) => n + c.entries.length, 0) === 1 ? "bake" : "bakes"}{" in "}
          {visibleCookbooks.length} {visibleCookbooks.length === 1 ? "cookbook" : "cookbooks"}</p>)}
      {!cookbooks.length ? (
        <div className="empty-state"><BakingIcons variant="empty" />
          <p>No other cookbooks yet. When another baker joins and shares a review or bake photo, it will show up here.</p></div>
      ) : !visibleCookbooks.length ? (
        <div className="empty-state"><BakingIcons variant="empty" />
          <p>No bakes match “{discoverQ.trim()}” yet — try a shorter search.</p>
          {onClearSearch && <button className="btn" onClick={onClearSearch}>Clear search</button>}</div>
      ) : (
        <div className="cookbook-grid">
          {visibleCookbooks.map(({ owner, entries, favorites, uploads }) => (
            <article key={owner.id} className="cookbook-card baker-card">
              <button type="button" className="baker-card-head" onClick={() => openBaker(owner.id)}
                aria-label={`Open ${owner.name}'s cookbook`}>
                {bakerAvatar(owner)}
                <span className="baker-card-id">
                  <strong>{owner.name}</strong>
                  <span>{[entries.length ? `${entries.length} bake${entries.length === 1 ? "" : "s"}` : "",
                    favorites.length ? `${favorites.length} favorite${favorites.length === 1 ? "" : "s"}` : "",
                    uploads.length ? `${uploads.length} upload${uploads.length === 1 ? "" : "s"}` : ""]
                    .filter(Boolean).join(" · ")}</span>
                </span>
                <span className="baker-card-open" aria-hidden="true">→</span>
              </button>
              <div className="baker-card-strip" aria-hidden="true">
                {(entries.length ? entries.slice(0, 3)
                  : [...favorites, ...uploads].slice(0, 3)
                      .map((recipe) => ({ recipe, photos: [] as string[] })))
                  .map(({ recipe, photos }) => (
                  <span key={recipe.id} className="baker-card-thumb">
                    {photos[0] || recipe.imageUrl
                      ? <SafeImage src={photos[0] ?? recipe.imageUrl!} label={recipe.title} loading="lazy" />
                      : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                  </span>))}
              </div>
              {socialButtons(owner)}
            </article>))}
        </div>)}
    </section>);
}

/* ---------- Watch: Reels-style discovery feed, no overlay cards ---------- */
// Always rebuild the embed URL from the shortcode so stored URLs cannot
// send Sabrina to Instagram's full reel page. Instagram does not document
// an autoplay API for embeds; the canonical embed is therefore mounted
// only for the active reel with autoplay/muted/playsinline requested and
// the iframe Permissions Policy granting autoplay. If a trusted extractor
// supplies a direct videoUrl, Watch uses a native muted-autoplay player
// instead, which browsers do allow and which we can pause/unmute.
const igShortcode = (u: string | null | undefined) =>
  u?.match(/instagram\.com\/(?:reel|p)\/([\w-]+)/)?.[1] ?? null;
const igEmbedUrl = (r: { url: string; embedUrl: string }) => {
  const code = igShortcode(r.url) ?? igShortcode(r.embedUrl);
  return code ? `https://www.instagram.com/reel/${code}/embed/?autoplay=1&muted=1&playsinline=1` : "";
};
type DiscoverReel = {
  shortcode: string; url: string; embedUrl: string; title: string;
  creator: string; caption: string; thumbnailUrl: string | null; searchQuery: string;
  videoUrl?: string | null;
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
function TechniqueReels({ query, inBook, addState, onAdd, onClearSearch }: {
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
function WatchFeed({ query, saved, onOpen, addState, onAdd, onOpenSaved, loggedIn, me, updateMe, onRequireLogin, onClearSearch }: {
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

/* ---------- Bake Today: search recipes + reels, add only on click ---------- */
type BakeResult = {
  kind: "saved" | "reel" | "web"; id: string; title: string; creator: string;
  summary: string; tags: string[]; imageUrl: string | null; sourceUrl: string | null;
  source: string; timeText: string | null; rating: number | null;
  ratingCount: number | null; likes: number | null; recipeId?: number;
};
function BakeTodayPanel({ query, onQuery, me, pantry, loggedIn, recipes, interests, onOpen, addState, onAdd, onOpenSaved }: {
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

/* ---------- custom confirm dialog ---------- */
function ConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: {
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

function StarPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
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
function Stars({ value }: { value: number }) {
  return <span className="stars-row" aria-label={`${value} out of 5 stars`}>
    {[1, 2, 3, 4, 5].map((n) => <Icon key={n} name="star" filled={value >= n} />)}</span>;
}


function HeartIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg className="heart-icon" viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M12 20.5C7 16.5 3.5 13.2 3.5 9.6 3.5 6.9 5.5 5 8 5c1.7 0 3.2.9 4 2.2C12.8 5.9 14.3 5 16 5c2.5 0 4.5 1.9 4.5 4.6 0 3.6-3.5 6.9-8.5 10.9Z" />
    </svg>);
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? String(iso)
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
function avgRating(db: ProfileDB, id: number) {
  const rs = db.profiles.map((p) => p.ratings[id]?.stars).filter(Boolean) as number[];
  return rs.length ? { avg: rs.reduce((a, b) => a + b, 0) / rs.length, n: rs.length } : null;
}

function RecipeCard({ group, me, pantry, db, onOpen, onDeleteOwn, priority = false }: { group: Recipe[]; me: Profile; pantry: Set<string>; db: ProfileDB; onOpen: () => void; onDeleteOwn?: (r: Recipe) => void; priority?: boolean }) {
  const r = group[0]; const miss = missingIngredients(r.ingredients, pantry);
  // Need-tools indicator, only once the baker tracks any tools —
  // before that every card would flag pans they may well own.
  const missingTools = me.tools?.length
    ? toolStatus(toolsForRecipe(r), me.tools).missing : [];
  const rating = avgRating(db, r.id);
  const time = isTechnique(r) ? null : cardTime(r.timeText);
  const [revealed] = useState(false);
  const metaText = [r.creator, time?.label, difficultyOf(r),
    rating ? `${rating.avg.toFixed(1)} stars` : "",
    group.length > 1 ? `${group.length} versions` : "",
    isMade(me, r.id) ? "made" : "", me.favs.includes(r.id) ? "favorite" : "",
    miss.length ? `need ${miss.length} ingredient${miss.length === 1 ? "" : "s"}` : "can make now",
  ].filter(Boolean).join(". ");
  return (
    <article className={`card${revealed ? " revealed" : ""}`} onClick={onOpen}>
      <div className={`media${r.embedUrl || r.imageUrl ? "" : " noembed"}`}>
        {r.imageUrl || igShortcode(r.sourceUrl) || igShortcode(r.embedUrl)
          ? <SafeImage src={r.imageUrl ?? `https://www.instagram.com/p/${igShortcode(r.sourceUrl) ?? igShortcode(r.embedUrl)}/media/?size=l`}
              className="card-img" label={r.title} loading={priority ? "eager" : "lazy"} />
          : <span className="media-initial">{r.title.charAt(0)}</span>}
        {/* One badge only: imported recipes carry category "imported",
            which used to stack a second identical badge under it. */}
        {(r.imported || r.category.toLowerCase() === "imported")
          ? <span className="badge imported-badge">Imported</span>
          : <span className="badge">{r.category}</span>}
        {onDeleteOwn && isOwnRecipe(r, me) && (
          <button type="button" className="card-delete-btn"
            aria-label={`Delete ${r.title}`} title="Delete this recipe you added"
            onClick={(e) => { e.stopPropagation(); onDeleteOwn(r); }}>
            <Icon name="trash" /></button>)}
        <span className="badge-stack">
        {group.length > 1 && <span className="badge versions"
          title={`${group.length} takes on this bake, grouped into one card. Open it to switch between them.`}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3 21 8l-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" />
          </svg>{group.length} versions</span>}
        {missingTools.length > 0 && <span className="badge tools-badge"
          title={`Not in your pantry: ${missingTools.join(", ")}`}>
          Needs {missingTools[0]}{missingTools.length > 1 ? ` +${missingTools.length - 1}` : ""}</span>}
        {isMade(me, r.id) && <span className="badge done-badge"><Icon name="check" /> Made it</span>}
        {me.favs.includes(r.id) && <span className="badge fav-badge" aria-label="Favorite"><HeartIcon filled /></span>}
        </span>
        {r.imageUrl && r.sourceUrl && (
          <span className="image-credit">Photo: {(() => { try { return new URL(r.sourceUrl).hostname.replace(/^www\./, ""); } catch { return r.creator; } })()}</span>)}
        <span className="media-fade" aria-hidden="true" />
        <span className="card-hover-preview" aria-hidden="true">
          {cardSummary(r.title, r.summary) &&
            <span className="card-hover-summary">{cardSummary(r.title, r.summary)}</span>}
          <span className={`card-hover-need${miss.length ? "" : " ok"}`}>{miss.length
            ? `Need: ${miss.slice(0, 4).join(", ")}${miss.length > 4 ? ` +${miss.length - 4} more` : ""}`
            : "Can make now"}</span>
          <span className="card-hover-open">{"Open recipe"}</span>
        </span>
      </div>
      <div className="body card-body-slim">
        <h3 className="card-title">
          <button type="button" className="card-title-btn"
            aria-label={`${r.title}. ${metaText}`}
            onClick={(e) => { e.stopPropagation(); onOpen(); }}>{r.title}</button>
        </h3>
        <p className="meta card-meta-min">{r.creator}
          {time?.label ? ` · ${time.label}` : ""} · {difficultyOf(r)}
          {rating ? ` · ${rating.avg.toFixed(1)} stars` : ""}</p>
        <p className={`card-pantry-fit${miss.length ? "" : " ok"}`}>
          {miss.length
            ? `Need ${miss.length}: ${miss.slice(0, 3).join(", ")}${miss.length > 3 ? ` +${miss.length - 3} more` : ""}`
            : "Can make now — pantry has it all"}</p>
      </div>
    </article>
  );
}

function trapTab(e: React.KeyboardEvent, root: HTMLElement | null) {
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
function Backdrop({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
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

/** US->metric display (lib/ingredients: ranges convert at both
 *  ends, parenthetical equivalents are not duplicated). */
const toMetric = toMetricAmount;

function RecipeModal({ recipe: r, variants, me, db, pantry, updateMe, loggedIn, onRequireLogin, onSwitch, onClose, backLabel, onNotify }: {
  recipe: Recipe; variants: Recipe[]; me: Profile; db: ProfileDB; pantry: Set<string>;
  updateMe: (fn: (p: Profile) => Profile) => void; loggedIn: boolean;
  onRequireLogin: () => void; onSwitch: (id: number) => void; onClose: () => void;
  backLabel: string; onNotify: (msg: string) => void;
}) {
  const [scale, setScale] = useState(1);
  // Checked = "I have it", unchecked = on the grocery list. Starts from
  // what you saved last time, or from your pantry the first time.
  const detail0 = r.ingredientsDetail?.length ? r.ingredientsDetail
    : r.ingredients.map((name) => ({ amount: null, name }));
  // One tick per ingredient row (component + name + position), so
  // sugar for the cake and sugar for the frosting tick separately.
  // Legacy saved ticks were bare names; they match every row of that
  // name once, then re-save in the new key form.
  const ingKey = (d: { name: string; component?: string | null }, i: number) =>
    `${i}:${detailComponent(d) ?? ""}:${cleanIngredient(d.name)}`;
  const [checked, setChecked] = useState<Set<string>>(() => {
    // Guests always start with nothing checked. Saved ticks belong to
    // the logged-in baker only (the API never sends another baker's).
    if (!loggedIn) return new Set<string>();
    const saved = me.checkedIngredients?.[r.id];
    if (saved) return new Set(detail0
      .map((d, i) => ingKey(d, i))
      .filter((k, i) => saved.includes(k) || saved.includes(cleanIngredient(detail0[i].name))));
    // First open: pre-check only what is actually in my pantry, matched
    // against the detail names shown. (Matching against r.ingredients
    // was wrong for imported recipes, whose ingredient strings carry
    // amounts — "125 gr flour" never matched "flour", so everything
    // fell through as checked: Salted Egg Yolk Cookies opened 11/12.)
    const pantryClean = [...pantry].map(cleanIngredient).filter(Boolean);
    return new Set(detail0.map((d, i) => ({ k: ingKey(d, i), n: cleanIngredient(d.name) }))
      .filter(({ n }) => n && pantryHas(n, pantryClean))
      .map(({ k }) => k));
  });
  const { openTimer } = useTimers();
  useKeepAwake(true); // recipe open: phone stays awake while baking
  const startModalTimer = (sec: number, label: string, lowSec?: number, highSec?: number) =>
    openTimer({ sec, label, lowSec, highSec });
  const [baking, setBaking] = useState(false);
  const [reviewEdit, setReviewEdit] = useState(false);
  // Editing is only for my own imported recipes. Another baker's
  // imported recipes are never sent to this device, and the state API
  // only saves the session baker's own profile, so this cannot be
  // used to change anyone else's recipe.
  const ownImported = loggedIn && (me.imported ?? []).some((x) => x.id === r.id);
  // Deleting covers both routes I added a recipe by: direct upload
  // (in my imported list) and extractor-queue import (ownerId mine).
  // Editing stays direct-upload only.
  const ownDeletable = loggedIn && isOwnRecipe(r, me);
  const [recipeEdit, setRecipeEdit] = useState(false);
  const [editDraft, setEditDraft] = useState<null | {
    title: string; summary: string; ingredients: string; method: string;
    timeText: string; yieldText: string; imageUrl: string | null; tools: string }>(null);
  const openRecipeEditor = () => {
    setEditDraft({ title: r.title, summary: r.summary ?? "",
      ingredients: r.ingredients.join("\n"), method: r.method.join("\n"),
      timeText: r.timeText ?? "", yieldText: r.yieldText ?? "",
      imageUrl: r.imageUrl ?? null, tools: (r.tools ?? []).join("\n") });
    setRecipeEdit(true);
  };
  const editDirty = Boolean(editDraft) && JSON.stringify(editDraft) !== JSON.stringify({
    title: r.title, summary: r.summary ?? "", ingredients: r.ingredients.join("\n"),
    method: r.method.join("\n"), timeText: r.timeText ?? "",
    yieldText: r.yieldText ?? "", imageUrl: r.imageUrl ?? null,
    tools: (r.tools ?? []).join("\n") });
  const [confirmEditDiscard, setConfirmEditDiscard] = useState(false);
  const resetRecipeEdit = () => { openRecipeEditor(); setConfirmEditDiscard(false); };
  const saveRecipeEdit = () => {
    if (!editDraft || !ownImported || !editDraft.title.trim()) return;
    const ings = editDraft.ingredients.split("\n").map((l) => l.trim()).filter(Boolean);
    updateMe((p) => ({ ...p, imported: (p.imported ?? []).map((x) => x.id !== r.id ? x : {
      ...x, title: editDraft.title.trim(), summary: editDraft.summary.trim(),
      ingredients: ings,
      ingredientsDetail: detailFromLines(ings),
      method: editDraft.method.split("\n").map((l) => l.trim()).filter(Boolean),
      timeText: editDraft.timeText.trim() || null,
      yieldText: editDraft.yieldText.trim() || null,
      imageUrl: editDraft.imageUrl,
      tools: editDraft.tools.split("\n").map((l) => l.trim()).filter(Boolean),
    }) }));
    setRecipeEdit(false);
  };
  const [draftStars, setDraftStars] = useState(0);
  const [draftReview, setDraftReview] = useState("");
  const [draftPhotoUrl, setDraftPhotoUrl] = useState("");
  const [draftPhoto, setDraftPhoto] = useState<string | null>(null);
  const [photoView, setPhotoView] = useState<null | { src: string; name: string; stars?: number; review?: string }>(null);
  const [sourceRating, setSourceRating] = useState<null | { rating: number; reviewCount: number; source: string }>(null);
  useEffect(() => {
    setSourceRating(null);
    if (!r.sourceUrl || /instagram\.com/.test(r.sourceUrl)) return;
    let live = true;
    fetch(`/api/source-rating?url=${encodeURIComponent(r.sourceUrl)}`)
      .then((res) => res.json())
      .then((d) => { if (live && d.rating && d.reviewCount) setSourceRating(d); })
      .catch(() => {});
    return () => { live = false; };
  }, [r.sourceUrl]);
  const [confirm, setConfirm] = useState<null | { kind: "review" } | { kind: "photo"; index: number } | { kind: "recipe" } | { kind: "made" }>(null);
  const [metric, setMetric] = useState(false); const [moreOpen, setMoreOpen] = useState(false); const [copied, setCopied] = useState(false);
  const [activeStep, setActiveStep] = useState<number | null>(null);
  const detail = detail0;
  // Grocery list = everything not checked off, in recipe order.
  const miss = groceryLines(detail.filter((d, i) => !checked.has(ingKey(d, i))), scale)
    .map((line) => metric ? toMetric(line) : line);
  // Special tools/pans this recipe names, checked against the tools
  // in my pantry. Missing ones join the grocery list as their own
  // section — they are things to get, just not groceries.
  const recipeTools = toolsForRecipe(r);
  const myTools = me.tools ?? [];
  const tools = toolStatus(recipeTools, myTools);
  const saveChecked = (next: Set<string>) => {
    setChecked(next);
    if (loggedIn) updateMe((p) => ({ ...p,
      checkedIngredients: { ...(p.checkedIngredients ?? {}), [r.id]: [...next] } }));
  };
  const toggleIngredient = (name: string) => {
    const next = new Set(checked);
    if (next.has(name)) next.delete(name); else next.add(name);
    saveChecked(next);
  };
  const rating = avgRating(db, r.id);
  // Made is explicit: the date mark is the toggle. A review/photo
  // also counts as made, so removing Made when only a review holds
  // it asks first and says the review goes too (photos stay).
  const madeFromReview = !me.done[r.id] && isMade(me, r.id);
  const toggleDone = () => {
    if (!loggedIn) { onRequireLogin(); return; }
    if (isMade(me, r.id)) { setConfirm({ kind: "made" }); return; }
    updateMe((p) => ({ ...p,
      done: { ...p.done, [r.id]: new Date().toISOString().slice(0, 10) } }));
    onNotify("Marked as made. Tap Made again any time to remove it.");
  };
  const removeMade = () => {
    updateMe((p) => {
      const done = { ...p.done }; delete done[r.id];
      const ratings = { ...p.ratings }; delete ratings[r.id];
      return { ...p, done, ratings };
    });
    setConfirm(null);
    onNotify("Made mark removed. Your bake photos are still here.");
  };
  const ownReview = me.ratings[r.id];
  // A review and its bake photo are one unit. Legacy reviews (no photo
  // field) link to that baker's first bake photo for the recipe.
  const reviewPhotoOf = (p: Profile): string | null => {
    const rating = p.ratings[r.id];
    if (!rating) return null;
    if (rating.photo !== undefined) return rating.photo || null;
    return p.photos[r.id]?.[0] ?? null;
  };
  const ownReviewPhoto = reviewPhotoOf(me);
  // Gallery excludes photos already shown attached to a review, and
  // dedupes identical images — the same photo never renders twice in
  // Reviews & bake photos.
  const reviewPhotoSrcs = new Set(db.profiles.map((p) => reviewPhotoOf(p)).filter(Boolean));
  const galleryPhotos = (() => {
    const seenSrc = new Set<string>();
    return db.profiles.flatMap((p) => (p.photos[r.id] ?? []).map((src, i) => ({ p, src, i })))
      .filter(({ src }) => {
        if (reviewPhotoSrcs.has(src) || seenSrc.has(src)) return false;
        seenSrc.add(src); return true;
      });
  })();
  const hasAnyPhoto = db.profiles.some((p) => p.photos[r.id]?.length);
  const openReviewEditor = () => {
    if (!loggedIn) { onRequireLogin(); return; }
    setDraftStars(ownReview?.stars ?? 0);
    setDraftReview(ownReview?.review ?? "");
    setDraftPhoto(ownReviewPhoto ?? me.photos[r.id]?.[0] ?? null);
    setDraftPhotoUrl("");
    setReviewEdit(true);
  };
  const saveReview = () => {
    const photo = draftPhoto
      ?? (/^https:\/\//.test(draftPhotoUrl.trim()) ? draftPhotoUrl.trim() : null);
    updateMe((p) => ({ ...p,
      ratings: { ...p.ratings, [r.id]: { stars: draftStars || null, review: draftReview.trim(), photo: photo ?? "" } },
      photos: photo && !(p.photos[r.id] ?? []).includes(photo)
        ? { ...p.photos, [r.id]: [photo, ...(p.photos[r.id] ?? [])] } : p.photos,
      done: { ...p.done, [r.id]: p.done[r.id] ?? new Date().toISOString().slice(0, 10) } }));
    setReviewEdit(false);
    onNotify(draftStars ? "Review saved — marked as made."
      : draftReview.trim() ? "Review saved without stars — marked as made."
      : "Photo saved — marked as made.");
  };
  const deleteReview = () => {
    // The pair goes together: review + its attached bake photo.
    updateMe((p) => { const ratings = { ...p.ratings }; delete ratings[r.id];
      const attached = reviewPhotoOf(p);
      return { ...p, ratings, photos: attached
        ? { ...p.photos, [r.id]: (p.photos[r.id] ?? []).filter((src) => src !== attached) }
        : p.photos }; });
    setConfirm(null);
  };
  const deletePhoto = (index: number) => {
    updateMe((p) => {
      const src = (p.photos[r.id] ?? [])[index];
      const detach = src && reviewPhotoOf(p) === src && p.ratings[r.id];
      return { ...p,
        ratings: detach ? { ...p.ratings, [r.id]: { ...p.ratings[r.id], photo: "" } } : p.ratings,
        photos: { ...p.photos, [r.id]: (p.photos[r.id] ?? []).filter((_, i) => i !== index) } };
    });
    setConfirm(null);
  };
  const copyList = () => {
    const lines = [...miss.map((m) => `- ${m}`),
      ...(loggedIn && tools.missing.length
        ? ["", "Tools to get:", ...tools.missing.map((t) => `- ${t}`)] : [])];
    navigator.clipboard?.writeText(lines.join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {});
  };
  const fileToPhoto = (file: File, done: (dataUrl: string) => void) => {
    // decodePhoto applies EXIF orientation (a sideways phone photo
    // stays upright) and throws on formats this browser cannot
    // open (HEIC in Chrome) — say so plainly instead of silence.
    decodePhoto(file).then((photo) => {
      try {
        const c = document.createElement("canvas");
        const scale = Math.min(1, 900 / Math.max(photo.width, photo.height));
        c.width = Math.max(1, Math.round(photo.width * scale));
        c.height = Math.max(1, Math.round(photo.height * scale));
        const ctx = c.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(photo.source, 0, 0, c.width, c.height);
        done(c.toDataURL("image/jpeg", 0.82));
      } finally { photo.close(); }
    }).catch(() => onNotify(isHeic(file)
      ? "This browser can't open HEIC photos. Screenshot it, or export it as JPG, then add that."
      : "That photo couldn't be opened here. A JPG, PNG, or screenshot works."));
  };
  const addPhoto = (file: File) => fileToPhoto(file, (dataUrl) =>
    updateMe((p) => ({ ...p,
      photos: { ...p.photos, [r.id]: [...(p.photos[r.id] ?? []), dataUrl] },
      // If she has a review with no photo yet, this becomes its photo.
      ratings: p.ratings[r.id] && !reviewPhotoOf(p)
        ? { ...p.ratings, [r.id]: { ...p.ratings[r.id], photo: dataUrl } } : p.ratings,
      done: { ...p.done, [r.id]: p.done[r.id] ?? new Date().toISOString().slice(0, 10) } })));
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
  if (baking) return <BakingMode recipe={r} ingredients={detail} scale={scale} metric={metric} initialStep={activeStep ?? 0} onExit={() => setBaking(false)} />;
  return (
    <Backdrop onClose={onClose}><div className="sheet recipe-sheet">
      <div className="sheet-top no-print">
        <button className="icon-btn" onClick={onClose}>{backLabel}</button>
        <div className="sheet-top-actions">
          <button className={`icon-btn${me.favs.includes(r.id) ? " faved" : ""}`}
            onClick={() => updateMe((p) => ({ ...p, favs: p.favs.includes(r.id) ? p.favs.filter((f) => f !== r.id) : [...p.favs, r.id] }))}>
            {me.favs.includes(r.id) ? <><HeartIcon filled /> Saved</> : <><HeartIcon /> Save</>}</button>
          {ownImported && (
            <button type="button" className="icon-btn" onClick={openRecipeEditor}>
              <Icon name="pencil" /> Edit</button>)}
          {ownDeletable && (
            <button type="button" className="icon-btn recipe-delete-btn"
              onClick={() => setConfirm({ kind: "recipe" })}>
              <Icon name="trash" /> Delete</button>)}
          <button type="button" className="icon-btn recipe-more-btn" aria-expanded={moreOpen}
            onClick={() => setMoreOpen(!moreOpen)}>More</button>
          <span className={`recipe-more${moreOpen ? " open" : ""}`}>
          <button className="icon-btn" onClick={() => window.print()}><Icon name="printer" /> Print</button>
          <button className="icon-btn" onClick={() => downloadPdf(
            r.title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), r.title, [
              { text: `${r.creator}${r.timeText ? ` · ${r.timeText}` : ""}${r.yieldText ? ` · ${scaleYield(r.yieldText, scale)}` : ""}`, size: 11, gap: 6 },
              ...(r.summary ? [{ text: r.summary, gap: 8 }] : []),
              { text: "Ingredients", size: 16, bold: true, gap: 4 },
              ...detail.map((ing) => ({ text: `-  ${ing.amount ? `${metric ? toMetric(scaleAmount(ing.amount, scale)) : scaleAmount(ing.amount, scale)} ` : ""}${displayIngredient(ing.name).name}` })),
              ...(miss.length ? [{ text: "Need to get", size: 16, bold: true, gap: 4 },
                ...miss.map((m) => ({ text: `-  ${m}` }))] : []),
              { text: "Method", size: 16, bold: true, gap: 4 },
              ...r.method.map((stepText, i) => ({ text: `${i + 1}.  ${scaleMethodText(stepText, scale)}`, gap: 4 })),
              ...(r.notes ? [{ text: "Notes", size: 16, bold: true, gap: 4 }, { text: r.notes }] : []),
              { rule: true },
              { text: `Baking Hub${r.sourceUrl ? ` · Source: ${r.sourceUrl}` : ""}`, size: 10 },
            ])}><Icon name="download" /> Download PDF</button>
          {r.sourceUrl && <a className="icon-btn link-btn" href={safeHttps(r.sourceUrl) ?? undefined} target="_blank" rel="noreferrer">Original <Icon name="external" /></a>}
          </span>
        </div>
      </div>

      <p className="eyebrow">{r.category.toLowerCase() === "imported" ? "Imported" : r.category}{variants.length > 1 ? ` · ${variants.length} versions` : ""}</p>
      <h2 className="recipe-title">{r.title}</h2>
      <p className="meta byline">by {r.creator}
        {rating && <span className="stars"> · <Stars value={Math.round(rating.avg)} /> {rating.avg.toFixed(1)} ({rating.n})</span>}
        {isMade(me, r.id) && <span className="done-tag"> · made{me.done[r.id] ? ` ${me.done[r.id]}` : ""}</span>}</p>
      {warningsOf(r as any).length > 0 && (
        <div className="import-warnings" role="alert">
          <strong>Check against the original:</strong>
          <ul>{warningsOf(r as any).map((w, i) => <li key={i}>{w}</li>)}</ul>
        </div>)}
      {r.summary && <p className="headnote">
        {(r as any).summaryDraft || (r as any).summaryIsDraft
          ? <><span className="draft-label">Summary (draft)</span> {plainSummary(r.summary)}</>
          : plainSummary(r.summary)}</p>}

      <div className={`recipe-hero${r.embedUrl || r.imageUrl ? "" : " noembed"}`}>
        {r.imageUrl
          ? <SafeImage src={r.imageUrl} alt={r.title} className="hero-img" label={r.title} loading="eager" />
          : safeHttps(r.embedUrl)
          ? <iframe src={safeHttps(r.embedUrl)!} title={r.title} loading="lazy" scrolling="no"
              sandbox="allow-scripts allow-same-origin allow-presentation"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
          : <span className="media-initial">{r.title.charAt(0)}</span>}
      </div>

      <dl className="stat-strip">
        {cardTime(r.timeText).kind === "total" && (
          <div><dt>Total time</dt><dd>{cardTime(r.timeText).label.replace(/ total$/, "")}</dd></div>)}
        <div><dt>Yield</dt><dd>{r.yieldText ? scaleYield(r.yieldText, scale) : "—"}</dd></div>
        <div><dt>Pantry</dt><dd>{miss.length ? `${miss.length} to get` : "All set"}</dd></div>
        <div><dt>Steps</dt><dd>{r.method.length}</dd></div>
      </dl>

      {r.timeText && cardTime(r.timeText).label && cardTime(r.timeText).kind !== "total" && (
        <p className="time-detail">Timing: {r.timeText}</p>)}

      {variants.length > 1 && (
        <div className="versions no-print"><span>Versions</span>{variants.map((v) => (
          <button key={v.id} className={v.id === r.id ? "on" : ""} onClick={() => onSwitch(v.id)}>
            {v.variantNote || v.title}</button>))}</div>)}

      <div className="action-bar no-print">
        <button className="btn btn-primary btn-bake" onClick={() => setBaking(true)}><Icon name="whisk" /> Start baking mode</button>
        <ListenButton recipe={r} />
        <button type="button" aria-pressed={isMade(me, r.id)}
          aria-label={isMade(me, r.id)
            ? "Made — tap to remove the made mark" : "Mark as made"}
          className={`btn done-btn${isMade(me, r.id) ? " on" : ""}`}
          onClick={toggleDone}>
          <Icon name="check" /> {me.done[r.id]
            ? `Made · ${fmtDate(me.done[r.id])}`
            : madeFromReview ? "Made · from your review"
            : "I've made this"}
        </button>
        {isMade(me, r.id) && (
          <span className="made-note">Tap Made to remove it.</span>)}
      </div>

      <div className="recipe-cols">
        <aside className="ingredients-col">
          <h3>Ingredients
            {(isInspiration(r) || isTechnique(r)) ? null : <>
            <span className="scale no-print" role="group" aria-label="Scale recipe">{[0.5, 1, 2, 3].map((s) => (
              <button key={s} className={scale === s ? "on" : ""} onClick={() => setScale(s)}>{s}×</button>))}</span>
            {scale !== 1 && (() => {
              const unscaled = detail
                .map((ing) => ing.amount ? scaleAmountInfo(ing.amount, scale) : null)
                .filter((x) => x && !x.scaled);
              return unscaled.length ? (
                <p className="scale-warning" role="note">
                  Not scaled at {scale}×: {unscaled.map((x) => x!.text).join(", ")}
                  {" "}— {unscaled[0]!.warning}. Amounts are never guessed;
                  check those against the original.
                </p>) : null;
            })()}
            <span className="scale no-print" role="group" aria-label="Units">
              <button className={!metric ? "on" : ""} onClick={() => setMetric(false)}>US</button>
              <button className={metric ? "on" : ""} onClick={() => setMetric(true)}>Metric</button>
            </span>
            </>}
          </h3>
          {isInspiration(r) && <p className="ing-progress">Most quantities are not listed for this one.</p>}
          <p className="ing-progress no-print">{checked.size} of {detail.length} have it
            {" · "}{miss.length} on your grocery list
            <button onClick={() => saveChecked(new Set(detail.map((d, i) => ingKey(d, i))))}>I have everything</button>
            <button onClick={() => saveChecked(new Set())}>reset</button></p>
          {(() => {
            // Component boxes: cake / soak / frosting each get their
            // own box when extraction segmented the recipe.
            const groups: { comp: string | null; rows: { ing: typeof detail[number]; i: number }[] }[] = [];
            detail.forEach((ing, i) => {
              const comp = detailComponent(ing);
              const last = groups[groups.length - 1];
              if (last && last.comp === comp) last.rows.push({ ing, i });
              else groups.push({ comp, rows: [{ ing, i }] });
            });
            const hasComponents = groups.some((g) => g.comp);
            const row = ({ ing, i }: { ing: typeof detail[number]; i: number }) => {
              const d = displayIngredient(ing.name);
              const amt = ing.amount ? scaleAmount(ing.amount, scale) : null;
              const comp = detailComponent(ing);
              const key = ingKey(ing, i);
              return (
                <li key={i} className={checked.has(key) ? "done" : ""}>
                  <label>
                    <input type="checkbox" checked={checked.has(key)}
                      aria-label={`I have ${d.name}${comp ? ` for the ${comp}` : ""}`}
                      onChange={() => toggleIngredient(key)} />
                    <span>{amt && <span className="amt">{metric ? toMetric(amt) : amt} </span>}
                      {d.name}{d.note && <span className="note">, {d.note}</span>}</span>
                  </label>
                </li>);
            };
            if (!hasComponents)
              return <ul className="ingredients">{groups.flatMap((g) => g.rows.map(row))}</ul>;
            return groups.map((g, gi) => (
              <section key={gi} className="component-box"
                aria-label={g.comp ? `For the ${g.comp}` : "Main ingredients"}>
                <h4>{g.comp ? `For the ${g.comp}` : "Main"}</h4>
                <ul className="ingredients">{g.rows.map(row)}</ul>
              </section>));
          })()}
          {recipeTools.length > 0 && (
            <section className="tools-box" aria-label="Special tools and pans">
              <h4>Special tools &amp; pans
                {loggedIn && (tools.missing.length
                  ? <span className="tools-missing-count"> · need {tools.missing.length}</span>
                  : <span className="tools-have-count"> · you have {tools.have.length === 1 ? "it" : "them all"}</span>)}</h4>
              <ul>{recipeTools.map((t) => {
                const have = tools.have.includes(t);
                return (
                  <li key={t} className={loggedIn ? (have ? "tool-have" : "tool-missing") : ""}>
                    {loggedIn && <span className="tool-mark" aria-hidden="true">
                      <Icon name={have ? "check" : "x"} /></span>}
                    <span>{t}{loggedIn && (have ? " — in your pantry" : " — not in your pantry")}</span>
                    {loggedIn && !have && (
                      <button type="button" className="tool-add no-print"
                        onClick={() => updateMe((p) => ({ ...p,
                          tools: [...new Set([...(p.tools ?? []), t])] }))}>
                        I have this</button>)}
                  </li>);
              })}</ul>
              {!loggedIn && <p className="tools-hint">Log in and add your pans and
                tools to your pantry to see what you are missing.</p>}
            </section>)}
          <div className={`need-box${miss.length || (loggedIn && tools.missing.length) ? "" : " ok"}`}>
            {miss.length || (loggedIn && tools.missing.length)
              ? <><b>Your grocery list</b>
                  {miss.length > 0 && (
                    <ul className="grocery-list">{miss.map((m) => <li key={m}>{m}</li>)}</ul>)}
                  {loggedIn && tools.missing.length > 0 && (<>
                    <b>Tools to get</b>
                    <ul className="grocery-list">{tools.missing.map((t) => <li key={t}>{t}</li>)}</ul>
                  </>)}
                  <span className="grocery-actions no-print">
                    <button className="copy-btn" onClick={copyList}>{copied ? "Copied" : "Copy grocery list"}</button>
                    <button className="copy-btn" onClick={() => downloadPdf("grocery-list", `${r.title} — grocery list`, [
                      { text: "Need to get", size: 15, bold: true, gap: 4 },
                      ...miss.map((m) => ({ text: `-  ${m}` })),
                      ...(loggedIn && tools.missing.length ? [
                        { text: "Tools to get", size: 15, bold: true, gap: 8 },
                        ...tools.missing.map((t) => ({ text: `-  ${t}` })),
                      ] : []),
                      { rule: true },
                      { text: `Source: ${r.creator}${r.sourceUrl ? ` · ${r.sourceUrl}` : ""}`, size: 10 },
                    ])}>Download PDF</button>
                  </span></>
              : <b>You have everything — grocery list is empty</b>}
          </div>
        </aside>

        <section className="method-col">
          <h3>Method</h3>
          {activeStep !== null && (
            <div className="step-bar no-print">
              <span>Step {activeStep + 1} of {r.method.length}</span>
              <span className="step-progress" role="progressbar" aria-valuenow={activeStep + 1}
                aria-valuemin={1} aria-valuemax={r.method.length}
                aria-label={`Step ${activeStep + 1} of ${r.method.length}`}>
                <i style={{ width: `${((activeStep + 1) / r.method.length) * 100}%` }} /></span>
              <button className="icon-btn" disabled={activeStep === 0}
                onClick={() => setActiveStep(activeStep - 1)}>← Prev</button>
              <button className="icon-btn" disabled={activeStep === r.method.length - 1}
                onClick={() => setActiveStep(activeStep + 1)}>Next →</button>
              <button className="icon-btn" onClick={() => speakText(`Step ${activeStep + 1}. ${r.method[activeStep]}`, 1)}>Read this step</button>
              <button className="icon-btn" onClick={() => setBaking(true)}>Baking mode from here</button>
              <button className="icon-btn" onClick={() => setActiveStep(null)}>Show all</button>
            </div>)}
          {(() => {
            // Method steps segmented by component ("For the Earl Grey
            // Cake: preheat…") render in matching component boxes.
            // Headed steps ("For the Earl Grey Cake:", "Assembling
            // the Cake:") start a box; unheaded steps continue it.
            const groups = groupMethodSteps(r.method);
            const stepLi = ({ text, raw, i }: { text: string; raw: string; i: number }) => (
              <li key={i} tabIndex={0} role="button" aria-pressed={activeStep === i}
                className={activeStep === i ? "active" : ""}
                onClick={() => setActiveStep(activeStep === i ? null : i)}
                onKeyDown={(e) => { if (e.key === "Enter") setActiveStep(activeStep === i ? null : i); }}>
                <StepText text={scaleMethodText(text, scale)} onTimer={(sec, _label, low, high) =>
                  startModalTimer(sec, timerLabelForStep(raw, i), low, high)} /></li>);
            if (!groups.some((g) => g.label))
              return <ol className={`method${activeStep !== null ? " focusing" : ""}`}>
                {groups.flatMap((g) => g.rows.map(stepLi))}</ol>;
            return groups.map((g, gi) => (
              <section key={gi} className="component-box method-box"
                aria-label={g.label ?? "Method"}>
                {g.label && <h4>{g.label}</h4>}
                <ol className={`method${activeStep !== null ? " focusing" : ""}`}
                  start={g.rows[0].i + 1}
                  style={{ counterReset: `step ${g.rows[0].i}` }}>
                  {g.rows.map(stepLi)}
                </ol>
              </section>));
          })()}
          {r.notes && (
            <section className="notes-box" aria-label="Notes">
              <h4>Notes</h4><p>{r.notes}</p>
            </section>)}
          {r.sourceUrl && (
            <p className="source-credit">From {r.creator} ·{" "}
              <a href={safeHttps(r.sourceUrl) ?? undefined} target="_blank" rel="noreferrer">
                {(() => { try { return new URL(r.sourceUrl).hostname.replace(/^www\./, ""); } catch { return "original"; } })()}
                {" "}<Icon name="external" /></a></p>)}
        </section>
      </div>

      <section className="review-box no-print">
        <div className="review-head">
          <h3>Reviews &amp; bake photos{rating ? ` · ${rating.avg.toFixed(1)} average (${rating.n})` : ""}</h3>
          {sourceRating && (
            <p className="source-rating">
              <Stars value={Math.round(sourceRating.rating)} /> {sourceRating.rating.toFixed(1)} ·{" "}
              {sourceRating.reviewCount.toLocaleString()} reviews on {sourceRating.source}
            </p>)}
          {loggedIn && !ownReview && (
            <button type="button" className="btn" onClick={openReviewEditor}>
              <Icon name="pencil" /> Write a review</button>)}
          {!loggedIn && (
            <button type="button" className="btn" onClick={onRequireLogin}>
              <Icon name="user" /> Log in to review</button>)}
        </div>
        {db.profiles.filter((p) => p.ratings[r.id]?.review || p.ratings[r.id]?.stars || p.ratings[r.id]?.photo).length === 0 && (
          <p className="empty-note">No reviews yet — bake it, then add stars, words, a photo, or any mix.</p>)}
        {db.profiles.filter((p) => p.ratings[r.id]?.review || p.ratings[r.id]?.stars || p.ratings[r.id]?.photo).map((p) => {
          const mine = loggedIn && p.id === me.id;
          return (
          <div key={p.id} className="review">
            <div className="rhead">
              <span><span className="monogram">{p.name.charAt(0)}</span> {p.name}{mine ? " (you)" : ""}</span>
              <span className="review-actions">
                {(p.ratings[r.id].stars ?? 0) > 0
                  ? <Stars value={p.ratings[r.id].stars!} />
                  : <span className="no-stars">No stars</span>}
                {mine && <>
                  <button type="button" className="mini-btn" onClick={openReviewEditor}>
                    <Icon name="pencil" /> Edit</button>
                  <button type="button" className="mini-btn danger" onClick={() => setConfirm({ kind: "review" })}>
                    <Icon name="trash" /> Delete</button>
                </>}
              </span>
            </div>
            <div className="review-body">
              {reviewPhotoOf(p) && (
                <button type="button" className="review-photo" aria-label={`Enlarge ${p.name}'s bake photo`}
                  onClick={() => setPhotoView({ src: reviewPhotoOf(p)!, name: p.name,
                    stars: p.ratings[r.id].stars ?? undefined, review: p.ratings[r.id].review })}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={safePhoto(reviewPhotoOf(p)) ?? undefined} alt={`${p.name}'s bake`} />
                </button>)}
              {p.ratings[r.id].review && <p>{p.ratings[r.id].review}</p>}
            </div>
          </div>); })}
        {galleryPhotos.length > 0 && (
        <div className="photo-grid">
          {galleryPhotos.map(({ p, src, i }) => (
            <figure key={`${p.id}-${src.slice(0, 64)}`} className="bake-photo">
              <button type="button" className="bake-photo-open" aria-label={`View ${p.name}'s bake photo${p.ratings[r.id] ? " and review" : ""}`}
                onClick={() => setPhotoView({ src, name: p.name,
                  stars: p.ratings[r.id]?.stars ?? undefined, review: p.ratings[r.id]?.review })}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={safePhoto(src) ?? undefined} alt={`${p.name}'s bake`} loading="lazy" />
              </button>
              {loggedIn && p.id === me.id && (
                <button type="button" className="photo-delete" aria-label="Delete this photo"
                  title="Delete photo" onClick={() => setConfirm({ kind: "photo", index: i })}>
                  <Icon name="trash" /></button>)}
              <figcaption><span className="monogram">{p.name.charAt(0)}</span> {p.name}</figcaption>
            </figure>))}
        </div>)}
        {!hasAnyPhoto &&
          <p className="empty-note">No bake photos yet — yours could be first.</p>}
        <label className="btn upload-label"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0];
            if (f) { if (loggedIn) addPhoto(f); else onRequireLogin(); } }}>
          <Icon name="camera" /> Add your bake photo
          <input type="file" accept="image/*,.heic,.heif" className="sr-only-file" aria-label="Add your bake photo"
            onChange={(e) => e.target.files?.[0] && (loggedIn ? addPhoto(e.target.files[0]) : onRequireLogin())} />
        </label>
      </section>

      {reviewEdit && createPortal(
        <div className="dialog-backdrop review-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setReviewEdit(false); }}>
          <div className="dialog review-dialog" role="dialog" aria-modal="true"
            aria-labelledby="review-dialog-title"
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setReviewEdit(false); } trapTab(e, e.currentTarget); }}>
            <span className="sheet-handle" aria-hidden="true" />
            <div className="review-dialog-head">
              <h3 id="review-dialog-title">{ownReview ? "Edit your review" : "Write a review"}</h3>
              <button type="button" className="photo-btn review-close" autoFocus
                aria-label="Close review editor" onClick={() => setReviewEdit(false)}>
                <Icon name="x" /></button>
            </div>
            {draftPhoto ? (
              <div className="draft-photo"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0];
                  if (f) fileToPhoto(f, setDraftPhoto); }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={safePhoto(draftPhoto) ?? undefined} alt="Your bake" />
                <div className="draft-photo-actions">
                  <label className="mini-btn upload-label">
                    <Icon name="camera" /> Replace photo
                    <input type="file" accept="image/*,.heic,.heif" className="sr-only-file" aria-label="Replace bake photo"
                      onChange={(e) => e.target.files?.[0] && fileToPhoto(e.target.files[0], setDraftPhoto)} />
                  </label>
                  <button type="button" className="mini-btn" onClick={() => setDraftPhoto(null)}>Remove</button>
                </div>
              </div>) : (
              <>
                <label className="btn upload-label draft-photo-add"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0];
                    if (f) fileToPhoto(f, setDraftPhoto); }}>
                  <Icon name="camera" /> Add your bake photo — or drop one here
                  <input type="file" accept="image/*,.heic,.heif" className="sr-only-file" aria-label="Add your bake photo"
                    onChange={(e) => e.target.files?.[0] && fileToPhoto(e.target.files[0], setDraftPhoto)} />
                </label>
                <label className="field-label">…or link a photo
                  <input type="url" value={draftPhotoUrl} onChange={(e) => setDraftPhotoUrl(e.target.value)}
                    placeholder="https://…" /></label>
              </>)}
            <StarPicker value={draftStars} onChange={setDraftStars} />
            <p className="auth-note">Stars are optional — save words only, a photo only, or any mix. Saving marks this as made; tap Made on the recipe to remove that mark.</p>
            <label className="field-label">Your review
              <textarea value={draftReview} onChange={(e) => setDraftReview(e.target.value)}
                placeholder="Tweaks, timing, would you bake again?" rows={4} /></label>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setReviewEdit(false)}>Cancel</button>
              <button type="button" className="btn btn-primary"
                disabled={!draftStars && !draftReview.trim() && !draftPhoto
                  && !/^https:\/\//.test(draftPhotoUrl.trim())}
                onClick={saveReview}><Icon name="check" /> Save review</button>
            </div>
          </div>
        </div>, document.body)}
      {recipeEdit && editDraft && ownImported && createPortal(
        <div className="dialog-backdrop review-backdrop"
          onClick={(e) => { if (e.target === e.currentTarget) setRecipeEdit(false); }}>
          <div className="dialog review-dialog recipe-edit-dialog" role="dialog" aria-modal="true"
            aria-labelledby="recipe-edit-title"
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setRecipeEdit(false); } trapTab(e, e.currentTarget); }}>
            <span className="sheet-handle" aria-hidden="true" />
            <div className="review-dialog-head">
              <h3 id="recipe-edit-title">Edit recipe</h3>
              <button type="button" className="photo-btn review-close" autoFocus
                aria-label="Close recipe editor" onClick={() => setRecipeEdit(false)}>
                <Icon name="x" /></button>
            </div>
            <p className="auth-note">Your imported recipe — changes save to your book only.</p>
            <MissingFieldsNote missing={missingImportFields(editDraft)} />
            <label className="field-label">Title
              <input className={missingClass(missingImportFields(editDraft), "title")} value={editDraft.title}
                onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })} /></label>
            <label className="field-label">Summary
              <textarea rows={2} className={missingClass(missingImportFields(editDraft), "summary")} value={editDraft.summary}
                onChange={(e) => setEditDraft({ ...editDraft, summary: e.target.value })} /></label>
            <div className="edit-row">
              <label className="field-label">Time (as shown)
                <input className={missingClass(missingImportFields(editDraft), "time")} value={editDraft.timeText} placeholder="e.g. Bake: 25 min"
                  onChange={(e) => setEditDraft({ ...editDraft, timeText: e.target.value })} /></label>
              <label className="field-label">Yield
                <input className={missingClass(missingImportFields(editDraft), "yield")} value={editDraft.yieldText} placeholder="e.g. Makes 12"
                  onChange={(e) => setEditDraft({ ...editDraft, yieldText: e.target.value })} /></label>
            </div>
            <label className="field-label">Ingredients (one per line)
              <textarea rows={7} className={missingClass(missingImportFields(editDraft), "ingredients")} value={editDraft.ingredients}
                onChange={(e) => setEditDraft({ ...editDraft, ingredients: e.target.value })} /></label>
            <label className="field-label">Method (one step per line)
              <textarea rows={7} className={missingClass(missingImportFields(editDraft), "method")} value={editDraft.method}
                onChange={(e) => setEditDraft({ ...editDraft, method: e.target.value })} /></label>
            <label className="field-label">Special tools &amp; pans (optional, one per line)
              <textarea rows={2} value={editDraft.tools}
                placeholder="Only if the recipe needs something special"
                onChange={(e) => setEditDraft({ ...editDraft, tools: e.target.value })} /></label>
            {editDraft.imageUrl ? (
              <div className="draft-photo">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={safePhoto(editDraft.imageUrl) ?? undefined} alt="Recipe" />
                <div className="draft-photo-actions">
                  <label className="mini-btn upload-label">
                    <Icon name="camera" /> Replace photo
                    <input type="file" accept="image/*,.heic,.heif" className="sr-only-file" aria-label="Replace recipe photo"
                      onChange={(e) => e.target.files?.[0] &&
                        fileToPhoto(e.target.files[0], (u) => setEditDraft((d) => d && { ...d, imageUrl: u }))} />
                  </label>
                  <button type="button" className="mini-btn"
                    onClick={() => setEditDraft({ ...editDraft, imageUrl: null })}>Remove photo</button>
                </div>
              </div>) : (
              <label className="btn upload-label draft-photo-add"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0];
                  if (f) fileToPhoto(f, (u) => setEditDraft((d) => d && { ...d, imageUrl: u })); }}>
                <Icon name="camera" /> Add a photo — or drop one here
                <input type="file" accept="image/*,.heic,.heif" className="sr-only-file" aria-label="Add recipe photo"
                  onChange={(e) => e.target.files?.[0] &&
                    fileToPhoto(e.target.files[0], (u) => setEditDraft((d) => d && { ...d, imageUrl: u }))} />
              </label>)}
            {confirmEditDiscard ? (
              <div className="dialog-actions" role="alert">
                <span className="discard-confirm">Discard your unsaved changes?
                  The saved recipe stays as it was.</span>
                <button type="button" className="btn btn-danger"
                  onClick={() => { setConfirmEditDiscard(false); setRecipeEdit(false); }}>Discard</button>
                <button type="button" className="btn"
                  onClick={() => setConfirmEditDiscard(false)}>Keep editing</button>
              </div>) : (
              <div className="dialog-actions">
                <button type="button" className="btn" disabled={!editDirty}
                  onClick={resetRecipeEdit}><Icon name="refresh" /> Reset</button>
                <button type="button" className="btn"
                  onClick={() => editDirty ? setConfirmEditDiscard(true) : setRecipeEdit(false)}>
                  Cancel</button>
                <button type="button" className="btn btn-primary" disabled={!editDraft.title.trim()}
                  onClick={saveRecipeEdit}><Icon name="check" /> Save recipe</button>
              </div>)}
          </div>
        </div>, document.body)}
      {confirm?.kind === "recipe" && ownDeletable && (
        <ConfirmDialog title="Delete this recipe?"
          body={`"${r.title}" is a recipe you added. It will be removed from your book, along with your rating and bake photos for it. This cannot be undone.`}
          confirmLabel="Delete recipe"
          onConfirm={() => { setConfirm(null); void (async () => {
            if (r.extractorId && !(await deleteExtractorRecipe(r))) {
              onNotify("Could not delete that recipe just now — try again in a little while.");
              return;
            }
            updateMe((p) => deleteOwnImported(p, r.id)); onClose(); })(); }}
          onCancel={() => setConfirm(null)} />)}
      {confirm?.kind === "made" && (
        <ConfirmDialog title="Remove the made mark?"
          body={ownReview
            ? "This recipe counts as made because of your review. Removing Made also removes your stars and review words. Your bake photos stay."
            : "This recipe will no longer count as made. Your bake photos stay."}
          confirmLabel="Remove made mark" onConfirm={removeMade}
          onCancel={() => setConfirm(null)} />)}
      {confirm?.kind === "review" && (
        <ConfirmDialog title="Delete your review?"
          body={ownReviewPhoto
            ? "Your rating, review, and its attached bake photo will be removed together. This cannot be undone."
            : "Your rating and review for this recipe will be removed. This cannot be undone."}
          confirmLabel="Delete review" onConfirm={deleteReview} onCancel={() => setConfirm(null)} />)}
      {confirm?.kind === "photo" && (
        <ConfirmDialog title="Delete this photo?"
          body={ownReviewPhoto && (me.photos[r.id] ?? [])[confirm.index] === ownReviewPhoto
            ? "This is your review photo — it will be removed from the recipe and from your review (the review text stays). This cannot be undone."
            : "This bake photo will be removed from the recipe. This cannot be undone."}
          confirmLabel="Delete photo" onConfirm={() => deletePhoto(confirm.index)}
          onCancel={() => setConfirm(null)} />)}
      {photoView && (
        <div className="dialog-backdrop photo-view-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setPhotoView(null); }}>
          <div className="photo-view" role="dialog" aria-modal="true" aria-label={`${photoView.name}'s bake photo`}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setPhotoView(null); } trapTab(e, e.currentTarget); }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={safePhoto(photoView.src) ?? undefined} alt={`${photoView.name}'s bake`} />
            <div className="photo-view-meta">
              <span><span className="monogram">{photoView.name.charAt(0)}</span> {photoView.name}</span>
              {photoView.stars ? <Stars value={photoView.stars} /> : <span className="no-stars">No stars</span>}
            </div>
            {photoView.review && <p className="photo-view-review">{photoView.review}</p>}
            <button type="button" className="btn photo-view-close" onClick={() => setPhotoView(null)} autoFocus>
              <Icon name="x" /> Close</button>
          </div>
        </div>)}
    </div></Backdrop>
  );
}

/* ---------- Section 2: baking mode ---------- */
/** First step that needs the oven, and the temperature as written
 *  (null when the recipe never states one — shown as missing). */
function ovenInfo(r: Recipe): { ovenStep: number; preheatStep: number; temp: string | null } {
  const ovenStep = r.method.findIndex((t) =>
    /\b(bake|roast|broil)\b/i.test(t) || /\b(into|in) the oven\b/i.test(t) ||
    /\b(heat|preheat) (the )?oven\b/i.test(t) || /\boven to \d/i.test(t));
  const preheatStep = r.method.findIndex((t) => /\bpreheat\b/i.test(t));
  const hay = [...r.method, r.notes ?? ""].join(" ");
  const m = hay.match(/(\d{3})\s*(?:°\s*)?([FC])\b/) ??
    hay.match(/(\d{3})\s*degrees?(?:\s*(fahrenheit|celsius))?/i);
  const temp = m ? `${m[1]}°${/c/i.test(m[2] ?? "") ? "C" : "F"}` : null;
  return { ovenStep, preheatStep, temp };
}

function BakingMode({ recipe: r, ingredients, scale, metric, onExit, initialStep = 0 }: {
  recipe: Recipe; ingredients: { amount: string | null; name: string }[];
  scale: number; metric: boolean; onExit: () => void; initialStep?: number;
}) {
  const total = Math.max(1, r.method.length);
  const [step, setStep] = useState(Math.min(initialStep, total - 1));
  const { startTimer } = useTimers();
  const awake = useKeepAwake(true); // reacquires after tab switches
  const [autoRead, setAutoRead] = useState(false); const [rate, setRate] = useState(DEFAULT_RATE);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [started, setStarted] = useState<string[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => stopSpeaking(), []);
  // Full screen, always opens (and each step starts) at the top.
  useEffect(() => { rootRef.current?.scrollTo({ top: 0 }); }, [step]);
  useEffect(() => {
    document.body.classList.add("baking-mode-open");
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.classList.remove("baking-mode-open");
      document.body.style.overflow = prev; };
  }, []);
  const stepText = scaleMethodText(r.method[step] ?? "", scale);
  const stepIngs = ingredientsForSteps(r.method, ingredients)[step] ?? [];
  const oven = ovenInfo(r);
  // Remind once, on the step right before the oven is needed (while
  // dough chills, say) — not on every step. If the oven step itself
  // never says preheat/heat, remind there too when jumped straight to.
  const ovenTarget = oven.preheatStep >= 0 ? oven.preheatStep : oven.ovenStep;
  const showPreheat = oven.ovenStep >= 0 &&
    (step === Math.max(0, ovenTarget - 1) && step < ovenTarget ||
      (step === oven.ovenStep && oven.preheatStep < 0 &&
        !/\b(preheat|heat (the )?oven)\b/i.test(stepText)));
  // Every written time gets its own named timer, duplicates included.
  const seenLabels = new Map<string, number>();
  const timersInStep = [...stepText.matchAll(DURATION_RE)]
    .map((m) => { const { low, high } = durationRange(m);
      return { text: m[0], low, high, sec: Math.round((low + high) / 2) }; })
    .filter((t) => t.high >= 10)
    .map((t) => {
      const base = `${timerLabelForStep(stepText, step)} · ${t.text}`;
      const n = (seenLabels.get(base) ?? 0) + 1; seenLabels.set(base, n);
      return { ...t, label: n > 1 ? `${base} (${n})` : base };
    });
  const startNamed = (sec: number, label: string) => {
    startTimer(sec, label);
    setStarted((prev) => [...prev, label]);
  };
  const addTimer = (mins: number, label?: string) =>
    startNamed(mins * 60, label ?? `Step ${step + 1}`);
  const speak = () => speakText(`Step ${step + 1}. ${stepText}`, rate);
  const go = (n: number) => { const next = Math.max(0, Math.min(total - 1, n)); setStep(next);
    if (autoRead) speakText(`Step ${next + 1}. ${scaleMethodText(r.method[next] ?? "", scale)}`, rate); else stopSpeaking(); };
  const amountOf = (ing: { amount: string | null; name: string }) =>
    ing.amount ? (metric ? toMetric(scaleAmount(ing.amount, scale))
      : scaleAmount(ing.amount, scale)) : null;
  return (
    <div className="bake-mode" ref={rootRef} role="dialog" aria-modal="true"
      aria-label={`Baking mode: ${r.title}`}>
      <div className="bake-inner">
        <div className="bake-top">
          <button className="btn bake-exit" onClick={onExit} aria-label="Exit baking mode">
            ← Exit<span className="bake-exit-long"> baking mode</span></button>
          <span className="bake-top-actions">
            <button type="button" className="btn bake-icon-btn" onClick={speak}
              aria-label="Read this step" title="Read this step">
              <Icon name="volume" /><span className="bake-btn-label"> Read this step</span></button>
            <button type="button" className="btn bake-icon-btn" aria-expanded={settingsOpen}
              aria-label="Settings" title="Settings"
              onClick={() => setSettingsOpen(!settingsOpen)}>
              <Icon name="sliders" /><span className="bake-btn-label"> Settings</span></button>
          </span>
        </div>
        {settingsOpen && (
          <section className="bake-settings" aria-label="Baking mode settings">
            <h3>Settings</h3>
            <div className="bake-settings-row">
              <label className="auto-read"><input type="checkbox" checked={autoRead}
                onChange={(e) => { setAutoRead(e.target.checked);
                  if (e.target.checked) speak(); }} />
                Auto-read steps</label>
              <label className="speed">Speed <select value={rate}
                onChange={(e) => setRate(Number(e.target.value))} aria-label="Reading speed">
                <option value={0.8}>0.8×</option><option value={0.95}>0.95× natural</option>
                <option value={1.1}>1.1×</option><option value={1.25}>1.25×</option>
                <option value={1.5}>1.5×</option>
              </select></label>
              <VoicePicker />
            </div>
            <div className="bake-settings-row">
              <button type="button" className="btn bake-awake" aria-pressed={awake.enabled}
                disabled={!awake.supported}
                title={awake.supported ? "Keep the screen on while you bake"
                  : "This browser cannot keep the screen on"}
                onClick={() => awake.setEnabled(!awake.enabled)}>
                {awake.supported
                  ? awake.enabled ? (awake.held ? "Screen staying on" : "Keep screen on")
                    : "Screen can sleep"
                  : "Keep screen on unavailable"}</button>
            </div>
          </section>)}
        <h2>{r.title}</h2>
        <p className="step-count">Step {step + 1} of {total}
          <span className="step-count-pct"> · {Math.round(((step + 1) / total) * 100)}%</span></p>
        <div className="progress" role="progressbar" aria-valuenow={step + 1} aria-valuemin={1}
          aria-valuemax={total} aria-label={`Step ${step + 1} of ${total}`}>
          <i style={{ width: `${((step + 1) / total) * 100}%` }} /></div>
        {showPreheat && (
          <p className="preheat-note" role="note">
            <Icon name="clock" /> <span><b>Preheat reminder:</b>{" "}
              {oven.ovenStep === step
                ? "the oven is needed in this step"
                : `the oven is needed in step ${oven.ovenStep + 1}`}
              {oven.temp ? ` — preheat to ${oven.temp}.`
                : " — oven temperature not listed in this recipe."}</span>
          </p>)}
        {r.method.length === 0
          ? <p className="step">No steps listed for this recipe.</p>
          : <p className="step"><StepText text={stepText}
              onTimer={(_sec, _label, _low, _high, occurrence) => {
                const t = timersInStep[occurrence ?? 0];
                if (t) startNamed(t.sec, t.label);
              }} /></p>}
        <section className="bake-ings" aria-label="Ingredients for this step">
          <h3>For this step</h3>
          {stepIngs.length ? (
            <ul>{stepIngs.map((ing, i) => { const amt = amountOf(ing);
              const d = displayIngredient(ing.name); return (
              <li key={i}>{ing.plain
                ? <>{ing.name}</>
                : amt
                ? <><b>{amt}</b> {d.name}</>
                : <>{d.name} <span className="missing-note">— amount not listed</span></>}
                {!ing.plain && d.note && <span className="note">, {d.note}</span>}</li>); })}
            </ul>)
          : <p className="bake-ings-none">No ingredients are named in this step.</p>}
          <details className="bake-all-ings">
            <summary>All ingredients{scale !== 1 ? ` (${scale}×)` : ""}</summary>
            <ul>{ingredients.map((ing, i) => { const amt = amountOf(ing);
              const d = displayIngredient(ing.name); return (
              <li key={i}>{amt
                ? <><b>{amt}</b> {d.name}</>
                : <>{d.name} <span className="missing-note">— amount not listed</span></>}
                {d.note && <span className="note">, {d.note}</span>}</li>); })}
            </ul>
          </details>
        </section>
        {timersInStep.length > 0 && (
          <div className="timer-row" aria-label="Timers in this step">
            {timersInStep.map((t, i) => (
              <button key={i} type="button" className="btn"
                onClick={() => startNamed(t.sec, t.label)}>
                <Icon name="clock" /> Start {durationAdjective(t.text)} timer
                {t.low !== t.high ? ` (${fmtDuration(t.sec)})` : ""}</button>))}
          </div>)}
        {started.length > 0 && (
          <p className="bake-started" aria-live="polite">
            {started.length} timer{started.length === 1 ? "" : "s"} running:{" "}
            {started.join(" · ")}</p>)}
        <section className="bake-steps" aria-label="All steps">
          <button type="button" className="btn bake-steps-toggle"
            aria-expanded={stepsOpen} onClick={() => setStepsOpen(!stepsOpen)}>
            All steps ({total}) <Icon name={stepsOpen ? "chevronUp" : "chevronDown"} />
          </button>
          {stepsOpen && (
            <ol className="step-list">
              {r.method.map((st0, i) => { const st = scaleMethodText(st0, scale); return (
                <li key={i} className={i === step ? "current" : i < step ? "done" : ""}>
                  <button type="button" onClick={() => go(i)}
                    aria-current={i === step ? "step" : undefined}>{st}</button>
                </li>); })}
            </ol>)}
        </section>
        <Assistant recipe={r} step={step} go={go} setTimerMins={(m) => addTimer(m, "Assistant")} />
      </div>
      <nav className="bake-nav" aria-label="Step navigation">
        <button type="button" className="btn bake-back" disabled={step === 0}
          onClick={() => go(step - 1)}>← Back</button>
        <span className="bake-nav-count" aria-hidden="true">{step + 1} / {total}</span>
        {step < total - 1
          ? <button type="button" className="btn btn-primary bake-next"
              onClick={() => go(step + 1)}>Next →</button>
          : <button type="button" className="btn btn-primary bake-next"
              onClick={onExit}>Finish</button>}
      </nav>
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
    return { text: `Timer set for ${m} minute${m === 1 ? "" : "s"}.`, action: m }; }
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
  return { text: `Try: "next", "repeat", "how much flour?", "ingredients", or "timer 20 minutes". You're on step ${step + 1}: ${r.method[step]}` };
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
      const d = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 429) {
        setAiMode(apiMsg(res.status, d, "Answers from this recipe"));
        setMsgs((m) => [...m, { who: "ai", text: local.text }]); speakText(local.text, 1);
      } else if (d.configured && d.answer) {
        setAiMode(null);
        setMsgs((m) => [...m, { who: "ai", text: d.answer }]); speakText(d.answer, 1);
      } else {
        setAiMode(d.configured === false
          ? "AI assistant is not set up — answers come from this recipe only"
          : "Answers from this recipe");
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
      {aiMode && <p className="assistant-note">{aiMode}</p>}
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

const IMPORT_DRAFT_KEY = "bakingHubImportDraftV1";

/* ---------- photo drop zone + previews (import + pantry scan) ---------- */
type PhotoItem = {
  id: string; file: File; previewUrl: string | null;
  width: number | null; height: number | null; rotation: number;
  status: "checking" | "ready" | "reading" | "done" | "error";
  error: string | null; note: string | null;
};
let photoSeq = 0;

/** Drag-and-drop / paste / tap-to-pick photo area. The whole zone is
 *  one 44px+ target; on touch it behaves as a plain picker button. */
function PhotoDropZone({ onFiles, disabled, multiple = true, label, hint, accept }: {
  onFiles: (files: File[]) => void; disabled?: boolean; multiple?: boolean;
  label: string; hint: string; accept?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className={`photo-drop${dragging ? " dragging" : ""}${disabled ? " disabled" : ""}`}
      role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined}
      aria-label={label}
      onClick={() => { if (!disabled) inputRef.current?.click(); }}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); }
      }}
      onDragEnter={(e) => { e.preventDefault(); depth.current++; setDragging(true); }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
      onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault(); depth.current = 0; setDragging(false);
        if (disabled) return;
        const files = [...e.dataTransfer.files];
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}>
      <Icon name="image" />
      <span className="photo-drop-label">{dragging ? "Drop to add" : label}</span>
      <span className="photo-drop-hint">{hint}</span>
      <input ref={inputRef} type="file" accept={accept ?? "image/*,.heic,.heif"} multiple={multiple}
        className="sr-only-file" aria-label={label} disabled={disabled}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }} />
    </div>);
}

function ImportPanel({ me, updateMe, onSaved, loggedIn, onRequireLogin }: {
  me: Profile; updateMe: (fn: (p: Profile) => Profile) => void; onSaved: (id: number) => void;
  loggedIn: boolean; onRequireLogin: () => void;
}) {
  const [url, setUrl] = useState(""); const [paste, setPaste] = useState("");
  const [importStars, setImportStars] = useState(0);
  const [personalPhotos, setPersonalPhotos] = useState<string[]>([]);
  const [status, setStatus] = useState(""); const [busy, setBusy] = useState(false);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [draft, setDraft] = useState<null | { title: string; creator: string; summary: string;
    ingredients: string; method: string; imageUrl: string | null; sourceUrl: string | null;
    timeText: string | null; yieldText: string | null; tools?: string;
    warnings?: string[]; summaryDraft?: boolean }>(null);
  const [pdfRange, setPdfRange] = useState("");
  // A guest's draft survives the login prompt (and a refresh): it is kept
  // on this device until it is saved to an account or replaced.
  const [draftRestored, setDraftRestored] = useState(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(IMPORT_DRAFT_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as { url?: string; paste?: string; draft?: typeof draft; importStars?: number; personalPhotos?: string[] };
        if (saved.url) setUrl(saved.url);
        if (saved.paste) setPaste(saved.paste);
        if (saved.importStars) setImportStars(Math.min(5, Math.max(0, saved.importStars)));
        if (saved.personalPhotos?.length) setPersonalPhotos(saved.personalPhotos.slice(0, 12));
        if (saved.draft) {
          setDraft(saved.draft);
          setStatus("Your unsaved draft is still here — log in, then save it to your book.");
        }
      }
    } catch { /* no saved draft */ }
    setDraftRestored(true);
  }, []);
  useEffect(() => {
    if (!draftRestored) return;
    try {
      if (draft || url || paste || personalPhotos.length)
        localStorage.setItem(IMPORT_DRAFT_KEY, JSON.stringify({ url, paste, draft, importStars, personalPhotos }));
      else localStorage.removeItem(IMPORT_DRAFT_KEY);
    } catch { /* storage full/blocked: draft still lives in state */ }
  }, [url, paste, draft, importStars, personalPhotos, draftRestored]);
  // Revoke preview URLs when the panel unmounts.
  const photosRef = useRef<PhotoItem[]>([]);
  photosRef.current = photos;
  useEffect(() => () => {
    for (const p of photosRef.current) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
  }, []);

  const addPdfs = async (files: File[]) => {
    setBusy(true);
    const notes: string[] = [];
    const texts: string[] = [];
    const scanned: File[] = [];
    const warnings: string[] = [];
    for (const file of files) {
      setStatus(`Reading ${file.name}…`);
      try {
        const result = await readPdf(file, { pageRange: pdfRange });
        if (result.pagesRead < result.pageCount)
          warnings.push(`${file.name}: read ${result.pagesRead} of ${result.pageCount} pages. ` +
            "The rest were not read — add a page range below and add the PDF again if the recipe continues there.");
        else notes.push(`${file.name}: read all ${result.pageCount} page${result.pageCount === 1 ? "" : "s"}.`);
        if (result.kind === "text") texts.push(result.text);
        else scanned.push(...result.pages);
      } catch (e) {
        notes.push(e instanceof PdfImportError ? e.message
          : `${file.name} could not be read here. Screenshot the recipe pages and add those photos instead.`);
      }
    }
    if (texts.length) {
      const joined = texts.join("\n");
      const parsed = parsePasted(joined);
      const { timeText, yieldText } = labeledTimeYield(joined);
      setDraft({ title: parsed.title, creator: "PDF import", summary: "",
        ingredients: parsed.ingredients.join("\n"), method: parsed.method.join("\n"),
        tools: parsed.tools.join("\n"), warnings,
        imageUrl: null, sourceUrl: null, timeText, yieldText });
    }
    if (scanned.length) addFiles(scanned);
    setStatus([...notes, ...warnings,
      texts.length ? "Check it over below. Anything the PDF did not show is highlighted, not guessed."
        : scanned.length ? "Scanned pages were added as photos below — check the order, then read the recipe from them."
        : ""].filter(Boolean).join(" "));
    setBusy(false);
  };
  const addFiles = (files: File[]) => {
    const pdfs = files.filter(isPdfFile);
    if (pdfs.length) {
      // Every PDF is read, in order — never just the first one.
      void addPdfs(pdfs);
      files = files.filter((f) => !isPdfFile(f));
      if (!files.length) return;
    }
    const room = MAX_PHOTOS - photosRef.current.length;
    if (room <= 0) {
      setStatus(`Up to ${MAX_PHOTOS} photos per recipe — remove one to add another.`);
      return;
    }
    const accepted = files.slice(0, room);
    if (files.length > room)
      setStatus(`Only the first ${room} photo${room === 1 ? "" : "s"} were added — up to ${MAX_PHOTOS} per recipe.`);
    const items: PhotoItem[] = accepted.map((file) => ({
      id: `ph${++photoSeq}`, file, previewUrl: null, width: null, height: null,
      rotation: 0, status: "checking", error: photoFileProblem(file), note: null,
    }));
    setPhotos((prev) => [...prev, ...items]);
    // Decode each photo (EXIF orientation applied) to verify it can be
    // read here and to warn about low resolution before extraction.
    for (const item of items) {
      if (item.error) {
        setPhotos((prev) => prev.map((p) => p.id === item.id ? { ...p, status: "error" } : p));
        continue;
      }
      decodePhoto(item.file).then((decoded) => {
        const { width, height } = decoded; decoded.close();
        setPhotos((prev) => prev.map((p) => p.id === item.id ? {
          ...p, status: "ready", width, height,
          previewUrl: URL.createObjectURL(item.file),
          note: lowResolutionNote(width, height),
        } : p));
      }).catch(() => {
        setPhotos((prev) => prev.map((p) => p.id === item.id ? {
          ...p, status: "error",
          error: isHeic(item.file)
            ? "This browser can't open HEIC photos. Screenshot it, or export it as JPG, then add that."
            : "That photo couldn't be opened here. A JPG, PNG, or screenshot works.",
        } : p));
      });
    }
  };
  // Paste a screenshot/photo anywhere in Import; text paste is untouched
  // because this only fires when the clipboard carries image files.
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])]
        .filter((f) => f.type.startsWith("image/") || isPdfFile(f));
      if (files.length) { e.preventDefault(); addFilesRef.current(files); }
    };
    // A missed drop must not navigate away from the draft.
    const swallow = (e: DragEvent) => e.preventDefault();
    document.addEventListener("paste", onPaste);
    window.addEventListener("dragover", swallow);
    window.addEventListener("drop", swallow);
    return () => {
      document.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", swallow);
      window.removeEventListener("drop", swallow);
    };
  }, []);

  const removePhoto = (id: string) => setPhotos((prev) => {
    const gone = prev.find((p) => p.id === id);
    if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
    return prev.filter((p) => p.id !== id);
  });
  const movePhoto = (id: string, dir: -1 | 1) => setPhotos((prev) => {
    const i = prev.findIndex((p) => p.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= prev.length) return prev;
    const next = [...prev]; [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const rotatePhoto = (id: string) => setPhotos((prev) => prev.map((p) =>
    p.id === id ? { ...p, rotation: (p.rotation + 90) % 360, status: p.status === "done" ? "ready" : p.status } : p));
  const setPhotoStatus = (ids: string[], status: PhotoItem["status"]) =>
    setPhotos((prev) => prev.map((p) => ids.includes(p.id) ? { ...p, status } : p));

  /** On-device OCR fallback (also the only path when no vision key is
   *  configured): preprocessed grayscale render per page, text joined
   *  in page order, parsed like pasted text. Nothing is invented —
   *  misreads stay visible in the draft next to the photo previews. */
  const readOnDevice = async (ready: PhotoItem[]): Promise<boolean> => {
    try {
      const { createWorker } = await import("tesseract.js");
      let pageNo = 0;
      const worker = await createWorker("eng", undefined, {
        ...OCR_OPTIONS,
        logger: (m: { status: string; progress: number }) => {
          if (m.status === "recognizing text")
            setStatus(`Reading photo ${pageNo} of ${ready.length} on this device… ${Math.round(m.progress * 100)}%`);
        },
      });
      const texts: string[] = [];
      try {
        await worker.setParameters({ preserve_interword_spaces: "1" });
        for (const [i, item] of ready.entries()) {
          pageNo = i + 1;
          setPhotoStatus([item.id], "reading");
          setStatus(`Reading photo ${pageNo} of ${ready.length} on this device…`);
          const { blob } = await renderForOcr(item.file, item.rotation);
          const { data } = await worker.recognize(blob);
          texts.push(cleanOcrText(data.text ?? ""));
          setPhotoStatus([item.id], "done");
        }
      } finally { await worker.terminate().catch(() => {}); }
      const text = texts.filter(Boolean).join("\n");
      if (text.replace(/\s/g, "").length < 40) {
        setPhotoStatus(ready.map((p) => p.id), "ready");
        setStatus("Couldn't read enough text in those photos. Try a straighter, brighter shot " +
          "with the whole recipe in frame, rotate a sideways page, or paste the recipe text below. " +
          "Your photos are kept above.");
        return false;
      }
      const p = parsePasted(text);
      const { timeText, yieldText } = labeledTimeYield(text);
      setDraft({ title: p.title, creator: "Photo import", summary: "",
        ingredients: p.ingredients.join("\n"), method: p.method.join("\n"),
          tools: p.tools.join("\n"),
        warnings: ["Read on this device — amounts can be misread. Check every number against your photos."],
        imageUrl: null, sourceUrl: null, timeText, yieldText });
      setStatus("Read on this device — check every amount against your photos above, then save. " +
        "Anything the photo didn't show was left blank, not guessed.");
      return true;
    } catch {
      setPhotoStatus(ready.map((p) => p.id), "ready");
      setStatus("Reading the photo did not work here. Your photos are kept above — " +
        "paste the recipe text below instead.");
      return false;
    }
  };

  const readPhotos = async () => {
    const ready = photos.filter((p) => p.status === "ready" || p.status === "done");
    if (!ready.length) return;
    setBusy(true);
    setPhotoStatus(ready.map((p) => p.id), "reading");
    try {
      // Render at full quality first; step down only if several pages
      // together would exceed the request budget.
      let imageDataUrls: string[] = [];
      for (const step of VISION_STEPS) {
        setStatus(`Preparing ${ready.length} photo${ready.length === 1 ? "" : "s"}…`);
        imageDataUrls = [];
        for (const item of ready)
          imageDataUrls.push((await renderForVision(item.file, item.rotation, step.maxEdge, step.quality)).dataUrl);
        if (imageDataUrls.reduce((n, u) => n + u.length, 0) <= REQUEST_BUDGET_CHARS) break;
      }
      setStatus(ready.length > 1 ? `Reading ${ready.length} pages…` : "Reading photo…");
      const res = await fetch("/api/import-photo", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageDataUrls }) });
      const d = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 429) {
        setPhotoStatus(ready.map((p) => p.id), "ready");
        setStatus(apiMsg(res.status, d, "Photo reading needs login.") +
          " Your photos are kept above.");
        if (res.status === 401) onRequireLogin();
      } else if (d.configured && d.recipe) {
        const warnings = warningsOf(d);
        setDraft({ title: d.recipe.title ?? "", creator: "Photo import", summary: d.recipe.summary ?? "",
          ingredients: (d.recipe.ingredients ?? []).join("\n"), method: (d.recipe.method ?? []).join("\n"),
          warnings, summaryDraft: Boolean(d.recipe.summary),
          imageUrl: null, sourceUrl: null, timeText: d.recipe.timeText ?? null, yieldText: d.recipe.yieldText ?? null });
        setPhotoStatus(ready.map((p) => p.id), "done");
        setStatus("Read from photo — check it against your photos above, then save." +
          (warnings.length ? ` Couldn't read: ${warnings.join(" ")}` : ""));
      } else if (d.configured === false) {
        await readOnDevice(ready);
      } else {
        // Vision failed on these photos; on-device OCR may still work.
        setStatus(`${apiMsg(res.status, d, "Photo reading failed.")} Trying on this device…`);
        await readOnDevice(ready);
      }
    } catch {
      setStatus("Couldn't reach the photo reader — trying on this device…");
      await readOnDevice(ready);
    }
    setBusy(false);
  };

  const fromUrl = async () => {
    // One import box: reel/TikTok links can't be scraped, so detect
    // them and send them straight to the extractor queue. Every other
    // link imports directly (blocked sites fall back to the queue).
    if (/(instagram\.com\/(reel|reels|p)\/|tiktok\.com\/|vm\.tiktok\.com\/|vt\.tiktok\.com\/)/i.test(url)) {
      if (!loggedIn) {
        setStatus("That's a reel/TikTok link — log in and import it again and it will be queued for extraction, or paste the caption/text below.");
        onRequireLogin();
        return;
      }
      setBusy(true); setStatus("Reel/TikTok link detected — adding it to the queue…");
      try {
        const q = await fetch("/api/extractor", { method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url }) });
        const qd = await q.json().catch(() => ({}));
        setStatus(q.ok
          ? (qd.duplicate ? "Already in the queue — it will be extracted for you."
            : "Queued — it will be extracted for you and appear in your book. Paste the caption below if you want it now.")
          : apiMsg(q.status, qd, "Could not queue that link — paste the caption/text below instead."));
      } catch { setStatus("Could not reach the queue — try again, or paste the caption/text below."); }
      setBusy(false);
      return;
    }
    setBusy(true); setStatus("Fetching…");
    try {
      const res = await fetch("/api/import", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }) });
      const d = await res.json();
      if (!res.ok) {
        // Blocked by the source site (403 etc.): fall back to the
        // extractor queue instead of dead-ending the import.
        if (d.blocked && loggedIn) {
          setStatus("That site blocked the import — adding it to the queue instead…");
          const q = await fetch("/api/extractor", { method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ url, notes: `Import blocked${d.upstreamStatus ? ` (${d.upstreamStatus})` : ""}; queued automatically.` }) });
          const qd = await q.json().catch(() => ({}));
          setStatus(q.ok
            ? (qd.duplicate ? "That site blocked the import, and this link is already in the queue — it will be extracted for you."
              : "That site blocked the import, so I queued it — it will be extracted for you and appear in your book. You can also paste the caption/text below to add it now.")
            : `${apiMsg(res.status, d, "Import failed.")} Queueing did not work either (${apiMsg(q.status, qd, "try again")}) — paste the caption/text below instead.`);
        } else if (d.blocked) {
          setStatus(`${apiMsg(res.status, d, "That site blocked the import.")} Log in and import again and it will be queued for extraction, or paste the caption/text below.`);
        } else {
          setStatus(apiMsg(res.status, d, "Import failed — paste the text below instead."));
          if (res.status === 401) onRequireLogin();
        }
        setBusy(false); return;
      }
      const r = d.recipe;
      const parsed = r.ingredients.length || r.method.length ? null : parsePasted(r.rawText || "");
      const warnings = warningsOf(d);
      setDraft({ title: r.title, creator: r.creator, summary: r.summary ?? "",
        ingredients: (r.ingredients.length ? r.ingredients : parsed?.ingredients ?? []).join("\n"),
        method: (r.method.length ? r.method : parsed?.method ?? []).join("\n"),
        tools: (r.tools?.length ? r.tools : parsed?.tools ?? []).join("\n"),
        warnings, summaryDraft: Boolean(r.summary),
        imageUrl: safePhoto(r.imageUrl), sourceUrl: safeHttps(r.sourceUrl),
        timeText: r.timeText, yieldText: r.yieldText });
      setStatus((d.structured ? "Found the recipe — check it over, then save."
        : "No structured recipe on that page — I prefilled what I could; edit before saving.")
        + (warnings.length ? ` ${warnings.join(" ")}` : ""));
    } catch { setStatus("Couldn't fetch that link — paste the caption/text below instead."); }
    setBusy(false);
  };
  const fromPaste = () => {
    const p = parsePasted(paste);
    setDraft({ title: p.title, creator: "Imported by " + me.name, summary: "",
      ingredients: p.ingredients.join("\n"), method: p.method.join("\n"),
          tools: p.tools.join("\n"),
      imageUrl: null, sourceUrl: url || null, timeText: null, yieldText: null });
    setStatus("Parsed — check it over, then save.");
  };
  const addPersonalPhoto = (file: File) => {
    decodePhoto(file).then((photo) => {
      try {
        const c = document.createElement("canvas");
        const sc = Math.min(1, 900 / Math.max(photo.width, photo.height));
        c.width = Math.max(1, Math.round(photo.width * sc));
        c.height = Math.max(1, Math.round(photo.height * sc));
        const ctx = c.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(photo.source, 0, 0, c.width, c.height);
        setPersonalPhotos((prev) =>
          [...prev, c.toDataURL("image/jpeg", 0.82)].slice(0, 12));
      } finally { photo.close(); }
    }).catch(() => setStatus(isHeic(file)
      ? "This browser can't open HEIC photos. Screenshot it, or export it as JPG, then add that."
      : "That photo couldn't be opened here. A JPG, PNG, or screenshot works."));
  };
  const save = () => {
    if (!draft) return;
    if (!loggedIn) {
      // Never silently drop a guest draft: keep it, say so, prompt login.
      setStatus("Log in to save this recipe — your draft is kept here and on this device, so nothing is lost.");
      onRequireLogin();
      return;
    }
    const id = Date.now();
    const ings = draft.ingredients.split("\n").map((l) => l.trim()).filter(Boolean);
    const recipe: Recipe = {
      id, title: draft.title || "Imported recipe", creator: draft.creator || "Imported",
      category: "imported", summary: draft.summary, tags: ["imported"],
      ingredients: ings,
      ingredientsDetail: detailFromLines(ings),
      method: draft.method.split("\n").map((l) => l.trim()).filter(Boolean),
      notes: null, yieldText: draft.yieldText, timeText: draft.timeText,
      sourceUrl: draft.sourceUrl, embedUrl: null, featured: false,
      groupLabel: null, variantNote: null, extractionSource: "import", sortOrder: 999,
      imageUrl: draft.imageUrl, imported: true,
      tools: (draft.tools ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
    };
    updateMe((p) => ({ ...p, imported: [...(p.imported ?? []), recipe],
      ratings: importStars > 0 || personalPhotos.length
        ? { ...p.ratings, [id]: { stars: importStars || null, review: "",
            photo: personalPhotos[0] ?? "" } }
        : p.ratings,
      photos: personalPhotos.length
        ? { ...p.photos, [id]: [...personalPhotos, ...(p.photos[id] ?? [])] }
        : p.photos,
      done: importStars > 0 || personalPhotos.length
        ? { ...p.done, [id]: p.done[id] ?? new Date().toISOString().slice(0, 10) }
        : p.done }));
    try { localStorage.removeItem(IMPORT_DRAFT_KEY); } catch { /* noop */ }
    onSaved(id);
  };
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardDraft = () => {
    // Clears only the unsaved import draft (and its on-device copy).
    // Saved recipes in the book are never touched.
    setDraft(null); setUrl(""); setPaste(""); setImportStars(0); setPersonalPhotos([]); setConfirmDiscard(false);
    for (const p of photos) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    setPhotos([]);
    try { localStorage.removeItem(IMPORT_DRAFT_KEY); } catch { /* noop */ }
    setStatus("Draft discarded. Nothing was saved, and your saved recipes are untouched.");
  };
  const readyCount = photos.filter((p) => p.status === "ready" || p.status === "done").length;
  return (
    <section className="import-panel">
      <h2 tabIndex={-1} data-view-heading>Add a recipe</h2>
      <p className="sub">Paste a reel, TikTok or recipe link, drop a photo of a recipe card or cookbook page, or paste the text. Reel links are extracted for you and land in the queue below.</p>
      <PhotoDropZone onFiles={addFiles} disabled={busy}
        accept="image/*,.heic,.heif,application/pdf,.pdf" multiple
        label="Add recipe photos or PDFs"
        hint={`Drag photos or PDFs here, paste a screenshot, or tap to choose — up to ${MAX_PHOTOS} photo pages, in reading order. More than one PDF is fine; each is read in order.`} />
      <label className="field-label pdf-range">PDF pages (optional)
        <input type="text" value={pdfRange} onChange={(e) => setPdfRange(e.target.value)}
          placeholder="All pages, or e.g. 2-4, 7" inputMode="text"
          aria-label="PDF page range, for example 2 to 4" />
        <span className="field-hint">Applies to every PDF you add. Long PDFs read the first
          pages and warn you if the rest were not read.</span></label>
      {photos.length > 0 && (
        <>
          <ul className="photo-list" aria-label="Recipe photos to read">
            {photos.map((p, i) => (
              <li key={p.id} className={`photo-item${dragId === p.id ? " dragging" : ""}`}
                draggable={photos.length > 1 && !busy}
                onDragStart={() => setDragId(p.id)}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!dragId || dragId === p.id) return;
                  setPhotos((prev) => {
                    const from = prev.findIndex((x) => x.id === dragId);
                    const to = prev.findIndex((x) => x.id === p.id);
                    if (from < 0 || to < 0 || from === to) return prev;
                    const next = [...prev];
                    const [moved] = next.splice(from, 1);
                    next.splice(to, 0, moved);
                    return next;
                  });
                }}>
                <span className="photo-thumb">
                  {p.previewUrl
                    /* eslint-disable-next-line @next/next/no-img-element */
                    ? <img src={p.previewUrl} alt={`Recipe photo ${i + 1}: ${p.file.name}`}
                        style={p.rotation ? { transform: `rotate(${p.rotation}deg) scale(${p.rotation % 180 ? 0.78 : 1})` } : undefined} />
                    : <Icon name="image" />}
                  <span className="photo-page">{i + 1}</span>
                </span>
                <span className="photo-meta">
                  <span className="photo-name">{p.file.name || `Photo ${i + 1}`}</span>
                  <span className="photo-detail">
                    {p.status === "checking" && "Checking photo…"}
                    {p.status === "error" && p.error}
                    {(p.status === "ready" || p.status === "reading" || p.status === "done") && <>
                      {p.width && p.height ? `${p.width}×${p.height} · ` : ""}{formatBytes(p.file.size)}
                      {p.rotation ? ` · rotated ${p.rotation}°` : ""}
                      {p.status === "reading" ? " · reading…" : p.status === "done" ? " · read" : ""}
                    </>}
                  </span>
                  {p.note && p.status !== "error" &&
                    <span className="photo-note">{p.note}</span>}
                </span>
                <span className="photo-actions">
                  <button type="button" className="photo-btn" disabled={busy || i === 0}
                    aria-label={`Move photo ${i + 1} earlier`} onClick={() => movePhoto(p.id, -1)}>
                    <Icon name="chevronUp" /></button>
                  <button type="button" className="photo-btn" disabled={busy || i === photos.length - 1}
                    aria-label={`Move photo ${i + 1} later`} onClick={() => movePhoto(p.id, 1)}>
                    <Icon name="chevronDown" /></button>
                  <button type="button" className="photo-btn" disabled={busy || p.status === "error"}
                    aria-label={`Rotate photo ${i + 1}`} onClick={() => rotatePhoto(p.id)}>
                    <Icon name="rotate" /></button>
                  <button type="button" className="photo-btn" disabled={busy}
                    aria-label={`Remove photo ${i + 1}`} onClick={() => removePhoto(p.id)}>
                    <Icon name="x" /></button>
                </span>
              </li>))}
          </ul>
          <div className="import-row">
            <button className="btn btn-primary" onClick={readPhotos} disabled={busy || !readyCount}>
              {busy ? <><BakingTraceInline label="Reading photos" /> Reading</>
                : <><Icon name="camera" /> Read recipe from {readyCount === 1 ? "photo" : `${readyCount} photos`}</>}
            </button>
            <button className="btn" disabled={busy}
              onClick={() => { for (const p of photos) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl); setPhotos([]); }}>
              Clear photos</button>
          </div>
          <p className="photo-tip">Sideways page? Rotate it upright first. Amounts, times, and
            temperatures are transcribed only as shown — anything unreadable is flagged, never guessed.</p>
        </>)}
      <div className="import-row">
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && url.trim() && !busy) { e.preventDefault(); void fromUrl(); } }}
          placeholder="Paste a recipe, reel, or TikTok link…" aria-label="Recipe link" />
        <button className="btn btn-primary" onClick={fromUrl} disabled={busy || !url.trim()}>{busy ? <><BakingTraceInline label="Fetching recipe" /> Fetching</> : "Import from link"}</button>
      </div>
      <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={6}
        placeholder={"…or paste the caption / recipe text here.\nTip: lines under “Ingredients” and “Instructions” parse best."}
        aria-label="Paste recipe text" />
      <div className="import-row">
        <button className="btn" onClick={fromPaste} disabled={!paste.trim()}>Parse pasted text</button>
        <button className="btn" onClick={() => setDraft({ title: "", creator: "Imported by " + me.name, summary: "",
          ingredients: "", method: "", imageUrl: null, sourceUrl: null, timeText: null, yieldText: null })}>Write one manually</button>
      </div>
      {status && <p className="import-status" role="status">{busy && <BakingTraceInline label={status} />}{status}</p>}
      {draft && (() => {
        const missing = missingImportFields(draft);
        return (
        <div className="import-draft">
          <h3>Preview — edit anything</h3>
          {(draft.warnings?.length ?? 0) > 0 && (
            <div className="import-warnings" role="alert">
              <strong>Not fully read — check these:</strong>
              <ul>{draft.warnings!.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </div>)}
          <MissingFieldsNote missing={missing} />
          {draft.imageUrl &&
            <SafeImage src={draft.imageUrl} className="import-img" label={draft.title} />}
          <label>Title<input className={missingClass(missing, "title")} value={draft.title}
            placeholder="Missing — add the title" onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Creator / source<input value={draft.creator} onChange={(e) => setDraft({ ...draft, creator: e.target.value })} /></label>
          <label>{draft.summaryDraft ? "Summary (draft — check it says only what the source shows)" : "Summary"}<textarea rows={2} className={missingClass(missing, "summary")} value={draft.summary}
            placeholder="Missing — one plain sentence" onChange={(e) => setDraft({ ...draft, summary: e.target.value })} /></label>
          <div className="edit-row">
            <label>Time (as shown)<input className={missingClass(missing, "time")}
              value={draft.timeText ?? ""} placeholder="Missing — e.g. Bake: 25 min"
              onChange={(e) => setDraft({ ...draft, timeText: e.target.value || null })} /></label>
            <label>Yield<input className={missingClass(missing, "yield")}
              value={draft.yieldText ?? ""} placeholder="Missing — e.g. Makes 12"
              onChange={(e) => setDraft({ ...draft, yieldText: e.target.value || null })} /></label>
          </div>
          <ComponentPreview ingredients={draft.ingredients} method={draft.method} />
          <label>Ingredients (one per line)<textarea rows={8} className={missingClass(missing, "ingredients")}
            value={draft.ingredients}
            onChange={(e) => setDraft({ ...draft, ingredients: e.target.value })} /></label>
          <label>Method (one step per line)<textarea rows={8} className={missingClass(missing, "method")}
            value={draft.method}
            onChange={(e) => setDraft({ ...draft, method: e.target.value })} /></label>
          <label>Special tools &amp; pans (optional, one per line)<textarea rows={2}
            value={draft.tools ?? ""} placeholder="Only if the recipe needs something special — e.g. 9-inch springform pan"
            onChange={(e) => setDraft({ ...draft, tools: e.target.value })} /></label>
          <div className="import-rate">
            <span>Rate it now (optional)</span>
            <StarPicker value={importStars} onChange={setImportStars} />
            {importStars > 0 && <button type="button" className="btn btn-small"
              onClick={() => setImportStars(0)}>Clear rating</button>}
          </div>
          <div className="import-personal-photos">
            <span>Your photos of this bake (optional)</span>
            <label className="btn upload-label"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault();
                for (const f of Array.from(e.dataTransfer.files ?? []))
                  if (f.type.startsWith("image/")) addPersonalPhoto(f); }}>
              <Icon name="camera" /> Add your photos — or drop them here
              <input type="file" accept="image/*,.heic,.heif" multiple className="sr-only-file"
                aria-label="Add your photos of this bake"
                onChange={(e) => { for (const f of Array.from(e.target.files ?? []))
                  addPersonalPhoto(f); e.target.value = ""; }} />
            </label>
            {personalPhotos.length > 0 && (
              <ul className="personal-photo-list" aria-label="Your photos to add">
                {personalPhotos.map((src, i) => (
                  <li key={i}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={safePhoto(src) ?? undefined} alt={`Your bake photo ${i + 1}`} />
                    <button type="button" className="mini-btn"
                      aria-label={`Remove your photo ${i + 1}`}
                      onClick={() => setPersonalPhotos(personalPhotos.filter((_, j) => j !== i))}>
                      Remove</button>
                  </li>))}
              </ul>)}
          </div>
          {!loggedIn && <p className="import-status" role="status">You are browsing as a guest.
            Log in to save — this draft is kept on this device until you do.</p>}
          <div className="import-row">
            <button className="btn btn-primary btn-bake" onClick={save} disabled={!draft.title.trim()}>
              {loggedIn ? "Save to Baking Hub" : "Log in to save"}</button>
            {!confirmDiscard
              ? <button className="btn" onClick={() => setConfirmDiscard(true)}>
                  <Icon name="trash" /> Discard draft</button>
              : <>
                  <span className="discard-confirm" role="alert">
                    Discard this unsaved draft? Saved recipes are not deleted.</span>
                  <button className="btn btn-danger" onClick={discardDraft}>Discard</button>
                  <button className="btn" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
                </>}
          </div>
        </div>); })()}
      {(me.imported?.length ?? 0) > 0 && (
        <p className="import-status">{me.imported!.length} imported recipe{me.imported!.length === 1 ? "" : "s"} in your book.</p>)}
    </section>
  );
}

/* ---------- pantry scan: receipt / shelf photo, read on this device ---------- */
type ScanCandidate = { name: string; known: boolean; keep: boolean };
const RECEIPT_JUNK = /\b(total|subtotal|tax|change|cash|card|visa|mastercard|amex|debit|credit|balance|receipt|store|thank|welcome|member|savings|discount|coupon|refund|tender|approved|auth|terminal|register|cashier|phone|www\.|http|order|invoice|qty|price|amount|due|paid|points|rewards)\b/i;
function parseScanText(text: string, known: Set<string>): ScanCandidate[] {
  const out = new Map<string, ScanCandidate>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine
      .replace(/[$£€]\s?\d+[.,]\d{2}/g, " ")
      .replace(/\b\d{5,}\b/g, " ")
      .replace(/^\s*\d+\s*[x×]\s*/i, " ")
      .replace(/[^a-zA-ZÀ-ÿ'&\- ]/g, " ")
      .replace(/\s+/g, " ").trim().toLowerCase();
    if (line.length < 3 || line.length > 48 || RECEIPT_JUNK.test(line)) continue;
    if (!/[a-z]{3}/.test(line)) continue;
    // Prefer a known baking ingredient mentioned in the line.
    let matched: string | null = null;
    for (const k of known) if (k.length >= 3 && line.includes(k) &&
      (!matched || k.length > matched.length)) matched = k;
    const name = matched ?? cleanIngredient(line);
    if (!name || name.length < 3 || out.has(name)) continue;
    out.set(name, { name, known: Boolean(matched), keep: Boolean(matched) });
    if (out.size >= 40) break;
  }
  return [...out.values()];
}
function PantryScan({ data, me, updateMe }: {
  data: BoardData; me: Profile; updateMe: (fn: (p: Profile) => Profile) => void;
}) {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("");
  const [candidates, setCandidates] = useState<ScanCandidate[] | null>(null);
  const [rawText, setRawText] = useState("");
  const [manual, setManual] = useState("");
  const [showRaw, setShowRaw] = useState(false);
  const known = useMemo(() => {
    const set = new Set<string>();
    for (const r of data.recipes) for (const i of r.ingredients) {
      const c = cleanIngredient(i); if (c) set.add(c);
    }
    return set;
  }, [data]);
  const scan = async (file: File) => {
    setPhotoUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return URL.createObjectURL(file); });
    setBusy(true); setProgress(0); setCandidates(null); setRawText("");
    setStatus("Reading your photo on this device… the first scan takes a little longer.");
    try {
      const { default: Tesseract } = await import("tesseract.js");
      // Grayscale + contrast-stretched + upscaled render reads far
      // better than the raw photo; fall back to the file itself.
      const prepared = await renderForOcr(file, 0).then((r) => r.blob).catch(() => file);
      const result = await Tesseract.recognize(prepared, "eng", {
        ...OCR_OPTIONS,
        logger: (m: { status: string; progress: number }) => {
          if (m.status === "recognizing text") setProgress(Math.round(m.progress * 100));
        },
      });
      const text = result.data.text ?? "";
      setRawText(text);
      const found = parseScanText(text, known);
      setCandidates(found);
      setStatus(found.length
        ? `Found ${found.length} possible item${found.length === 1 ? "" : "s"}.`
        : "Could not read any items from that photo. Try a straighter, brighter photo, or type the items below.");
    } catch {
      setStatus("Reading the photo did not work here. Your photo is kept above — type or paste the items below instead.");
      setCandidates([]);
    }
    setBusy(false);
  };
  const addPicked = () => {
    const picked = (candidates ?? []).filter((c) => c.keep && c.name.trim())
      .map((c) => cleanIngredient(c.name)).filter(Boolean);
    if (!picked.length) return;
    updateMe((p) => ({ ...p, pantry: [...new Set([...p.pantry, ...picked])] }));
    setStatus(`Added ${picked.length} item${picked.length === 1 ? "" : "s"} to your pantry.`);
    setCandidates(null); setManual("");
  };
  return (
    <section className="pantry-scan" aria-label="Scan a receipt or photo">
      <h3 className="pantry-subhead">Scan a receipt or pantry photo</h3>
      <PhotoDropZone multiple={false} disabled={busy}
        label={busy ? "Reading your photo" : "Add a receipt or pantry photo"}
        hint="Drag a photo here, or tap to choose or take one"
        onFiles={(files) => { if (files[0]) scan(files[0]); }} />
      <div className="pantry-scan-actions">
        {busy && <span className="scan-progress" role="status">
          <span className="step-progress"><i style={{ width: `${progress}%` }} /></span>
          Reading… {progress}%</span>}
      </div>
      {photoUrl && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={photoUrl} alt="Your receipt or pantry photo" className="scan-preview" />)}
      {status && <p className="pantry-note" role="status">{status}</p>}
      {candidates && candidates.length > 0 && (
        <>
          <ul className="scan-candidates">
            {candidates.map((c, i) => (
              <li key={`${c.name}-${i}`}>
                <label>
                  <input type="checkbox" checked={c.keep}
                    aria-label={`Add ${c.name} to pantry`}
                    onChange={() => setCandidates((prev) => prev!.map((x, j) =>
                      j === i ? { ...x, keep: !x.keep } : x))} />
                  <input type="text" value={c.name} aria-label="Item name"
                    onChange={(e) => setCandidates((prev) => prev!.map((x, j) =>
                      j === i ? { ...x, name: e.target.value } : x))} />
                </label>
                <span className="meta">{c.known ? "in your recipes" : "check the spelling"}
                  {me.pantry.map(cleanIngredient).includes(cleanIngredient(c.name)) ? " · already in pantry" : ""}</span>
              </li>))}
          </ul>
          <button type="button" className="btn btn-primary" onClick={addPicked}
            disabled={!(candidates ?? []).some((c) => c.keep)}>
            <Icon name="check" /> Add checked items to pantry</button>
        </>)}
      {rawText && (
        <p className="pantry-note">
          <button type="button" className="clear-filters" onClick={() => setShowRaw(!showRaw)}>
            {showRaw ? "Hide" : "Show"} everything read from the photo</button>
          {showRaw && <span className="scan-raw">{rawText}</span>}
        </p>)}
      <form className="pantry-manual" onSubmit={(e) => {
        e.preventDefault();
        const found = parseScanText(manual, known)
          .map((c) => ({ ...c, keep: true }));
        setCandidates(found);
        setStatus(found.length ? "" : "No items found.");
      }}>
        <label className="field-label">Or type / paste items, one per line
          <textarea value={manual} onChange={(e) => setManual(e.target.value)} rows={3}
            placeholder={"butter\nbrown sugar\nvanilla extract"} /></label>
        <button type="submit" className="btn">Make my list</button>
      </form>
    </section>);
}

function PantrySheet({ data, me, recipes, updateMe, onClose, onOpen, backLabel }: {
  data: BoardData; me: Profile; recipes: Recipe[];
  updateMe: (fn: (p: Profile) => Profile) => void;
  onClose: () => void; onOpen: (id: number) => void; backLabel: string;
}) {
  const [custom, setCustom] = useState("");
  const [customTool, setCustomTool] = useState("");
  const [pantryFilter, setPantryFilter] = useState("");
  const myTools = me.tools ?? [];
  const toggleTool = (tool: string) => updateMe((p) => {
    const owned = p.tools ?? [];
    const has = owned.some((t) => t.toLowerCase() === tool.toLowerCase());
    return { ...p, tools: has
      ? owned.filter((t) => t.toLowerCase() !== tool.toLowerCase())
      : [...owned, tool] };
  });
  const all = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of data.recipes) for (const i of new Set(r.ingredients.map(cleanIngredient)))
      counts.set(i, (counts.get(i) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80);
  }, [data]);
  const mine = me.pantry.map(cleanIngredient);
  const toggle = (ing: string) => updateMe((p) => {
    const has = p.pantry.map(cleanIngredient).includes(ing);
    const pantryMeta = { ...(p.pantryMeta ?? {}) };
    if (has) delete pantryMeta[ing];
    return { ...p, pantryMeta,
      pantry: has ? p.pantry.filter((x) => cleanIngredient(x) !== ing) : [...p.pantry, ing] };
  });
  const setMeta = (ing: string, patch: { expires?: string; quantity?: string }) =>
    updateMe((p) => ({ ...p, pantryMeta: { ...(p.pantryMeta ?? {}),
      [ing]: { ...(p.pantryMeta?.[ing] ?? {}), ...patch } } }));
  const picks = useItUp(recipes, me, 6);
  const soon = mine
    .map((ing) => ({ ing, exp: me.pantryMeta?.[ing]?.expires }))
    .filter((x) => x.exp)
    .map((x) => ({ ...x, days: Math.ceil((new Date(x.exp + "T12:00:00").getTime() - Date.now()) / 86400000) }))
    .filter((x) => x.days <= 7)
    .sort((a, b) => a.days - b.days);
  const customOwned = [...new Set(mine.filter((ing) =>
    !all.some(([known]) => known === ing)))].sort((a, b) => a.localeCompare(b));
  const chipRows: [string, number | null][] = [
    ...customOwned.map((ing) => [ing, null] as [string, number | null]),
    ...[...all].sort((a, b) =>
      Number(mine.includes(b[0])) - Number(mine.includes(a[0])) || b[1] - a[1]),
  ].filter(([ing]) => !pantryFilter.trim()
    || ing.includes(pantryFilter.trim().toLowerCase()));
  return (
    <Backdrop onClose={onClose}><div className="sheet">
      <div className="sheet-top">
        <button className="btn" onClick={onClose}>{backLabel}</button>
        <button type="button" className="icon-btn sheet-close" aria-label="Close pantry"
          onClick={onClose}><Icon name="x" /> Close</button>
      </div>
      <h2 style={{ fontFamily: "Fraunces,serif" }}>{me.name}&apos;s pantry</h2>
      <details className="pantry-scan-details">
        <summary>Scan a receipt or pantry photo</summary>
        <PantryScan data={data} me={me} updateMe={updateMe} />
      </details>

      {soon.length > 0 && (
        <p className="pantry-soon" role="status">
          <Icon name="clock" /> Use soon: {soon.map((x) =>
            `${x.ing} (${x.days < 0 ? "past its date" : x.days === 0 ? "today" : x.days === 1 ? "tomorrow" : `in ${x.days} days`})`).join(", ")}
        </p>)}

      {picks.length > 0 && (
        <section className="use-up" aria-label="Use it up suggestions">
          <div className="use-up-head">
            <h3>Use it up</h3>
            <span>Recipes that use the most of your pantry{soon.length ? ", expiring things first" : ""}</span>
          </div>
          <div className="use-up-grid">
            {picks.map(({ recipe: r, matched, missing, expiring }) => (
              <button key={r.id} type="button" className="use-up-card" onClick={() => onOpen(r.id)}>
                <span className="use-up-title">{r.title}</span>
                <span className="use-up-meta">Uses {matched.length} of {matched.length + missing.length} ingredients from your pantry
                  {expiring.length ? ` · uses up ${expiring.join(", ")}` : ""}</span>
                <span className="use-up-missing">{missing.length
                  ? `Still need: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` +${missing.length - 5} more` : ""}`
                  : "You have everything"}</span>
              </button>))}
          </div>
        </section>)}

      <h3 className="pantry-subhead">What you have
        <span className="pantry-owned-count"> · {mine.length} owned</span></h3>
      {mine.length === 0 && (
        <p className="pantry-note">Nothing in your pantry yet — tap ingredients below,
          add your own, or scan a receipt. Recipes then show what you can make now.</p>)}
      <label className="field-label pantry-filter">Find an ingredient
        <input type="search" value={pantryFilter}
          onChange={(e) => setPantryFilter(e.target.value)}
          placeholder="Filter ingredients…" aria-label="Filter pantry ingredients" /></label>
      {chipRows.length ? (
      <div className="variant-row">{chipRows.map(([ing, n]) => (
        <button key={ing} type="button" aria-pressed={mine.includes(ing)}
          aria-label={`${mine.includes(ing) ? "Remove" : "Add"} ${ing} ${mine.includes(ing) ? "from" : "to"} pantry`}
          className={`pantry-chip${mine.includes(ing) ? " on owned" : ""}`} onClick={() => toggle(ing)}>
          {mine.includes(ing) && <Icon name="check" />}{ing}
          {n === null ? <span className="pantry-chip-n">yours</span>
            : <span className="pantry-chip-n">{n}</span>}</button>))}</div>
      ) : (
        <p className="pantry-note">No ingredient matches “{pantryFilter.trim()}”.
          Add it below and it becomes one of your chips.</p>)}
      <form onSubmit={(e) => { e.preventDefault(); const ing = cleanIngredient(custom); if (ing && !mine.includes(ing)) toggle(ing); setCustom(""); }}
        className="pantry-add">
        <input type="text" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Add ingredient…"
          aria-label="Add ingredient" />
        <button className="btn btn-primary" type="submit">Add</button>
      </form>

      <h3 className="pantry-subhead">Tools and pans you own</h3>
      <p className="pantry-tools-note">Recipes name their special pans and tools;
        anything not ticked here shows as missing on the recipe and joins its
        grocery list under Tools to get.</p>
      <div className="variant-row">{COMMON_TOOLS.map((tool) => (
        <button key={tool} type="button" aria-pressed={myTools.some(
            (t) => t.toLowerCase() === tool.toLowerCase())}
          className={myTools.some((t) => t.toLowerCase() === tool.toLowerCase()) ? "on" : ""}
          onClick={() => toggleTool(tool)}>{tool}</button>))}</div>
      {myTools.filter((t) => !COMMON_TOOLS.some(
          (c) => c.toLowerCase() === t.toLowerCase())).length > 0 && (
        <div className="variant-row">{myTools
          .filter((t) => !COMMON_TOOLS.some((c) => c.toLowerCase() === t.toLowerCase()))
          .map((tool) => (
            <button key={tool} type="button" className="on" aria-pressed="true"
              aria-label={`Remove ${tool} from your tools`}
              onClick={() => toggleTool(tool)}>{tool} ×</button>))}</div>)}
      <form onSubmit={(e) => { e.preventDefault();
          const tool = customTool.trim().toLowerCase().slice(0, 80);
          if (tool) { if (!myTools.some((t) => t.toLowerCase() === tool)) toggleTool(tool);
            setCustomTool(""); } }}
        className="pantry-add">
        <input type="text" value={customTool} onChange={(e) => setCustomTool(e.target.value)}
          placeholder="Add a tool or pan, e.g. 9-inch springform pan…"
          aria-label="Add tool or pan" />
        <button className="btn btn-primary" type="submit">Add</button>
      </form>

      {me.pantry.length > 0 && (<>
        <h3 className="pantry-subhead">Amounts and use-by dates</h3>
        <ul className="pantry-detail">
          {[...me.pantry].sort((a, b) => a.localeCompare(b)).map((raw) => {
            const ing = cleanIngredient(raw);
            const meta = me.pantryMeta?.[ing] ?? {};
            return (
              <li key={raw}>
                <span className="pantry-detail-name">{ing}</span>
                <label>Amount
                  <input type="text" value={meta.quantity ?? ""} placeholder="e.g. half a bag"
                    onChange={(e) => setMeta(ing, { quantity: e.target.value })} /></label>
                <label>Use by
                  <input type="date" value={meta.expires ?? ""}
                    onChange={(e) => setMeta(ing, { expires: e.target.value || undefined })} /></label>
                <button type="button" className="mini-btn" aria-label={`Remove ${ing} from pantry`}
                  onClick={() => toggle(ing)}><Icon name="x" /></button>
              </li>);
          })}
        </ul>
      </>)}
    </div></Backdrop>
  );
}

/* ---------- install prompt (PWA) ---------- */
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
function InstallPrompt() {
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

/* ---------- pantry for guests: explain first, then login ---------- */
function PantryGuestSheet({ onClose, onLogin, backLabel }: { onClose: () => void; onLogin: () => void; backLabel: string }) {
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

/* ---------- accounts: claim, log in, settings ---------- */
function ProfileSheet({ db, setDb, data, recipes, loggedIn, cloud, meId, onAuth, onLogInLocal, onLogOut, onClose, onOpen, backLabel, onNotify, syncOkNonce }: {
  db: ProfileDB; setDb: React.Dispatch<React.SetStateAction<ProfileDB | null>>; data: BoardData; recipes: Recipe[];
  loggedIn: boolean; cloud: boolean; meId: string | null;
  onAuth: (id: string) => void; onLogInLocal: (id: string) => void;
  onLogOut: () => void; onClose: () => void; onOpen: (id: number) => void;
  backLabel: string; onNotify: (msg: string) => void; syncOkNonce: number;
}) {
  const [username, setUsername] = useState("");
  const [mode, setMode] = useState<"login" | "register" | "claim" | "forgot">("login");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [deletePw, setDeletePw] = useState("");
  // Own email + whether reset email can be sent, from GET /api/auth.
  // Email is never in the public profile payload.
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [emailVerified, setEmailVerified] = useState<boolean | null>(null);
  const [emailInput, setEmailInput] = useState("");
  const [emailPw, setEmailPw] = useState("");
  const [emailStatus, setEmailStatus] = useState("");
  const [emailConfigured, setEmailConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    if (!cloud) return;
    fetch("/api/auth", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      setEmailConfigured(Boolean(d.emailConfigured));
      if (d.me) { setAccountEmail(d.me.email ?? null); setEmailInput(d.me.email ?? "");
        setEmailVerified(Boolean(d.me.emailVerified)); }
    }).catch(() => {});
  }, [cloud, loggedIn, meId]);
  const me = db.profiles.find((p) => p.id === (cloud && meId ? meId : db.activeId)) ?? db.profiles[0];

  const authCall = async (body: Record<string, unknown>) => {
    setBusy(true); setStatus("");
    try {
      const res = await fetch("/api/auth", { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (d.code === "claim-code-required" || d.code === "claim_code_required" || d.needsClaimCode || d.requireClaimCode) {
          setNeedsClaimCode(true);
          setStatus("Enter the claim code for this account, then try again.");
        } else if (d.code !== "unclaimed")
          setStatus(apiMsg(res.status, d, "That did not work — try again."));
        return d;
      }
      return d;
    } catch { setStatus("Could not reach Baking Hub — check your connection and try again."); return null; }
    finally { setBusy(false); }
  };

  const submitAuth = async () => {
    const user = username.trim();
    if (!user) { setStatus(mode === "forgot"
      ? "Enter your username or email." : "Enter your username."); return; }
    if (mode === "forgot") {
      const d = await authCall({ action: "forgot-password", identifier: user });
      if (d?.message) {
        setEmailConfigured(Boolean(d.emailConfigured));
        setStatus(d.message);
      }
      return;
    }
    if (mode === "login") {
      const d = await authCall({ action: "login", username: user, password });
      if (d?.me) { setPassword("");
        setAccountEmail(d.me.email ?? null);
        setEmailVerified(Boolean(d.me.emailVerified));
        onAuth(d.me.id); }
      else if (d?.code === "unclaimed") {
        // Existing profile with no password yet: set one to claim it.
        setMode("claim"); setConfirm("");
        if (d.needsClaimCode || d.requireClaimCode) setNeedsClaimCode(true);
        setStatus("");
      }
      return;
    }
    if (password.length < 8) { setStatus("Use a password of at least 8 characters."); return; }
    if (password !== confirm) { setStatus("Those passwords do not match."); return; }
    const email = regEmail.trim() ? normalizeEmail(regEmail) : null;
    if (regEmail.trim() && !email) {
      setStatus("That email address does not look right."); return;
    }
    const noteVerification = (d: any) => {
      if (!email) return;
      setAccountEmail(email); setEmailInput(email);
      setEmailVerified(Boolean(d?.me?.emailVerified));
      setEmailStatus(d?.emailVerification === "sent"
        ? `Verification email sent to ${email} — open it and tap Verify. Password resets only go to a verified email.`
        : "Email saved, but verification email could not be sent right now. Resend it from account settings once email is set up.");
    };
    if (mode === "claim") {
      const local = db.profiles.find((p) => p.name.trim().toLowerCase() === user.toLowerCase());
      const d = await authCall({ action: "claim", username: user,
        profileId: local?.id, password, snapshot: local,
        ...(claimCode.trim() ? { claimCode: claimCode.trim(), code: claimCode.trim() } : {}),
        ...(email ? { email } : {}) });
      if (d?.me) { setPassword(""); setConfirm(""); noteVerification(d); onAuth(d.me.id); }
    } else {
      const d = await authCall({ action: "register", username: user, password,
        ...(email ? { email } : {}) });
      if (d?.me) { setPassword(""); setConfirm(""); noteVerification(d); onAuth(d.me.id); }
    }
  };
  const addLocal = () => { // no-database fallback only
    const user = username.trim();
    if (!user) return;
    const existing = db.profiles.find((p) => p.name.trim().toLowerCase() === user.toLowerCase());
    if (existing) { onLogInLocal(existing.id); return; }
    const p: Profile = { id: `p${Date.now()}`, name: user, emoji: "",
      pantry: [], favs: [], done: {}, ratings: {}, photos: {} };
    setDb({ activeId: p.id, profiles: [...db.profiles, p] }); setUsername("");
    onLogInLocal(p.id);
  };

  const doneCount = madeIds(me).length;
  const favCount = new Set(me.favs).size;
  // Every photo of what I baked: gallery photos plus the photo
  // attached to each review, deduped, tied to its recipe, made date,
  // and rating. Own profile only — this is never shown for others
  // beyond the public bits already on recipe pages / Discover.
  const bakePhotos = (() => {
    const seen = new Set<string>();
    const out: { src: string; recipeId: number; title: string;
      date: string | null; stars: number; review: string }[] = [];
    const push = (srcUrl: string | null | undefined, id: number) => {
      if (!srcUrl || seen.has(srcUrl)) return;
      seen.add(srcUrl);
      const recipe = recipes.find((x) => x.id === id)
        ?? data.recipes.find((x) => x.id === id);
      out.push({ src: srcUrl, recipeId: id,
        title: recipe?.title || "A recipe no longer in the book",
        date: me.done[id] ? String(me.done[id]).slice(0, 10) : null,
        stars: me.ratings[id]?.stars ?? 0,
        review: me.ratings[id]?.review?.trim() ?? "" });
    };
    for (const [id, urls] of Object.entries(me.photos))
      for (const u of urls ?? []) push(u, Number(id));
    for (const [id, r] of Object.entries(me.ratings)) push(r.photo, Number(id));
    return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  })();
  const photoCount = bakePhotos.length;
  const following = (me.followingCookbooks ?? [])
    .map((id) => db.profiles.find((p) => p.id === id))
    .filter((p): p is Profile => Boolean(p) && p!.id !== me.id);
  const unfollow = (id: string) => setDb({ ...db, profiles: db.profiles.map((p) =>
    p.id === me.id
      ? { ...p, followingCookbooks: (p.followingCookbooks ?? []).filter((x) => x !== id) }
      : p) });
  const [photoStatus, setPhotoStatus] = useState("");
  const [avatarDrag, setAvatarDrag] = useState(false);
  const [mergePw, setMergePw] = useState("");
  // Another account with a matching name likely holds this baker's
  // history (split identity) — offer the password-proved merge.
  const sibling = loggedIn ? db.profiles.find((p) =>
    p.id !== me.id && sameBakerName(p.name, me.name)
    && siblingHoldsMeaningfulData(p, me)) : undefined;
  const setAvatar = (avatarUrl: string | null) => {
    // Functional update: a stale db closure could resurrect the
    // pre-photo profile and overwrite the edit before it saved.
    setDb((prev) => prev && ({ ...prev, profiles: prev.profiles.map((p) =>
      p.id === me.id ? { ...p, avatarUrl } : p) }));
    setPhotoStatus(avatarUrl ? "Profile photo updated — saving…" : "Profile photo removed — saving…");
    photoSyncBaseRef.current = syncOkNonce;
  };
  const photoSyncBaseRef = useRef<number | null>(null);
  useEffect(() => {
    if (photoSyncBaseRef.current !== null && syncOkNonce > photoSyncBaseRef.current
        && photoStatus.includes("saving…")) {
      photoSyncBaseRef.current = null;
      setPhotoStatus(photoStatus.startsWith("Profile photo removed")
        ? "Profile photo removed — saved." : "Profile photo updated — saved.");
    }
  }, [syncOkNonce, photoStatus]);
  // Center-crop square, shrink to 512px, store as a small JPEG data
  // URL on the profile (same storage pattern as bake photos).
  const setProfilePhoto = async (file: File) => {
    try {
      // decodePhoto applies EXIF orientation, so a portrait phone
      // photo does not land sideways as the avatar.
      const photo = await decodePhoto(file);
      try {
        const { width: w, height: h } = photo;
        if (!w || !h) throw new Error("empty image");
        const side = Math.min(w, h);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 512;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 512, 512);
        ctx.drawImage(photo.source,
          (w - side) / 2, (h - side) / 2, side, side, 0, 0, 512, 512);
        // Shrink until safely under the server avatar limit: a noisy
        // 512px JPEG can exceed it and used to be silently dropped.
        let quality = 0.85, url = canvas.toDataURL("image/jpeg", quality);
        while (url.length > 400_000 && quality > 0.4) {
          quality -= 0.15; url = canvas.toDataURL("image/jpeg", quality);
        }
        setAvatar(url);
      } finally { photo.close(); }
    } catch {
      setPhotoStatus(isHeic(file)
        ? "This browser can't open HEIC photos. Screenshot it, or export it as JPG, then add that."
        : "That photo couldn't be read here — try a JPG or PNG screenshot of it.");
    }
  };
  const rated = Object.values(me.ratings).filter((r) => (r.stars ?? 0) > 0);
  const avgRating = rated.length ? (rated.reduce((a, r) => a + (r.stars ?? 0), 0) / rated.length).toFixed(1) : "—";
  // Made recipes can come from anywhere in the book — seed recipes,
  // imported ones, and extractor-queue recipes. Looking only in
  // data.recipes (the seed set) made this list show empty while the
  // "recipes made" count above it was non-zero. Rows whose recipe is
  // truly gone stay visible as such instead of silently vanishing.
  const [bakeSort, setBakeSort] = useState<"recent" | "rating">("recent");
  const [profileTab, setProfileTab] = useState<"bakes" | "favorites" | "uploaded" | "photos" | "following">("bakes");
  const [showAllPhotos, setShowAllPhotos] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Recipe | null>(null);
  const [favOnly, setFavOnly] = useState(false);
  const [showAllBakes, setShowAllBakes] = useState(false);
  const [showAllFavorites, setShowAllFavorites] = useState(false);
  const [claimCode, setClaimCode] = useState("");
  const [needsClaimCode, setNeedsClaimCode] = useState(false);
  const allBakes = madeIds(me)
    .map((id) => ({ id, date: me.done[id] ? String(me.done[id]).slice(0, 10) : "",
      recipe: recipes.find((x) => x.id === id)
        ?? data.recipes.find((x) => x.id === id) ?? null,
      stars: me.ratings[id]?.stars ?? 0,
      favorite: me.favs.includes(id) }));
  const bakes = allBakes
    .filter((b) => !favOnly || b.favorite)
    .sort((a, b) => bakeSort === "rating"
      ? b.stars - a.stars || b.date.localeCompare(a.date)
      : b.date.localeCompare(a.date));
  const favorites = [...new Set(me.favs)]
    .map((id) => recipes.find((x) => x.id === id) ?? data.recipes.find((x) => x.id === id))
    .filter((r): r is Recipe => Boolean(r));
  // Uploaded = everything I added: direct uploads in my profile plus
  // my extractor-queue imports (which live in the queue, not in
  // me.imported, and used to be missing here with no way to delete).
  const uploaded = [...new Map([...(me.imported ?? []),
      ...recipes.filter((r) => r.extractorId && r.ownerId === me.id)]
    .filter((r) => !(me.deletedImportedIds ?? []).includes(r.id))
    .map((r) => [r.id, r] as const)).values()]
    .slice().sort((a, b) => b.id - a.id);
  const statLine = [
    `${doneCount} made`,
    favCount ? `${favCount} favorite${favCount === 1 ? "" : "s"}` : "",
    rated.length ? `${avgRating} avg rating (${rated.length})` : "",
    photoCount ? `${photoCount} photo${photoCount === 1 ? "" : "s"}` : "",
    uploaded.length ? `${uploaded.length} uploaded` : "",
  ].filter(Boolean).join(" · ");
  return (
    <Backdrop onClose={onClose}><div className="sheet account-sheet">
      <div className="account-top sheet-top">
        <button className="btn" onClick={onClose}>{backLabel}</button>
        <span className="account-top-actions">
          {loggedIn && <button className="btn" onClick={onLogOut}>Log out</button>}
          <button type="button" className="icon-btn sheet-close" aria-label="Close profile"
            onClick={onClose}><Icon name="x" /> Close</button>
        </span>
      </div>

      <header className="account-header">
        {loggedIn ? (
          <label className={`account-avatar account-avatar-edit${avatarDrag ? " dragging" : ""}`}
            title="Click or drop a photo to change your profile picture"
            onDragOver={(e) => { e.preventDefault(); setAvatarDrag(true); }}
            onDragLeave={() => setAvatarDrag(false)}
            onDrop={(e) => { e.preventDefault(); setAvatarDrag(false);
              const f = e.dataTransfer.files?.[0]; if (f) void setProfilePhoto(f); }}>
            {safePhoto(me.avatarUrl)
              ? <img src={safePhoto(me.avatarUrl)!} alt="" />
              : me.name.trim().charAt(0).toUpperCase() || "B"}
            <span className="account-avatar-cam" aria-hidden="true"><Icon name="camera" /></span>
            <input type="file" accept="image/*,.heic,.heif" className="visually-hidden"
              aria-label="Change profile photo"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = "";
                if (f) void setProfilePhoto(f); }} />
          </label>
        ) : (
          // Typed username's initial, or a drawn icon before typing.
          // (A hard-coded "B" here read as "Welcome back B".)
          <span className="account-avatar" aria-hidden="true">
            {username.trim()
              ? username.trim().charAt(0).toUpperCase()
              : <Icon name="user" />}</span>)}
        <div className="account-id">
          <h2>{loggedIn ? me.name
            : mode === "register" ? "Create your account"
            : mode === "claim" ? "Set your password"
            : welcomeGreeting(username)}</h2>
          {loggedIn && me.caption && <p className="baker-caption">{me.caption}</p>}
          <p className="account-sub">
            {!loggedIn
              ? "Log in for your pantry, favorites, reviews and added recipes. Browsing is open to everyone."
              : statLine}
          </p>
        </div>
      </header>
      {loggedIn && emailStatus && (
        <p className="import-status" role="status">{emailStatus}</p>)}

      {loggedIn && cloud && sibling && (
        <div className="merge-account" role="note">
          <h3>Your bakes may be under your other account</h3>
          <p>This account shows {doneCount} {doneCount === 1 ? "bake" : "bakes"}.
            There is another account named {sibling.name}. Enter its password to
            merge its bakes, favorites, ratings and photos into this account.</p>
          <form className="auth-form" onSubmit={async (e) => {
            e.preventDefault();
            const d = await authCall({ action: "merge-account",
              username: sibling.name, password: mergePw });
            if (d) { setMergePw("");
              // The other account is left intact server-side, so
              // remember the merge here or the split-account note
              // by the filter chips would nag forever.
              try { localStorage.setItem(
                `bakingSplitNoteDismissed:${me.id}:${sibling.id}`, "1"); }
              catch { /* noop */ }
              setStatus(`Merged ${d.mergedFrom}: ${d.bakesBefore} to ${d.bakesAfter} bakes. Reloading your profile…`);
              setTimeout(() => window.location.reload(), 900); }
          }}>
            <label>{sibling.name} password
              <input type="password" value={mergePw} autoComplete="current-password"
                onChange={(e) => setMergePw(e.target.value)} /></label>
            <button className="btn btn-primary" type="submit" disabled={busy || !mergePw}>
              Merge {sibling.name} into {me.name}</button>
          </form>
          {status && <p className="import-status" role="status">{status}</p>}
        </div>)}

      {!loggedIn && cloud && (
        <section className="account-section" aria-labelledby="account-login">
          <div className="account-section-head">
            <h3 id="account-login">{mode === "register" ? "New here?"
              : mode === "claim" ? "Set your password"
              : mode === "forgot" ? "Forgot your password?" : "Log in"}</h3>
          </div>
          <form className="auth-form" onSubmit={(e) => { e.preventDefault(); submitAuth(); }}>
            {mode === "claim" && (
              <p className="auth-note">Already have a Baking Hub profile but no password yet?
                Enter that username, the claim code you were given for it, and a new password
                (at least 8 characters) — your pantry, favorites, ratings and photos stay exactly as they are.</p>)}
            {mode === "forgot" && (
              <p className="auth-note">Enter your username or the email on your account.
                If that account has an email on file, we will send it a link to set a new password.</p>)}
            {mode === "forgot" && emailConfigured === false && (
              <p className="auth-note" role="alert">Password reset email is
                not set up yet — the Resend email key is missing on the
                server, so no reset link can be sent right now. If you
                remember your password, log in and add an email in
                settings for when it is set up.</p>)}
            <label>{mode === "login" || mode === "forgot" ? "Username or email" : "Username"}
              <input type="text" value={username} autoComplete="username" autoCapitalize="none"
                onChange={(e) => { setUsername(e.target.value); setStatus(""); }}
                placeholder={mode === "login" || mode === "forgot"
                  ? "Your username or email" : "Your username"} /></label>
            {mode !== "forgot" && (
              <label>Password
                <input type="password" value={password}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  onChange={(e) => { setPassword(e.target.value); setStatus(""); }}
                  placeholder={mode === "login" ? "Your password" : "At least 8 characters"} /></label>)}
            {mode === "claim" && (
              <label>Claim code
                <input type="text" value={claimCode} autoComplete="one-time-code"
                  autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  onChange={(e) => { setClaimCode(e.target.value); setStatus(""); }}
                  placeholder="Code you were given for this account" />
                <span className="field-hint">Required for an existing
                  profile. Codes expire — if yours stopped working, ask
                  for a fresh one.</span></label>)}
            {(mode === "register" || mode === "claim") && (<>
              <label>Password again
                <input type="password" value={confirm} autoComplete="new-password"
                  onChange={(e) => setConfirm(e.target.value)} placeholder="Same password again" /></label>
              <label>Email (optional)
                <input type="email" value={regEmail} autoComplete="email" autoCapitalize="none"
                  onChange={(e) => { setRegEmail(e.target.value); setStatus(""); }}
                  placeholder="For logging in and password resets" /></label>
            </>)}
            {status && <p className="import-status"
              role={mode === "forgot" ? "status" : "alert"}>{status}</p>}
            <button className="btn btn-primary" type="submit"
              disabled={busy || !username.trim() || (mode !== "forgot" && !password)}>
              {busy ? "One moment…"
                : mode === "register" ? "Create my account"
                : mode === "claim" ? "Set password and log in"
                : mode === "forgot"
                  ? emailConfigured === false
                    ? "Reset email not set up yet" : "Email me a reset link"
                : "Log in"}</button>
          </form>
          {mode === "login" && (
            <p className="auth-switch">
              <button type="button" onClick={() => { setMode("forgot"); setStatus(""); }}>
                Forgot password?</button>
            </p>)}
          {mode === "login" && (
            <p className="auth-switch">
              Already have a profile here but no password?{" "}
              <button type="button" onClick={() => {
                setMode("claim"); setNeedsClaimCode(true);
                setConfirm(""); setStatus("");
              }}>Set a password for my existing profile</button>
            </p>)}
          <p className="auth-switch">
            {mode === "register" || mode === "forgot" || mode === "claim" ? (<>
              {mode === "forgot" ? "Remembered it? "
                : mode === "claim" ? "Already have a password? "
                : "Already have an account? "}
              <button type="button" onClick={() => { setMode("login"); setStatus(""); }}>Log in</button>
            </>) : (<>
              New here?{" "}
              <button type="button" onClick={() => { setMode("register"); setStatus(""); }}>Create an account</button>
            </>)}
          </p>
        </section>)}

      {!loggedIn && !cloud && (
        <section className="account-section" aria-labelledby="account-login-local">
          <div className="account-section-head">
            <h3 id="account-login-local">Log in</h3>
          </div>
          <form className="auth-form" onSubmit={(e) => { e.preventDefault(); addLocal(); }}>
            <label>Username
              <input type="text" value={username} autoComplete="username" autoCapitalize="none"
                onChange={(e) => setUsername(e.target.value)} placeholder="Your username" /></label>
            <p className="auth-note">Accounts are unavailable right now, so this stays on this device.</p>
            <button className="btn btn-primary" type="submit" disabled={!username.trim()}>Continue</button>
          </form>
        </section>)}

      {loggedIn && (
        <div className="profile-tabs" role="group" aria-label="Your profile">
          {([["bakes", "Bakes", allBakes.length],
             ["favorites", "Favorites", favorites.length],
             ["uploaded", "Uploaded", uploaded.length],
             ["photos", "Photos", photoCount],
             ["following", "Following", following.length]] as const)
            .map(([value, label, n]) => (
              <button key={value} type="button" aria-pressed={profileTab === value}
                className={profileTab === value ? "on" : ""}
                onClick={() => setProfileTab(value)}>
                {label}{n ? <span className="n">{n}</span> : null}</button>))}
        </div>)}

      {loggedIn && profileTab === "bakes" && (
        <section className="account-section" aria-label="Your bakes">
          {allBakes.length > 0 && (
            <div className="bake-controls">
              <div className="segmented" role="group" aria-label="Sort your bakes">
                {([["recent", "Recent"], ["rating", "Highest rated"]] as const)
                  .map(([value, label]) => (
                    <button key={value} type="button" aria-pressed={bakeSort === value}
                      className={bakeSort === value ? "on" : ""}
                      onClick={() => setBakeSort(value)}>{label}</button>))}
              </div>
              <button type="button" className={`btn${favOnly ? " on" : ""}`} aria-pressed={favOnly}
                onClick={() => setFavOnly(!favOnly)}>
                <HeartIcon filled={favOnly} /> Favorites only</button>
            </div>)}
          {bakes.length ? (<>
            <ul className="account-bakes">
              {(showAllBakes ? bakes : bakes.slice(0, 6)).map(({ id, date, recipe, stars, favorite }) => (
                <li key={id}>
                  {recipe ? (
                    <button type="button" onClick={() => onOpen(recipe.id)}>
                      <span className="account-bake-title">{recipe.title}</span>
                      <span className="account-bake-meta">
                        {recipe.imported && <span className="kind-chip kind-imported">Imported</span>}
                        <span className="kind-chip kind-made">Made</span>
                        {favorite && <span className="kind-chip kind-fav">Favorite</span>}
                        {stars ? <span className="discover-stars">
                          <Stars value={stars} /></span> : null}
                        {stars ? ` ${stars} / 5` : ""}{date ? `${stars ? " · " : ""}${fmtDate(date)}` : ""}
                      </span>
                    </button>
                  ) : (
                    <span className="account-bake-gone">
                      <span className="account-bake-title">A recipe no longer in the book</span>
                      <span className="account-bake-meta">{fmtDate(date)}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {bakes.length > 6 && (
              <button type="button" className="btn ghost small" aria-expanded={showAllBakes}
                onClick={() => setShowAllBakes(!showAllBakes)}>
                {showAllBakes ? "Show fewer" : `Show all ${bakes.length} bakes`}</button>)}
          </>) : (
            <p className="account-empty">{favOnly && allBakes.length
              ? "None of your made recipes are favorites yet — tap Save on a recipe to favorite it."
              : <>Nothing checked off yet. Open a recipe, bake it, and tap
                “I&apos;ve made this” — it will show up here with the date.</>}</p>
          )}
        </section>)}

      {loggedIn && profileTab === "favorites" && (
        <section className="account-section" aria-labelledby="account-favorites">
          <div className="account-section-head">
            <h3 id="account-favorites">Favorites</h3>
            <span>{favorites.length} saved</span>
          </div>
          {favorites.length ? (<>
          <ul className="account-bakes">
            {(showAllFavorites ? favorites : favorites.slice(0, 6)).map((recipe) => (
              <li key={recipe.id}>
                <button type="button" onClick={() => onOpen(recipe.id)}>
                  <span className="account-bake-title">{recipe.title}</span>
                  <span className="account-bake-meta">
                    {recipe.imported && <span className="kind-chip kind-imported">Imported</span>}
                    {isMade(me, recipe.id)
                      ? <span className="kind-chip kind-made">Made</span> : "Not made yet"}
                    {me.ratings[recipe.id]?.stars ? ` ${me.ratings[recipe.id].stars} / 5` : ""}
                  </span>
                </button>
              </li>))}
          </ul>
          {favorites.length > 6 && (
            <button type="button" className="btn ghost small" aria-expanded={showAllFavorites}
              onClick={() => setShowAllFavorites(!showAllFavorites)}>
              {showAllFavorites ? "Show fewer" : `Show all ${favorites.length} favorites`}</button>)}
          </>) : (
            <p className="account-empty">No favorites yet — tap Save on a recipe
              and it will show here.</p>)}
        </section>)}

      {loggedIn && profileTab === "uploaded" && (
        <section className="account-section" aria-label="Your uploaded recipes">
          {uploaded.length ? (
            <ul className="account-bakes uploaded-list">
              {uploaded.map((recipe) => (
                <li key={recipe.id}>
                  <button type="button" className="uploaded-open"
                    onClick={() => onOpen(recipe.id)}>
                    <span className="account-bake-title">{recipe.title}</span>
                    <span className="account-bake-meta">
                      {me.done[recipe.id]
                        ? <span className="kind-chip kind-made">Made</span> : "Not made yet"}
                      {me.ratings[recipe.id]?.stars
                        ? ` ${me.ratings[recipe.id].stars} / 5` : ""}
                    </span>
                  </button>
                  <button type="button" className="uploaded-delete"
                    aria-label={`Delete ${recipe.title}`}
                    onClick={() => setDeleteTarget(recipe)}>
                    <Icon name="trash" /></button>
                </li>))}
            </ul>
          ) : (
            <p className="account-empty">No uploads yet. Recipes you add with
              Add will show here, and you can delete your own added recipes any time.</p>
          )}
        </section>)}

      {loggedIn && profileTab === "photos" && (
        <section className="account-section" aria-label="Photos of your bakes">
          {bakePhotos.length ? (<>
            <div className="bake-photo-grid">
              {(showAllPhotos ? bakePhotos : bakePhotos.slice(0, 12)).map((ph) => (
                <button key={ph.src.slice(0, 80) + ph.recipeId} type="button"
                  className="bake-photo-card" onClick={() => onOpen(ph.recipeId)}
                  aria-label={`Open ${ph.title}`}>
                  <SafeImage src={ph.src} label={ph.title} loading="lazy" />
                  <span className="bake-photo-caption">
                    <strong>{ph.title}</strong>
                    <span>{[ph.stars ? `${ph.stars} / 5` : "", ph.date ?? ""]
                      .filter(Boolean).join(" · ")}</span>
                    {ph.review && <span className="bake-photo-review">“{ph.review}”</span>}
                  </span>
                </button>))}
            </div>
            {bakePhotos.length > 12 && (
              <button type="button" className="btn ghost small" aria-expanded={showAllPhotos}
                onClick={() => setShowAllPhotos(!showAllPhotos)}>
                {showAllPhotos ? "Show fewer" : `Show all ${bakePhotos.length} photos`}</button>)}
          </>) : (
            <p className="account-empty">No bake photos yet. Add one from a recipe page
              or with your review, and it will show up here.</p>
          )}
        </section>)}

      {loggedIn && profileTab === "following" && (
        <section className="account-section" aria-label="Bakers you follow">
          {following.length ? (
            <ul className="following-list">
              {following.map((p) => (
                <li key={p.id}>
                  <span className="following-name">
                    <span className="monogram">{p.name.charAt(0)}</span> {p.name}</span>
                  <button type="button" className="btn" aria-pressed="true"
                    aria-label={`Unfollow ${p.name}`} onClick={() => unfollow(p.id)}>
                    Following</button>
                </li>))}
            </ul>
          ) : (
            <p className="account-empty">Follow a baker from Discover and their public
              bakes will appear in your feed there.</p>
          )}
        </section>)}

      {loggedIn && (
      <details className="account-settings">
        <summary>Edit profile and settings</summary>
        <div className="settings-body">
          <label className="field-label profile-caption-field">Profile caption
            <input type="text" maxLength={160} defaultValue={me.caption ?? ""}
              key={me.id + (me.caption ?? "")}
              placeholder="One line about you as a baker"
              aria-label="Profile caption"
              onBlur={(e) => {
                const caption = e.target.value.trim().slice(0, 160);
                if (caption !== (me.caption ?? ""))
                  setDb({ ...db, profiles: db.profiles.map((p) =>
                    p.id === me.id ? { ...p, caption } : p) });
              }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
          </label>
          <div className="profile-photo-actions">
            <span className="profile-photo-hint">Tap your profile picture, or drop a photo on it, to change it.</span>
            {me.avatarUrl && (
              <button type="button" className="btn" onClick={() => setAvatar(null)}>
                Remove photo</button>)}
            {photoStatus && <p className="import-status" role="status">{photoStatus}</p>}
          </div>
          {cloud && (<>
            <h3 className="settings-subhead">Email</h3>
            <p className="auth-note">{accountEmail
              ? <>Email login uses <b>{accountEmail}</b> — {emailVerified
                  ? "verified, so password reset links can be sent to it."
                  : "not verified yet, so password reset links cannot be sent to it."}</>
              : "No email on your account yet. Add one to log in with it and to reset your password if you forget it."}
              {" "}It is never shown on your profile.</p>
            {accountEmail && emailVerified === false && (
              <p className="auth-switch">
                <button type="button" disabled={busy} onClick={async () => {
                  setEmailStatus("");
                  const d = await authCall({ action: "resend-verification" });
                  if (d && !d.ok && d.error) setEmailStatus(d.error);
                  if (d?.ok) {
                    setEmailVerified(Boolean(d.emailVerified));
                    setEmailStatus(d.emailVerification === "sent"
                      ? `Verification email sent to ${accountEmail} — open it and tap Verify.`
                      : d.emailVerification === "already-verified"
                        ? "That email is already verified."
                        : "Verification email could not be sent right now — email sending may not be set up yet.");
                  }
                }}>Resend verification email</button>
              </p>)}
            <form className="auth-form" onSubmit={async (e) => {
              e.preventDefault(); setEmailStatus("");
              const next = emailInput.trim() ? normalizeEmail(emailInput) : null;
              if (emailInput.trim() && !next) {
                setEmailStatus("That email address does not look right."); return;
              }
              try {
                const res = await fetch("/api/auth", { method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ action: "set-email",
                    email: next ?? "", currentPassword: emailPw }) });
                const d = await res.json().catch(() => ({}));
                if (!res.ok) { setEmailStatus(d.error ?? "That did not work — try again."); return; }
                setAccountEmail(d.email ?? null);
                setEmailInput(d.email ?? "");
                setEmailVerified(Boolean(d.emailVerified));
                setEmailPw("");
                setEmailStatus(!d.email
                  ? "Email removed from your account."
                  : d.emailVerification === "sent"
                    ? `Email saved — verification sent to ${d.email}. Open it and tap Verify; password resets only go to a verified email.`
                    : `Email saved. You can log in as ${d.email}, but the verification email could not be sent right now, so password resets cannot use it yet.`);
              } catch {
                setEmailStatus("Could not reach Baking Hub — check your connection and try again.");
              }
            }}>
              <label>Email
                <input type="email" value={emailInput} autoComplete="email" autoCapitalize="none"
                  onChange={(e) => { setEmailInput(e.target.value); setEmailStatus(""); }}
                  placeholder="you@example.com" /></label>
              <label>Current password
                <input type="password" value={emailPw} autoComplete="current-password"
                  onChange={(e) => setEmailPw(e.target.value)} /></label>
              <button className="btn" type="submit"
                disabled={busy || !emailPw
                  || (emailInput.trim().toLowerCase() === (accountEmail ?? ""))}>
                {accountEmail && !emailInput.trim() ? "Remove email" : "Save email"}</button>
            </form>
            {emailConfigured === false && (
              <p className="auth-note">Heads up: password-reset email is not
                set up yet (the Resend email key is missing on the server),
                so a saved email can log in but cannot receive a reset
                link until then.</p>)}
            <h3 className="settings-subhead">Change password</h3>
            <form className="auth-form" onSubmit={async (e) => {
              e.preventDefault();
              const d = await authCall({ action: "change-password",
                currentPassword: currentPw, newPassword: newPw });
              if (d) { setCurrentPw(""); setNewPw(""); setStatus("Password changed. Other devices are signed out."); }
            }}>
              <label>Current password
                <input type="password" value={currentPw} autoComplete="current-password"
                  onChange={(e) => setCurrentPw(e.target.value)} /></label>
              <label>New password
                <input type="password" value={newPw} autoComplete="new-password"
                  onChange={(e) => setNewPw(e.target.value)} placeholder="At least 8 characters" /></label>
              <button className="btn" type="submit" disabled={busy || !currentPw || !newPw}>
                Change password</button>
            </form>
            {status && <p className="import-status" role="status">{status}</p>}
          </>)}
          <h3 className="settings-subhead">Backup</h3>
          <p className="auth-note">A JSON copy of your bakes, favorites,
            ratings, photos and uploaded recipes, saved to this device.
            Handy before clearing browser data or switching phones.</p>
          <button type="button" className="btn"
            onClick={() => downloadProfileBackup(me)}>
            <Icon name="download" /> Download my backup</button>
          {cloud && (
        <div className="account-danger">
          <div>
            <h3>Delete my account</h3>
            <p>Removes your pantry, favorites, ratings and photos. This cannot be undone.</p>
          </div>
          <form className="auth-form delete-form" onSubmit={async (e) => {
            e.preventDefault();
            const d = await authCall({ action: "delete-account", password: deletePw });
            if (d) {
              setDb({ ...db, profiles: db.profiles.filter((p) => p.id !== me.id),
                activeId: db.profiles.find((p) => p.id !== me.id)?.id ?? db.activeId });
              onLogOut();
            }
          }}>
            <label>Your password
              <input type="password" value={deletePw} autoComplete="current-password"
                onChange={(e) => setDeletePw(e.target.value)} /></label>
            <button className="btn account-delete" type="submit" disabled={busy || !deletePw}>
              Delete account</button>
          </form>
        </div>)}
        </div>
      </details>)}
      {deleteTarget && (
        <ConfirmDialog title="Delete this recipe?"
          body={`"${deleteTarget.title}" is a recipe you added. It will be removed from your book, along with your rating and bake photos for it. This cannot be undone.`}
          confirmLabel="Delete recipe"
          onConfirm={() => { const target = deleteTarget; setDeleteTarget(null);
            void (async () => {
              if (target.extractorId && !(await deleteExtractorRecipe(target))) {
                onNotify("Could not delete that recipe just now — try again in a little while.");
                return;
              }
              setDb({ ...db, profiles: db.profiles.map((p) =>
                p.id === me.id ? deleteOwnImported(p, target.id) : p) }); })(); }}
          onCancel={() => setDeleteTarget(null)} />)}
    </div></Backdrop>
  );
}

/* ---------- helpers: difficulty, source, step timers ---------- */
function difficultyOf(r: Recipe): string {
  const score = r.method.length + Math.ceil(r.ingredients.length / 3);
  return score <= 9 ? "Easy" : score <= 16 ? "Moderate" : "A project";
}
/** Durations written in a step: "25 minutes", "25-30 minutes", "1 hour",
 *  "30 seconds", "1 hour 15 minutes" (one compound duration). */
const DURATION_RE = /(?:(?<ch>\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\s*(?:and\s*)?(?<cm>\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b)|(?:(?<rl>\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(?<rh>\d+(?:\.\d+)?)\s*(?<ru>hours?|hrs?|minutes?|mins?|seconds?|secs?)\b)|(?:(?<n>\d+(?:\.\d+)?)\s*(?<u>hours?|hrs?|minutes?|mins?|seconds?|secs?)\b)/gi;
function durationSeconds(m: RegExpMatchArray): number {
  return durationRange(m).high;
}
/** Low/high seconds for a match; ranges keep both ends so the timer
 *  modal can default to the midpoint and offer either end. */
function durationRange(m: RegExpMatchArray): { low: number; high: number } {
  const g = m.groups ?? {};
  const cap = (n: number) => Math.min(48 * 3600, Math.round(n)); // over 6 hr is allowed; the timer panel warns first
  if (g.ch) { const s = cap(parseFloat(g.ch) * 3600 + parseFloat(g.cm) * 60);
    return { low: s, high: s }; }
  const unit = (g.ru ?? g.u ?? "").toLowerCase();
  const mult = unit.startsWith("h") ? 3600 : unit.startsWith("s") ? 1 : 60;
  return g.rh
    ? { low: cap(parseFloat(g.rl) * mult), high: cap(parseFloat(g.rh) * mult) }
    : { low: cap(parseFloat(g.n) * mult), high: cap(parseFloat(g.n) * mult) };
}
/** "Bake — step 6" style label from the step's own verb. */
function timerLabelForStep(text: string, i: number): string {
  const verb = text.match(/\b(bake|chill|rest|proof|rise|cool|freeze|marinate|boil|simmer|whisk|beat|knead|soak|steep|refrigerate|set|stand)\b/i)?.[1];
  const name = verb ? verb[0].toUpperCase() + verb.slice(1).toLowerCase() : "Timer";
  return `${name} — step ${i + 1}`;
}
function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec} sec`;
  if (sec % 3600 === 0) return `${sec / 3600} hr`;
  if (sec > 3600) return `${Math.floor(sec / 3600)} hr ${Math.round((sec % 3600) / 60)} min`;
  return `${Math.round(sec / 60)} min`;
}
/** Step text with each written duration as a tap-to-start timer. */
function StepText({ text, onTimer }: { text: string;
  onTimer?: (sec: number, label: string, lowSec?: number, highSec?: number,
    occurrence?: number) => void }) {
  const parts: React.ReactNode[] = [];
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

/* ---------- one search everywhere (Ctrl/Cmd+K) ---------- */
type SearchHit = { key: string; title: string; sub: string; img: string | null;
  act: () => void };
function GlobalSearch({ recipes, techniques, ideas, onClose, onOpenRecipe, onWatch }: {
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
function CookbookSheet({ recipes, me, loggedIn, onClose, backLabel }: {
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

/* ---------- add-from-reel queue (processed every 3 hours) ---------- */
type QueueItem = {
  id: string; url: string | null; text: string | null; photoUrl: string | null;
  notes: string; submittedByName: string;
  status: "pending" | "processing" | "done" | "failed";
  resultRecipe: Recipe | null; error: string | null; createdAt: string;
  updatedAt?: string | null; attempts?: number;
  canCancel?: boolean; canRetry?: boolean;
  cancellable?: boolean; retryable?: boolean;
};

function ExtractorPanel({ me, loggedIn, onRequireLogin, onOpen, onExtracted, queueOnly }: {
  me: Profile; loggedIn: boolean; onRequireLogin: () => void;
  onOpen: (id: number) => void;
  onExtracted: (recipes: Recipe[], append?: boolean) => void;
  /** On the one Add page the import form above handles links
   *  (reels included); this panel is just the extraction queue. */
  queueOnly?: boolean;
}) {
  const [url, setUrl] = useState(""); const [text, setText] = useState("");
  const [photoUrl, setPhotoUrl] = useState(""); const [notes, setNotes] = useState("");
  const [items, setItems] = useState<QueueItem[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false); const [status, setStatus] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [ownNextCursor, setOwnNextCursor] = useState<string | null>(null);
  const [queueError, setQueueError] = useState("");

  /* Three distinct loads, kept apart: a plain refresh replaces
     own items + finished recipes with page one of each; a recipes
     cursor appends the next page of finished recipes (own items
     untouched); an own cursor appends the next page of my queue
     (finished recipes untouched). The old single cursor appended
     own items and dropped the recipes page on the floor. */
  const refresh = async (opts?: { cursor?: string; ownCursor?: string }) => {
    try {
      const params = new URLSearchParams();
      if (opts?.cursor) params.set("cursor", opts.cursor);
      if (opts?.ownCursor) params.set("ownCursor", opts.ownCursor);
      const qs = params.toString();
      const res = await fetch(qs ? `/api/extractor?${qs}` : "/api/extractor");
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQueueError(apiMsg(res.status, d, "The queue could not load — try again."));
        if (res.status === 401) onRequireLogin();
        return;
      }
      setQueueError("");
      setConfigured(Boolean(d.configured));
      if (!opts?.ownCursor)
        setNextCursor(d.nextCursor ? String(d.nextCursor) : null);
      if (!opts?.cursor)
        setOwnNextCursor(d.ownNextCursor ? String(d.ownNextCursor) : null);
      if (opts?.ownCursor) {
        setItems((prev) => [...new Map([...prev, ...(d.items ?? [])]
          .map((i: QueueItem) => [i.id, i] as const)).values()]);
      } else if (!opts?.cursor) {
        setItems(d.items ?? []);
      }
      if (d.configured && !opts?.ownCursor)
        onExtracted(d.recipes ?? [], Boolean(opts?.cursor));
    } catch { setConfigured(false); setQueueError("The queue could not load — check your connection."); }
  };
  const queueAction = async (item: QueueItem, action: "cancel" | "retry") => {
    setBusy(true); setStatus("");
    try {
      const res = await fetch("/api/extractor", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, id: item.id, queueId: item.id }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(apiMsg(res.status, d,
          action === "cancel" ? "That could not be cancelled — it may already be running."
            : "That could not be retried — try again in a little while."));
        if (res.status === 401) onRequireLogin();
      } else {
        setStatus(action === "cancel" ? "Cancelled — it will not be extracted."
          : "Queued again — it will appear in Recipes when it is ready.");
        await refresh();
      }
    } catch { setStatus("Could not reach the queue — try again in a moment."); }
    setBusy(false);
  };
  useEffect(() => { refresh(); }, []); // eslint-disable-line

  const submit = async () => {
    setBusy(true); setStatus("");
    try {
      const res = await fetch("/api/extractor", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: url.trim() || undefined, text: text.trim() || undefined,
          photoUrl: photoUrl.trim() || undefined, notes: notes.trim() || undefined }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(apiMsg(res.status, d, "Could not queue that — check the link and try again."));
        if (res.status === 401) onRequireLogin();
      }
      else {
        setStatus(d.message ?? "Queued — it will appear in Recipes when it is ready.");
        setUrl(""); setText(""); setPhotoUrl(""); setNotes("");
        await refresh();
      }
    } catch { setStatus("Could not reach the queue — try again in a moment."); }
    setBusy(false);
  };

  return (
    <section className="extractor-panel">
      <div className="section-head techniques-head">
        <h2>{queueOnly ? "Reel queue" : "Add from a reel"}</h2>
      </div>

      {!queueOnly && (<div className="extractor-form">
        <label>Reel or recipe link
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.instagram.com/reel/…" autoComplete="off" /></label>
        <label>Or paste the caption / recipe text
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)}
            placeholder="Paste the full caption here if the link is private or blocked" /></label>
        <label>Photo link (optional)
          <input type="url" value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)}
            placeholder="https://… link to a photo of the recipe" autoComplete="off" /></label>
        <label>Notes (optional)
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. make it eggless" /></label>
        <div className="import-row">
          <button className="btn btn-primary" onClick={() => loggedIn ? submit() : onRequireLogin()}
            disabled={busy || (loggedIn && (configured === false || (!url.trim() && !text.trim() && !photoUrl.trim())))}>
            {busy ? <><BakingTraceInline label="Queueing" /> Queueing</> : loggedIn ? "Add to my recipe book" : "Log in to add"}</button>
          <button className="btn" onClick={() => void refresh()} disabled={busy}><Icon name="refresh" /> Refresh</button>
        </div>
        {configured === false && <p className="import-status" role="status">
          Saving is unavailable right now — try again in a little while.</p>}
        {status && <p className="import-status" role="status">{busy && <BakingTraceInline label={status} />}{status}</p>}
      </div>)}

      <div className="account-section-head extractor-queue-head">
        <h3>Queue</h3><span>{items.length ? `${items.length} submitted` : "Nothing queued yet"}</span>
        <button type="button" className="btn" onClick={() => void refresh()} disabled={busy}>
          <Icon name="refresh" /> Refresh queue</button>
      </div>
      {queueError && <p className="import-status" role="alert">{queueError}
        <button type="button" className="text-link" onClick={() => void refresh()}>Retry</button></p>}
      {status && queueOnly && <p className="import-status" role="status">{status}</p>}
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
                  {item.submittedByName} · {queueAge(item.createdAt)}
                  {item.attempts ? ` · ${item.attempts} attempt${item.attempts === 1 ? "" : "s"}` : ""}
                  {item.notes ? ` · ${item.notes}` : ""}
                </span>
                {item.status === "failed" && item.error && (
                  <details className="tech-details">
                    <summary>Why it failed</summary><p>{item.error}</p>
                  </details>)}
                {((item.canCancel || item.cancellable) && item.status !== "done") && (
                  <button type="button" className="btn" disabled={busy}
                    onClick={() => void queueAction(item, "cancel")}>Cancel</button>)}
                {((item.canRetry || item.retryable) && item.status === "failed") && (
                  <button type="button" className="btn" disabled={busy}
                    onClick={() => void queueAction(item, "retry")}>Retry</button>)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="account-empty">Nothing queued yet.{loggedIn
          ? " Paste a reel link above and it will be extracted for you."
          : " Log in to add a reel of your own."}
          {!loggedIn && <button type="button" className="text-link" onClick={onRequireLogin}>Log in</button>}</p>
      )}
      {ownNextCursor && (
        <button type="button" className="btn" disabled={busy}
          onClick={() => void refresh({ ownCursor: ownNextCursor })}>
          Load more of my queue</button>)}
      {nextCursor && (
        <button type="button" className="btn" disabled={busy}
          onClick={() => void refresh({ cursor: nextCursor })}>
          Load more finished recipes</button>)}
    </section>
  );
}
