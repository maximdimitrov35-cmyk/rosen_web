// 🎨 Phase 4 — turns a Sketch into a PNG (white paper + the strokes): for ⬇️ Download PNG and for showing it to Rosen
// through the existing picture path (Groq vision, same limits as any attached image). Browser only; returns null where
// there's no <canvas> (tests, very old browsers).
import type { Upload } from "./api";
import { drawSketch, exportView, parseSketch, type SketchData } from "./sketch";

/** Rosen gets at most this many pixels on the long side (vision models downscale anyway). */
export const SKETCH_VISION_SIDE = 1280;
/** Keep the picture well under the per-message upload size (base64). */
const MAX_B64 = 1_100_000;

export function sketchCanvas(d: SketchData, maxSide: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const ev = exportView(d, maxSide);
  if (!ev) return null;
  const cv = document.createElement("canvas");
  cv.width = ev.width;
  cv.height = ev.height;
  const g = cv.getContext?.("2d");
  if (!g) return null;
  // strokes on their own layer (so the eraser cuts strokes, not the white paper), then onto white
  const layer = document.createElement("canvas");
  layer.width = ev.width;
  layer.height = ev.height;
  const lg = layer.getContext?.("2d");
  if (!lg) return null;
  drawSketch(lg as any, d, ev.view, 1, ev.width, ev.height);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, ev.width, ev.height);
  g.drawImage(layer, 0, 0);
  return cv;
}

/** The file name (without extension) a sketch picture gets, so the chat can tell it's already attached. */
export const sketchFileBase = (title: string) => (title || "sketch").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 50) || "sketch";
export const isSketchFile = (f: Upload, title: string) => f.kind === "image" && f.name.replace(/\.(png|jpe?g)$/i, "") === sketchFileBase(title);

/** The sketch as an image attachment for a chat message (null = empty sketch / no canvas support). */
export function sketchUpload(content: string, title = "sketch"): Upload | null {
  const d = parseSketch(content);
  for (const side of [SKETCH_VISION_SIDE, 960, 720]) {
    const cv = sketchCanvas(d, side);
    if (!cv) return null;
    let url = "";
    try {
      url = cv.toDataURL("image/png");
    } catch {
      return null;
    }
    let mime = "image/png";
    if (url.length > MAX_B64) {
      url = cv.toDataURL("image/jpeg", 0.85);
      mime = "image/jpeg";
    }
    const data = url.split(",")[1] || "";
    if (data && data.length <= MAX_B64) {
      const base = sketchFileBase(title);
      return { name: `${base}.${mime === "image/png" ? "png" : "jpg"}`, mime, kind: "image", data };
    }
  }
  return null;
}

/** ⬇️ Download PNG (full size, up to 4096 px). */
export function downloadSketchPng(content: string, fileName: string): boolean {
  const cv = sketchCanvas(parseSketch(content), 4096);
  if (!cv) return false;
  try {
    const a = document.createElement("a");
    a.href = cv.toDataURL("image/png");
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  }
}
