import type { MetadataRoute } from "next";

/** One public page (the book). Recipes live behind the app shell,
 *  so the sitemap lists the shell only — no invented URLs. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [{
    url: "https://baking-inspiration-board.vercel.app/",
    changeFrequency: "weekly",
    priority: 1,
  }];
}
