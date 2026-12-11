// 4.3w Rosen Pro Phase 2 — 📁 Project Spaces. Shared by the browser and the Worker (the Worker re-checks
// everything with these same cleaners). The Worker is the only one that decides who has Pro.
//
// Firestore (all under users/{uid}/):
//   projects/{pid}            { name, emoji, instructions, commands: [{id,label,prompt,template_id?}], memory: string[],
//                               created_at, updated_at }
//   projects/{pid}/notes/{id} { title, body, created_at, updated_at }          (NOT behind the Hash Pass, see notes)
//   chats/{chatId}.project_id  the project a chat belongs to (missing = normal chat)
//   tasks/{taskId}.project_id  the project a task belongs to (missing = normal task)

export const PROJECT_LIMITS = {
  /** Projects per user. */
  projects: 10,
  /** Characters in a project name (an emoji counts as one). */
  name: 40,
  /** Characters of project instructions (custom system text for chats in the project). */
  instructions: 1500,
  /** Commands (project quick-prompts, shown as chips in project chats). */
  commands: 8,
  /** Project memory items (separate from the account memory). */
  memory: 30,
  /** Notes per project. */
  notes: 50,
  /** Characters in one project note. */
  noteChars: 5000,
  /** Characters in a note title. */
  noteTitle: 120,
  /** Characters of project notes sent to Rosen in a project chat (most recent first). */
  notesInChat: 3000,
  /** Open project tasks listed for Rosen in a project chat. */
  tasksInChat: 8,
} as const;

export const DEFAULT_PROJECT_EMOJI = "📁";
export const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const isProjectId = (v: unknown): v is string => typeof v === "string" && PROJECT_ID_RE.test(v);

export interface ProjectCommand {
  id: string;
  label: string; // chip text, ≤ 30 characters
  prompt: string; // sent as a normal message (empty when the command uses a template)
  template_id?: string; // 🧩 a command can open one of the user's templates instead
}

export interface Project {
  id: string;
  name: string;
  emoji: string;
  instructions: string;
  commands: ProjectCommand[];
  memory: string[];
  updated_at?: string | null;
}

export interface ProjectNote {
  id: string;
  title: string;
  body: string;
  updated_at: string | null;
}

/** Count characters the way people see them (an emoji is one, not two). */
export const chars = (s: string) => Array.from(s).length;
const cut = (s: string, n: number) => Array.from(s).slice(0, n).join("");

