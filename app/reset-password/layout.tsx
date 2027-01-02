import type { Metadata } from "next";
import Script from "next/script";

/** Reset links carry a single-use token: keep the page out of
 *  indexes/share previews, send no referer, and strip the token
 *  from the address bar before hydration (it is kept in
 *  sessionStorage for the form, nowhere else). */
export const metadata: Metadata = {
  title: "Set a new password — Baking Hub",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  openGraph: undefined,
  twitter: undefined,
};

export default function ResetPasswordLayout(
    { children }: { children: React.ReactNode }) {
  return (<>
    <Script id="strip-reset-token" strategy="beforeInteractive">
      {`try{var t=new URLSearchParams(location.search).get("token");`
        + `if(t)sessionStorage.setItem("bakingResetToken",t);`
        + `history.replaceState(null,"",location.pathname);}catch(e){}`}
    </Script>
    {children}
  </>);
}
