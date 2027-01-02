"use client";
import { useEffect, useState } from "react";

/**
 * Landing page for password-reset email links:
 * /reset-password?token=...  The token is single-use and expires in
 * 60 minutes (app/api/auth). On success every device is signed out
 * and the baker logs in with the new password.
 */
export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    // Token was stripped from the URL before hydration (layout
    // script) into sessionStorage; fall back to the query for
    // safety, then strip again either way.
    let t = "";
    try {
      t = sessionStorage.getItem("bakingResetToken")
        ?? new URLSearchParams(window.location.search).get("token") ?? "";
    } catch {
      t = new URLSearchParams(window.location.search).get("token") ?? "";
    }
    window.history.replaceState(null, "", window.location.pathname);
    setToken(t);
  }, []);

  const submit = async () => {
    if (password.length < 8) { setStatus("Use a password of at least 8 characters."); return; }
    if (password !== confirm) { setStatus("Those passwords do not match."); return; }
    setBusy(true); setStatus("");
    try {
      const res = await fetch("/api/auth", { method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reset-password", token, newPassword: password }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setDone(true); setPassword(""); setConfirm("");
        try { sessionStorage.removeItem("bakingResetToken"); } catch { /* noop */ }
      }
      else setStatus(d.error ?? "That did not work — request a new reset link.");
    } catch {
      setStatus("Could not reach Baking Hub — check your connection and try again.");
    } finally { setBusy(false); }
  };

  return (
    <main className="reset-page">
      <p className="eyebrow">Baking Hub</p>
      <h1>{done ? "Password set" : "Set a new password"}</h1>
      {done ? (
        <>
          <p className="auth-note">Your password is changed and every device is
            signed out. Log in with the new password.</p>
          <p><a className="btn btn-primary" href="/">Back to Baking Hub</a></p>
        </>
      ) : token === "" ? (
        <>
          <p className="auth-note">This page needs the link from your reset email.
            Open Baking Hub, tap Log in, then Forgot password to get one.</p>
          <p><a className="btn btn-primary" href="/">Back to Baking Hub</a></p>
        </>
      ) : (
        <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <label>New password
            <input type="password" value={password} autoComplete="new-password"
              onChange={(e) => { setPassword(e.target.value); setStatus(""); }}
              placeholder="At least 8 characters" /></label>
          <label>New password again
            <input type="password" value={confirm} autoComplete="new-password"
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Same password again" /></label>
          {status && <p className="import-status" role="alert">{status}</p>}
          <button className="btn btn-primary" type="submit"
            disabled={busy || token === null || !password || !confirm}>
            {busy ? "One moment…" : "Set new password"}</button>
        </form>
      )}
    </main>
  );
}
