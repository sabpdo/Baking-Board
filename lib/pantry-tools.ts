/**
 * Pantry tools: the special pans/appliances a baker owns, checked
 * against what a recipe needs (lib/recipe-tools.ts). Pure helpers —
 * the profile stores plain names ("springform pan", "9-inch loaf
 * pan"); matching understands synonyms and sizes so owning a
 * "loaf tin" satisfies a recipe asking for a "loaf pan", and owning
 * any springform satisfies a sized ask only when the size matches
 * or the owned one is unsized.
 */

/** One-tap suggestions in the pantry sheet; custom names welcome. */
export const COMMON_TOOLS = [
  "stand mixer", "hand mixer", "food processor", "blender",
  "immersion blender", "kitchen scale", "baking sheet",
  "springform pan", "loaf pan", "bundt pan", "muffin pan",
  "9x13-inch baking pan", "8x8-inch baking pan", "pie dish",
  "tart pan", "piping bag", "silicone mat", "dutch oven",
  "cast-iron skillet", "air fryer",
] as const;

const SYNONYMS: [RegExp, string][] = [
  [/\bloaf tin\b/g, "loaf pan"],
  [/\bmuffin tin\b/g, "muffin pan"],
  [/\bcupcake tin\b/g, "cupcake pan"],
  [/\btart tin\b/g, "tart pan"],
  [/\b(cookie sheet|sheet pan)\b/g, "baking sheet"],
  [/\bsilicone moulds?\b/g, "silicone mold"],
  [/\bpie plate\b/g, "pie dish"],
];

/** Lowercase, singular, synonym-folded name with its size split out. */
export function parseTool(name: string): { base: string; size: string | null } {
  let s = name.toLowerCase().replace(/\s+/g, " ").trim()
    .replace(/[×]/g, "x").replace(/(\d)\s*"\s*/g, "$1-inch ");
  for (const [re, to] of SYNONYMS) s = s.replace(re, to);
  const sizeMatch = s.match(
    /(\d+(?:[./]\d+)?[½¼¾]?\s*x\s*\d+(?:[./]\d+)?[½¼¾]?|\d+(?:[./]\d+)?[½¼¾]?)\s*-?\s*(inch|in|cm)\b/);
  let size: string | null = null;
  if (sizeMatch) {
    size = sizeMatch[1].replace(/\s+/g, "") + (sizeMatch[2] === "cm" ? "cm" : "inch");
    s = (s.slice(0, sizeMatch.index ?? 0) + " "
      + s.slice((sizeMatch.index ?? 0) + sizeMatch[0].length))
      .replace(/\s+/g, " ").trim();
  }
  // Material/shape adjectives do not change what you need to own.
  s = s.replace(/\b(light|dark|metal|glass|ceramic|nonstick|round|square|rectangular|large|medium|small)\b/g, "")
    .replace(/\s+/g, " ").trim().replace(/s$/, "");
  if (s === "dish") s = "baking dish";
  if (s === "pan") s = "baking pan";
  return { base: s, size };
}

const MIXERS = ["stand mixer", "hand mixer", "electric mixer"];

/** Does one owned tool satisfy one needed tool? */
export function toolSatisfied(needed: string, owned: string[]): boolean {
  const need = parseTool(needed);
  return owned.some((o) => {
    const have = parseTool(o);
    if (need.base !== have.base) {
      // "electric mixer" in a recipe means either kind; an owned
      // "electric mixer" counts for a stand/hand ask too. Stand vs
      // hand stay distinct — bread dough knows the difference.
      const mixerOk = MIXERS.includes(need.base) && MIXERS.includes(have.base)
        && (need.base === "electric mixer" || have.base === "electric mixer");
      if (!mixerOk) return false;
    }
    return !need.size || !have.size || need.size === have.size;
  });
}

export interface ToolStatus { have: string[]; missing: string[] }

/** Split a recipe's tools into owned vs still-needed. */
export function toolStatus(needed: string[], owned: string[]): ToolStatus {
  const have: string[] = []; const missing: string[] = [];
  for (const t of needed) (toolSatisfied(t, owned) ? have : missing).push(t);
  return { have, missing };
}
