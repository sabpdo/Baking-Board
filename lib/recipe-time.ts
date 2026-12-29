export type CardTimeKind = "total" | "partial" | "missing";

export interface CardTime {
  /** Short label for a recipe card, e.g. "1 hr 9 min total" or "10 min bake". */
  label: string;
  kind: CardTimeKind;
  /** True when the source does not state a total time. */
  missingTotal: boolean;
  /** Upper end of the stated total in minutes; null when no total is stated. */
  totalMinutes: number | null;
}

type PartLabel =
  | "prep" | "mix" | "bake" | "cook" | "chill" | "freeze" | "rest"
  | "steep" | "proof" | "rise" | "cool" | null;

interface TimePart {
  low: number;
  high: number;
  label: PartLabel;
  optional: boolean;
  qualifier: "at-least" | "up-to" | "about" | "less-than" | null;
}

const LABEL_PATTERNS: [PartLabel, RegExp][] = [
  ["prep", /\b(prep|preparation|active)\b/i],
  ["mix", /\b(mix|mixing|assemble|assembly)\b/i],
  ["bake", /\b(bake|baking|baked)\b/i],
  ["cook", /\b(cook|cooking)\b/i],
  ["chill", /\b(chill|chilling|refrigerate|refrigerated|fridge|refrigerator)\b/i],
  ["freeze", /\b(freeze|freezing|frozen|freezer)\b/i],
  ["rest", /\b(rest|resting)\b/i],
  ["steep", /\b(steep|steeping)\b/i],
  ["proof", /\b(proof|proofing)\b/i],
  ["rise", /\b(rise|rising)\b/i],
  ["cool", /\b(cool|cooling)\b/i],
];

function labelFor(segment: string): PartLabel {
  for (const [label, pattern] of LABEL_PATTERNS) {
    if (pattern.test(segment)) return label;
  }
  return null;
}

function qualifierFor(segment: string): TimePart["qualifier"] {
  if (/\bat least\b|\bminimum\b/i.test(segment)) return "at-least";
  if (/\bup to\b/i.test(segment)) return "up-to";
  if (/\bless than\b|\bunder\b/i.test(segment)) return "less-than";
  if (/\babout\b|\bapprox(?:imately)?\.?\b|\baround\b/i.test(segment)) return "about";
  return null;
}

function minutes(value: string, unit: string): number {
  const n = parseFloat(value);
  return /^h/i.test(unit) ? n * 60 : n;
}

function parseParts(raw: string): TimePart[] {
  const text = raw
    .replace(/\ba couple of hours\b/gi, "about 2 hours")
    .replace(/\ba couple hours\b/gi, "about 2 hours")
    .replace(/\bless than an hour\b/gi, "less than 1 hour")
    .replace(/\ban hour\b/gi, "1 hour");
  const parts: TimePart[] = [];

  // Split on component separators, but keep each duration with the words
  // around it so "30 min chill + 10 min bake" stays two labelled parts.
  for (const segment of text.split(/\s*(?:\+|;|,|\bplus\b)\s*/i)) {
    if (!segment.trim()) continue;
    const durations = [...segment.matchAll(
      /(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|h|minutes?|mins?|m)\b/gi,
    )];
    for (const match of durations) {
      const low = minutes(match[1], match[3]);
      const high = match[2] ? minutes(match[2], match[3]) : low;
      parts.push({
        low,
        high,
        label: labelFor(segment),
        optional: /\boptional\b/i.test(segment),
        qualifier: qualifierFor(segment),
      });
    }
  }
  return parts;
}

function formatMinutes(total: number): string {
  const rounded = Math.round(total);
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (!hours) return `${mins} min`;
  return mins ? `${hours} hr ${mins} min` : `${hours} hr`;
}

function formatRange(low: number, high: number): string {
  const lo = Math.round(low);
  const hi = Math.round(high);
  if (lo === hi) return formatMinutes(lo);
  if (hi < 60) return `${lo}–${hi} min`;
  if (lo % 60 === 0 && hi % 60 === 0) return `${lo / 60}–${hi / 60} hr`;
  const loHour = Math.floor(lo / 60);
  const hiHour = Math.floor(hi / 60);
  if (loHour === hiHour && loHour > 0) {
    return `${loHour} hr ${lo % 60}–${hi % 60} min`;
  }
  return `${formatMinutes(lo)}–${formatMinutes(hi)}`;
}

