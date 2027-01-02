/**
 * Minimal dependency-free PDF writer for grocery lists and recipes.
 * Cream-paper look: serif-ish Times headings, charcoal text, rust rule.
 * Text is wrapped and paginated; non-Latin1 characters are transliterated
 * where common (fractions, dashes, quotes) and dropped otherwise.
 */
export type PdfLine = { text?: string; size?: number; bold?: boolean; italic?: boolean;
  gap?: number; rule?: boolean; pageBreak?: boolean; center?: boolean; spacer?: number };
type Line = PdfLine;

/** PDF *import* truncation data (audit item 24).
 *
 *  The reader (app/pdf-client.ts) caps how many pages it reads —
 *  text layer or rendered scans — so a long cookbook PDF used to
 *  import silently truncated. These helpers expose pages read /
 *  total plus plain-language warnings for the UI to show; the
 *  reader should return this plan alongside its text/pages. */
export const MAX_PDF_TEXT_PAGES = 12;
export const MAX_PDF_RENDER_PAGES = 6;

export interface PdfReadPlan {
  /** Pages actually read/rendered. */
  pagesRead: number;
  /** Pages in the document. */
  totalPages: number;
  /** True when pagesRead < totalPages. */
  truncated: boolean;
  /** User-facing warnings; empty when the whole PDF was read. */
  warnings: string[];
}

export function pdfReadPlan(
  totalPages: number,
  opts: { kind?: "text" | "scanned"; maxPages?: number; pagesRead?: number } = {},
): PdfReadPlan {
  const total = Math.max(0, Math.floor(totalPages) || 0);
  const cap = opts.maxPages
    ?? (opts.kind === "scanned" ? MAX_PDF_RENDER_PAGES : MAX_PDF_TEXT_PAGES);
  const read = Math.max(0, Math.min(total,
    Math.floor(opts.pagesRead ?? Math.min(total, cap)) || 0));
  const truncated = read < total;
  const warnings: string[] = [];
  if (total === 0)
    warnings.push("That PDF has no pages that could be read.");
  else if (truncated)
    warnings.push(
      `Only the first ${read} of ${total} pages were read — ` +
      "the rest of the PDF was not imported. " +
      "If the recipe continues past that, add those pages as photos or paste the remaining text.");
  return { pagesRead: read, totalPages: total, truncated, warnings };
}

/** Warnings for a read that already happened (pagesRead known). */
export function pdfTruncationWarnings(
  pagesRead: number, totalPages: number,
  kind: "text" | "scanned" = "text",
): string[] {
  return pdfReadPlan(totalPages, { kind, pagesRead }).warnings;
}

const TRANSLITERATE: Record<string, string> = {
  "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅛": "1/8",
  "—": "-", "–": "-", "‘": "'", "’": "'", "“": '"', "”": '"',
  "…": "...", "°": " degrees", "×": "x", "·": "-", "✓": "", "★": "*", "☆": "",
};
const clean = (s: string) =>
  [...s].map((c) => TRANSLITERATE[c] ?? (c.charCodeAt(0) < 256 ? c : "")).join("");
const esc = (s: string) => clean(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

function wrap(text: string, size: number, maxWidth = 468): string[] {
  const maxChars = Math.max(24, Math.floor(maxWidth / (size * 0.5)));
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > maxChars && line) { out.push(line); line = word; }
      else line = (line + " " + word).trim();
    }
    out.push(line);
  }
  return out;
}

export function downloadPdf(filename: string, title: string, lines: Line[],
  opts: { cover?: { title: string; subtitle?: string; note?: string } } = {}) {
  const pages: string[][] = [[]];
  let y = 742;
  const creamBg = () => pages[pages.length - 1].unshift(
    "0.992 0.965 0.925 rg 0 0 612 792 re f");
  const newPage = () => { creamBg(); pages.push([]); y = 742; };
  const push = (cmd: string, dy: number) => {
    if (y - dy < 56) newPage();
    pages[pages.length - 1].push(cmd);
    y -= dy;
  };
  const centerText = (text: string, size: number, font: string, color: string, dy: number) => {
    for (const t of wrap(text, size, 440)) {
      const w = t.length * size * 0.5;
      push(`BT /${font} ${size} Tf ${color} rg ${Math.max(72, (612 - w) / 2)} ${y} Td (${esc(t)}) Tj ET`, dy);
    }
  };
  if (opts.cover) {
    y = 600;
    centerText("B A K I N G   H U B", 12, "F2", "0.60 0.43 0.30", 54);
    centerText(opts.cover.title, 40, "F2", "0.12 0.11 0.09", 48);
    push(`0.60 0.23 0.15 RG 1.4 w 246 ${y + 14} m 366 ${y + 14} l S`, 40);
    if (opts.cover.subtitle) centerText(opts.cover.subtitle, 15, "F3", "0.36 0.23 0.15", 26);
    if (opts.cover.note) { y -= 30; centerText(opts.cover.note, 11, "F1", "0.45 0.36 0.28", 18); }
    newPage();
  }
  // Header
  push(`BT /F2 11 Tf 0.60 0.43 0.30 rg 72 ${y} Td (BAKING HUB) Tj ET`, 26);
  for (const t of wrap(title, 24)) {
    push(`BT /F2 24 Tf 0.12 0.11 0.09 rg 72 ${y} Td (${esc(t)}) Tj ET`, 30);
  }
  push(`0.60 0.23 0.15 RG 1.4 w 72 ${y + 8} m 540 ${y + 8} l S`, 18);
  for (const line of lines) {
    if (line.pageBreak) { newPage(); continue; }
    if (line.spacer) { y -= line.spacer; continue; }
    if (line.rule) { push(`0.87 0.82 0.74 RG 0.7 w 72 ${y} m 540 ${y} l S`, 14); continue; }
    const size = line.size ?? 12;
    const font = line.bold ? "F2" : line.italic ? "F3" : "F1";
    if (line.center) centerText(line.text ?? "", size, font, "0.16 0.14 0.12", size * 1.45);
    else for (const t of wrap(line.text ?? "", size)) {
      push(`BT /${font} ${size} Tf 0.16 0.14 0.12 rg 72 ${y} Td (${esc(t)}) Tj ET`,
        size * 1.45);
    }
    if (line.gap) y -= line.gap;
  }
  creamBg();
  // Page numbers (skip the cover)
  pages.forEach((cmds, i) => {
    if (opts.cover && i === 0) return;
    cmds.push(`BT /F1 9 Tf 0.55 0.45 0.35 rg 296 36 Td (${i + 1}) Tj ET`);
  });

  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  const font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>");
  const font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>");
  const font3 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>");
  const pageIds: number[] = [];
  const contentIds = pages.map((cmds) => {
    const stream = cmds.join("\n");
    return add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  // Pages object placeholder index known after page objects: reserve by count.
  const pagesId = objects.length + pages.length + 1;
  pages.forEach((_, i) => {
    pageIds.push(add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] ` +
      `/Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R /F3 ${font3} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`));
  });
  add(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF`;

  const blob = new Blob([pdf], { type: "application/pdf" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename.endsWith(".pdf") ? filename : `${filename}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
