// Rosen 5.0w interactive chats: turns Rosen's [[ROSEN_X]]{json}[[/ROSEN_X]] blocks into safe, typed data.
// Pure code (no React, no DOM) so it can be tested on its own. Anything malformed stays plain text.
// Block formats are the Streamlit ones (CARD, TABLE, PROGRESS, QUIZ, TASK, CALENDAR_ACTION) plus
// CHECKLIST, CHART, DIAGRAM and EVENT (a shorter name for CALENDAR_ACTION).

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
export type Block = CardBlock | TableBlock | ProgressBlock | QuizBlock | ChecklistBlock | ChartBlock | DiagramBlock | TaskBlock | EventBlock;

export type Segment =
  | { type: "text"; text: string }
  | { type: "block"; block: Block; index: number } // index = position among all blocks in the reply (state key "b<index>")
  | { type: "pending" }; // a block that is still streaming in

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
};

const TAG_NAMES = Object.keys(TAGS);
// Every way a block can start ("[[ROSEN_QUIZ]]" or "[[QUIZ]]"), for holding back a half-streamed tag.
const TAG_STARTS = TAG_NAMES.flatMap((t) => [`[[ROSEN_${t}]]`, `[[${t}]]`]);
const OPEN_RE = /\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION)\]\]/;
const BLOCK_RE = /\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION)\]\]([\s\S]*?)\[\[\/(?:ROSEN_)?\1\]\]/g;
// A whole block wrapped in a ``` fence: unwrap it so it still renders.
const FENCED_RE = /```[a-zA-Z]*[ \t]*\n?\s*(\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION)\]\][\s\S]*?\[\[\/(?:ROSEN_)?\2\]\])\s*\n?```/g;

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
  }
  return null;
}

/** Turns one block's inner text into a typed block, or null when it isn't valid. */
export function parseBlock(tag: string, inner: string): Block | null {
  const kind = TAGS[tag];
  if (!kind) return null;
  try {
    const raw = stripJsonFence(inner);
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      data = JSON.parse(repairJsonBackslashes(raw)); // e.g. LaTeX like \frac or \lim inside a quiz
    }
    return validate(kind, data);
  } catch {
    return null;
  }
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

/** Splits a reply into text and blocks. While streaming, an unfinished block becomes a "pending" placeholder. */
export function parseReply(content: string, streaming = false): Segment[] {
  const text = String(content || "").replace(FENCED_RE, "$1");
  if (!/\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION)\]\]/.test(text) && !(streaming && /\[\[?[A-Z_]*$/.test(text))) return text ? [{ type: "text", text }] : [];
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
    const block = parseBlock(m[1], m[2]);
    if (block) out.push({ type: "block", block, index });
    else push(m[0]); // malformed: show it exactly as Rosen wrote it
    index++;
    last = m.index + m[0].length;
  }
  let tail = text.slice(last);
  if (!streaming) {
    // The reply ended without the closing tag (e.g. cut off at the token limit): still render it if the JSON is whole.
    const om = tail.match(OPEN_RE);
    if (om && om.index !== undefined) {
      const inner = tail.slice(om.index + om[0].length).trim();
      const block = parseBlock(om[1], inner);
      if (block) {
        push(tail.slice(0, om.index));
        out.push({ type: "block", block, index });
        tail = "";
      }
    }
  }
  if (streaming) {
    const open = tail.search(/\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION)\]\]/);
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
