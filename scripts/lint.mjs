#!/usr/bin/env node
/**
 * Repo lint (no new dependencies): the invariants audits keep
 * checking, enforced mechanically.
 *  - no emoji in app/lib source (drawn icons only)
 *  - no CDN executable code (OCR is self-hosted/pinned)
 *  - no request-derived origin outside lib/app-origin
 *  - every API route file mentions a rate limit or is allowlisted
 *    with a reason (token-gated dispatch, static assets)
 *  - no raw req.text()/req.json() body reads in API routes
 *    (streaming capped reader only)
 * Run: npm run lint  (typecheck runs first via package script)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const p = path.join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = ["app", "lib"].flatMap((d) => walk(path.join(root, d)))
  .filter((f) => /\.(ts|tsx)$/.test(f));
let problems = 0;
const fail = (file, msg) => {
  problems++;
  console.error(`lint: ${path.relative(root, file)}: ${msg}`);
};

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
const RATE_ALLOWLIST = new Map([
  ["app/api/push/dispatch/route.ts", "token-gated, lease-guarded"],
  ["app/ocr/[version]/[file]/route.ts", "static pinned asset"],
]);

for (const file of files) {
  const rel = path.relative(root, file);
  const src = readFileSync(file, "utf8");
  // UI files only: lib parsers legitimately list emoji to strip
  // them from imported recipe text.
  if (rel.startsWith("app/") && rel.endsWith(".tsx") && EMOJI.test(src))
    fail(file, "emoji in source (use drawn/SVG icons)");
  if (/cdn\.jsdelivr\.net\/npm\/tesseract|unpkg\.com\/tesseract/.test(src))
    fail(file, "CDN OCR code (self-host pinned assets)");
  if (rel !== "lib/app-origin.ts" && /new URL\(req\.url\)\.origin/.test(src))
    fail(file, "request-derived origin (use lib/app-origin allowlist)");
  if (rel.startsWith("app/api/") && rel.endsWith("route.ts")) {
    if (/await req\.(text|json)\(/.test(src))
      fail(file, "uncapped body read (use readJsonBody/readBodyCapped)");
    if (!/rateLimit/.test(src) && !RATE_ALLOWLIST.has(rel))
      fail(file, "API route without a rate limit");
  }
}
if (problems) {
  console.error(`lint: ${problems} problem(s)`);
  process.exit(1);
}
console.log(`lint: ok (${files.length} files)`);
