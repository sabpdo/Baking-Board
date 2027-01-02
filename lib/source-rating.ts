/** Source-page rating extraction (see findRecipeAggregate). */
/** The rating of THE recipe on the page, never just the first
 *  aggregateRating anywhere: pages also carry Organization,
 *  WebSite, Product and ItemList ratings (other recipes!), and
 *  showing one of those as this recipe's rating misattributes it.
 *  Only an aggregateRating on a node typed Recipe counts. The
 *  scale is honored: 9 on a 10-point scale (bestRating) is 4.5
 *  stars, not a rejected 9 or a shown-as-is 4.5/10. */
export function findRecipeAggregate(node: unknown, depth = 0):
    { rating: number; reviewCount: number } | null {
  if (!node || typeof node !== "object" || depth > 8) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findRecipeAggregate(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const types = ([] as unknown[]).concat(obj["@type"] ?? [])
    .map((t) => String(t).toLowerCase());
  if (types.includes("recipe")) {
    const agg = obj.aggregateRating as Record<string, unknown> | undefined;
    if (agg && typeof agg === "object") {
      const rating = Number(agg.ratingValue);
      const count = Number(agg.reviewCount ?? agg.ratingCount);
      const best = Number(agg.bestRating ?? 5);
      const worst = Number(agg.worstRating ?? 0);
      if (Number.isFinite(rating) && Number.isFinite(count) && count > 0
          && Number.isFinite(best) && best > worst
          && rating >= worst && rating <= best) {
        const stars = (rating - worst) / (best - worst) * 5;
        if (stars > 0)
          return { rating: Math.round(stars * 10) / 10,
            reviewCount: Math.round(count) };
      }
    }
    return null; // a Recipe with no usable rating: do not borrow another node's
  }
  for (const v of Object.values(obj)) {
    const hit = findRecipeAggregate(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

