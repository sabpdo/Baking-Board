import type { MetadataRoute } from "next";

/** Public shell is crawlable; API/account surfaces are not. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/",
      disallow: ["/api/", "/reset-password", "/verify-email"] },
    sitemap: "https://baking-inspiration-board.vercel.app/sitemap.xml",
  };
}