function qualifierPrefix(parts: TimePart[]): string {
  if (parts.some((p) => p.qualifier === "at-least")) return "At least ";
  if (parts.length && parts.every((p) => p.qualifier === "up-to")) return "Up to ";
  if (parts.some((p) => p.qualifier === "about")) return "About ";
  return "";
}

function partLabel(part: TimePart, sentenceStart = true): string {
  const prefix = qualifierPrefix([part]);
  const duration = part.qualifier === "less-than"
    ? `<${formatRange(part.low, part.high)}`
    : `${sentenceStart ? prefix : prefix.toLowerCase()}${formatRange(part.low, part.high)}`;
  return part.label ? `${duration} ${part.label}` : duration;
}

function explicitTotal(raw: string): TimePart | null {
  // Only a duration immediately attached to "total" counts, so
  // "Prep 40 min + cook 8 min (48 min total)" reads 48, not 8.
  // A contiguous "1h 30m total" / "total time: 1h 30m" sums both parts.
  const duration = String.raw`\d+(?:\.\d+)?(?:\s*(?:[-–—]|to)\s*\d+(?:\.\d+)?)?\s*(?:hours?|hrs?|h|minutes?|mins?|m)\b`;
  const patterns = [
    new RegExp(String.raw`((?:${duration}\s*)+)\)?\s*total\b`, "i"),
    new RegExp(String.raw`\btotal(?:\s+time)?\s*:?\s*((?:${duration}\s*)+)`, "i"),
  ];
  for (const pattern of patterns) {
    const match = raw.match(pattern);
    if (!match) continue;
    const parts = parseParts(match[1]);
    if (!parts.length) continue;
    return {
      low: parts.reduce((sum, p) => sum + p.low, 0),
      high: parts.reduce((sum, p) => sum + p.high, 0),
      label: null,
      optional: false,
      qualifier: qualifierFor(raw),
    };
  }
  return null;
}

/**
 * Card time without pretending a part is the whole recipe.
 *
 * - A stated total, or prep plus the other stated stages, is "… total".
 * - Bake-only (or chill-only, proof-only, …) keeps its stage label.
 * - Several stated stages without prep are summed only as those stages,
 *   e.g. "40 min chill + bake", never as a total.
 * - No stated duration is left blank; nothing is guessed
 *   from the method steps.
 */
