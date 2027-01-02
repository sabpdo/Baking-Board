import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import "./mobile.css";
import "./dark.css";
import TimerProvider from "./TimerSystem";
import { KeepAwakeProvider } from "./keepAwake";
import ErrorBoundary from "./ErrorBoundary";
import { SEED_RECIPES } from "@/lib/seed-recipes";

const fraunces = Fraunces({ subsets: ["latin"], style: ["normal", "italic"], variable: "--font-serif", display: "swap" });
const inter = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#faf6ee" },
    { media: "(prefers-color-scheme: dark)", color: "#171310" },
  ],
  colorScheme: "light dark",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://baking-inspiration-board.vercel.app"),
  title: "Baking Hub",
  alternates: { canonical: "/" },
  robots: { index: true, follow: true },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Baking Hub", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/favicon.svg?v=2", type: "image/svg+xml" },
      { url: "/favicon-32.png?v=2", sizes: "32x32", type: "image/png" },
      { url: "/pwa-icon/192?v=2", sizes: "192x192", type: "image/png" },
      { url: "/pwa-icon/512?v=2", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png?v=2", sizes: "180x180", type: "image/png" }],
  },
  description:
    "Sabrina's saved baking recipes — tiramisu, brown butter cookies, cakes and more — with pantry matching, baking mode and a daily bake pick.",
  openGraph: {
    title: "Baking Hub",
    description: "Turns recipes from Reels and the web into clear steps you can bake from.",
    url: "https://baking-inspiration-board.vercel.app",
    siteName: "Baking Hub",
    type: "website",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: "Baking Hub" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Baking Hub",
    description: "Turns recipes from Reels and the web into clear steps you can bake from.",
    images: ["/opengraph-image"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fraunces.variable} ${inter.variable}`}>
      <body>
        {/* Server-rendered shell for crawlers/share previews and
            no-JS visitors: the app itself is client-rendered, so
            this plain summary is what a preview can always read. */}
        <script type="application/ld+json" dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "WebApplication",
            name: "Baking Hub",
            url: "https://baking-inspiration-board.vercel.app/",
            applicationCategory: "LifestyleApplication",
            description: "Saved baking recipes with pantry matching, baking mode and a daily bake pick.",
          }) }} />
        <noscript>
          <main style={{ padding: "48px 24px", lineHeight: 1.55 }}>
            <h1>Baking Hub</h1>
            <p>Saved baking recipes — tiramisu, brown butter cookies,
              cakes and more — with pantry matching, baking mode and
              a daily bake pick. Baking Hub needs JavaScript for the
              interactive recipe book; every recipe below also has a
              plain page you can read without it.</p>
            <ul>
              {SEED_RECIPES.map((r) => (
                <li key={r.id}>
                  <a href={`/recipes/${r.id}`}>{r.title}</a>
                  {r.creator ? ` — ${r.creator}` : ""}
                  {r.summary ? `. ${r.summary}` : ""}
                </li>))}
            </ul>
          </main>
        </noscript>
        <KeepAwakeProvider><TimerProvider>
          <ErrorBoundary>{children}</ErrorBoundary>
        </TimerProvider></KeepAwakeProvider>
      </body>
    </html>
  );
}
