/** Pure helpers for recipe-photo extraction, shared by the import UI
 *  (browser) and /api/import-photo (server). No DOM, no network.
 *
 *  Quality rules baked in here:
 *  - Photos are sent to the vision model at up to 2048px on the long
 *    edge (detail:"high" territory) instead of the raw phone file,
 *    which used to blow past the serverless body limit and fail.
 *  - Small images are never upscaled for the vision model (that adds
 *    no information); for on-device OCR they are upscaled, because
 *    Tesseract reads ~300dpi-equivalent text far better.
 *  - Nothing here invents recipe content: sanitizing only trims,
 *    caps, and nulls out "unknown" times/yields the model may emit. */

import { decodeEntities } from "./import-sections.ts";

export const MAX_PHOTOS = 6;
/** Long-edge cap for the vision model. 2048 keeps small print legible
 *  without sending a 12MP phone photo whole. */
export const VISION_MAX_EDGE = 2048;
/** On-device OCR target: upscale small photos to at least this long
 *  edge, cap huge ones so a phone canvas stays manageable. */
export const OCR_MIN_EDGE = 1800;
export const OCR_MAX_EDGE = 2600;
/** Originals bigger than this are almost certainly not recipe photos
 *  (or are RAW files); reject with a clear message instead of hanging. */
export const MAX_PHOTO_BYTES = 30 * 1024 * 1024;
/** Total base64 budget for one extraction request. The serverless
 *  body limit is ~4.5MB; stay comfortably under it by stepping the
 *  render size down when several pages are attached. */
export const REQUEST_BUDGET_CHARS = 3_800_000;

export type PhotoFileLike = { name?: string; type?: string; size?: number };

const HEIC_RE = /\.(heic|heif)$/i;

/** Why a picked/dropped file can't be used, or null when it can.
 *  HEIC is allowed through: Safari decodes it, and the decode step
 *  reports clearly when the browser can't. */
export function photoFileProblem(f: PhotoFileLike): string | null {
  const type = (f.type ?? "").toLowerCase();
  const name = f.name ?? "";
  if (type && !type.startsWith("image/") && !HEIC_RE.test(name))
    return "That file is not a photo — drop a JPG, PNG, or screenshot instead.";
  if (!type && !/\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(name))
    return "That file is not a photo — drop a JPG, PNG, or screenshot instead.";
  if ((f.size ?? 0) > MAX_PHOTO_BYTES)
    return `That photo is ${formatBytes(f.size ?? 0)} — too large to read here. ` +
      "Export or screenshot it at a smaller size and try again.";
  if (f.size === 0) return "That file is empty.";
  return null;
}