/** Control + bidi characters (same set as cleanCustom in worker/personality.ts). Line breaks are handled separately. */
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Project instructions: the same sanitizer as the ✍️ custom personality (no control/bidi characters, none of
 * our own markers <<< >>> """ ``` [[ ]]), but single line breaks are kept so lists stay readable. Max 1,500.
 */
export function cleanInstructions(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(CONTROL_RE, "")
        .replace(/<<<|>>>|"""|```/g, "")
        .replace(/\[\[|\]\]/g, "")
        .replace(/[ \t\u00A0]+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
  return cut(s, PROJECT_LIMITS.instructions).trim();
}

/** Raw length the user typed (whitespace collapsed), for the "too long" check before cleaning. */
export const instructionsLength = (v: string) => chars(v.replace(/[ \t\u00A0]+/g, " ").replace(/\n+/g, "\n").trim());

const oneLine = (v: unknown) =>
  String(v ?? "")
    .replace(CONTROL_RE, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export type Clean<T> = { ok: true; value: T } | { ok: false; message: string };

export function cleanName(v: unknown): Clean<string> {
  const name = oneLine(v).replace(/\[\[|\]\]/g, "");
  if (!name) return { ok: false, message: "Give the project a name." };
  if (chars(name) > PROJECT_LIMITS.name) return { ok: false, message: `Project names can be up to ${PROJECT_LIMITS.name} characters.` };
  return { ok: true, value: name };
}

/** One emoji (or a couple of characters). Anything else → 📁. */
export function cleanEmoji(v: unknown): string {
  const e = oneLine(v);
  if (!e || chars(e) > 4 || /[A-Za-z0-9<>[\]{}]/.test(e)) return DEFAULT_PROJECT_EMOJI;
  return e;
}

const CMD_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const COMMAND_LABEL_MAX = 30;
export const COMMAND_PROMPT_MAX = 500;
export const newCommandId = () => "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function cleanCommands(input: unknown, max: number = PROJECT_LIMITS.commands): Clean<ProjectCommand[]> {
  if (!Array.isArray(input)) return { ok: false, message: "Something went wrong saving the commands." };
  if (input.length > max) return { ok: false, message: `A project can have up to ${max} commands.` };
  const out: ProjectCommand[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { ok: false, message: "Something went wrong saving the commands." };
    const r = raw as Record<string, unknown>;
    const label = oneLine(r.label);
    const prompt = String(r.prompt ?? "").replace(CONTROL_RE, "").replace(/\r\n?/g, "\n").trim();
    const template = typeof r.template_id === "string" && CMD_ID_RE.test(r.template_id) ? r.template_id : "";
    if (!label) return { ok: false, message: "Every command needs a name." };
    if (!prompt && !template) return { ok: false, message: `“${label}” needs something to ask Rosen.` };
    if (chars(label) > COMMAND_LABEL_MAX) return { ok: false, message: `Command names can be up to ${COMMAND_LABEL_MAX} characters.` };
    if (chars(prompt) > COMMAND_PROMPT_MAX) return { ok: false, message: `What a command asks can be up to ${COMMAND_PROMPT_MAX} characters.` };
    let id = typeof r.id === "string" && CMD_ID_RE.test(r.id) ? r.id : newCommandId();
    while (seen.has(id)) id = newCommandId();
    seen.add(id);
    out.push(template ? { id, label, prompt: "", template_id: template } : { id, label, prompt });
  }
  return { ok: true, value: out };
}

/** Reading back from Firestore: drop anything broken instead of failing. */
export function readCommands(stored: unknown): ProjectCommand[] {
  if (!Array.isArray(stored)) return [];
  const out: ProjectCommand[] = [];
  for (const c of stored.slice(0, PROJECT_LIMITS.commands)) {
    const r = cleanCommands([c]);
    if (r.ok && !out.some((x) => x.id === r.value[0].id)) out.push(r.value[0]);
  }
  return out;
}

export const MEMORY_ITEM_CHARS = 300;
export function readProjectMemory(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((s): s is string => typeof s === "string" && !!s.trim())
    .map((s) => s.trim())
    .slice(0, PROJECT_LIMITS.memory);
}

export function cleanNote(body: unknown): Clean<{ title: string; body: string }> {
  const b = (body || {}) as Record<string, unknown>;
  const title = oneLine(b.title);
  const text = String(b.body ?? "").replace(CONTROL_RE, "").replace(/\r\n?/g, "\n").trim();
  if (!title && !text) return { ok: false, message: "Write something in the note first." };
  if (chars(title) > PROJECT_LIMITS.noteTitle) return { ok: false, message: `Note titles can be up to ${PROJECT_LIMITS.noteTitle} characters.` };
  if (chars(text) > PROJECT_LIMITS.noteChars) return { ok: false, message: `Project notes can be up to ${PROJECT_LIMITS.noteChars.toLocaleString("en-US")} characters.` };
  return { ok: true, value: { title, body: text } };
}

/** A Firestore project doc → what the app shows. */
export function projectOut(id: string, d: Record<string, any>): Project {
  const name = cleanName(d.name);
  return {
    id,
    name: name.ok ? name.value : "Project",
    emoji: cleanEmoji(d.emoji),
    instructions: cleanInstructions(d.instructions),
    commands: readCommands(d.commands),
    memory: readProjectMemory(d.memory),
    updated_at: d.updated_at ? String(d.updated_at) : null,
  };
}

/** Project notes for Rosen: most recent first, cut to `budget` characters in total. */
export function projectNotesText(notes: { title: string; body: string }[], budget: number = PROJECT_LIMITS.notesInChat): { text: string; used: number } {
  let left = budget;
  const parts: string[] = [];
  for (const n of notes) {
    if (left <= 40) break;
    const head = n.title ? `## ${n.title}\n` : "";
    let piece = head + n.body;
    if (chars(piece) > left) piece = cut(piece, left - 12).trimEnd() + " …[cut]";
    parts.push(piece.replace(/\[\[/g, "[ ["));
    left -= chars(piece) + 2;
  }
  return { text: parts.join("\n\n"), used: parts.length };
}
