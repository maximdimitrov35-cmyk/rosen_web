// Rosen 5.0w interactive chats: turns Rosen's [[ROSEN_X]]{json}[[/ROSEN_X]] blocks into safe, typed data.
// Pure code (no React, no DOM) so it can be tested on its own. Anything malformed stays plain text.
// Block formats are the Streamlit ones (CARD, TABLE, PROGRESS, QUIZ, TASK, CALENDAR_ACTION) plus
// CHECKLIST, CHART, DIAGRAM and EVENT (a shorter name for CALENDAR_ACTION), and FLASHCARDS (📚 Study Hub Phase 2).
import { cleanCard, type CardInput } from "./study";
import { parseCanvasBlock, type CanvasBlockData } from "./canvas";

export interface CardBlock { kind: "card"; title: string; body: string; metrics: { label: string; value: string }[] }
export interface TableBlock { kind: "table"; headers: string[]; rows: string[][] }
export interface ProgressBlock { kind: "progress"; label: string; value: number; max: number }
export interface QuizQuestion { question: string; options: string[]; answer: number; explanation: string }
export interface QuizBlock { kind: "quiz"; title: string; questions: QuizQuestion[] }
export interface ChecklistBlock { kind: "checklist"; title: string; items: string[] }
export interface ChartSeries { name: string; values: number[] }
export interface ChartBlock { kind: "chart"; type: "bar" | "line" | "pie"; title: string; labels: string[]; series: ChartSeries[]; unit: string }
export interface DiagramBlock { kind: "diagram"; title: string; steps: { label: string; note: string }[]; cycle: boolean }
export interface TaskBlock { kind: "task"; text: string; date: string; time: string; priority: "none" | "low" | "medium" | "high" }
export interface EventBlock {
  kind: "event";
  title: string;
  allDay: boolean;
  startDate: string; // YYYY-MM-DD (all-day, inclusive)
  endDate: string;
  start: string; // ISO with offset, or local "YYYY-MM-DDTHH:MM" (read as the browser's time)
  end: string;
  location: string;
  notes: string;
}
/** 📚 Phase 2: flashcards Rosen wrote in chat; nothing is saved until "Save as deck". */
export interface FlashcardsBlock { kind: "flashcards"; title: string; cards: CardInput[] }
export const FLASHCARDS_BLOCK_MAX = 40;
/** 📚 Phase 3: a study-plan preview the app (never the model) puts in chat; nothing is written until Accept. */
export interface StudyPlanBlock {
  kind: "studyplan";
  deckId: string;
  deck: string;
  emoji: string;
  examDate: string;
  examTitle: string;
  tz: string;
  minutes: number;
  perDay: 1 | 2;
  sessions: { start: string; end: string }[];
  unplaced: number;
}
/** 🖼️ Canvas Phase 1: a new Canvas, or anchored edits to the open one (raw text sections, not JSON — see canvas.ts). */
export interface CanvasBlock extends CanvasBlockData { kind: "canvas" }
export type Block = CardBlock | TableBlock | ProgressBlock | QuizBlock | ChecklistBlock | ChartBlock | DiagramBlock | TaskBlock | EventBlock | FlashcardsBlock | StudyPlanBlock | CanvasBlock;

export type Segment =
  | { type: "text"; text: string }
  | { type: "block"; block: Block; index: number } // index = position among all blocks in the reply (state key "b<index>")
  | { type: "pending" } // a block that is still streaming in
  | { type: "broken"; kind: Block["kind"]; raw: string; index: number }; // 12 Dec: a block that couldn't be read even after repair (never shown as raw tags)

/** Saved per-message state: checklist ticks, quiz answers (-1 = unanswered), "added" for task/event buttons. */
export type UiValue = number[] | string;
export type UiState = Record<string, UiValue>;

const TAGS: Record<string, Block["kind"]> = {
  CARD: "card",
  TABLE: "table",
  PROGRESS: "progress",
  QUIZ: "quiz",
  CHECKLIST: "checklist",
  CHART: "chart",
  DIAGRAM: "diagram",
  TASK: "task",
  EVENT: "event",
  CALENDAR_ACTION: "event",
  FLASHCARDS: "flashcards",
  STUDYPLAN: "studyplan",
  CANVAS: "canvas",
};