export function isHeic(f: PhotoFileLike): boolean {
  return /heic|heif/i.test(f.type ?? "") || HEIC_RE.test(f.name ?? "");
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 KB";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Fit (w,h) inside maxEdge on the long side, preserving aspect.
 *  Never upscales unless minEdge asks for it (OCR). Rotation swaps
 *  the axes first so a sideways page is measured as displayed. */
export function planResize(
  w: number, h: number,
  opts: { maxEdge: number; minEdge?: number; rotation?: number },
): { width: number; height: number; scale: number } {
  const rot = ((opts.rotation ?? 0) % 360 + 360) % 360;
  const [dw, dh] = rot === 90 || rot === 270 ? [h, w] : [w, h];
  const long = Math.max(dw, dh, 1);
  let scale = Math.min(1, opts.maxEdge / long);
  if (opts.minEdge && long * scale < opts.minEdge)
    scale = Math.min(opts.minEdge / long, opts.maxEdge / long);
  return {
    width: Math.max(1, Math.round(dw * scale)),
    height: Math.max(1, Math.round(dh * scale)),
    scale,
  };
}

/** A photo whose long edge is under this is likely to lose small
 *  print (amounts, temperatures) no matter how it is processed. */
export function lowResolutionNote(w: number, h: number): string | null {
  const long = Math.max(w, h);
  if (long >= 1000) return null;
  return `Only ${w}×${h} — small print may not read. ` +
    "A closer, higher-resolution photo works better.";
}

/** Render-size steps for fitting several pages into one request:
 *  start at full quality, step down only while over budget. */
export const VISION_STEPS = [
  { maxEdge: VISION_MAX_EDGE, quality: 0.9 },
  { maxEdge: 1792, quality: 0.87 },
  { maxEdge: 1536, quality: 0.84 },
  { maxEdge: 1280, quality: 0.8 },
] as const;

export type ExtractedRecipe = {
  title: string; summary: string;
  /** The summary is model-generated draft text, not a transcription:
   *  label it as a draft in the review UI until the baker edits it. */
  summaryDraft: boolean;
  summaryLabel: string | null;
  ingredients: string[]; method: string[];
  timeText: string | null; yieldText: string | null;
  /** Model warnings plus truncation warnings for anything the caps
   *  below cut (audit item 47) — truncation is never silent. */
  warnings: string[];
  /** True when any field/list was capped. */
  truncated: boolean;
};

export const SUMMARY_DRAFT_LABEL = "Draft summary — check it against the photo";

/** Cap a photo selection at MAX_PHOTOS with a visible warning for
 *  the dropped extras, instead of silently ignoring them. */
export function capPhotoSelection<T>(items: T[], max = MAX_PHOTOS):
  { kept: T[]; dropped: T[]; warnings: string[] } {
  const kept = items.slice(0, max);
  const dropped = items.slice(max);
  return { kept, dropped, warnings: dropped.length
    ? [`Only the first ${max} photos were read — ${dropped.length} more ` +
       `${dropped.length === 1 ? "photo was" : "photos were"} not included.`]
    : [] };
}

const cleanLine = (v: unknown, cap: number): string =>
  typeof v === "string"
    ? decodeEntities(v).replace(/\s+/g, " ").trim().slice(0, cap) : "";

const rawLine = (v: unknown): string =>
  typeof v === "string" ? decodeEntities(v).replace(/\s+/g, " ").trim() : "";

const cleanList = (v: unknown, maxItems: number, cap: number): string[] =>
  Array.isArray(v)
    ? v.map((x) => cleanLine(x, cap)).filter(Boolean).slice(0, maxItems)
    : [];

/** Time/yield only when the photo actually shows one. Models love to
 *  answer "unknown" / "not specified" — that must stay hidden on the
 *  card, exactly like a recipe with no time listed. */
function cleanOptional(v: unknown): string | null {
  const t = cleanLine(v, 120);
  if (!t || /^(unknown|n\/?a|none|not (shown|listed|specified|given|visible))\.?$/i.test(t))
    return null;
  return t;
}

/** Normalize whatever the vision model returned into a safe draft.
 *  Trims and caps only — amounts, times, and temperatures pass
 *  through exactly as transcribed, never filled in. Every cap that
 *  actually cuts something adds a truncation warning (item 47). */
export function sanitizeExtractedRecipe(raw: unknown): ExtractedRecipe {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const truncation: string[] = [];
  const cappedLine = (v: unknown, cap: number, label: string): string => {
    const full = rawLine(v);
    if (full.length > cap)
      truncation.push(`The ${label} was longer than ${cap} characters and was cut short — check it against the photo.`);
    return full.slice(0, cap);
  };
  const cappedList = (v: unknown, maxItems: number, cap: number,
      label: string): string[] => {
    const items = Array.isArray(v) ? v.map(rawLine).filter(Boolean) : [];
    if (items.length > maxItems)
      truncation.push(`Only the first ${maxItems} ${label} were kept — ${items.length - maxItems} more were cut. Check the photo for the rest.`);
    if (items.some((x) => x.length > cap))
      truncation.push(`A ${label.replace(/s$/, "")} line was longer than ${cap} characters and was cut short — check it against the photo.`);
    return items.map((x) => x.slice(0, cap)).slice(0, maxItems);
  };
  const title = cappedLine(r.title, 160, "title");
  const summary = cappedLine(r.summary, 300, "summary");
  const ingredients = cappedList(r.ingredients, 80, 300, "ingredients");
  const method = cappedList(r.method, 60, 1200, "method steps");
  const modelWarnings = cappedList(r.warnings, 6, 200, "warnings");
  const timeRaw = rawLine(r.timeText);
  const yieldRaw = rawLine(r.yieldText);
  if (timeRaw.length > 120)
    truncation.push("The time was cut short — check it against the photo.");
  if (yieldRaw.length > 120)
    truncation.push("The yield was cut short — check it against the photo.");
  return {
    title, summary,
    summaryDraft: summary.length > 0,
    summaryLabel: summary.length ? SUMMARY_DRAFT_LABEL : null,
    ingredients, method,
    timeText: cleanOptional(r.timeText),
    yieldText: cleanOptional(r.yieldText),
    // Truncation warnings first so they survive any UI cap.
    warnings: [...truncation, ...modelWarnings].slice(0, 12),
    truncated: truncation.length > 0,
  };
}

/** Conservative OCR cleanup: fix spacing around fractions and units
 *  and stray bullet glyphs. Never rewrites amounts or words — if OCR
 *  misread a number, the draft shows it and the user fixes it against
 *  the photo preview. */
export function cleanOcrText(text: string): string {
  return decodeEntities(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/^[•·▪◦*]+\s*/gm, "")
    .replace(/(\d)\s*\/\s*(\d)/g, "$1/$2")
    .replace(/(\d)\s*°\s*([FC])\b/g, "$1°$2")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Pull an explicitly labeled time/yield out of OCR text. Only lines
 *  that label themselves (Prep/Bake/Total/Yield/Serves/Makes) count —
 *  a bare duration inside a step is never promoted to the card. */
export function labeledTimeYield(text: string): { timeText: string | null; yieldText: string | null } {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  let timeText: string | null = null, yieldText: string | null = null;
  for (const line of lines) {
    const t = line.match(/^(prep(?:aration)?|bake|cook|total)(?:\s*time)?\s*[:\-–]\s*(.+)$/i);
    // Prefer Total, then Bake/Cook, over Prep when several are labeled.
    const rank = (x: string | null) => !x ? 0 : /^Total/.test(x) ? 3 : /^(Bake|Cook)/.test(x) ? 2 : 1;
    if (t && /\d/.test(t[2]) && rank(t[1].toLowerCase() === "total" ? "Total" : t[1]) >= rank(timeText)) {
      const label = t[1].toLowerCase().startsWith("prep") ? "Prep"
        : t[1].toLowerCase() === "total" ? "Total"
        : t[1].charAt(0).toUpperCase() + t[1].slice(1).toLowerCase();
      timeText = `${label}: ${t[2].replace(/\s+/g, " ").trim().slice(0, 60)}`;
    }
    const y = line.match(/^(yield|serves|makes)\s*[:\-–]?\s+(.+)$/i);
    if (y && !yieldText && /\d/.test(y[2]))
      yieldText = `${y[1].charAt(0).toUpperCase() + y[1].slice(1).toLowerCase()}: ` +
        y[2].replace(/\s+/g, " ").trim().slice(0, 60);
  }
  return { timeText, yieldText };
}
