/** Reel caption/title text hygiene, shared by the server feed
 *  (lib/discover.ts) and the Watch UI (app/page-helpers.ts).
 *  Pure: no DB, no alias imports, unit-testable. */
import { decodeEntities } from "./import-sections.ts";

/** One plain line about the bake, or "" when there is none worth
 *  showing. Raw AI captions describing the creator, stopping
 *  mid-sentence, or running long are dropped — never replaced
 *  with a sentence fabricated from the (possibly truncated)
 *  title, which read as a claim about the bake that no source
 *  made ("Best cookies ever!!." under the same title). */
export function cleanCaption(title: string, raw: string): string {
  const c = decodeEntities(raw).replace(/\s+/g, " ").trim();
  const bad = !c || c.length > 110
    || /\b(hair|wearing|outfit|dress|shirt|smiling|woman|man|girl|guy|creator|demonstrat\w*|tutorial|step-by-step|short-form|video|hands|kitchen|close-up|on-screen)\b/i.test(c)
    || !/[.!?]$/.test(c);
  if (bad) return "";
  // A caption that merely repeats the title adds nothing.
  const t = decodeEntities(title).replace(/\s+/g, " ").trim()
    .replace(/[.!?]+$/, "").toLowerCase();
  return c.replace(/[.!?]+$/, "").toLowerCase() === t ? "" : c;
}

/** Truncate at a word boundary with an ellipsis, never mid-word:
 *  a silently cut title/caption reads as complete text. */
export function truncateWords(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

