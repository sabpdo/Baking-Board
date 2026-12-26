import { deflateSync } from "node:zlib";

export const dynamic = "force-dynamic"; // ?maskable=1 variant; long cache headers below

/**
 * Drawn whisk app icon, rendered to PNG on the server (192 / 512) so
 * the repo stays text-only. Cream paper, ink line whisk, rust collar —
 * same mark as public/icon.svg. ?maskable=1 pads the drawing into the
 * maskable safe zone.
 */
type Pt = [number, number];
const bezier = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, steps = 48): Pt[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps, u = 1 - t;
    return [
      u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0],
      u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1],
    ] as Pt;
  });

// Whisk in unit space: handle, outer + inner wire loops, center wire.
const INK_STROKES: Pt[][] = [
  [[0.465, 0.12], [0.465, 0.35]],
  [[0.535, 0.12], [0.535, 0.35]],
  [...bezier([0.435, 0.35], [0.285, 0.475], [0.26, 0.72], [0.5, 0.885]),
   ...bezier([0.5, 0.885], [0.74, 0.72], [0.715, 0.475], [0.565, 0.35])],
  [...bezier([0.47, 0.35], [0.395, 0.51], [0.395, 0.72], [0.5, 0.885]),
   ...bezier([0.5, 0.885], [0.605, 0.72], [0.605, 0.51], [0.53, 0.35])],
  [[0.5, 0.35], [0.5, 0.885]],
];
const RUST_STROKES: Pt[][] = [[[0.415, 0.35], [0.585, 0.35]]];

function distToSegment(px: number, py: number, [ax, ay]: Pt, [bx, by]: Pt): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
const distToStrokes = (px: number, py: number, strokes: Pt[][]) =>
  Math.min(...strokes.flatMap((line) =>
    line.slice(1).map((pt, i) => distToSegment(px, py, line[i], pt))));

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function renderPng(size: number, maskable: boolean): Buffer {
  const scale = maskable ? 0.78 : 1;
  const toUnit = (v: number) => 0.5 + (v / size - 0.5) / scale;
  const inkHalf = 0.0165 / scale, rustHalf = 0.021 / scale, feather = 1.2 / size / scale;
  const cream: [number, number, number] = [250, 246, 238];
  const ink: [number, number, number] = [61, 54, 44];
  const rust: [number, number, number] = [180, 85, 45];
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const blend = (base: number[], over: number[], a: number) =>
    base.map((c, i) => Math.round(c + (over[i] - c) * a));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const px = toUnit(x + 0.5), py = toUnit(y + 0.5);
      let rgb: number[] = [...cream];
      const dInk = distToStrokes(px, py, INK_STROKES);
      if (dInk < inkHalf + feather)
        rgb = blend(rgb, ink, Math.max(0, Math.min(1, (inkHalf + feather - dInk) / (2 * feather))));
      const dRust = distToStrokes(px, py, RUST_STROKES);
      if (dRust < rustHalf + feather)
        rgb = blend(rgb, rust, Math.max(0, Math.min(1, (rustHalf + feather - dRust) / (2 * feather))));
      raw.set(rgb, row + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit truecolor
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function GET(req: Request, ctx: { params: Promise<{ size: string }> }) {
  const { size: sizeParam } = await ctx.params;
  const size = sizeParam === "512" ? 512 : 192;
  const maskable = new URL(req.url).searchParams.get("maskable") === "1";
  return new Response(new Uint8Array(renderPng(size, maskable)), {
    headers: {
      "content-type": "image/png",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
