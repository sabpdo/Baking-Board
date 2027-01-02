import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SEED_RECIPES, seedRecipe } from "@/lib/seed-recipes";
import { safeHttpsUrl } from "@/lib/validate";

/**
 * Server-rendered recipe pages (audit: SEO shell had no recipe
 * content). The app itself is a client-rendered book; these static
 * pages give crawlers and no-JS visitors the actual recipe —
 * title, creator, summary, ingredients, and method exactly as
 * transcribed from the source. Nothing is invented: a recipe with
 * no stated time shows no time, and no rating/review count is
 * claimed here. The interactive book (pantry, timers, cook mode)
 * lives at /.
 */
export function generateStaticParams() {
  return SEED_RECIPES.map((r) => ({ id: String(r.id) }));
}

export async function generateMetadata(
  { params }: { params: Promise<{ id: string }> },
): Promise<Metadata> {
  const r = seedRecipe(Number((await params).id));
  if (!r) return { title: "Recipe not found — Baking Hub" };
  return {
    title: `${r.title} — Baking Hub`,
    description: r.summary || `${r.title} by ${r.creator}, saved in Baking Hub.`,
    alternates: { canonical: `/recipes/${r.id}` },
    openGraph: {
      title: r.title,
      description: r.summary || undefined,
      type: "article",
      url: `/recipes/${r.id}`,
      ...(safeHttpsUrl(r.imageUrl)
        ? { images: [{ url: safeHttpsUrl(r.imageUrl) as string, alt: r.title }] }
        : {}),
    },
  };
}

export default async function RecipePage(
  { params }: { params: Promise<{ id: string }> },
) {
  const r = seedRecipe(Number((await params).id));
  if (!r) notFound();
  const ingredients = (r.ingredientsDetail ?? []).length
    ? r.ingredientsDetail.map((d) =>
        [d.amount, d.name].filter(Boolean).join(" "))
    : r.ingredients;
  const source = safeHttpsUrl(r.sourceUrl);
  const image = safeHttpsUrl(r.imageUrl);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: r.title,
    ...(r.summary ? { description: r.summary } : {}),
    ...(r.creator ? { author: { "@type": "Person", name: r.creator } } : {}),
    ...(image ? { image } : {}),
    ...(r.category ? { recipeCategory: r.category } : {}),
    ...(r.yieldText ? { recipeYield: r.yieldText } : {}),
    ...(r.tags?.length ? { keywords: r.tags.join(", ") } : {}),
    recipeIngredient: ingredients,
    recipeInstructions: (r.method ?? []).map((step) => ({
      "@type": "HowToStep", text: step,
    })),
    url: `https://baking-inspiration-board.vercel.app/recipes/${r.id}`,
  };
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "32px 20px 64px",
      lineHeight: 1.6 }}>
      <script type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <p><a href="/">Baking Hub — the recipe book</a></p>
      <h1>{r.title}</h1>
      <p>{[r.creator, r.category].filter(Boolean).join(" · ")}</p>
      {r.summary && <p>{r.summary}</p>}
      {/* Timing/yield only when the source states them; unknown
          stays hidden, never estimated. */}
      {r.timeText && <p>Timing: {r.timeText}</p>}
      {r.yieldText && <p>Yield: {r.yieldText}</p>}
      {image && (
        // Plain img: this static page needs no client JS or optimizer.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt={r.title}
          style={{ maxWidth: "100%", height: "auto", borderRadius: 12 }} />)}
      <h2>Ingredients</h2>
      <ul>
        {ingredients.map((line, i) => <li key={i}>{line}</li>)}
      </ul>
      <h2>Method</h2>
      <ol>
        {(r.method ?? []).map((step, i) => <li key={i}>{step}</li>)}
      </ol>
      {r.notes && <p>{r.notes}</p>}
      {source && (
        <p>Source: <a href={source} rel="noopener noreferrer">
          {new URL(source).hostname.replace(/^www\./, "")}</a></p>)}
      <p><a href="/">Open Baking Hub to bake this with pantry
        matching, timers, and cook mode.</a></p>
    </main>
  );
}
