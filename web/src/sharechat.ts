// 🔗 Share chats (16 Dec 2026). Shared by the Worker (worker/sharechat.ts), the app and the tests.
//
// A shared link is a read-only SNAPSHOT of a chat at the moment it was shared (or last "Update link").
// Stored at shared_chats/{id} (id = 22+ random URL-safe characters ≈ 131 bits), images in shared_chats/{id}/images/{n}.
// Never in a snapshot: memory, project instructions/notes, personality text, Finances, notes, raw attachment data,
// the "read my notes" permission cards, translations, regenerated versions, ticks/quiz answers (ui_state),
// automation/Telegram metadata. Quiz ANSWERS are kept apart (quiz_keys) and only sent back one question at a time,
// after the viewer has picked an option — the public JSON never contains them.
import { normalizeTags, parseBlock, type QuizBlock } from "./blocks";

export const SHARED_COLLECTION = "shared_chats";
export const SHARE_CHAT_LIMITS = { free: 10, pro: 50 } as const;
export const SNAPSHOT_MAX_MESSAGES = 200;
export const SNAPSHOT_MAX_BYTES = 500_000; // public JSON size (text + quizzes), images stored separately
export const SNAPSHOT_MAX_IMAGES = 10;
export const IMAGE_MAX_B64 = 900_000; // one Firestore doc is ≤ 1 MiB
/** 22–64 URL-safe characters. New ids are 24 chars from a 64-symbol alphabet = 144 bits. */
export const SHARE_ID_RE = /^[A-Za-z0-9_-]{22,64}$/;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"; // 64 → no modulo bias
export function newShareId(len = 24): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => ALPHABET[b & 63]).join("");
}

export interface SharedQuizPublic {
  title: string;
  questions: { question: string; options: string[] }[];
}
export interface SharedQuizKey {
  a: number; // right option
  e: string; // explanation
}
export interface SharedMessage {
  r: "user" | "assistant";
  c: string; // content; quizzes replaced by [[ROSEN_SQUIZ:n]] markers
  t?: "image"; // a generated picture
  img?: number; // index into shared_chats/{id}/images
  s?: { url: string; title: string }[]; // sources
  a?: number; // number of attached files (only a placeholder is shown)
  q?: SharedQuizPublic[]; // the quizzes in this message, WITHOUT answers
}

export const SQUIZ_RE = /\[\[ROSEN_SQUIZ:(\d{1,2})\]\]/g;
const QUIZ_BLOCK_RE = /\[\[(?:ROSEN_)?QUIZ\]\]([\s\S]*?)\[\[\/(?:ROSEN_)?QUIZ\]\]/g;
const FENCED_QUIZ_RE = /```[a-zA-Z]*[ \t]*\n?\s*(\[\[(?:ROSEN_)?QUIZ\]\][\s\S]*?\[\[\/(?:ROSEN_)?QUIZ\]\])\s*\n?```/g;
const OPEN_QUIZ_RE = /\[\[(?:ROSEN_)?QUIZ\]\]/;

/**
 * Pulls every quiz out of one message: the text keeps a marker where each quiz was, the public part has
 * questions + options only, the keys have the answers. Unreadable quizzes and an unclosed quiz at the end are
 * dropped entirely (never leak answers as text).
 */
export function extractQuizzes(content: string): { text: string; quizzes: SharedQuizPublic[]; keys: SharedQuizKey[][] } {
  let text = normalizeTags(String(content || "")).replace(FENCED_QUIZ_RE, "$1");
  const quizzes: SharedQuizPublic[] = [];
  const keys: SharedQuizKey[][] = [];
  text = text.replace(QUIZ_BLOCK_RE, (_m, inner: string) => {
    const b = parseBlock("QUIZ", inner) as QuizBlock | null;
    if (!b || b.kind !== "quiz" || quizzes.length >= 20) return "";
    quizzes.push({ title: b.title, questions: b.questions.map((q) => ({ question: q.question, options: [...q.options] })) });
    keys.push(b.questions.map((q) => ({ a: q.answer, e: q.explanation || "" })));
    return `[[ROSEN_SQUIZ:${quizzes.length - 1}]]`;
  });
  const open = text.search(OPEN_QUIZ_RE);
  if (open >= 0) text = text.slice(0, open).trimEnd(); // cut-off quiz: drop it
  return { text, quizzes, keys };
}

/** "Continue this chat": puts full quiz blocks (with answers) back for the viewer's own copy. */
export function restoreQuizzes(text: string, quizzes: SharedQuizPublic[] = [], keys: SharedQuizKey[][] = []): string {
  return String(text || "").replace(SQUIZ_RE, (_m, n: string) => {
    const i = Number(n);
    const q = quizzes[i];
    const k = keys[i];
    if (!q || !k) return "";
    const questions = q.questions.map((qq, j) => ({ question: qq.question, options: qq.options, answer: k[j]?.a ?? 0, explanation: k[j]?.e || "" }));
    return `[[ROSEN_QUIZ]]${JSON.stringify({ title: q.title, questions })}[[/ROSEN_QUIZ]]`;
  });
}

/** Splits shared content into text parts and quiz markers, for the public page. */
export function splitShared(text: string): ({ kind: "text"; text: string } | { kind: "quiz"; index: number })[] {
  const out: ({ kind: "text"; text: string } | { kind: "quiz"; index: number })[] = [];
  let last = 0;
  SQUIZ_RE.lastIndex = 0;
  for (let m = SQUIZ_RE.exec(text); m; m = SQUIZ_RE.exec(text)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    out.push({ kind: "quiz", index: Number(m[1]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out.filter((p) => p.kind === "quiz" || p.text.trim() !== "");
}

export interface SharedChatView {
  id: string;
  title: string;
  owner: string | null; // name, only when the sharer chose "show my name"
  created_at: string | null;
  updated_at: string | null;
  messages: SharedMessage[];
  trimmed: number; // older messages left out to fit the size cap
  mine?: boolean;
}

export interface SharedLinkInfo {
  id: string;
  chat_id: string;
  title: string;
  show_name: boolean;
  messages: number;
  views: number;
  created_at: string | null;
  updated_at: string | null;
}

/** ChatApp opens this chat once, after "Continue this chat" on a shared page. */
export const OPEN_CHAT_KEY = "rosen_open_chat";

export const shareUrl = (origin: string, id: string) => `${origin.replace(/\/$/, "")}/s/${id}`;
/** /s/<id> → id (or null). */
export function shareIdFromPath(pathname: string): string | null {
  const m = String(pathname || "").match(/^\/s\/([A-Za-z0-9_-]{22,64})\/?$/);
  return m ? m[1] : null;
}
