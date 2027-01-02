#!/usr/bin/env node
/**
 * API/e2e smoke against a running Baking Hub (local or live).
 * Usage: BASE_URL=https://baking-inspiration-board.vercel.app npm run smoke
 * Guest-state only: no account, no writes except a CSP report.
 * Checks public health is ok-only, guest state shape, import 401,
 * security headers + enforcing CSP, OCR asset, robots/sitemap/OG.
 */
const base = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok" : "FAIL"} - ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

const home = await fetch(`${base}/`);
const homeText = await home.text();
check("home 200", home.status === 200, String(home.status));
check("OG meta present", /property="og:title"/.test(homeText));
check("canonical present", /rel="canonical"/.test(homeText));
const csp = home.headers.get("content-security-policy") || "";
check("CSP enforcing", csp.includes("default-src 'self'"));
check("CSP connect-src tightened (OCR fully self-hosted)",
  csp.includes("connect-src 'self'") && !csp.includes("jsdelivr"));
check("CSP report collection kept", csp.includes("report-uri /api/csp-report"));
check("nosniff", home.headers.get("x-content-type-options") === "nosniff");

const health = await fetch(`${base}/api/health`).then((r) => r.json()).catch(() => null);
check("health ok", Boolean(health?.ok));
// Config detail is operator-only (admin token); the public answer
// must not disclose which services/env vars are configured.
check("health public is ok-only",
  health && Object.keys(health).join(",") === "ok",
  JSON.stringify(health));

const state = await fetch(`${base}/api/state`).then((r) => r.json()).catch(() => null);
check("guest state shape", Array.isArray(state?.profiles) && state.me === null);
const badRecipe = (state?.profiles ?? []).flatMap((p) => p.imported ?? [])
  .find((r) => !Array.isArray(r.tags) || !Array.isArray(r.method)
    || !Array.isArray(r.ingredientsDetail));
check("no malformed imported recipe served", !badRecipe);

const imp = await fetch(`${base}/api/import`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ url: "https://example.com/recipe" }),
});
check("import 401 unauthenticated", imp.status === 401, String(imp.status));

const report = await fetch(`${base}/api/csp-report`, {
  method: "POST", headers: { "content-type": "application/csp-report" },
  body: JSON.stringify({ "csp-report": {
    "violated-directive": "script-src", "blocked-uri": "inline",
    "document-uri": `${base}/`, disposition: "enforce" } }),
});
check("csp-report accepted", report.status === 204, String(report.status));

const ocr = await fetch(`${base}/ocr/7.0.0/worker.min.js`);
check("OCR worker self-hosted", ocr.status === 200
  && (ocr.headers.get("content-type") || "").includes("javascript"),
  String(ocr.status));
await ocr.text();

for (const p of ["/robots.txt", "/sitemap.xml", "/manifest.webmanifest"]) {
  const r = await fetch(`${base}${p}`);
  check(`${p} 200`, r.status === 200, String(r.status));
  await r.text();
}

if (failures) { console.error(`smoke: ${failures} failure(s)`); process.exit(1); }
console.log("smoke: all ok");
