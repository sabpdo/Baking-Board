"use client";
import { useEffect, useState } from "react";
export default function VerifyEmail() {
  const [msg, setMsg] = useState("Verifying your email…");
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) { setMsg("This link is missing its token."); return; }
    fetch("/api/auth", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "verify-email", token }) })
      .then(async (r) => { const d = await r.json().catch(() => ({}));
        setMsg(r.ok ? "Email verified. You can close this tab."
          : (d.error || "This link did not work. Request a new one from your account.")); })
      .catch(() => setMsg("Could not reach the server. Try the link again."));
  }, []);
  return <main style={{ padding: 32, fontFamily: "system-ui" }}>
    <h1>Baking Hub</h1><p role="status">{msg}</p>
    <p><a href="/">Back to Baking Hub</a></p></main>;
}
