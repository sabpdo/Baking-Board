"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Email verification landing. The token is NOT spent on page load:
 * mail scanners and link prefetchers fetch URLs, and a single-use
 * token burned by a scanner reads as "invalid link" to the baker.
 * The token is stripped from the address bar immediately (so it
 * does not linger in history/screenshots) and only a button click
 * posts it.
 */
export default function VerifyEmail() {
  const tokenRef = useRef<string | null>(null);
  const [state, setState] = useState<"ready" | "missing" | "busy" | "done" | "failed">("missing");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let token: string | null = null;
    try {
      token = sessionStorage.getItem("bakingVerifyToken")
        ?? new URLSearchParams(window.location.search).get("token");
    } catch {
      token = new URLSearchParams(window.location.search).get("token");
    }
    // Strip the token from the URL before anything else can copy it.
    window.history.replaceState(null, "", window.location.pathname);
    if (token) { tokenRef.current = token; setState("ready"); }
  }, []);
  const verify = async () => {
    if (!tokenRef.current || state === "busy") return;
    setState("busy"); setMsg("");
    try {
      const r = await fetch("/api/auth", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "verify-email", token: tokenRef.current }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        tokenRef.current = null;
        try { sessionStorage.removeItem("bakingVerifyToken"); } catch { /* noop */ }
        setState("done");
        setMsg("Email verified. Password reset links can now be sent to it.");
      } else {
        setState("failed");
        setMsg(d.error || "This link did not work. Log in and resend the verification email from your account settings.");
      }
    } catch {
      setState("failed");
      setMsg("Could not reach the server. Check your connection and tap Verify again.");
    }
  };
  return <main className="reset-page">
    <p className="eyebrow">Baking Hub</p>
    <h1>Verify your email</h1>
    {state === "missing" && <p role="status">This link is missing its token. Log in and resend the verification email from your account settings.</p>}
    {state === "ready" && <>
      <p>Tap the button to verify your email for Baking Hub.</p>
      <p><button type="button" onClick={() => void verify()}
        className="btn btn-primary">
        Verify my email</button></p>
    </>}
    {state === "busy" && <p role="status">Verifying your email…</p>}
    {(state === "done" || state === "failed") && <p role="status">{msg}</p>}
    {state === "failed" && tokenRef.current && (
      <p><button type="button" onClick={() => void verify()}
        className="btn">
        Try again</button></p>)}
    <p><a className="btn" href="/">Back to Baking Hub</a></p></main>;
}
