import {
  ICON_192_PNG_BASE64,
  ICON_512_MASKABLE_PNG_BASE64,
  ICON_512_PNG_BASE64,
} from "@/lib/brand-assets";

export const dynamic = "force-dynamic";

// Whisk-badge app icon (192 / 512, plus a maskable 512 whose badge
// sits inside the safe zone), embedded as text in
// lib/brand-assets.ts so the repo stays text-only for snapshot pushes.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ size: string }> },
) {
  const { size } = await params;
  const maskable = new URL(req.url).searchParams.has("maskable");
  const data =
    size === "512"
      ? maskable
        ? ICON_512_MASKABLE_PNG_BASE64
        : ICON_512_PNG_BASE64
      : ICON_192_PNG_BASE64;
  return new Response(Buffer.from(data, "base64"), {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
