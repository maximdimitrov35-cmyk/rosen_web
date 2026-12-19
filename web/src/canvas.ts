import { cleanSketchContent } from "./sketch";
// 🖼️ Rosen Canvas (Phase 1) — shared by the browser and the Worker. Pure code: no React, no DOM, no network.
//
// A Canvas is one document (📝 Markdown) or one piece of code (💻) that sits next to the chat. Rosen changes it with
// ANCHORED PATCHES: "find this exact text → replace it with that". If the text Rosen copied isn't in the Canvas any more
// (the user typed meanwhile), the edit is refused — it never silently overwrites the user's words.
//
// Firestore:
//   users/{uid}/canvases/{id}            { title, kind, lang, content, chars, created_at, updated_at, last_version_at }
//   users/{uid}/canvases/{id}/versions/{v} { content, title, reason, chars, created_at }   (last N kept, N by plan)
// Canvas never reads Notes or Finances. "Save to Notes" writes a NORMAL note only when the user taps it.

// 🎨 Phase 4 adds "sketch": a drawing board saved as vector strokes (see src/sketch.ts). Rosen never writes sketches.
export type CanvasKind = "doc" | "code" | "sketch";
export const isCanvasKind = (v: unknown): v is CanvasKind => v === "doc" || v === "code" || v === "sketch";
/** Kinds Rosen can create or edit through a [[ROSEN_CANVAS]] block (text only). */
export type TextCanvasKind = "doc" | "code";

export interface CanvasLimits {
  canvases: number; // how many a user can have
  chars: number; // characters in one canvas
  versions: number; // saved versions kept per canvas
  sketchBytes: number; // 🎨 size of one sketch (its saved JSON), always under CANVAS_MAX_BYTES
}
// Max hasn't picked final numbers yet (19 Dec 2026): these are the plan's defaults ("Free small caps, Pro more").
// Sketches count toward the same canvas number. A normal page of handwriting is roughly 20–80 KB of strokes.
export const CANVAS_FREE: CanvasLimits = { canvases: 5, chars: 20_000, versions: 5, sketchBytes: 250_000 };
export const CANVAS_PRO: CanvasLimits = { canvases: 50, chars: 100_000, versions: 30, sketchBytes: 850_000 };
export const canvasLimitsFor = (pro: boolean): CanvasLimits => (pro ? CANVAS_PRO : CANVAS_FREE);
/** Hard ceiling for one Firestore doc (1 MiB): content is also checked in bytes. */
export const CANVAS_MAX_BYTES = 900_000;
export const CANVAS_TITLE_MAX = 80;
export const CANVAS_LANG_MAX = 24;
export const CANVAS_EDITS_MAX = 20; // find/replace pairs in one Rosen edit
export const CANVAS_COLLECTION = "canvases";
export const CANVAS_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** An automatic version is saved on autosave at most this often (plus one before every accepted Rosen edit). */
export const AUTO_VERSION_EVERY_MS = 10 * 60_000;

/** Languages offered for 💻 code (any short label is accepted too). */
export const CODE_LANGS = ["python", "javascript", "typescript", "html", "css", "java", "c", "cpp", "csharp", "go", "rust", "sql", "json", "bash", "text"];
const LANG_EXT: Record<string, string> = {
  python: "py", javascript: "js", typescript: "ts", html: "html", css: "css", java: "java", c: "c", cpp: "cpp", csharp: "cs",
  go: "go", rust: "rs", sql: "sql", json: "json", bash: "sh", text: "txt", ruby: "rb", php: "php", kotlin: "kt", swift: "swift",
};

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
const chars = (s: string) => s.length;
export const utf8Bytes = (s: string) => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
};

export const cleanTitle = (v: unknown) =>
  String(typeof v === "string" ? v : "")
    .replace(CONTROL_RE, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, CANVAS_TITLE_MAX);

