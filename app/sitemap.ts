import type { MetadataRoute } from "next";
import { SEED_RECIPES } from "@/lib/seed-recipes";

/** The book shell plus one static page per seed recipe, so
 *  crawlers reach real recipe content (app/recipes/[id]). */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: "https://baking-inspiration-board.vercel.app/",
      changeFrequency: "weekly",
      priority: 1,
    },
    ...SEED_RECIPES.map((r) => ({
      url: `https://baking-inspiration-board.vercel.app/recipes/${r.id}`,
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
  ];
}