const TAG_NAMES = Object.keys(TAGS);
// Every way a block can start ("[[ROSEN_QUIZ]]" or "[[QUIZ]]"), for holding back a half-streamed tag.
const TAG_STARTS = TAG_NAMES.flatMap((t) => [`[[ROSEN_${t}]]`, `[[${t}]]`]);
const OPEN_RE = /\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\]/;
const BLOCK_RE = /\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\]([\s\S]*?)\[\[\/(?:ROSEN_)?\1\]\]/g;
// A whole block wrapped in a ``` fence: unwrap it so it still renders.
const FENCED_RE = /```[a-zA-Z]*[ \t]*\n?\s*(\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\][\s\S]*?\[\[\/(?:ROSEN_)?\2\]\])\s*\n?```/g;

const str = (v: unknown, max: number) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "");
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.replace(/[,%\s]/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DT_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const ZONED_DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function stripJsonFence(raw: string): string {
  let s = raw.trim();
  const m = s.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
  if (m) s = m[1].trim();
  return s;
}

function validate(kind: Block["kind"], d: any): Block | null {
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  switch (kind) {
    case "card": {
      const title = str(d.title, 120);
      const body = typeof d.body === "string" ? d.body.trim().slice(0, 1200) : "";
      const metrics = arr(d.metrics)
        .slice(0, 8)
        .map((m: any) => ({ label: str(m?.label, 60), value: str(m?.value, 60) }))
        .filter((m) => m.label || m.value);
      return title || body || metrics.length ? { kind, title, body, metrics } : null;
    }
    case "table": {
      const headers = arr(d.headers).slice(0, 12).map((h) => str(h, 80));
      const rows = arr(d.rows)
        .slice(0, 60)
        .filter(Array.isArray)
        .map((r) => (r as unknown[]).slice(0, 12).map((c) => str(c, 200)));
      if (!rows.length || (!headers.length && !rows.length)) return null;
      const cols = Math.max(headers.length, ...rows.map((r) => r.length));
      if (!cols) return null;
      return { kind, headers: headers.length ? [...headers, ...Array(Math.max(0, cols - headers.length)).fill("")] : [], rows: rows.map((r) => [...r, ...Array(cols - r.length).fill("")]) };
    }
    case "progress": {
      const value = num(d.value);
      const max = d.max === undefined ? 100 : num(d.max);
      if (value === null || max === null || max <= 0) return null;
      return { kind, label: str(d.label, 120), value: Math.min(Math.max(value, 0), max), max };
    }
    case "quiz": {
      const questions: QuizQuestion[] = [];
      for (const q of arr(d.questions).slice(0, 10)) {
        const qq = q as any;
        const question = str(qq?.question, 400);
        // Duplicate options (same text) are merged, so there is never "two right answers".
        const raw = arr(qq?.options).slice(0, 8).map((o) => str(o, 200));
        const options: string[] = [];
        for (const o of raw.filter(Boolean))
          if (!options.some((x) => x.toLowerCase() === o.toLowerCase()) && options.length < 6) options.push(o);
        if (!question || options.length < 2) continue; // skip a broken question, keep the rest
        let answer = -1;
        if (typeof qq.answer === "number" && Number.isInteger(qq.answer)) {
          const picked = raw[qq.answer]; // index into the options as Rosen wrote them (before merging duplicates)
          answer = picked ? options.findIndex((o) => o.toLowerCase() === picked.toLowerCase()) : -1;
        }
        else {
          const a = str(qq.answer, 200);
          answer = options.findIndex((o) => o === a);
          if (answer < 0) answer = options.findIndex((o) => o.toLowerCase() === a.toLowerCase());
          // "B" or "B) text" style answers
          if (answer < 0 && /^[A-H]$/i.test(a)) {
            const picked = raw[a.toUpperCase().charCodeAt(0) - 65];
            answer = picked ? options.findIndex((o) => o.toLowerCase() === picked.toLowerCase()) : -1;
          }
          if (answer < 0) answer = options.findIndex((o) => a && (o.toLowerCase().startsWith(a.toLowerCase()) || a.toLowerCase().endsWith(o.toLowerCase())));
        }
        if (answer < 0 || answer >= options.length) continue; // can't grade it: leave it out (never show the answer as text)
        questions.push({ question, options, answer, explanation: str(qq.explanation, 500) });
      }
      return questions.length ? { kind, title: str(d.title, 120) || "Quiz", questions } : null;
    }
    case "checklist": {
      const items = arr(d.items)
        .slice(0, 30)
        .map((i: any) => str(typeof i === "object" && i ? i.text ?? i.label : i, 240))
        .filter(Boolean);
      return items.length ? { kind, title: str(d.title, 120), items } : null;
    }
    case "chart": {
      const type = ["bar", "line", "pie"].includes(String(d.type)) ? (String(d.type) as ChartBlock["type"]) : "bar";
      const labels = arr(d.labels).slice(0, 24).map((l) => str(l, 40));
      let series: ChartSeries[] = arr(d.series)
        .slice(0, 4)
        .map((s: any, i) => ({ name: str(s?.name, 40) || (i ? `Series ${i + 1}` : ""), values: arr(s?.values).map(num) as (number | null)[] }))
        .map((s) => ({ name: s.name, values: s.values.slice(0, labels.length).map((v) => (v === null ? NaN : v)) }));
      if (!series.length && Array.isArray(d.values)) series = [{ name: "", values: arr(d.values).slice(0, labels.length).map((v) => num(v) ?? NaN) }];
      series = series.filter((s) => s.values.length > 0);
      if (labels.length < 1 || !series.length) return null;
      if (series.some((s) => s.values.some((v) => !Number.isFinite(v)))) return null;
      // A series shorter than the labels: chart only the labels every series has a value for.
      const n = Math.min(labels.length, ...series.map((s) => s.values.length));
      const lab = labels.slice(0, n);
      series = series.map((s) => ({ ...s, values: s.values.slice(0, n) }));
      let kindType = type;
      // A pie can't show negatives or an all-zero total: draw bars instead of failing.
      if (kindType === "pie" && (series[0].values.some((v) => v < 0) || series[0].values.reduce((a, b) => a + b, 0) <= 0)) kindType = "bar";
      if (kindType === "pie") series = series.slice(0, 1);
      return { kind, type: kindType, title: str(d.title, 120), labels: lab, series, unit: str(d.unit, 12) };
    }
    case "diagram": {
      const raw = arr(d.steps).length ? arr(d.steps) : arr(d.nodes);
      const steps = raw
        .slice(0, 12)
        .map((s: any) => (typeof s === "object" && s ? { label: str(s.label ?? s.text ?? s.title, 120), note: str(s.note ?? s.detail, 200) } : { label: str(s, 120), note: "" }))
        .filter((s) => s.label);
      return steps.length >= 2 ? { kind, title: str(d.title, 120), steps, cycle: d.cycle === true || d.type === "cycle" } : null;
    }
    case "task": {
      if (d.action !== undefined && d.action !== "create") return null; // complete/reopen aren't chat buttons
      const text = str(d.text ?? d.title, 200);
      if (!text) return null;
      const due = str(d.due ?? d.deadline, 40);
      let date = "";
      let time = "";
      if (due) {
        const lm = due.match(LOCAL_DT_RE);
        if (DATE_RE.test(due)) date = due;
        else if (lm) {
          date = lm[1];
          time = `${lm[2]}:${lm[3]}`;
        } else return null;
      }
      const p = String(d.priority || "none");
      return { kind, text, date, time, priority: (["none", "low", "medium", "high"].includes(p) ? p : "none") as TaskBlock["priority"] };
    }
    case "event": {
      if (d.action !== undefined && d.action !== "create") return null;
      const title = str(d.title, 120);
      if (!title) return null;
      const s = str(d.start ?? d.date ?? d.start_date, 40);
      const e = str(d.end ?? d.end_date, 40);
      const location = str(d.location, 200);
      const notes = typeof (d.notes ?? d.description) === "string" ? String(d.notes ?? d.description).trim().slice(0, 1000) : "";
      if (DATE_RE.test(s) && (d.all_day === true || d.allDay === true || !e || DATE_RE.test(e))) {
        const endDate = DATE_RE.test(e) && e >= s ? e : s;
        return { kind, title, allDay: true, startDate: s, endDate, start: "", end: "", location, notes };
      }
      const okDT = (v: string) => LOCAL_DT_RE.test(v) || ZONED_DT_RE.test(v);
      if (!okDT(s) || (e && !okDT(e))) return null;
      return { kind, title, allDay: false, startDate: "", endDate: "", start: s, end: e, location, notes };
    }
    case "flashcards": {
      const cards: CardInput[] = [];
      const seen = new Set<string>();
      for (const raw of arr(d.cards ?? d.flashcards).slice(0, 60)) {
        if (cards.length >= FLASHCARDS_BLOCK_MAX || !raw || typeof raw !== "object") continue;
        const r = raw as any;
        const fixed: any = { ...r, front: r.front ?? r.question ?? r.term, back: r.back ?? r.answer ?? r.definition ?? "" };
        if (fixed.type === "cloze" && !/\{\{c\d+::/.test(String(fixed.front || ""))) fixed.type = "basic";
        if (fixed.type === "mc" && typeof r.answer === "number" && Array.isArray(r.options)) fixed.back = r.options[r.answer];
        const c = cleanCard(fixed);
        if (!c.ok || seen.has(c.value.front.toLowerCase())) continue;
        seen.add(c.value.front.toLowerCase());
        cards.push(c.value);
      }
      if (!cards.length) return null;
      return { kind, title: str(d.title ?? d.deck ?? d.name, 60), cards };
    }
    case "studyplan": {
      const deckId = str(d.deck_id, 64);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(deckId)) return null;
      const sessions: { start: string; end: string }[] = [];
      for (const raw of arr(d.sessions).slice(0, 60)) {
        const r = (raw || {}) as any;
        const s = Date.parse(String(r.start || ""));
        const e = Date.parse(String(r.end || ""));
        if (Number.isFinite(s) && Number.isFinite(e) && e > s && e - s <= 4 * 3600_000) sessions.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });
      }
      if (!sessions.length) return null;
      const minutes = Math.round(Number(d.minutes));
      return {
        kind,
        deckId,
        deck: str(d.deck, 60) || "Deck",
        emoji: str(d.emoji, 16) || "📚",
        examDate: DATE_RE.test(str(d.exam_date, 10)) ? str(d.exam_date, 10) : "",
        examTitle: str(d.exam_title, 120),
        tz: str(d.tz, 64),
        minutes: Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 240) : 30,
        perDay: Number(d.per_day) === 2 ? 2 : 1,
        sessions,
        unplaced: Math.max(0, Math.round(Number(d.unplaced)) || 0),
      };
    }
  }
  return null;
}

