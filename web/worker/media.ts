// 5.0w: image generation (Cloudflare Workers AI) and file / screenshot analysis.
import type { Env } from "./firestore";
import { MODELS, available, byId, noteRateLimit, recordUse } from "./ai"; // 🔀 provider mix

export const VISION_MODEL = "qwen/qwen3.8-27b"; // same as Streamlit's GROQ_VISION_MODEL
export const DOC_MODEL = "gemma-4-26b-a4b-it"; // same as Streamlit's GOOGLE_DOC_MODEL
/** Big text/code files: Groq's free plan only takes ~8K tokens a minute, so these go to
 *  Google's Flash-Lite instead (free tier: ~250K tokens a minute, 1M-token context). */
export const BIG_TEXT_MODEL = "gemini-3.1-flash-lite";
/** Text attachments longer than this (≈5K tokens) are too big for Groq's free plan. */
export const BIG_TEXT_CHARS = 20_000;
export const MAX_IMAGES_PER_MESSAGE = 3; // Groq vision limit
export const MAX_FILES_PER_MESSAGE = 5;
export const STORE_LIMIT_B64 = 1_250_000; // ~930 KB of bytes; Firestore docs max out at 1 MB

export interface Upload {
  name: string;
  mime: string;
  kind: "image" | "text" | "doc";
  data: string; // base64 for image/doc, plain text for text
}

const TEXT_EXT = /\.(txt|py|csv|json|md)$/i;
const IMAGE_EXT = /\.(png|jpe?g)$/i;

/** Validates what the browser sent. Returns an error message or the cleaned list. */
export function cleanUploads(raw: unknown): { error?: string; files: Upload[] } {
  if (!Array.isArray(raw) || raw.length === 0) return { files: [] };
  if (raw.length > MAX_FILES_PER_MESSAGE) return { error: `You can attach up to ${MAX_FILES_PER_MESSAGE} files at a time.`, files: [] };
  const files: Upload[] = [];
  for (const f of raw as any[]) {
    const name = String(f?.name || "file").replace(/[\r\n\/\\]/g, "_").slice(0, 120);
    const data = String(f?.data || "");
    if (!data) continue;
    let kind: Upload["kind"];
    let mime = String(f?.mime || "");
    if (f?.kind === "image" || IMAGE_EXT.test(name)) {
      kind = "image";
      if (!/^image\/(png|jpe?g)$/.test(mime)) mime = "image/jpeg";
    } else if (TEXT_EXT.test(name)) {
      kind = "text";
      mime = "text/plain";
    } else if (/\.pdf$/i.test(name)) {
      kind = "doc";
      mime = "application/pdf";
    } else {
      return { error: `Rosen can't read ${name} yet. Try PNG, JPG, PDF, TXT, PY, CSV, JSON or MD.`, files: [] };
    }
    if (kind !== "text" && !/^[A-Za-z0-9+/=]+$/.test(data)) return { error: `${name} didn't upload properly. Try again.`, files: [] };
    if (data.length > 14_000_000) return { error: `${name} is too big (10 MB max).`, files: [] };
    files.push({ name, mime, kind, data: kind === "text" ? data.slice(0, 600_000) : data });
  }
  if (files.filter((f) => f.kind === "image").length > MAX_IMAGES_PER_MESSAGE)
    return { error: "Please attach 3 or fewer screenshots at a time.", files: [] };
  return { files };
}

/** Same wording check as Streamlit's is_image_request(). */
export function isImageRequest(message: string): boolean {
  const m = message.toLowerCase().trim();
  const imageWords = ["image", "picture", "photo", "illustration", "artwork", "drawing", "wallpaper", "poster", "logo"];
  const actionWords = ["create", "generate", "make", "draw", "render", "design", "paint"];
  return imageWords.some((w) => m.includes(w)) && actionWords.some((w) => m.includes(w));
}

/**
 * "Make it green instead" right after Rosen made a picture: returns the new prompt
 * (old picture's prompt + the change), or null if this isn't a picture edit.
 */
