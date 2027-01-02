/**
 * Read a body with a hard byte cap enforced BEFORE and WHILE
 * reading, never after buffering it whole: a declared
 * Content-Length over the cap is refused without touching the
 * stream, and a chunked/lying body is aborted as soon as the
 * running total crosses the cap. Returns null when oversized or
 * unreadable. (The old req.text()-then-measure version let an
 * attacker make the function buffer the full payload first.)
 */
export async function readBodyCapped(req: Request,
    maxBytes: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) {
    const raw = await req.text().catch(() => null);
    return raw !== null && Buffer.byteLength(raw) <= maxBytes ? raw : null;
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch { return null; }
  return Buffer.concat(chunks).toString("utf8");
}

