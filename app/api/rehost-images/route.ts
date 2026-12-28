import { NextResponse } from "next/server";
import { put } from "@vercel/blob";
import dataA from "@/public/data-a.json";
import dataB from "@/public/data-b.json";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * TEMPORARY one-time migration (Dec 28, 2026): copy every bundled recipe
 * photo from its expiring signed Instagram CDN URL into the public
 * Vercel Blob store connected to this project, and return the stable
 * URLs so public/data-*.json imageUrl values can be updated. The Blob
 * token stays in Vercel env (BLOB_READ_WRITE_TOKEN) and is never
 * exposed. This route only ever writes the fixed recipes/<id>.jpg
 * paths for the bundled recipes, and is deleted once the data files
 * point at Blob.
 */
type Row = { id: number; title: string; imageUrl?: string | null };

const recipes: Row[] = [
  ...((dataA as { recipes: Row[] }).recipes ?? []),
  ...((dataB as { recipes: Row[] }).recipes ?? []),
];
const pending = recipes.filter(
  (r) => r.imageUrl && !r.imageUrl.includes(".blob.vercel-storage.com/"));

export async function GET() {
  return NextResponse.json({
    pending: pending.length,
    blobConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
  });
}

export async function POST() {
  if (!process.env.BLOB_READ_WRITE_TOKEN)
    return NextResponse.json(
      { error: "BLOB_READ_WRITE_TOKEN is not set on this project." },
      { status: 503 });
  const urls: Record<string, string> = {};
  const failures: { id: number; title: string; error: string }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const r = pending[next++];
      try {
        const res = await fetch(r.imageUrl!, {
          signal: AbortSignal.timeout(20000),
          headers: { "user-agent": "Mozilla/5.0 (compatible; BakingHub/1.0)" },
        });
        if (!res.ok) throw new Error(`source HTTP ${res.status}`);
        const contentType = res.headers.get("content-type") ?? "image/jpeg";
        if (!contentType.startsWith("image/"))
          throw new Error(`source is ${contentType}, not an image`);
        const body = await res.arrayBuffer();
        if (body.byteLength < 1000) throw new Error("source image too small");
        const blob = await put(`recipes/${r.id}.jpg`, body, {
          access: "public",
          contentType,
          addRandomSuffix: false,
          allowOverwrite: true,
          cacheControlMaxAge: 31536000,
        });
        urls[String(r.id)] = blob.url;
      } catch (e) {
        failures.push({ id: r.id, title: r.title, error: String(e) });
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return NextResponse.json({
    attempted: pending.length,
    rehosted: Object.keys(urls).length,
    failures,
    urls,
  });
}