export function cleanLang(v: unknown): string {
  const s = String(typeof v === "string" ? v : "")
    .toLowerCase()
    .trim()
    .replace(/^(c\+\+)$/, "cpp")
    .replace(/^(c#)$/, "csharp")
    .replace(/^(js)$/, "javascript")
    .replace(/^(ts)$/, "typescript")
    .replace(/^(py)$/, "python")
    .replace(/^(sh|shell)$/, "bash");
  return s.replace(/[^a-z0-9+#._-]/g, "").slice(0, CANVAS_LANG_MAX);
}

/** Line endings → \n, stray control characters out (tabs and newlines kept). */
export const cleanContent = (v: unknown) => String(typeof v === "string" ? v : "").replace(/\r\n?/g, "\n").replace(CONTROL_RE, "");

export type CleanResult<T> = { ok: true; value: T } | { ok: false; message: string; code?: "too_long" | "bad" };

export interface CanvasFields {
  title: string;
  kind: CanvasKind;
  lang: string;
  content: string;
}

/** Checks a new canvas (POST). `maxChars` comes from the user's plan. */
export function cleanCanvasInput(body: any, maxChars: number, maxSketchBytes: number = CANVAS_FREE.sketchBytes): CleanResult<CanvasFields> {
  const kind: CanvasKind = isCanvasKind(body?.kind) ? body.kind : "doc";
  if (kind === "sketch") {
    const sk = cleanSketchContent(body?.content, Math.min(maxSketchBytes, CANVAS_MAX_BYTES));
    if (!sk.ok) return { ok: false, code: sk.code === "too_big" ? "too_long" : "bad", message: sk.message };
    return { ok: true, value: { title: cleanTitle(body?.title) || "Untitled sketch", kind, lang: "", content: sk.json } };
  }
  const content = cleanContent(body?.content);
  const title = cleanTitle(body?.title) || guessTitle(content, kind);
  if (chars(content) > maxChars) return { ok: false, code: "too_long", message: `A Canvas can hold up to ${maxChars.toLocaleString("en-US")} characters.` };
  if (utf8Bytes(content) > CANVAS_MAX_BYTES) return { ok: false, code: "too_long", message: "That Canvas is too big to save." };
  return { ok: true, value: { title, kind, lang: kind === "code" ? cleanLang(body?.lang) || "text" : "", content } };
}

/** A title from the first heading / line when none was given. */
export function guessTitle(content: string, kind: CanvasKind): string {
  if (kind === "sketch") return "Untitled sketch";
  const first = content.split("\n").map((l) => l.trim()).find(Boolean) || "";
  const t = first.replace(/^#{1,6}\s+/, "").replace(/^(\/\/|#|--|\/\*+|\*)\s*/, "").replace(/[*_`]/g, "").trim();
  return cleanTitle(t).slice(0, 60) || (kind === "code" ? "Untitled code" : "Untitled document");
}

/** File name for ⬇️ Export: "Cells study guide.md", "bubble sort.py". */
export function exportName(title: string, kind: CanvasKind, lang: string, as: "md" | "txt" | "code" | "png" = kind === "code" ? "code" : kind === "sketch" ? "png" : "md"): string {
  const base = (cleanTitle(title) || "canvas").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "canvas";
  const ext = as === "code" ? LANG_EXT[cleanLang(lang)] || "txt" : as;
  return `${base}.${ext}`;
}

// ---------------------------------------------------------------- the patch engine

export interface CanvasEdit {
  find: string; // exact text copied from the canvas ("" = add at the end)
  replace: string;
}
export interface Range {
  start: number;
  end: number;
}
export type ApplyResult =
  | { ok: true; text: string; ranges: Range[] }
  | { ok: false; reason: "anchor_missing" | "anchor_ambiguous" | "overlap" | "too_long" | "empty"; index: number };

function allIndexes(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle); i >= 0 && out.length < 50; i = hay.indexOf(needle, i + 1)) out.push(i);
  return out;
}

/**
 * Applies Rosen's edits to the CURRENT text. Every `find` must appear in the text exactly (line endings aside).
 * - not found → refused (the user changed that part since Rosen read it): nothing is applied.
 * - found more than once → the copy inside the user's selection wins; otherwise refused as ambiguous.
 * - all edits are located first, on the original text, then applied together (so they can't shift each other).
 * Returns the new text and the ranges in the NEW text that changed (for the highlight).
 */
export function applyEdits(text: string, edits: CanvasEdit[], opts: { selection?: Range | null; maxChars?: number } = {}): ApplyResult {
  const src = cleanContent(text);
  if (!edits.length) return { ok: false, reason: "empty", index: 0 };
  const located: { start: number; end: number; replace: string; i: number }[] = [];
  for (let i = 0; i < edits.length; i++) {
    const find = cleanContent(edits[i].find);
    const replace = cleanContent(edits[i].replace);
    if (!find) {
      // "add at the end": one blank line between, unless the text is empty
      const sep = !src ? "" : src.endsWith("\n\n") ? "" : src.endsWith("\n") ? "\n" : "\n\n";
      located.push({ start: src.length, end: src.length, replace: sep + replace, i });
      continue;
    }
    const hits = allIndexes(src, find);
    let at = -1;
    if (hits.length === 1) at = hits[0];
    else if (hits.length > 1 && opts.selection) {
      const inSel = hits.filter((h) => h >= opts.selection!.start && h + find.length <= opts.selection!.end);
      if (inSel.length === 1) at = inSel[0];
      else return { ok: false, reason: "anchor_ambiguous", index: i };
    } else if (hits.length > 1) return { ok: false, reason: "anchor_ambiguous", index: i };
    if (at < 0) return { ok: false, reason: "anchor_missing", index: i };
    located.push({ start: at, end: at + find.length, replace, i });
  }
  located.sort((a, b) => a.start - b.start || a.i - b.i);
  for (let k = 1; k < located.length; k++) {
    if (located[k].start < located[k - 1].end) return { ok: false, reason: "overlap", index: located[k].i };
  }
  let out = "";
  let last = 0;
  const ranges: Range[] = [];
  for (const l of located) {
    out += src.slice(last, l.start);
    const start = out.length;
    out += l.replace;
    if (l.replace) ranges.push({ start, end: out.length });
    last = l.end;
  }
  out += src.slice(last);
  if (opts.maxChars && out.length > opts.maxChars) return { ok: false, reason: "too_long", index: 0 };
  return { ok: true, text: out, ranges };
}

/** Ranges that changed between two whole texts (for a rewrite): one range around the changed middle. */
export function changedRange(before: string, after: string): Range[] {
  if (before === after) return [];
  let s = 0;
  while (s < before.length && s < after.length && before[s] === after[s]) s++;
  let e = 0;
  while (e < before.length - s && e < after.length - s && before[before.length - 1 - e] === after[after.length - 1 - e]) e++;
  return after.length - e > s ? [{ start: s, end: after.length - e }] : [];
}

/** Splits text into plain / marked pieces for drawing the highlight (ranges must be sorted, non-overlapping). */
export function highlightPieces(text: string, ranges: Range[]): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let last = 0;
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const s = Math.max(last, Math.min(r.start, text.length));
    const e = Math.max(s, Math.min(r.end, text.length));
    if (s > last) out.push({ text: text.slice(last, s), mark: false });
    if (e > s) out.push({ text: text.slice(s, e), mark: true });
    last = e;
  }
  if (last < text.length) out.push({ text: text.slice(last), mark: false });
  return out;
}

/** Line diff for the preview of a whole rewrite (LCS; big inputs fall back to "all removed / all added"). */
export function lineDiff(before: string, after: string): { type: "same" | "del" | "add"; text: string }[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 1_500_000) return [...a.map((t) => ({ type: "del" as const, text: t })), ...b.map((t) => ({ type: "add" as const, text: t }))];
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { type: "same" | "del" | "add"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ type: "del", text: a[i++] });
    else out.push({ type: "add", text: b[j++] });
  }
  while (i < n) out.push({ type: "del", text: a[i++] });
  while (j < m) out.push({ type: "add", text: b[j++] });
  return out;
}

