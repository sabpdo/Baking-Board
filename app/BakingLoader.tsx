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

/** Full-page loading state: eyebrow, tracing whisk, label. */
export default function BakingLoader({ label = "Loading your recipes" }: { label?: string }) {
  return (
    <main className="loading" role="status" aria-live="polite" aria-label={label}>
      <p className="eyebrow">Baking Hub</p>
      <BakingTrace />
      <p className="loading-label">{label}</p>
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
