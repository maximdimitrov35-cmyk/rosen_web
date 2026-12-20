import { initializeApp, type FirebaseApp } from "firebase/app";
import { readGuestPersonality } from "./personality";
import { getAuth, type Auth } from "firebase/auth";
import { getLang, t } from "./i18n";

/** 4.4w: the Worker writes its fixed texts (errors, "allow location"…) in the app language. */
const langHeader = () => ({ "x-rosen-lang": getLang() });

export interface Config {
  apiKey: string;
  authDomain: string;
  projectId: string;
  configured: boolean;
  /** 4.3w: Stripe payments are set up on the Worker (missing = older server = off). */
  payments?: boolean;
}

let app: FirebaseApp | null = null;
export let auth: Auth | null = null;

export async function loadConfig(): Promise<Config> {
  const res = await fetch("/api/config");
  const config = (await res.json()) as Config;
  if (config.apiKey && config.projectId && !app) {
    app = initializeApp({ apiKey: config.apiKey, authDomain: config.authDomain, projectId: config.projectId });
    auth = getAuth(app);
  }
  return config;
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public data: any) {
    super(message);
  }
}

async function headers(): Promise<Record<string, string>> {
  const token = await auth?.currentUser?.getIdToken();
  return { "content-type": "application/json", ...langHeader(), ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  if ((init.method || "GET").toUpperCase() !== "GET") invalidateCache(path); // a change makes cached reads of it stale
  const res = await fetch(path, { ...init, headers: { ...(await headers()), ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || t("common.somethingWrong"), res.status, data);
  return data as T;
}

// ---------- QoL 12 Dec: short-lived cache for reads that are expensive in Firestore ----------
// Tasks (≤ 1 read per task) and calendar events (≤ 1,000 reads) were fetched again every time their page opened.
// Cached in page memory for a couple of minutes; any change through api() to the same area clears it at once.
const readCache = new Map<string, { at: number; data: Promise<any> }>();
const CACHE_GROUPS: [RegExp, string[]][] = [
  [/^\/api\/(tasks|projects)/, ["/api/tasks"]],
  [/^\/api\/events/, ["/api/events"]],
];
export function invalidateCache(path?: string) {
  if (!path) return readCache.clear();
  for (const [re, keys] of CACHE_GROUPS) if (re.test(path)) keys.forEach((k) => readCache.delete(k));
}
export function cachedApi<T = any>(path: string, ttlMs = 120_000): Promise<T> {
  const hit = readCache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const data = api<T>(path).catch((e) => {
    readCache.delete(path);
    throw e;
  });
  readCache.set(path, { at: Date.now(), data });
  return data;
}

/** POST without sign-in (account creation, codes, guest mode). */
export async function publicPost<T = any>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", ...langHeader() }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || data.message || t("common.somethingWrong"), res.status, data);
  return data as T;
}

export interface Upload {
  name: string;
  mime: string;
  kind: "image" | "text" | "doc";
  data: string; // base64 for image/doc, plain text for text files
}

export interface GuestUsage {
  messages: number;
  images: number;
  files: number;
  limits: { messages: number; images: number; files: number };
}

export interface StreamHandlers {
  onDelta: (text: string) => void;
  onImage?: (base64: string) => void;
  signal?: AbortSignal; // QoL 12 Dec: ⏹ Stop generating closes the stream (the server keeps what was written)
  onSearching?: () => void; // 12 Dec: the server's search router decided to search the web for this message
}

async function streamPost(path: string, body: unknown, hdrs: Record<string, string>, h: StreamHandlers): Promise<any> {
  const res = await fetch(path, { method: "POST", headers: hdrs, body: JSON.stringify(body), ...(h?.signal ? { signal: h.signal } : {}) });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || t("chat.errNoAnswer"), res.status, data);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: any = {};
  const handle = (line: string) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.searching) h.onSearching?.();
    if (msg.img) h.onImage?.(msg.img);
    if (msg.t) h.onDelta(msg.t);
    if (msg.done) result = msg;
    if (msg.error) throw new ApiError(msg.error, 500, msg);
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    lines.forEach(handle);
  }
  handle(buffer);
  return result;
}

