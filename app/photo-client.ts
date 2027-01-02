"use client";
/** Browser-side photo preparation for recipe extraction.
 *
 *  Before this, the raw phone file was base64'd and posted whole:
 *  a 12MP photo is 3–8MB, which exceeds the serverless body limit,
 *  so photo import failed on exactly the high-resolution photos that
 *  read best — and EXIF rotation was left for the model to guess.
 *
 *  Now each photo is decoded with its EXIF orientation applied,
 *  optionally rotated by the user (sideways cookbook pages), and
 *  re-rendered: color at up to 2048px for the vision model, or
 *  grayscale + contrast-stretched + upscaled for on-device OCR. */
import {
  OCR_MAX_EDGE, OCR_MIN_EDGE, planResize,
} from "@/lib/photo-prep";

export type DecodedPhoto = {
  source: CanvasImageSource; width: number; height: number;
  close: () => void;
};

/** Decode a photo honoring EXIF orientation. createImageBitmap with
 *  imageOrientation:"from-image" is the reliable path; the <img>
 *  fallback also applies EXIF in modern browsers. Throws when the
 *  browser cannot decode the format at all (e.g. HEIC in Chrome). */
export const MAX_PHOTO_BYTES = 30 * 1024 * 1024;
export async function decodePhoto(file: File): Promise<DecodedPhoto> {
  // Cap before decode so a huge file cannot hang the tab.
  if (file.size > MAX_PHOTO_BYTES) throw new Error("photo too large");
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch { /* fall through to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode failed"));
      img.src = url;
    });
    if (!img.naturalWidth) throw new Error("decode failed");
    return {
      source: img, width: img.naturalWidth, height: img.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

function renderCanvas(
  photo: DecodedPhoto, rotation: number,
  plan: { width: number; height: number },
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = plan.width; canvas.height = plan.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  // White backing so transparent PNGs/screenshots don't turn black.
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, plan.width, plan.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const rot = ((rotation % 360) + 360) % 360;
  ctx.translate(plan.width / 2, plan.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  const sideways = rot === 90 || rot === 270;
  ctx.drawImage(photo.source,
    -(sideways ? plan.height : plan.width) / 2,
    -(sideways ? plan.width : plan.height) / 2,
    sideways ? plan.height : plan.width,
    sideways ? plan.width : plan.height);
  return canvas;
}

/** Color JPEG for the vision model: long edge capped, mild contrast
 *  lift where canvas filters are supported, quality kept high so
 *  fraction glyphs and small print survive compression. */
export async function renderForVision(
  file: File, rotation: number, maxEdge: number, quality: number,
): Promise<{ dataUrl: string; width: number; height: number }> {
  const photo = await decodePhoto(file);
  try {
    const plan = planResize(photo.width, photo.height, { maxEdge, rotation });
    const raw = renderCanvas(photo, rotation, plan);
    let canvas = raw;
    // Mild contrast lift via a second canvas, only where canvas
    // filters actually take effect (some browsers ignore them).
    const probe = document.createElement("canvas").getContext("2d");
    if (probe && typeof probe.filter === "string") {
      try {
        probe.filter = "contrast(1.06)";
        if (probe.filter !== "none") {
          canvas = document.createElement("canvas");
          canvas.width = plan.width; canvas.height = plan.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.filter = "contrast(1.06) brightness(1.01)";
            ctx.drawImage(raw, 0, 0);
          } else canvas = raw;
        }
      } catch { canvas = raw; }
    }
    return { dataUrl: canvas.toDataURL("image/jpeg", quality), ...plan };
  } finally { photo.close(); }
}

/** Grayscale, contrast-stretched render for on-device OCR. The
 *  percentile stretch (2%–98%) rescues dim or washed-out cookbook
 *  photos without thresholding away faint print, and small photos
 *  are upscaled toward Tesseract's preferred text size. */
export async function renderForOcr(
  file: File, rotation: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const photo = await decodePhoto(file);
  try {
    const plan = planResize(photo.width, photo.height,
      { maxEdge: OCR_MAX_EDGE, minEdge: OCR_MIN_EDGE, rotation });
    const canvas = renderCanvas(photo, rotation, plan);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");
    const img = ctx.getImageData(0, 0, plan.width, plan.height);
    const px = img.data;
    const hist = new Uint32Array(256);
    const gray = new Uint8ClampedArray(plan.width * plan.height);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const g = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
      gray[j] = g; hist[g]++;
    }
    const total = gray.length;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
    const span = Math.max(1, hi - lo);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const g = Math.min(255, Math.max(0, Math.round(((gray[j] - lo) / span) * 255)));
      px[i] = px[i + 1] = px[i + 2] = g; px[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))),
        "image/jpeg", 0.92));
    return { blob, ...plan };
  } finally { photo.close(); }
}
