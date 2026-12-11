// 4.3w Rosen Pro Phase 2 — 🧩 Templates: reusable prompts with {placeholders}, e.g.
// "Summarise {topic} for a {grade} student". Fill in the blanks, then it's sent like a FastAsk tap
// (a normal user message; it never goes into the message box).
// Shared by the browser and the Worker (the Worker re-checks with cleanTemplates()).
//
// Firestore: ONE doc users/{uid}/templates/list { templates: [{id, name, text}], updated_at }.
// No doc → the starter templates (nothing is written until the user saves a change), like FastAsk.

export interface Template {
  id: string;
  name: string; // ≤ 40 characters
  text: string; // ≤ 1,000 characters, with up to 8 different {placeholders}
}

export const TEMPLATE_LIMITS = {
  templates: 30,
  name: 40,
  text: 1000,
  placeholders: 8,
  placeholderName: 30,
  value: 300,
} as const;

export const TEMPLATES_DOC = (uid: string) => `users/${uid}/templates/list`;

/** Starter templates (English; the app shows them translated while untouched — see TemplatesDialog). */
export const STARTER_TEMPLATES: Template[] = [
  { id: "starter-summary", name: "📚 Summarise a topic", text: "Summarise {topic} for a {grade} student in 5 short bullet points." },
  { id: "starter-quiz", name: "🧠 Quiz me", text: "Make a short interactive quiz with {number} questions about {topic}." },
  { id: "starter-explain", name: "💡 Explain simply", text: "Explain {concept} like I'm {age}, with one everyday example." },
  { id: "starter-plan", name: "📅 Study plan", text: "Make a study plan for {subject} before {date}, as a checklist I can tick." },
  { id: "starter-email", name: "✉️ Write an email", text: "Write a {tone} email to {person} about {subject}." },
  { id: "starter-translate", name: "🌍 Translate", text: "Translate this into {language}: {text}" },
];

/** {name}: letters (any alphabet), numbers, spaces, _ and -; 1–30 characters. */
const PH_RE = /\{([\p{L}\p{N} _-]{1,30})\}/gu;
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const chars = (s: string) => Array.from(s).length;

/** The different placeholders in a template, in order of first appearance (trimmed). */
export function placeholders(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text || "").matchAll(PH_RE)) {
    const name = m[1].trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export const newTemplateId = () => "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export type CleanTemplates = { ok: true; value: Template[] } | { ok: false; message: string };

export function cleanTemplates(input: unknown, max: number = TEMPLATE_LIMITS.templates): CleanTemplates {
  if (!Array.isArray(input)) return { ok: false, message: "Something went wrong saving your templates." };
  if (input.length > max) return { ok: false, message: `You can have up to ${max} templates.` };
  const out: Template[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return { ok: false, message: "Something went wrong saving your templates." };
    const r = raw as Record<string, unknown>;
    const name = String(r.name ?? "").replace(CONTROL_RE, "").replace(/\s+/g, " ").trim();
    const text = String(r.text ?? "").replace(CONTROL_RE, "").replace(/\r\n?/g, "\n").trim();
    if (!name) return { ok: false, message: "Every template needs a name." };
    if (!text) return { ok: false, message: `“${name}” needs some text.` };
    if (chars(name) > TEMPLATE_LIMITS.name) return { ok: false, message: `Template names can be up to ${TEMPLATE_LIMITS.name} characters.` };
    if (chars(text) > TEMPLATE_LIMITS.text) return { ok: false, message: `A template can be up to ${TEMPLATE_LIMITS.text} characters.` };
    if (placeholders(text).length > TEMPLATE_LIMITS.placeholders)
      return { ok: false, message: `A template can have up to ${TEMPLATE_LIMITS.placeholders} different {blanks}.` };
    let id = typeof r.id === "string" && ID_RE.test(r.id) ? r.id : newTemplateId();
    while (seen.has(id)) id = newTemplateId();
    seen.add(id);
    out.push({ id, name, text });
  }
  return { ok: true, value: out };
}

/** Reading back from Firestore: drop broken entries instead of failing. */
export function readTemplates(stored: unknown): Template[] {
  if (!Array.isArray(stored)) return [];
  const out: Template[] = [];
  for (const t of stored.slice(0, TEMPLATE_LIMITS.templates)) {
    const c = cleanTemplates([t]);
    if (c.ok && !out.some((x) => x.id === c.value[0].id)) out.push(c.value[0]);
  }
  return out;
}

export type FillResult = { ok: true; text: string } | { ok: false; missing: string[]; tooLong: string[] };

/** Puts the values into the blanks. Every blank needs a value (≤ 300 characters, single line). */
export function fillTemplate(text: string, values: Record<string, string>): FillResult {
  const names = placeholders(text);
  const clean: Record<string, string> = Object.create(null);
  const missing: string[] = [];
  const tooLong: string[] = [];
  for (const n of names) {
    const v = String(values[n] ?? "").replace(CONTROL_RE, "").replace(/\s+/g, " ").trim();
    if (!v) missing.push(n);
    else if (chars(v) > TEMPLATE_LIMITS.value) tooLong.push(n);
    clean[n] = v;
  }
  if (missing.length || tooLong.length) return { ok: false, missing, tooLong };
  const out = String(text).replace(PH_RE, (whole, name: string) => (Object.prototype.hasOwnProperty.call(clean, name.trim()) ? clean[name.trim()] : whole));
  return { ok: true, text: out.trim() };
}
