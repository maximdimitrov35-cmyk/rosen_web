// 4.0w Notes — pure logic shared by the browser and the Worker.
// Two sections, stored in two separate Firestore collections so the chat code can only ever reach Normal notes:
//   Normal  → users/{uid}/notes_normal   (Rosen may read these, only after the user taps Allow on the card)
//   Private → users/{uid}/notes_private  (never sent to Rosen, by any path)

export type NoteSection = "normal" | "private";
export const NOTE_COLLECTION: Record<NoteSection, string> = { normal: "notes_normal", private: "notes_private" };
export const isSection = (s: unknown): s is NoteSection => s === "normal" || s === "private";
export const MAX_NOTES = 1000; // both sections together
export const MAX_NOTE_BODY = 20_000;
export const MAX_TAGS = 10;
export const NOTES_FOR_CHAT_CHARS = 6000;

export interface Note {
  id: string;
  section: NoteSection;
  title: string;
  body: string; // Markdown (bold, lists, - [ ] checklists)
  tags: string[];
  pinned: boolean;
  updated_at: string | null;
}

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max);

export function cleanTags(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : String(v ?? "").split(",");
  const out: string[] = [];
  for (const t of raw) {
    const tag = String(t ?? "").trim().replace(/^#+/, "").replace(/[\s,]+/g, " ").trim().toLowerCase().slice(0, 24);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function cleanNote(body: any, maxBody = MAX_NOTE_BODY): { ok: true; value: Pick<Note, "title" | "body" | "tags" | "pinned"> } | { ok: false; message: string } {
  const title = clean(body?.title, 120).replace(/[\r\n]+/g, " ").trim();
  const text = clean(body?.body, maxBody + 1);
  if (text.length > maxBody) return { ok: false, message: `Notes can be up to ${maxBody.toLocaleString("en-US")} characters.` };
  if (!title && !text.trim()) return { ok: false, message: "Write something first." };
  return { ok: true, value: { title, body: text, tags: cleanTags(body?.tags), pinned: body?.pinned === true } };
}

const STOP = new Set(
  "the and for with what did about from that this have has was were are you your my mine notes note check read look find search see tell say says said into when where which who how can could would please rosen show give use using based according write wrote written ми ме на за от по какво съм бележките бележки бележка моите провери виж прочети в и да е че".split(" "),
);
const L = /[\p{L}\p{N}]+/gu;
export function keywords(text: string): string[] {
  const out = new Set<string>();
  for (const w of (text || "").toLowerCase().match(L) || []) if (w.length >= 3 && !STOP.has(w)) out.add(w);
  return [...out].slice(0, 20);
}

/**
 * Picks the Normal notes most related to the question (keyword hits in title/tags count more, pinned a bit),
 * newest first on ties, and fits them into ~6,000 characters. Only Normal notes are ever passed in here.
 */
export function notesForPrompt(notes: Pick<Note, "title" | "body" | "tags" | "pinned" | "updated_at">[], question: string, limit = NOTES_FOR_CHAT_CHARS): { text: string; used: number; total: number } {
  const kws = keywords(question);
  const scored = notes.map((n) => {
    const title = n.title.toLowerCase();
    const body = n.body.toLowerCase();
    const tags = n.tags.join(" ");
    let score = n.pinned ? 2 : 0;
    for (const k of kws) {
      if (title.includes(k)) score += 3;
      if (tags.includes(k)) score += 3;
      if (body.includes(k)) score += 1;
    }
    return { n, score };
  });
  scored.sort((a, b) => b.score - a.score || String(b.n.updated_at || "").localeCompare(String(a.n.updated_at || "")));
  let text = "";
  let used = 0;
  for (const { n } of scored) {
    const head = `### ${n.title || "Untitled"}${n.tags.length ? ` [${n.tags.join(", ")}]` : ""}\n`;
    const room = limit - text.length - head.length - 2;
    if (room < 80) break;
    const body = n.body.length > room ? n.body.slice(0, room - 1) + "…" : n.body;
    text += head + body + "\n\n";
    used++;
  }
  return { text: text.trim(), used, total: notes.length };
}
