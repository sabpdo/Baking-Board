import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import TimerProvider from "./TimerSystem";
import { KeepAwakeProvider } from "./keepAwake";

const fraunces = Fraunces({ subsets: ["latin"], style: ["normal", "italic"], variable: "--font-serif", display: "swap" });
const inter = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });

export const viewport: Viewport = { themeColor: "#faf6ee" };

export const metadata: Metadata = {
  metadataBase: new URL("https://baking-inspiration-board.vercel.app"),
  title: "Baking Hub",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Baking Hub", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/pwa-icon/192", sizes: "192x192", type: "image/png" },
      { url: "/pwa-icon/512", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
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
      <body><KeepAwakeProvider><TimerProvider>{children}</TimerProvider></KeepAwakeProvider></body>
    </html>
  );
}
