import dataA from "@/public/data-a.json";
import dataB from "@/public/data-b.json";
import type { Recipe } from "./types";

/** The 59 seed recipes, for server-rendered recipe pages, the
 *  sitemap, and the crawlable shell. Same JSON the client book
 *  loads — one source, no second copy to drift. */
export const SEED_RECIPES = [
  ...(dataA as { recipes: Recipe[] }).recipes,
  ...(dataB as { recipes: Recipe[] }).recipes,
].sort((a, b) => a.id - b.id);

export const seedRecipe = (id: number): Recipe | undefined =>
  SEED_RECIPES.find((r) => r.id === id);