// ---------------------------------------------------------------- the [[ROSEN_CANVAS]] block
//
// JSON for the small header, then raw text sections, so Markdown and code never need JSON escaping:
//   [[ROSEN_CANVAS]]
//   {"action":"create","kind":"doc","title":"Cells study guide"}
//   <<<<<<< CONTENT
//   # Cells …
//   >>>>>>> END
//   [[/ROSEN_CANVAS]]
//
//   [[ROSEN_CANVAS]]
//   {"action":"edit","canvas":"<id>","summary":"Shorter intro"}
//   <<<<<<< FIND
//   exact old text
//   =======
//   new text
//   >>>>>>> REPLACE
//   [[/ROSEN_CANVAS]]

export interface CanvasBlockData {
  action: "create" | "edit" | "rewrite";
  canvasId: string; // "" when Rosen didn't say which (= the open one)
  title: string;
  docKind: TextCanvasKind; // 📝 doc or 💻 code ("kind" is the block kind); Rosen never writes sketches
  lang: string;
  summary: string;
  content: string; // create / rewrite
  edits: CanvasEdit[]; // edit
}

const SECTION_RE = /<{5,9}\s*(CONTENT|FIND)[^\n]*\n([\s\S]*?)\n?(?:={5,9}[^\n]*\n([\s\S]*?)\n?)?>{5,9}\s*(END|REPLACE)?[^\n]*/g;

