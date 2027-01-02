import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Self-hosted OCR code, pinned to the exact tesseract.js version in
 * package.json/package-lock (7.0.0). Previously the worker and WASM
 * core were fetched from a CDN at runtime — unpinned executable
 * code in the page's origin. Now both are served from our own
 * origin out of the locked node_modules copies (traced into this
 * function via outputFileTracingIncludes in next.config.ts), with
 * an allowlist of filenames: this route can never become a file
 * browser. The English language data is self-hosted too, from the
 * exact-pinned @tesseract.js-data/eng package (4.0.0_best_int):
 * no CDN code or data at runtime, and the dead 5MB eng.traineddata
 * that used to sit unserved in the repo root is gone.
 */

const FILES: Record<string, string> = {
  "eng.traineddata.gz":
    "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
  "worker.min.js": "node_modules/tesseract.js/dist/worker.min.js",
  "tesseract-core.wasm.js":
    "node_modules/tesseract.js-core/tesseract-core.wasm.js",
  "tesseract-core-lstm.wasm.js":
    "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js",
  "tesseract-core-simd.wasm.js":
    "node_modules/tesseract.js-core/tesseract-core-simd.wasm.js",
  "tesseract-core-simd-lstm.wasm.js":
    "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
  "tesseract-core-relaxedsimd.wasm.js":
    "node_modules/tesseract.js-core/tesseract-core-relaxedsimd.wasm.js",
  "tesseract-core-relaxedsimd-lstm.wasm.js":
    "node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js",
};

export async function GET(_req: Request,
    { params }: { params: Promise<{ version: string; file: string }> }) {
  const { version, file } = await params;
  const rel = version === "7.0.0" ? FILES[file] : undefined;
  if (!rel) return new Response("Not found", { status: 404 });
  try {
    const body = await readFile(path.join(process.cwd(), rel));
    return new Response(body, {
      headers: {
        "content-type": file.endsWith(".gz")
          ? "application/gzip" : "text/javascript; charset=utf-8",
        // Version is in the URL: immutable for a year.
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("OCR asset unavailable", { status: 500 });
  }
}
