import type { Metadata } from "next";
import Script from "next/script";

/** Verification links carry a single-use token: no indexing, no
 *  referer, token stripped from the URL before hydration. */
export const metadata: Metadata = {
  title: "Verify your email — Baking Hub",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  openGraph: undefined,
  twitter: undefined,
};

export default function VerifyEmailLayout(
    { children }: { children: React.ReactNode }) {
  return (<>
    <Script id="strip-verify-token" strategy="beforeInteractive">
      {`try{var t=new URLSearchParams(location.search).get("token");`
        + `if(t)sessionStorage.setItem("bakingVerifyToken",t);`
        + `history.replaceState(null,"",location.pathname);}catch(e){}`}
    </Script>
    {children}
  </>);
}
