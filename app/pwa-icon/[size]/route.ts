import { ICON_192_PNG_BASE64, ICON_512_PNG_BASE64 } from "@/lib/brand-assets";

export const dynamic = "force-dynamic";

// Approved bitten-cookie app icon (192 / 512), embedded as text in
// lib/brand-assets.ts so the repo stays text-only for snapshot pushes.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ size: string }> },
) {
  const { size } = await params;
  const data = size === "512" ? ICON_512_PNG_BASE64 : ICON_192_PNG_BASE64;
  return new Response(Buffer.from(data, "base64"), {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