/** Turns one block's inner text into a typed block, or null when it isn't valid. */
export function parseBlock(tag: string, inner: string): Block | null {
  const kind = TAGS[tag];
  if (!kind) return null;
  if (kind === "canvas") {
    const c = parseCanvasBlock(inner);
    return c ? { kind: "canvas", ...c } : null;
  }
  const raw = stripJsonFence(inner);
  // 1) as written, 2) LaTeX backslashes fixed, 3) 12 Dec: full repair of common model JSON slips
  // (unescaped inner quotes, raw line breaks, smart/single quotes, trailing commas, unquoted keys, odd spaces).
  for (const attempt of [() => raw, () => repairJsonBackslashes(raw), () => repairJson(raw)]) {
    let data: unknown;
    try {
      data = JSON.parse(attempt());
    } catch {
      continue;
    }
    return validate(kind, data);
  }
  return null;
}

/** 12 Dec: last resort for a block whose JSON can't be repaired: pull out the plain strings we can trust. */
export function salvageBlock(tag: string, inner: string): Block | null {
  const kind = TAGS[tag];
  if (kind !== "checklist" && kind !== "diagram" && kind !== "card") return null; // quizzes/dates/numbers: too risky to guess
  const src = stripJsonFence(inner);
  const unq = (v: string) => v.replace(/\\n/g, " ").replace(/\\(["'`\\/])/g, "$1").replace(/\\t/g, " ");
  const Q = `["\u201c\u201d]`;
  const pairs: [string, string][] = [];
  const pairRe = new RegExp(`["'\u201c\u201d]?([A-Za-z_]+)["'\u201c\u201d]?\\s*:\\s*${Q}((?:\\\\.|[^"\u201c\u201d\\\\])*)${Q}`, "g");
  for (let m = pairRe.exec(src); m; m = pairRe.exec(src)) pairs.push([m[1].toLowerCase(), unq(m[2])]);
  const get = (k: string) => pairs.find((p) => p[0] === k)?.[1] ?? "";
  if (kind === "checklist") {
    const at = src.search(/["'\u201c\u201d]?items["'\u201c\u201d]?\s*:\s*\[/);
    if (at < 0) return null;
    const body = src.slice(src.indexOf("[", at) + 1);
    const end = body.search(/["\u201c\u201d]\s*\]/); // the list ends at the first quote-then-]
    const list = end >= 0 ? body.slice(0, end + 1) : body;
    const items: string[] = [];
    const itemRe = new RegExp(`${Q}((?:\\\\.|[^"\u201c\u201d\\\\])*)${Q}`, "g");
    for (let m = itemRe.exec(list); m; m = itemRe.exec(list)) if (m[1].trim()) items.push(unq(m[1]));
    return validate(kind, { title: get("title"), items });
  }
  if (kind === "diagram") {
    const steps: { label: string; note: string }[] = [];
    for (const [k, v] of pairs) {
      if (k === "label" || k === "text") steps.push({ label: v, note: "" });
      else if ((k === "note" || k === "detail") && steps.length) steps[steps.length - 1].note = v;
    }
    return validate(kind, { title: get("title"), steps, cycle: /["']?cycle["']?\s*:\s*true/.test(src) });
  }
  return validate(kind, { title: get("title"), body: get("body") });
}

/** Characters that look like spaces but aren't JSON whitespace (models sometimes put them between tokens). */
const ODD_SPACE = /[\u00a0\u1680\u2000-\u200b\u202f\u205f\u2060\u3000\ufeff]/;
const SMART_Q = /[\u201c\u201d\u201e]/;

/** Emits a backslash escape found inside a string, the same way repairJsonBackslashes does (+ \` and \' dropped). */
function fixEscape(n: string, rest: string): string {
  if (n === "`" || n === "'") return n; // not JSON escapes: keep the character, drop the backslash
  let keep = false;
  if (n === '"' || n === "\\" || n === "/") keep = true;
  else if (n === "u") keep = /^[0-9a-fA-F]{4}/.test(rest);
  else if (n === "n") keep = !LATEX_AFTER_N.test(rest);
  else if (n === "b" || n === "f" || n === "r" || n === "t") keep = !/^[a-zA-Z]/.test(rest);
  return keep ? "\\" + n : "\\\\" + n;
}

/**
 * 12 Dec: repairs the JSON slips models make inside [[ROSEN_X]] blocks. Never evaluates anything — it only
 * rewrites characters so JSON.parse can read it:
 * - a " inside a string that isn't followed by , : } ] (or the end) is an inner quote → \"
 * - raw line breaks / tabs / control characters inside strings → \n, \t, space
 * - “smart” or 'single' quotes used as string delimiters → "
 * - trailing commas, unquoted keys, True/False/None, odd Unicode spaces between tokens
 * - LaTeX backslashes (as repairJsonBackslashes) and \` / \' escapes
 */
export function repairJson(src: string): string {
  const s = String(src || "");
  let out = "";
  let inStr = false;
  let close: '"' | "'" | "smart" = '"';
  const prevSig = () => out.replace(/\s+$/, "").slice(-1);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inStr) {
      if (c === '"' || c === "'" || SMART_Q.test(c)) {
        inStr = true;
        close = c === '"' ? '"' : c === "'" ? "'" : "smart";
        out += '"';
        continue;
      }
      if (ODD_SPACE.test(c)) {
        out += " ";
        continue;
      }
      if (c === ",") {
        if (/^[\s\u00a0\u202f\ufeff]*[}\]]/.test(s.slice(i + 1))) continue; // trailing comma
        out += c;
        continue;
      }
      if (/[A-Za-z_$]/.test(c) && !/[\w$]/.test(s[i - 1] || "")) {
        const rest = s.slice(i);
        const key = rest.match(/^([A-Za-z_$][\w$]*)\s*:/);
        if (key && (prevSig() === "{" || prevSig() === ",")) {
          out += `"${key[1]}"`;
          i += key[1].length - 1;
          continue;
        }
        const lit = rest.match(/^(True|False|None|undefined)(?![\w$])/);
        if (lit) {
          out += lit[1] === "True" ? "true" : lit[1] === "False" ? "false" : "null";
          i += lit[1].length - 1;
          continue;
        }
      }
      out += c;
      continue;
    }
    // inside a string
    if (c === "\\") {
      const n = s[i + 1] ?? "";
      if (n === "" || n < " ") {
        out += "\\\\"; // a lone backslash before a line break / the end: keep it as text
        continue;
      }
      if (close === "'" && n === "'") out += "'";
      else out += fixEscape(n, s.slice(i + 2));
      i++;
      continue;
    }
    const isEnd = close === '"' ? c === '"' : close === "'" ? c === "'" : SMART_Q.test(c) || c === '"';
    if (isEnd) {
      const rest = s.slice(i + 1);
      const m = rest.match(/^[\s\u00a0\u202f]*([,:}\]]|$)/);
      let ends = Boolean(m);
      if (m && m[1] === ",") {
        // "Hello", she said" — a comma followed by prose is still inside the string
        const after = rest.slice(m[0].length);
        ends = /^[\s\u00a0\u202f]*(["'\u201c\u201d{[\]}\-0-9]|true\b|false\b|null\b|[A-Za-z_$][\w$]*\s*:|$)/.test(after);
      }
      if (ends) {
        inStr = false;
        out += '"';
        continue;
      }
      out += c === '"' ? '\\"' : c; // an inner quote: keep it as text
      continue;
    }
    if (c === '"') out += '\\"';
    else if (c === "\n") out += "\\n";
    else if (c === "\r") continue;
    else if (c === "\t") out += "\\t";
    else if (c < " ") out += " ";
    else out += c;
  }
  if (inStr) out += '"';
  return out;
}

const LATEX_AFTER_N = /^(?:eq|abla|u\b|ot|eg|less|gtr|i\b|leq|geq)/;

/**
 * Models often write LaTeX (\\frac, \\lim, \\int, \\to…) inside JSON strings with single backslashes,
 * which is invalid JSON. Inside strings, keep real escapes and double the backslash of anything that looks like LaTeX.
 */
export function repairJsonBackslashes(src: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (!inStr) {
      if (c === '"') inStr = true;
      out += c;
      continue;
    }
    if (c === '"') {
      inStr = false;
      out += c;
      continue;
    }
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = src[i + 1] ?? "";
    const rest = src.slice(i + 2);
    let keep = false;
    if (n === '"' || n === "\\" || n === "/") keep = true;
    else if (n === "u") keep = /^[0-9a-fA-F]{4}/.test(rest);
    else if (n === "n") keep = !LATEX_AFTER_N.test(rest);
    else if (n === "b" || n === "f" || n === "r" || n === "t") keep = !/^[a-zA-Z]/.test(rest);
    if (keep) {
      out += c + n;
      i++;
    } else out += "\\\\";
  }
  return out;
}

const TAG_ALT = "CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR\\\\?_ACTION|FLASHCARDS|STUDYPLAN|CANVAS";
const ZW = "[\\u200b\\u200c\\u2060\\ufeff]*";
// [[ROSEN_X]] the way models sometimes mangle it: \[\[ROSEN_X\]\] (Markdown-escaped), ROSEN\_X, lower case,
// spaces or zero-width characters inside the brackets.
const LOOSE_TAG_RE = new RegExp(`\\\\?\\[${ZW}\\\\?\\[${ZW}\\s*(\\/?)${ZW}(?:ROSEN\\\\?_)?(${TAG_ALT})${ZW}\\s*\\\\?\\]${ZW}\\\\?\\]`, "g");
// Lower case only counts with the rosen_ prefix, so wiki-style [[task]] in normal text is left alone.
const LOWER_TAG_RE = new RegExp(`\\[\\[(\\/?)rosen\\\\?_(${TAG_ALT})\\]\\]`, "gi");
const TICKED_BLOCK_RE = /`(\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\][\s\S]*?\[\[\/(?:ROSEN_)?\2\]\])`/g;
const TICKED_TAG_RE = /`+(\[\[\/?ROSEN_(?:CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\])`+/g;

/** 12 Dec: puts mangled block tags back into the exact [[ROSEN_X]] / [[/ROSEN_X]] form. */
export function normalizeTags(content: string): string {
  return String(content || "")
    .replace(LOOSE_TAG_RE, (_m, slash: string, tag: string) => `[[${slash}ROSEN_${tag.replace("\\", "")}]]`)
    .replace(LOWER_TAG_RE, (_m, slash: string, tag: string) => `[[${slash}ROSEN_${tag.toUpperCase().replace("\\", "")}]]`)
    .replace(TICKED_BLOCK_RE, "$1")
    .replace(TICKED_TAG_RE, "$1");
}

/** Splits a reply into text and blocks. While streaming, an unfinished block becomes a "pending" placeholder. */
export function parseReply(content: string, streaming = false): Segment[] {
  const text = normalizeTags(content).replace(FENCED_RE, "$1");
  if (!/\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\]/.test(text) && !(streaming && /\[\[?[A-Z_]*$/.test(text))) return text ? [{ type: "text", text }] : [];
  const out: Segment[] = [];
  let last = 0;
  let index = 0;
  const push = (t: string) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && prev.type === "text") prev.text += t;
    else out.push({ type: "text", text: t });
  };
  BLOCK_RE.lastIndex = 0;
  for (let m = BLOCK_RE.exec(text); m; m = BLOCK_RE.exec(text)) {
    push(text.slice(last, m.index));
    const block = parseBlock(m[1], m[2]) ?? salvageBlock(m[1], m[2]);
    if (block) out.push({ type: "block", block, index });
    else out.push({ type: "broken", kind: TAGS[m[1]], raw: m[0], index }); // 12 Dec: never show raw [[ROSEN_…]] JSON
    index++;
    last = m.index + m[0].length;
  }
  let tail = text.slice(last);
  if (!streaming) {
    // The reply ended without the closing tag (e.g. cut off at the token limit): still render it if the JSON is whole.
    const om = tail.match(OPEN_RE);
    if (om && om.index !== undefined) {
      // A stray/mismatched closing tag at the end (e.g. [[/ROSEN_TABLE]] after a CARD) is dropped first.
      const inner = tail.slice(om.index + om[0].length).replace(/\[\[\/(?:ROSEN_)?[A-Z_]+\]\]\s*$/, "").trim();
      const block = parseBlock(om[1], inner) ?? salvageBlock(om[1], inner);
      push(tail.slice(0, om.index));
      if (block) out.push({ type: "block", block, index });
      else out.push({ type: "broken", kind: TAGS[om[1]], raw: tail.slice(om.index), index });
      tail = "";
    }
  }
  if (streaming) {
    const open = tail.search(/\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\]/);
    if (open >= 0) {
      push(tail.slice(0, open).replace(/`{3}[a-zA-Z]*\s*$/, ""));
      out.push({ type: "pending" });
      tail = "";
    } else {
      // "[[ROS" at the very end might be the start of a block: hold it back for a moment.
      const partial = tail.match(/\[\[?[A-Z_]*$/);
      if (partial && TAG_STARTS.some((t) => t.startsWith(partial[0]))) tail = tail.slice(0, partial.index);
    }
  }
  push(tail);
  // Trim blank-only text between blocks so spacing stays tidy.
  return out.filter((s) => s.type !== "text" || s.text.trim() !== "");
}

/** Server-side check for a saved state value (kept here so the Worker and tests share it). */
export function cleanUiValue(v: unknown): UiValue | null {
  if (v === "added") return "added";
  if (Array.isArray(v) && v.length <= 60 && v.every((n) => Number.isInteger(n) && n >= -1 && n <= 99)) return v as number[];
  return null;
}
export const UI_KEY_RE = /^b\d{1,2}$/;