function cardTimeFull(raw: string | null | undefined): CardTime {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { label: "", kind: "missing", missingTotal: true, totalMinutes: null };

  const total = explicitTotal(text);
  if (total) {
    return {
      label: `${qualifierPrefix([total])}${formatRange(total.low, total.high)} total`,
      kind: "total",
      missingTotal: false,
      totalMinutes: total.high,
    };
  }

  // "overnight (or minimum 2 hours) rest" is one alternative stage,
  // not an overnight plus another two hours.
  let overnightPiece: string | null = null;
  let workingText = text;
  const overnightMinimum = text.match(
    /\bovernight\s*\(\s*or\s+(?:minimum|at least)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\s*\)\s*(rest|chill)?/i,
  );
  if (overnightMinimum) {
    const stage = overnightMinimum[3]?.toLowerCase() ?? "chill";
    overnightPiece = `overnight ${stage} (min ${formatMinutes(minutes(overnightMinimum[1], overnightMinimum[2]))})`;
    workingText = text.replace(overnightMinimum[0], `overnight ${stage}`);
  }

  const allParts = parseParts(workingText);
  const required = allParts.filter((p) => !p.optional);
  const hasOvernight = /\bovernight\b/i.test(text);
  const hasAlternative = /\bor\b[^.;+]*\bovernight\b|\bovernight\b[^.;+]*\bor\b/i.test(text);
  const timeNotStated = /\btimes?\s+(?:are\s+)?not\s+(?:stated|listed)\b/i.test(text);

  if (!required.length) {
    if (hasOvernight) {
      return { label: "Overnight chill", kind: "partial", missingTotal: true, totalMinutes: null };
    }
    return { label: "", kind: "missing", missingTotal: true, totalMinutes: null };
  }

  // One unlabelled duration comes from a source total/ready time
  // (schema.org totalTime, Spoonacular readyInMinutes, or a stated
  // single time in the book), so it can be labelled as the total.
  if (required.length === 1 && !required[0].label && !hasOvernight && !timeNotStated) {
    const part = required[0];
    return {
      label: `${qualifierPrefix([part])}${formatRange(part.low, part.high)} total`,
      kind: "total",
      missingTotal: false,
      totalMinutes: part.high,
    };
  }

  if (required.length === 1 && required[0].label && !hasOvernight) {
    const suffix = "";
    return { label: `${partLabel(required[0])}${suffix}`, kind: "partial", missingTotal: true, totalMinutes: null };
  }

  const hasPrep = required.some((p) => p.label === "prep" || p.label === "mix");
  const allLabelled = required.every((p) => p.label);

  // Prep plus every other stated stage is the total the source gives.
  if (hasPrep && allLabelled && !hasOvernight && !timeNotStated) {
    const low = required.reduce((sum, p) => sum + p.low, 0);
    const high = required.reduce((sum, p) => sum + p.high, 0);
    return {
      label: `${qualifierPrefix(required)}${formatRange(low, high)} total`,
      kind: "total",
      missingTotal: false,
      totalMinutes: high,
    };
  }

  // Ambiguous or overnight timing: show the stated pieces rather than
  // adding alternatives together or inventing the missing stage.
  if (hasOvernight || hasAlternative || !allLabelled || timeNotStated) {
    const pieces = required.map((part, index) => partLabel(
      // "at least 3–4 hours or up to overnight": the alternative is
      // the point, so the lower-bound qualifier would mislead.
      hasAlternative && !overnightPiece ? { ...part, qualifier: null } : part,
      index === 0,
    ));
    if (hasOvernight) {
      const overnightLabel = overnightPiece
        ?? (labelFor(text) === "rest" ? "overnight rest" : "overnight chill");
      // Keep overnight in roughly its stated position: after an initial
      // short stage, before a final bake.
      const bakeIndex = required.findIndex((p) => p.label === "bake" || p.label === "cook");
      if (bakeIndex > 0) pieces.splice(bakeIndex, 0, overnightLabel);
      else if (hasAlternative && !overnightPiece && pieces.length) {
        pieces[pieces.length - 1] += " or overnight";
      } else pieces.push(overnightLabel);
    }
    const suffix = "";
    return { label: `${pieces.join(" + ")}${suffix}`, kind: "partial", missingTotal: true, totalMinutes: null };
  }

  // Stated stages, but no prep: sum only what is stated and name it.
  const low = required.reduce((sum, p) => sum + p.low, 0);
  const high = required.reduce((sum, p) => sum + p.high, 0);
  const labels = [...new Set(required.map((p) => p.label).filter(Boolean))] as string[];
  const stageText = labels.length <= 2
    ? labels.join(" + ")
    : "listed";
  return {
    label: `${qualifierPrefix(required)}${formatRange(low, high)} ${stageText}`,
    kind: "partial",
    missingTotal: true,
    totalMinutes: null,
  };
}

function parseDurationText(text: string): number | null {
  const match = text.match(/^(?:(\d+) hr)? ?(?:(\d+) min)?$/);
  if (!match || (!match[1] && !match[2])) return null;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

/**
 * A summed multi-stage range reads badly on a card
 * ("1 hr 5–17 min listed"), so show one rounded figure instead
 * ("About 1 hr 15 min"). The full timing stays inside the recipe.
 */
function simplifyListedLabel(label: string): string {
  if (!label.endsWith(" listed")) return label;
  const body = label.slice(0, -" listed".length);
  // A qualifier already says how to read the figure; just drop "listed".
  if (/^(At least|Up to) /.test(body)) return body;
  const plain = body.replace(/^About /, "");

  let low: number | null = null;
  let high: number | null = null;
  const sameHour = plain.match(/^(\d+) hr (\d+)–(\d+) min$/);
  const minuteRange = plain.match(/^(\d+)–(\d+) min$/);
  const hourRange = plain.match(/^(\d+)–(\d+) hr$/);
  if (sameHour) {
    low = Number(sameHour[1]) * 60 + Number(sameHour[2]);
    high = Number(sameHour[1]) * 60 + Number(sameHour[3]);
  } else if (minuteRange) {
    low = Number(minuteRange[1]);
    high = Number(minuteRange[2]);
  } else if (hourRange) {
    low = Number(hourRange[1]) * 60;
    high = Number(hourRange[2]) * 60;
  } else if (plain.includes("–")) {
    const [loText, hiText] = plain.split("–");
    low = parseDurationText(loText);
    high = parseDurationText(hiText);
  }
  if (low === null || high === null) return `About ${plain}`;
  const mid = (low + high) / 2;
  const step = mid >= 45 ? 15 : 5;
  return `About ${formatMinutes(Math.round(mid / step) * step)}`;
}

/**
 * Card label, kept short enough for a card. A long multi-stage label
 * ("At least 45 min chill + overnight rest (min 2 hr) + 9–12 min
 * bake") becomes "Overnight" on the card; the full timing is shown
 * inside the recipe. Other long labels keep the first stage with a
 * trailing "+", e.g. "Up to 1 hr + more" becomes "1 hr+".
 */
/**
 * A written duration as a compound adjective, for button labels:
 * "3 minutes" -> "3-minute" ("Start 3-minute timer"), "30 seconds"
 * -> "30-second", "25-30 minutes" -> "25–30-minute",
 * "1 hour 15 minutes" -> "1-hour-15-minute".
 */
export function durationAdjective(raw: string): string {
  return raw.trim()
    .replace(/(\d)\s*(?:[-–—]|\bto\b)\s*(\d)/gi, "$1–$2")
    .replace(/\s+and\s+/gi, " ")
    .replace(/\b(?:hours?|hrs?)\b/gi, "hour")
    .replace(/\b(?:minutes?|mins?)\b/gi, "minute")
    .replace(/\b(?:seconds?|secs?)\b/gi, "second")
    .replace(/\s+/g, "-");
}

/**
 * A range that mixes hours with a minute range reads as a riddle on a
 * card ("At least 16 hr 30–40 min"), so collapse it to one rounded
 * figure ("About 16½ hr"). Short clear ranges ("9–12 min bake",
 * "1–2 hr") and the full timing inside the recipe are untouched.
 * A long "at least / up to" figure with minute precision gets the
 * same treatment; unknown times stay blank (label "").
 */
function formatAbout(totalMinutes: number): string {
  const step = totalMinutes >= 240 ? 30 : 15;
  const rounded = Math.round(totalMinutes / step) * step;
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hours >= 2 && mins === 30) return `${hours}½ hr`;
  return formatMinutes(rounded);
}