export function parseCanvasBlock(inner: string): CanvasBlockData | null {
  const raw = String(inner || "").replace(/\r\n?/g, "\n");
  const firstSection = raw.search(/<{5,9}\s*(CONTENT|FIND)/);
  const headSrc = (firstSection >= 0 ? raw.slice(0, firstSection) : raw).trim().replace(/^```[a-z]*\s*|\s*```$/g, "");
  let head: any = {};
  const jm = headSrc.match(/\{[\s\S]*\}/);
  if (jm) {
    try {
      head = JSON.parse(jm[0]);
    } catch {
      head = {};
    }
  }
  if (!head || typeof head !== "object" || Array.isArray(head)) head = {};
  let content = "";
  const edits: CanvasEdit[] = [];
  SECTION_RE.lastIndex = 0;
  for (let m = SECTION_RE.exec(raw); m; m = SECTION_RE.exec(raw)) {
    if (m[1] === "CONTENT") content = cleanContent(m[2]);
    else if (edits.length < CANVAS_EDITS_MAX) edits.push({ find: cleanContent(m[2]), replace: cleanContent(m[3] ?? "") });
  }
  // JSON-only fallback: {"content":"…"} or {"edits":[{"find","replace"}]}
  if (!content && typeof head.content === "string") content = cleanContent(head.content);
  if (!edits.length && Array.isArray(head.edits)) {
    for (const e of head.edits.slice(0, CANVAS_EDITS_MAX)) {
      if (e && typeof e === "object" && typeof (e.find ?? e.old) === "string") edits.push({ find: cleanContent(e.find ?? e.old), replace: cleanContent(typeof (e.replace ?? e.new) === "string" ? e.replace ?? e.new : "") });
    }
  }
  let action: CanvasBlockData["action"] = head.action === "edit" || head.action === "rewrite" || head.action === "create" ? head.action : edits.length ? "edit" : "create";
  if (action === "edit" && !edits.length) action = content ? "rewrite" : action;
  if ((action === "create" || action === "rewrite") && !content) return null;
  if (action === "edit" && !edits.length) return null;
  const kind: TextCanvasKind = head.kind === "code" || head.kind === "doc" ? head.kind : head.lang || head.language ? "code" : "doc";
  const id = String(head.canvas ?? head.canvas_id ?? head.id ?? "");
  return {
    action,
    canvasId: CANVAS_ID_RE.test(id) ? id : "",
    title: cleanTitle(head.title) || (action === "create" ? guessTitle(content, kind) : ""),
    docKind: kind,
    lang: kind === "code" ? cleanLang(head.lang ?? head.language) || "text" : "",
    summary: cleanTitle(head.summary ?? head.note ?? ""),
    content,
    edits,
  };
}

// ---------------------------------------------------------------- what Rosen sees of an open Canvas

/** Up to this many characters, Rosen gets the whole Canvas; beyond it, an outline + the selection (Groq allows ~8K tokens/min). */
export const CONTEXT_FULL_MAX = 6000;
export const CONTEXT_MAX = 7000;
export const SELECTION_MAX = 3000;

