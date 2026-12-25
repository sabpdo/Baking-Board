import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Sabrina's Baking Inspiration Board",
  description: "59 saved baking recipes — tiramisu, brown butter cookies, cakes and more — with pantry matching, baking mode and a daily bake pick.",
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,600;0,9..144,700;1,9..144,500&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
        <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🍰</text></svg>" />
      </head>
      <body>{children}</body>
    </html>
  );
}