function simplifyRangePiece(piece: string): string {
  const sameHour = piece.match(/^(?:At least |Up to |About )?(\d+) hr (\d+)–(\d+) min(.*)$/);
  if (sameHour) {
    const mid = Number(sameHour[1]) * 60 + (Number(sameHour[2]) + Number(sameHour[3])) / 2;
    return `About ${formatAbout(mid)}${sameHour[4]}`;
  }
  const crossHour = piece.match(
    /^(?:At least |Up to |About )?(?:(\d+) hr )?(\d+) min–(\d+) hr(?: (\d+) min)?(.*)$/);
  if (crossHour) {
    const low = Number(crossHour[1] ?? 0) * 60 + Number(crossHour[2]);
    const high = Number(crossHour[3]) * 60 + Number(crossHour[4] ?? 0);
    return `About ${formatAbout((low + high) / 2)}${crossHour[5]}`;
  }
  const longBound = piece.match(/^(?:At least|Up to) (\d+) hr (\d+) min(.*)$/);
  if (longBound && Number(longBound[1]) * 60 + Number(longBound[2]) >= 240) {
    return `About ${formatAbout(Number(longBound[1]) * 60 + Number(longBound[2]))}${longBound[3]}`;
  }
  return piece;
}

function simplifyRangeLabel(label: string): string {
  if (!label) return label;
  // "At least 16 hr + 30–40 min" is one duration written in two
  // pieces, not two stages, when neither piece carries a stage label.
  const twoPiece = label.match(
    /^(?:At least |Up to |About )?(\d+) hr \+ (?:at least |up to |about )?(\d+)(?:–(\d+))? min( total)?$/);
  if (twoPiece && (/^(At least|Up to) /.test(label) || twoPiece[3]
      || Number(twoPiece[1]) >= 4)) {
    const mid = Number(twoPiece[1]) * 60
      + (Number(twoPiece[2]) + Number(twoPiece[3] ?? twoPiece[2])) / 2;
    return `About ${formatAbout(mid)}${twoPiece[4] ?? ""}`;
  }
  return label.split(" + ").map(simplifyRangePiece).join(" + ");
}

export function cardTime(raw: string | null | undefined): CardTime {
  const full = cardTimeFull(raw);
  const t = { ...full, label: simplifyRangeLabel(simplifyListedLabel(full.label)) };
  if (t.label.length <= 30) return t;
  if (/overnight/i.test(t.label)) return { ...t, label: "Overnight" };
  const first = t.label.split(" + ")[0].replace(/^Up to /, "");
  return { ...t, label: first.length <= 22 ? `${first}+` : "See recipe" };
}
