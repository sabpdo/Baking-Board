"use client";
/**
 * Baking icon loading trace: a hand-plotted whisk line drawing that
 * traces itself in, holds, then traces out, on loop. Faint ghost outline
 * underneath so the shape reads even mid-trace. Cream / charcoal / rust,
 * matching the NYT-style Baking Hub theme. No emojis.
 * prefers-reduced-motion: fully drawn, static (see globals.css).
 */
import type { CSSProperties } from "react";

const PATHS: { d: string; faint?: boolean }[] = [
  { d: "M54 14v34" },
  { d: "M66 14v34" },
  { d: "M54 14a6 6 0 0 1 12 0" },
  { d: "M45 48h30" },
  { d: "M48 48C28 70 30 118 60 146C90 118 92 70 72 48" },
  { d: "M54 48C42 76 44 118 60 146C76 118 78 76 66 48", faint: true },
  { d: "M60 48C56 82 64 116 60 146", faint: true },
];

export function BakingTrace({ className = "" }: { className?: string }) {
  return (
    <svg className={`baking-trace ${className}`} viewBox="0 0 120 160" aria-hidden="true" focusable="false">
      <g className="baking-trace-ghost">
        {PATHS.map((p, i) => (
          <path key={i} d={p.d} pathLength={100} className={p.faint ? "faint" : undefined} />
        ))}
      </g>
      <g className="baking-trace-ink">
        {PATHS.map((p, i) => (
          <path
            key={i}
            d={p.d}
            pathLength={100}
            className={p.faint ? "faint" : undefined}
            style={{ "--d": `${i * 0.14}s` } as CSSProperties}
          />
        ))}
      </g>
    </svg>
  );
}

/** Loading shell (not a gate): title, search and card skeletons in
 *  the page's real shape, so content lands without a layout jump.
 *  The page itself adds a Retry if loading takes too long. */
export default function BakingLoader({ label = "Loading your recipes" }: { label?: string }) {
  return (
    <main className="loading-shell" aria-busy="true">
      <p className="eyebrow">Baking Hub</p>
      <div className="loading-shell-head" role="status" aria-live="polite" aria-label={label}>
        <BakingTrace />
        <p className="loading-label">{label}…</p>
      </div>
      <span className="skeleton skeleton-search" aria-hidden="true" />
      <div className="grid" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="card skeleton-card">
            <span className="skeleton skeleton-media" />
            <span className="skeleton skeleton-line wide" />
            <span className="skeleton skeleton-line" />
          </div>))}
      </div>
    </main>
  );
}

/** Small inline trace for buttons / status rows while something fetches. */
export function BakingTraceInline({ label }: { label: string }) {
  return (
    <span className="baking-trace-inline" role="status" aria-label={label}>
      <BakingTrace />
      <span className="sr-only">{label}</span>
    </span>
  );
}