export function imageEditPrompt(message: string, lastAssistant: string | undefined): string | null {
  if (!lastAssistant || !lastAssistant.startsWith("Generated image:")) return null;
  const m = message.toLowerCase().trim();
  if (!m || m.length > 300) return null;
  if (/^(what|why|how|who|where|when|describe|explain|tell me|thanks|thank you|cool|nice|wow|ok)\b/.test(m)) return null;
  const editWords = [
    "make it", "make the", "make them", "make him", "make her", "change", "instead", "turn it", "turn the",
    "again", "redo", "another", "different", "more ", "less ", "add ", "remove", "without", "but ", "now ",
    "bigger", "smaller", "brighter", "darker", "colou", "color", "replace", "swap", "edit", "try again", "version",
  ];
  if (!editWords.some((w) => m.includes(w))) return null;
  const before = lastAssistant.replace(/^Generated image:\s*/, "").trim();
  return `${before}. Change: ${message.trim()}`;
}

/** flux-1-schnell on Workers AI, through the Worker's own AI binding. Returns base64 JPEG. */
export async function generateImage(env: Env & { AI: Ai }, prompt: string): Promise<string> {
  const result = (await env.AI.run("@cf/black-forest-labs/flux-1-schnell" as any, { prompt: prompt.slice(0, 2048), steps: 8 } as any)) as any;
  const image = result?.image;
  if (!image || typeof image !== "string") throw new Error("Cloudflare did not return an image.");
  return image;
}

export class BusyError extends Error {
  constructor() {
    super("busy");
  }
}

/** PDFs (and anything with them) go to Google's Gemini API, like Streamlit. */
export async function analyzeWithGoogle(env: Env, prompt: string, files: Upload[], model: string = DOC_MODEL): Promise<string> {
  if (!env.GOOGLE_API_KEY) throw new Error("GOOGLE_API_KEY is not set");
  const parts: any[] = files
    .filter((f) => f.kind !== "text")
    .map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } }));
  parts.push({ text: prompt });
  const body = JSON.stringify({ contents: [{ role: "user", parts }] });
  // 🔀 Fallback chain: the asked model first, then the other free Google models that read PDFs/long text.
  const chain = [model, ...(model === DOC_MODEL ? [MODELS.flash31.id, MODELS.flash35.id] : [MODELS.flash35.id, DOC_MODEL])].filter((id, i, a) => a.indexOf(id) === i);
  let busy = false;
  let lastError = "";
  for (const id of chain) {
    const info = byId(id);
    if (info && !(await available(env, info))) continue;
    let res: Response | null = null;
    let data: any = {};
    // Google sometimes answers 503 "high demand" / 500 for a moment: wait and try the same model once more.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1500));
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${id}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_API_KEY },
        body,
      });
      data = await res.json().catch(() => ({}));
      if (res.ok || (res.status !== 503 && res.status !== 500)) break;
    }
    if (!res!.ok) {
      if (res!.status === 503 || res!.status === 429) busy = true;
      if (info && res!.status === 429) noteRateLimit(info, res!.headers.get("retry-after"), JSON.stringify(data));
      lastError = `Google ${res!.status}: ${String(data?.error?.message || "").slice(0, 200)}`;
      if (res!.status === 400 || res!.status === 413) break; // the file itself is the problem: another model won't help
      continue;
    }
    if (info) void recordUse(env, info);
    // Gemma can return its thinking as separate "thought" parts: show only the real answer.
    const parts2 = (data?.candidates?.[0]?.content?.parts || []) as any[];
    const answer = parts2.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
    return answer || parts2.map((p) => p.text || "").join("").trim();
  }
  if (busy) throw new BusyError();
  throw new Error(lastError || "Google: every model is busy");
}

/** Text/code file contents, added to the prompt the same way Streamlit does. */
export function textPayload(files: Upload[]): string {
  return files
    .filter((f) => f.kind === "text")
    .map((f) => `\n\n--- Contents of ${f.name} ---\n${f.data}\n`)
    .join("");
}
