/**
 * Minimal dependency-free PDF writer for grocery lists and recipes.
 * Cream-paper look: serif-ish Times headings, charcoal text, rust rule.
 * Text is wrapped and paginated; non-Latin1 characters are transliterated
 * where common (fractions, dashes, quotes) and dropped otherwise.
 */
type Line = { text?: string; size?: number; bold?: boolean; gap?: number; rule?: boolean };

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

export function downloadPdf(filename: string, title: string, lines: Line[]) {
  const pages: string[][] = [[]];
  let y = 742;
  const push = (cmd: string, dy: number) => {
    if (y - dy < 56) { pages.push([]); y = 742; }
    pages[pages.length - 1].push(cmd);
    y -= dy;
  };
  // Header
  push(`BT /F2 11 Tf 0.60 0.43 0.30 rg 72 ${y} Td (BAKING HUB) Tj ET`, 26);
  for (const t of wrap(title, 24)) {
    push(`BT /F2 24 Tf 0.12 0.11 0.09 rg 72 ${y} Td (${esc(t)}) Tj ET`, 30);
  }
  push(`0.60 0.23 0.15 RG 1.4 w 72 ${y + 8} m 540 ${y + 8} l S`, 18);
  for (const line of lines) {
    if (line.rule) { push(`0.87 0.82 0.74 RG 0.7 w 72 ${y} m 540 ${y} l S`, 14); continue; }
    const size = line.size ?? 12;
    for (const t of wrap(line.text ?? "", size)) {
      push(`BT /${line.bold ? "F2" : "F1"} ${size} Tf 0.16 0.14 0.12 rg 72 ${y} Td (${esc(t)}) Tj ET`,
        size * 1.45);
    }
    if (line.gap) y -= line.gap;
  }

  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  const font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>");
  const font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>");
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
      `/Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`));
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