/** Live info sent with a message: the browser's approximate location (never stored). */
export interface LiveInfo {
  geo?: { lat: number; lon: number } | null;
  geoState?: string;
  resume?: boolean; // answer the waiting weather question now that the location arrived
  search?: boolean; // the 🔎 Search button is on: search the web for this message
  canvas?: import("./canvas").CanvasContext | null; // 🖼️ Canvas Phase 1: the open Canvas (only while its panel is open)
  voice?: boolean; // 🎙️ Canvas plan Phase 3: sent from hands-free voice (short spoken reply; Canvas edits apply at once)
}

export interface ReplyDone {
  seconds?: number;
  caption?: string;
  needLocation?: boolean;
  blocked?: boolean;
  usage?: GuestUsage;
  sources?: { url: string; title: string }[]; // pages a web search used
  searchFailed?: boolean;
  messageId?: string; // id of the saved reply (signed-in chats), for saving interactive state
  notesPermission?: boolean; // 4.0w: the reply is the "Rosen wants to read your Normal notes" card
  userMessageId?: string; // QoL 12 Dec: id of the saved user message (for ✏️ Edit)
  versions?: number; // 4.3w Rosen Pro: how many versions the regenerated reply has now
  version?: number; // …and which one is shown (0-based)
  ai?: string; // 🔀 admins only: the model that answered ("answered by")
}

/** Sends a message (with optional files) and streams Rosen's reply. */
export async function sendMessage(chatId: string, content: string, files: Upload[], h: StreamHandlers, live: LiveInfo = {}): Promise<ReplyDone> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return streamPost(`/api/chats/${chatId}/send`, { content, files, tz, ...live }, await headers(), h);
}

/** QoL 12 Dec: ✏️ replaces one of your messages (and everything after it) with new text, then streams the new reply. */
export async function editMessage(chatId: string, messageId: string, content: string, h: StreamHandlers, live: LiveInfo = {}): Promise<ReplyDone> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return streamPost(`/api/chats/${chatId}/messages/${messageId}/edit`, { content, tz, ...live }, await headers(), h);
}

/** 4.3w Rosen Pro: asks Rosen for another version of its latest reply (streams like a normal reply). */
export async function regenerateMessage(chatId: string, messageId: string, h: StreamHandlers): Promise<ReplyDone> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return streamPost(`/api/chats/${chatId}/messages/${messageId}/regenerate`, { tz }, await headers(), h);
}

/** 4.3w: picks which version of a reply is the real one (the one Rosen remembers). */
export function pickVersion(chatId: string, messageId: string, index: number) {
  return api<{ ok: true; version: number; versions: number; content: string }>(`/api/chats/${chatId}/messages/${messageId}/version`, {
    method: "PATCH",
    body: JSON.stringify({ index }),
  });
}

/** 4.0w: answers the notes card (Allow this once / Allow for the whole chat / Deny) and streams Rosen's answer. */
export type NotesChoice = "once" | "chat" | "deny";
export async function answerNotesCard(chatId: string, messageId: string, choice: NotesChoice, h: StreamHandlers): Promise<ReplyDone> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return streamPost(`/api/chats/${chatId}/notes-access`, { messageId, choice, tz }, await headers(), h);
}

/**
 * 4.0w Finances & Notes calls: signed in + the Hash Pass unlock token (x-hash-pass).
 * Returns the data and the refreshed token the server sends back on every call.
 */
