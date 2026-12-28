import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import "./globals.css";
import TimerProvider from "./TimerSystem";

const fraunces = Fraunces({ subsets: ["latin"], style: ["normal", "italic"], variable: "--font-serif", display: "swap" });
const inter = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });

export const viewport: Viewport = { themeColor: "#faf6ee" };

export const metadata: Metadata = {
  title: "Baking Hub",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Baking Hub", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/pwa-icon/192", sizes: "192x192", type: "image/png" },
      { url: "/pwa-icon/512", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/pwa-icon/192", sizes: "192x192", type: "image/png" }],
  },
  description:
    "Sabrina's saved baking recipes — tiramisu, brown butter cookies, cakes and more — with pantry matching, baking mode and a daily bake pick.",
  openGraph: {
    title: "Baking Hub",
    description: "Saved baking recipes with pantry matching, baking mode and a daily bake pick.",
    type: "website",
  },
};

// Simple line-drawn whisk mark on cream.
const favicon =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>` +
      `<rect width='100' height='100' fill='#faf6ee'/>` +
      `<g fill='none' stroke='#3d362c' stroke-width='4' stroke-linecap='round'>` +
      `<path d='M47 14v22M53 14v22'/>` +
      `<path d='M44 36C30 48 28 72 50 88C72 72 70 48 56 36'/>` +
      `<path d='M47 36C40 52 40 72 50 88C60 72 60 52 53 36'/>` +
      `</g></svg>`,
  );

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fraunces.variable} ${inter.variable}`}>
      <head>
        <link rel="icon" href={favicon} />
      </head>
      <body><TimerProvider>{children}</TimerProvider></body>
    </html>
  );
}
