"use client";
import { useEffect } from "react";

/** Route-level error boundary: a render crash shows this plain
 *  recovery page instead of a blank screen. */
export default function ErrorPage({ error, reset }: {
  error: Error & { digest?: string }; reset: () => void;
}) {
  useEffect(() => {
    console.error("baking-hub page failed:", error.name, error.message);
  }, [error]);
  return (
    <main className="loading-shell">
      <h1>Baking Hub hit a snag</h1>
      <p>That page could not be shown. Your recipes, pantry and
        timers are untouched — try again, or reload.</p>
      <div className="empty-actions">
        <button type="button" className="btn btn-primary" onClick={reset}>
          Try again</button>
        <button type="button" className="btn"
          onClick={() => window.location.reload()}>Reload Baking Hub</button>
      </div>
    </main>
  );
}