export async function vaultRequest<T = any>(path: string, hashPass: string, init: RequestInit = {}): Promise<{ data: T; token: string | null }> {
  const res = await fetch(path, { ...init, headers: { ...(await headers()), "x-hash-pass": hashPass, ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || t("common.somethingWrong"), res.status, data);
  const token = typeof res.headers?.get === "function" ? res.headers.get("x-hash-pass-token") : null;
  return { data: data as T, token };
}

/** A Finances/Notes call made through the Hash Pass page (it adds and refreshes the unlock token). */
export type VaultCall = <T = any>(path: string, init?: RequestInit) => Promise<T>;

/** Interactive chats: saves one block's state (ticks, quiz answers, "added") on a saved reply. */
export function saveUiState(chatId: string, messageId: string, key: string, value: number[] | string): Promise<unknown> {
  return api(`/api/chats/${chatId}/messages/${messageId}/ui`, { method: "PATCH", body: JSON.stringify({ key, value }) });
}

/** 3.5w Rosen Voice: sends a recording, gets back the words (in the language spoken). */
export async function transcribeAudio(audio: Blob): Promise<string> {
  const token = await auth?.currentUser?.getIdToken();
  const type = (audio.type || "audio/webm").split(";")[0];
  const res = await fetch("/api/transcribe", {
    method: "POST",
    headers: { "content-type": type, ...langHeader(), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: audio,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || t("chat.errHear"), res.status, data);
  return String(data.text || "");
}

/** Guest message: nothing is saved, so the recent turns are sent along. */
export async function sendGuestMessage(
  token: string,
  history: { role: string; content: string }[],
  content: string,
  files: Upload[],
  h: StreamHandlers,
  live: LiveInfo = {},
): Promise<ReplyDone> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // 4.2w: guests send their preset personality (the server accepts presets only).
  return streamPost("/api/guest/send", { token, history, content, files, tz, personality: readGuestPersonality(), ...live }, { "content-type": "application/json", ...langHeader() }, h);
}

// ---------- Saved images / attachments (loaded only when a message is shown) ----------
const mediaCache = new Map<string, Promise<any>>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  if (!mediaCache.has(key)) mediaCache.set(key, load().catch((e) => { mediaCache.delete(key); throw e; }));
  return mediaCache.get(key)!;
}
export function loadSavedImage(chatId: string, messageId: string): Promise<string> {
  return cached(`img:${chatId}/${messageId}`, () => api<{ data: string }>(`/api/chats/${chatId}/messages/${messageId}/image`).then((d) => d.data));
}
export function loadSavedAttachments(chatId: string, messageId: string): Promise<{ name: string; data: string | null }[]> {
  return cached(`att:${chatId}/${messageId}`, () =>
    api<{ attachments: { name: string; data: string | null }[] }>(`/api/chats/${chatId}/messages/${messageId}/attachments`).then((d) => d.attachments),
  );
}

// ---------- Preparing files in the browser ----------
export const ACCEPT = ".png,.jpg,.jpeg,.pdf,.txt,.py,.csv,.json,.md,image/*";
export const MAX_FILES = 5;
export const MAX_IMAGES = 3;
const TEXT_EXT = /\.(txt|py|csv|json|md)$/i;

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
const stripPrefix = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);

/** Same idea as Streamlit's prepare_screenshot_for_storage: JPEG, max 1600px, under ~900 KB. */
async function compressImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  let size = 1600;
  for (let pass = 0; pass < 2; pass++) {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; // transparent PNGs get a white background, like converting to RGB
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const q of [0.85, 0.75, 0.65, 0.55]) {
      const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/jpeg", q));
      if (blob && blob.size <= 900_000) return stripPrefix(await readAsDataUrl(blob));
    }
    size = 1280;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 800;
  canvas.height = Math.round((bitmap.height / bitmap.width) * 800);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return stripPrefix(canvas.toDataURL("image/jpeg", 0.5));
}

/** Turns picked/pasted/dropped files into uploads. Throws a friendly message for unsupported files. */
export async function prepareFile(file: File): Promise<Upload> {
  const name = file.name || "pasted-image.png";
  if (file.type.startsWith("image/") || /\.(png|jpe?g)$/i.test(name)) {
    const data = await compressImage(file).catch(() => {
      throw new Error(t("chat.errOpenImage", { name }));
    });
    const jpgName = /\.(png|jpe?g)$/i.test(name) ? name : name.replace(/\.[^.]*$/, "") + ".jpg";
    return { name: jpgName, mime: "image/jpeg", kind: "image", data };
  }
  if (/\.pdf$/i.test(name) || file.type === "application/pdf") {
    if (file.size > 10 * 1024 * 1024) throw new Error(t("chat.errPdfBig", { name }));
    return { name, mime: "application/pdf", kind: "doc", data: stripPrefix(await readAsDataUrl(file)) };
  }
  if (TEXT_EXT.test(name)) {
    if (file.size > 1024 * 1024) throw new Error(t("chat.errTextBig", { name }));
    return { name, mime: "text/plain", kind: "text", data: await file.text() };
  }
  throw new Error(t("chat.errFileType", { name }));
}
