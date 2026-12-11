// 4.1w FastAsk — your own quick-ask buttons above the message box.
// Shared by the browser and the Worker (the Worker re-checks everything with cleanButtons()).

export interface FastAskButton {
  id: string;
  label: string; // shown on the chip, ≤ 30 characters (an emoji counts as part of it)
  prompt: string; // sent to Rosen as a normal message when tapped, ≤ 500 characters
}

export const MAX_BUTTONS = 8; // free; 4.3w Rosen Pro: 16 (limitsFor(pro).fastask in pro.ts)
export const MAX_BUTTONS_PRO = 16;
export const MAX_LABEL = 30;
export const MAX_PROMPT = 500;
/** Firestore: one small doc per user holding the whole ordered list (order = array order). */
export const FASTASK_DOC = (uid: string) => `users/${uid}/fastask/buttons`;

/** What everyone starts with (and what guests always see). Signed-in users can edit or delete them. */
export const STARTER_BUTTONS: FastAskButton[] = [
  { id: "starter-weather", label: "🌦️ Weather today", prompt: "What's the weather like today?" },
  { id: "starter-day", label: "📅 What's my day like?", prompt: "What's my day like? Go through my tasks and calendar for today." },
  { id: "starter-quiz", label: "🧠 Quiz me on something", prompt: "Quiz me on something interesting with a short interactive quiz." },
];

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
/** Count characters the way people see them (an emoji is one, not two). */
export const charLength = (s: string) => Array.from(s).length;
const tidy = (v: unknown) =>
  String(v ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();

export function newButtonId() {
  return "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export type CleanResult = { ok: true; value: FastAskButton[] } | { ok: false; message: string };

/** Validates a whole list (the save replaces the list). Labels are single-line; prompts may have line breaks. */
export function cleanButtons(input: unknown, max = MAX_BUTTONS): CleanResult {
  if (!Array.isArray(input)) return { ok: false, message: "Something went wrong saving your buttons." };
  if (input.length > max) return { ok: false, message: `You can have up to ${max} FastAsk buttons.` };
  const out: FastAskButton[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { ok: false, message: "Something went wrong saving your buttons." };
    const r = raw as Record<string, unknown>;
    const label = tidy(r.label).replace(/\s+/g, " ");
    const prompt = tidy(r.prompt);
    if (!label) return { ok: false, message: "Every button needs a name." };
    if (!prompt) return { ok: false, message: `“${label}” needs something to ask Rosen.` };
    if (charLength(label) > MAX_LABEL) return { ok: false, message: `Button names can be up to ${MAX_LABEL} characters.` };
    if (charLength(prompt) > MAX_PROMPT) return { ok: false, message: `What a button asks can be up to ${MAX_PROMPT} characters.` };
    let id = typeof r.id === "string" && ID_RE.test(r.id) ? r.id : newButtonId();
    while (seen.has(id)) id = newButtonId();
    seen.add(id);
    out.push({ id, label, prompt });
  }
  return { ok: true, value: out };
}

/** Reading back from Firestore: drop anything broken instead of failing the whole list. */
export function readButtons(stored: unknown, max = MAX_BUTTONS): FastAskButton[] {
  if (!Array.isArray(stored)) return [];
  const out: FastAskButton[] = [];
  for (const b of stored.slice(0, max)) {
    const c = cleanButtons([b]);
    if (c.ok && !out.some((x) => x.id === c.value[0].id)) out.push(c.value[0]);
  }
  return out;
}

/** Move one button up (-1) or down (+1). Returns the same array if it can't move. */
export function moveButton(list: FastAskButton[], index: number, dir: -1 | 1): FastAskButton[] {
  const to = index + dir;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const next = list.slice();
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}
