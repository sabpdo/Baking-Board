"use client";
/** PDF recipe import, read entirely on this device with pdf.js.
 *
 *  Text PDFs: extract the text layer page by page and hand it to the
 *  same parse/review flow as pasted text. Scanned PDFs (no text
 *  layer): render pages to images and hand them to the existing
 *  photo extractor, so OCR/vision reads them like cookbook photos.
 *  Encrypted or unreadable files get a clear error, never a guess.
 *
 *  Size is capped BEFORE the file is read into memory, an optional
 *  page range ("2-4, 7") picks pages, and the result always says
 *  how many pages were read out of how many — a long PDF is never
 *  silently truncated. */

export type PdfResult =
  | { kind: "text"; text: string; pageCount: number; pagesRead: number }
  | { kind: "scanned"; pages: File[]; pageCount: number; pagesRead: number };

export class PdfImportError extends Error {}

const MAX_PDF_PAGES = 12;
const MAX_RENDER_PAGES = 6;
export const MAX_PDF_BYTES = 25 * 1024 * 1024;

/** "2-4, 7" -> [2,3,4,7] within 1..pageCount. Empty/invalid -> all. */
export function parsePageRange(range: string | undefined, pageCount: number): number[] {
  const all = Array.from({ length: pageCount }, (_, i) => i + 1);
  if (!range?.trim()) return all;
  const picked = new Set<number>();
  for (const part of range.split(",")) {
    const m = part.trim().match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
    if (!m) continue;
    const lo = Math.max(1, Math.min(pageCount, Number(m[1])));
    const hi = Math.max(lo, Math.min(pageCount, Number(m[2] ?? m[1])));
    for (let n = lo; n <= hi; n++) picked.add(n);
  }
  return picked.size ? [...picked].sort((a, b) => a - b) : all;
}

export async function readPdf(
  file: File, opts?: { pageRange?: string },
): Promise<PdfResult> {
  // Cap before reading: a huge file never reaches arrayBuffer/pdf.js.
  if (file.size > MAX_PDF_BYTES)
    throw new PdfImportError(
      `That PDF is ${Math.round(file.size / 1024 / 1024)} MB — over the 25 MB limit here. ` +
      "Export just the recipe pages, or screenshot them and add those photos instead.");
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc =
    new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  } catch (e) {
    const name = (e as { name?: string })?.name ?? "";
    if (name === "PasswordException")
      throw new PdfImportError(
        "That PDF is password-protected. Remove the password, or screenshot the recipe pages and add those photos instead.");
    throw new PdfImportError(
      "That PDF couldn't be opened here. Try a different copy, or screenshot the recipe pages and add those photos instead.");
  }
  try {
    const pageCount = doc.numPages;
    const wanted = parsePageRange(opts?.pageRange, pageCount);
    const textPages = wanted.slice(0, MAX_PDF_PAGES);
    const pageTexts: string[] = [];
    for (const n of textPages) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
      }
      pageTexts.push(text.replace(/[ \t]+\n/g, "\n").trim());
    }
    const text = pageTexts.filter(Boolean).join("\n");
    if (text.replace(/\s/g, "").length >= 60)
      return { kind: "text", text, pageCount, pagesRead: textPages.length };

    // No usable text layer: scanned pages -> photo extractor.
    const pages: File[] = [];
    const renderPages = wanted.slice(0, MAX_RENDER_PAGES);
    for (const n of renderPages) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 2048 / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new PdfImportError("That PDF couldn't be rendered here.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), "image/jpeg", 0.9));
      const baseName = file.name.replace(/\.pdf$/i, "") || "recipe";
      pages.push(new File([blob], `${baseName} page ${n}.jpg`, { type: "image/jpeg" }));
    }
    if (!pages.length)
      throw new PdfImportError("That PDF has no pages that could be read.");
    return { kind: "scanned", pages, pageCount, pagesRead: renderPages.length };
  } finally {
    await (doc as { destroy?: () => Promise<void> }).destroy?.().catch(() => {});
  }
}

export const isPdfFile = (f: File) =>
  f.type === "application/pdf" || /\.pdf$/i.test(f.name);