export interface CanvasContext {
  id: string;
  title: string;
  kind: CanvasKind;
  lang: string;
  text: string; // the whole canvas, or a trimmed view (outline + selection + start/end)
  trimmed: boolean;
  selection: string; // what the user highlighted ("" = nothing)
  chars: number; // full length
}

const CODE_SIG_RE = /^\s*(?:export\s+)?(?:async\s+)?(?:def |class |function |fn |func |public |private |protected |static |interface |type |struct |enum |impl |const \w+\s*=\s*(?:async\s*)?\(|let \w+\s*=\s*\(|@\w+)/;

/** Headings (doc) or function/class lines (code), numbered, so Rosen knows the shape of a long Canvas. */
export function outlineOf(text: string, kind: CanvasKind, max = 2000): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const hit = kind === "doc" ? /^#{1,6}\s+\S/.test(l) : CODE_SIG_RE.test(l);
    if (!hit) continue;
    const row = `L${i + 1}: ${l.trim().slice(0, 120)}`;
    if (used + row.length > max) {
      out.push("…");
      break;
    }
    out.push(row);
    used += row.length + 1;
  }
  return out.join("\n");
}

/** Builds what goes with a chat message while a Canvas is open. */
export function buildCanvasContext(c: { id: string; title: string; kind: CanvasKind; lang: string; content: string }, sel?: Range | null): CanvasContext {
  const text = cleanContent(c.content);
  const s = sel && sel.end > sel.start ? text.slice(Math.max(0, sel.start), Math.min(text.length, sel.end)) : "";
  const selection = s.length > SELECTION_MAX ? s.slice(0, SELECTION_MAX) : s;
  if (text.length <= CONTEXT_FULL_MAX) return { id: c.id, title: c.title, kind: c.kind, lang: c.lang, text, trimmed: false, selection, chars: text.length };
  const parts: string[] = [];
  const outline = outlineOf(text, c.kind, 1500);
  if (outline) parts.push(`[Outline]\n${outline}`);
  let room = CONTEXT_MAX - outline.length - selection.length - 200;
  if (selection && sel) {
    // a little around the selection, so FIND can include it
    const before = text.slice(Math.max(0, sel.start - 400), sel.start);
    const after = text.slice(sel.end, sel.end + 400);
    parts.push(`[Around the selection]\n${before}${selection}${after}`);
    room -= before.length + after.length;
  }
  if (room > 400) {
    const head = Math.floor(room * 0.65);
    parts.push(`[Start]\n${text.slice(0, head)}`);
    parts.push(`[End]\n${text.slice(text.length - (room - head))}`);
  }
  return { id: c.id, title: c.title, kind: c.kind, lang: c.lang, text: parts.join("\n\n").slice(0, CONTEXT_MAX), trimmed: true, selection, chars: text.length };
}

/** Server-side check of the context the browser sent (never trusted for size). */
export function cleanCanvasContext(v: any): CanvasContext | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const id = String(v.id || "");
  if (!CANVAS_ID_RE.test(id)) return null;
  const kind: CanvasKind = isCanvasKind(v.kind) ? v.kind : "doc";
  return {
    id,
    title: cleanTitle(v.title) || "Untitled",
    kind,
    lang: kind === "code" ? cleanLang(v.lang) : "",
    text: cleanContent(v.text).slice(0, CONTEXT_MAX),
    trimmed: v.trimmed === true,
    selection: cleanContent(v.selection).slice(0, SELECTION_MAX),
    chars: Math.max(0, Math.min(10_000_000, Math.round(Number(v.chars)) || 0)),
  };
}

/** "write me a study guide on cells in Canvas" (en/bg/fr/ru). */
export function asksForCanvas(text: string): boolean {
  const s = String(text || "").toLowerCase();
  return /\b(?:in|into|on|to|as) (?:a |the |my )?(?:new )?canvas\b|\bopen (?:it )?in canvas\b|\bcanvas (?:doc|document|file)\b/.test(s) ||
    /(?:в|като|на) (?:нов )?(?:канвас|платно)/.test(s) ||
    /(?:dans|sur|en) (?:un |le |une )?(?:nouveau )?(?:canvas|canevas)/.test(s) ||
    /(?:в|на) (?:новом |новый )?(?:канвас|холст)/.test(s);
}
