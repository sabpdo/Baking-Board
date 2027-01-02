"use client";

/** Last-resort boundary (root layout itself failed). Self-contained:
 *  no app CSS or providers can be assumed here. */
export default function GlobalError({ reset }: { reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "Georgia, serif", background: "#faf6ee",
        color: "#241a12", padding: "48px 24px", lineHeight: 1.55 }}>
        <h1>Baking Hub hit a snag</h1>
        <p>That page could not be shown. Your recipes and pantry are
          untouched — try again in a moment.</p>
        <button type="button" onClick={reset}
          style={{ minHeight: 44, padding: "10px 20px", fontSize: 16,
            borderRadius: 10, cursor: "pointer" }}>
          Try again</button>
      </body>
    </html>
  );
}
