// 🎨 Rosen Canvas Phase 4 — Sketch: the third Canvas kind (a drawing board). Pure code: no React, no DOM, no network,
// so the browser, the Worker and the tests share it.
//
// A sketch is saved as VECTOR strokes (small JSON, crisp at any zoom) in the Canvas doc's `content` field:
//   {"v":1,"strokes":[{"t":"pen","c":"#111111","w":4,"p":[x,y,pressure, x,y,pressure, …]}, …]}
// Points are whole numbers in board units (CSS pixels at 100% zoom); pressure is 0..100.
// Shapes keep two points [x1,y1,x2,y2]; a text label keeps one point [x,y] and its text in "s".
// The eraser is a stroke too (drawn with "destination-out"), so it can be undone like anything else.
//
// Size: the whole sketch stays inside ONE Firestore doc (1 MiB) — capped per plan (Free/Pro) and always under
// CANVAS_MAX_BYTES (900 KB) — so autosave and 🕘 versions work exactly like 📝 documents. Points are thinned while
// drawing (nearby points dropped) so a normal page of notes is only tens of KB.

export type SketchTool = "pen" | "highlighter" | "eraser" | "line" | "rect" | "ellipse" | "arrow" | "text";
export const SKETCH_TOOLS: SketchTool[] = ["pen", "highlighter", "eraser", "line", "rect", "ellipse", "arrow", "text"];
export const FREEHAND: SketchTool[] = ["pen", "highlighter", "eraser"];
export const SHAPES: SketchTool[] = ["line", "rect", "ellipse", "arrow"];

export interface Stroke {
  t: SketchTool;
  c: string; // #rrggbb
  w: number; // line width (board units); for text, the font-size step
  p: number[]; // freehand: x,y,pressure triples · shapes: x1,y1,x2,y2 · text: x,y
  s?: string; // text label
}
export interface SketchData {
  v: 1;
  strokes: Stroke[];
}

export const SKETCH_COLORS = ["#111111", "#e5484d", "#f76b15", "#ffc53d", "#30a46c", "#0090ff", "#8e4ec6", "#ffffff"];
export const SKETCH_WIDTHS = [2, 4, 8, 16];
export const SKETCH_MAX_STROKES = 10_000;
export const SKETCH_MAX_POINTS = 6_000; // per freehand stroke (triples)
export const SKETCH_TEXT_MAX = 200;
export const SKETCH_COORD_MAX = 100_000;
export const SKETCH_WIDTH_MAX = 60;
/** While drawing, a new point closer than this to the last kept one is dropped (keeps sketches small). */
export const SKETCH_MIN_STEP = 1.5;

const HEX_RE = /^#[0-9a-f]{6}$/;
const isTool = (v: unknown): v is SketchTool => typeof v === "string" && (SKETCH_TOOLS as string[]).includes(v);
const clampInt = (n: unknown, lo: number, hi: number) => {
  const x = Math.round(Number(n));
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : NaN;
};

export const emptySketch = (): SketchData => ({ v: 1, strokes: [] });

/** Checks one stroke; returns null when it can't be used. */
export function cleanStroke(v: any): Stroke | null {
  if (!v || typeof v !== "object" || Array.isArray(v) || !isTool(v.t) || !Array.isArray(v.p)) return null;
  const c = typeof v.c === "string" && HEX_RE.test(v.c.toLowerCase()) ? v.c.toLowerCase() : "#111111";
  const w = clampInt(v.w, 1, SKETCH_WIDTH_MAX);
  if (!Number.isFinite(w)) return null;
  const free = (FREEHAND as string[]).includes(v.t);
  const need = free ? 3 : v.t === "text" ? 2 : 4;
  const raw: unknown[] = v.p.slice(0, free ? SKETCH_MAX_POINTS * 3 : need);
  const p: number[] = [];
  if (free) {
    for (let i = 0; i + 2 < raw.length; i += 3) {
      const x = clampInt(raw[i], -SKETCH_COORD_MAX, SKETCH_COORD_MAX);
      const y = clampInt(raw[i + 1], -SKETCH_COORD_MAX, SKETCH_COORD_MAX);
      const pr = clampInt(raw[i + 2], 0, 100);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      p.push(x, y, Number.isFinite(pr) ? pr : 50);
    }
  } else {
    for (let k = 0; k < Math.min(need, raw.length); k++) {
      const n = clampInt(raw[k], -SKETCH_COORD_MAX, SKETCH_COORD_MAX);
      if (!Number.isFinite(n)) return null;
      p.push(n);
    }
  }
  if (p.length < need) return null;
  const out: Stroke = { t: v.t, c, w, p };
  if (v.t === "text") {
    const s = String(typeof v.s === "string" ? v.s : "").replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, " ").trim().slice(0, SKETCH_TEXT_MAX);
    if (!s) return null;
    out.s = s;
  }
  return out;
}

export type SketchClean = { ok: true; value: SketchData; json: string } | { ok: false; message: string; code: "bad" | "too_big" };

/**
 * Server + browser check of a whole sketch (the saved `content`). "" = an empty sketch.
 * `maxBytes` comes from the plan. Bad strokes are dropped; a sketch that's too big is refused (never cut silently).
 */
export function cleanSketchContent(content: unknown, maxBytes: number): SketchClean {
  const src = typeof content === "string" ? content.trim() : "";
  let data: any = { v: 1, strokes: [] };
  if (src) {
    try {
      data = JSON.parse(src);
    } catch {
      return { ok: false, code: "bad", message: "That sketch couldn't be read." };
    }
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.strokes)) return { ok: false, code: "bad", message: "That sketch couldn't be read." };
  if (data.strokes.length > SKETCH_MAX_STROKES) return { ok: false, code: "too_big", message: `A sketch can have up to ${SKETCH_MAX_STROKES.toLocaleString("en-US")} strokes.` };
  const strokes: Stroke[] = [];
  for (const s of data.strokes) {
    const c = cleanStroke(s);
    if (c) strokes.push(c);
  }
  const value: SketchData = { v: 1, strokes };
  const json = serializeSketch(value);
  if (sketchBytes(json) > maxBytes) return { ok: false, code: "too_big", message: "This sketch is too big to save on your plan. Clear some of it or start a new sketch." };
  return { ok: true, value, json };
}

/** Lenient read for the board (never throws): unreadable → empty sketch. */
export function parseSketch(content: string): SketchData {
  const r = cleanSketchContent(content, Number.MAX_SAFE_INTEGER);
  return r.ok ? r.value : emptySketch();
}

/** Compact JSON (ASCII-only except text labels, so its length is close to its byte size). */
export const serializeSketch = (d: SketchData) => JSON.stringify({ v: 1, strokes: d.strokes });

/** Bytes of the saved JSON (UTF-8). */
export function sketchBytes(d: SketchData | string): number {
  const s = typeof d === "string" ? d : serializeSketch(d);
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
}

/** Adds a freehand point unless it's too close to the last one (the last point of a stroke is always kept by `endPoint`). */
export function addPoint(p: number[], x: number, y: number, pressure: number, minStep = SKETCH_MIN_STEP): boolean {
  const n = p.length;
  const pr = Math.round(Math.min(1, Math.max(0, pressure)) * 100);
  if (n >= 3) {
    const dx = x - p[n - 3];
    const dy = y - p[n - 2];
    if (dx * dx + dy * dy < minStep * minStep) return false;
  }
  if (n >= SKETCH_MAX_POINTS * 3) return false;
  p.push(Math.round(x), Math.round(y), pr);
  return true;
}

/** Pointer pressure → width factor. Mouse/finger report 0.5 (or 0): treated as a normal, even line. */
export const pressureFactor = (pr100: number) => (pr100 <= 0 || pr100 === 50 ? 1 : 0.35 + (pr100 / 100) * 1.3);

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The area the drawing covers (for PNG export / "fit"). Empty sketch → null. */
export function sketchBounds(d: SketchData): Box | null {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const s of d.strokes) {
    if (s.t === "eraser") continue;
    const step = (FREEHAND as string[]).includes(s.t) ? 3 : 2;
    const pad = s.t === "text" ? 0 : s.w;
    for (let i = 0; i + 1 < s.p.length; i += step) {
      x1 = Math.min(x1, s.p[i] - pad);
      y1 = Math.min(y1, s.p[i + 1] - pad);
      x2 = Math.max(x2, s.p[i] + pad);
      y2 = Math.max(y2, s.p[i + 1] + pad);
    }
    if (s.t === "text") {
      const size = textSize(s.w);
      x2 = Math.max(x2, s.p[0] + (s.s || "").length * size * 0.6);
      y2 = Math.max(y2, s.p[1] + size * 1.2);
    }
  }
  return Number.isFinite(x1) ? { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) } : null;
}

export const textSize = (w: number) => 12 + w * 2;

// ---------------------------------------------------------------- undo / redo

export type SketchOp = { type: "add"; stroke: Stroke } | { type: "clear"; prev: Stroke[] };

/** Undo/redo over strokes. "Clear" is one undoable step too. */
export class SketchHistory {
  strokes: Stroke[];
  private done: SketchOp[] = [];
  private undone: SketchOp[] = [];
  constructor(strokes: Stroke[] = []) {
    this.strokes = [...strokes];
  }
  get canUndo() {
    return this.done.length > 0;
  }
  get canRedo() {
    return this.undone.length > 0;
  }
  add(stroke: Stroke) {
    this.strokes = [...this.strokes, stroke];
    this.done.push({ type: "add", stroke });
    this.undone = [];
  }
  clear() {
    if (!this.strokes.length) return;
    this.done.push({ type: "clear", prev: this.strokes });
    this.strokes = [];
    this.undone = [];
  }
  undo(): boolean {
    const op = this.done.pop();
    if (!op) return false;
    if (op.type === "add") this.strokes = this.strokes.slice(0, -1);
    else this.strokes = op.prev;
    this.undone.push(op);
    return true;
  }
  redo(): boolean {
    const op = this.undone.pop();
    if (!op) return false;
    if (op.type === "add") this.strokes = [...this.strokes, op.stroke];
    else this.strokes = [];
    this.done.push(op);
    return true;
  }
  get data(): SketchData {
    return { v: 1, strokes: this.strokes };
  }
}

// ---------------------------------------------------------------- drawing (any 2D context, so tests can fake it)

/** The bits of CanvasRenderingContext2D this file uses. */
export interface Ctx2D {
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  lineWidth: number;
  strokeStyle: string | object;
  fillStyle: string | object;
  globalAlpha: number;
  globalCompositeOperation: string;
  lineCap: string;
  lineJoin: string;
  font: string;
  textBaseline: string;
}

/** Draws one stroke in board units (the caller sets the view transform). */
export function drawStroke(g: Ctx2D, s: Stroke) {
  g.save();
  g.globalCompositeOperation = s.t === "eraser" ? "destination-out" : "source-over";
  g.globalAlpha = s.t === "highlighter" ? 0.35 : 1;
  g.strokeStyle = s.t === "eraser" ? "#000000" : s.c;
  g.fillStyle = s.c;
  g.lineCap = s.t === "highlighter" ? "square" : "round";
  g.lineJoin = "round";
  if ((FREEHAND as string[]).includes(s.t)) {
    const base = s.t === "highlighter" ? s.w * 3 : s.t === "eraser" ? s.w * 3 : s.w;
    const p = s.p;
    if (p.length === 3) {
      // a single tap: a dot
      g.lineWidth = base * pressureFactor(p[2]);
      g.beginPath();
      g.moveTo(p[0], p[1]);
      g.lineTo(p[0] + 0.01, p[1]);
      g.stroke();
    } else if (s.t === "highlighter" || p.every((_, i) => i % 3 !== 2 || p[i] === p[2])) {
      // even pressure: one smooth path (highlighter must be one path, or overlaps get darker)
      g.lineWidth = base * (s.t === "highlighter" ? 1 : pressureFactor(p[2]));
      g.beginPath();
      g.moveTo(p[0], p[1]);
      for (let i = 3; i < p.length; i += 3) g.lineTo(p[i], p[i + 1]);
      g.stroke();
    } else {
      // pen pressure: short segments, each with its own width
      for (let i = 3; i < p.length; i += 3) {
        g.lineWidth = base * pressureFactor((p[i - 1] + p[i + 2]) / 2);
        g.beginPath();
        g.moveTo(p[i - 3], p[i - 2]);
        g.lineTo(p[i], p[i + 1]);
        g.stroke();
      }
    }
  } else if (s.t === "text") {
    g.font = `${textSize(s.w)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    g.textBaseline = "top";
    g.fillText(s.s || "", s.p[0], s.p[1]);
  } else {
    const [x1, y1, x2, y2] = s.p;
    g.lineWidth = s.w;
    if (s.t === "rect") g.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    else if (s.t === "ellipse") {
      g.beginPath();
      g.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      g.stroke();
    } else {
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      if (s.t === "arrow") {
        const a = Math.atan2(y2 - y1, x2 - x1);
        const len = Math.max(10, s.w * 4);
        g.moveTo(x2, y2);
        g.lineTo(x2 - len * Math.cos(a - Math.PI / 7), y2 - len * Math.sin(a - Math.PI / 7));
        g.moveTo(x2, y2);
        g.lineTo(x2 - len * Math.cos(a + Math.PI / 7), y2 - len * Math.sin(a + Math.PI / 7));
      }
      g.stroke();
    }
  }
  g.restore();
}

export interface View {
  x: number; // board point at the top-left of the screen
  y: number;
  zoom: number;
}
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 6;
export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

/** Screen (CSS px inside the board) → board units. */
export const toBoard = (v: View, sx: number, sy: number) => ({ x: v.x + sx / v.zoom, y: v.y + sy / v.zoom });

/** Zoom around a screen point (pinch centre / mouse wheel), keeping that point still. */
export function zoomAt(v: View, sx: number, sy: number, zoom: number): View {
  const z = clampZoom(zoom);
  const b = toBoard(v, sx, sy);
  return { x: b.x - sx / z, y: b.y - sy / z, zoom: z };
}

/** Draws the whole sketch on a TRANSPARENT layer (eraser cuts through it); the caller paints the paper underneath. */
export function drawSketch(g: Ctx2D, d: SketchData, v: View, dpr: number, width: number, height: number, live?: Stroke | null) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, width * dpr, height * dpr);
  g.setTransform(dpr * v.zoom, 0, 0, dpr * v.zoom, -v.x * v.zoom * dpr, -v.y * v.zoom * dpr);
  for (const s of d.strokes) drawStroke(g, s);
  if (live) drawStroke(g, live);
}

/** Where to draw the sketch on an export image of at most `maxSide` px (white margin included). */
export function exportView(d: SketchData, maxSide = 1280, margin = 24): { view: View; width: number; height: number } | null {
  const b = sketchBounds(d);
  if (!b) return null;
  const w = b.w + margin * 2;
  const h = b.h + margin * 2;
  const zoom = Math.min(2, maxSide / Math.max(w, h));
  return { view: { x: b.x - margin, y: b.y - margin, zoom }, width: Math.max(1, Math.round(w * zoom)), height: Math.max(1, Math.round(h * zoom)) };
}

// ---------------------------------------------------------------- "Rosen, look at my sketch"

/** True when a message is asking Rosen about the open sketch (en/bg/fr/ru), so the sketch picture goes with it. */
export function asksAboutSketch(text: string): boolean {
  const s = String(text || "").toLowerCase();
  return (
    /\b(sketch|drawing|drew|draw|diagram|doodle|picture|board|graph|this|my work|look at|check (it|this|my)|what('?s| is) wrong|flashcards?)\b/.test(s) ||
    /(скиц|рисун|рисувах|диаграм|черт[её]ж|графи|това|погледни|провери|какво не е наред|флашкарт|карти)/.test(s) ||
    /(croquis|dessin|schéma|schema|diagramme|graphique|regarde|vérifie|verifie|qu'est-ce qui ne va pas|(^|\s)ça(\s|$|\?)|\bcartes\b|\bfiches\b)/.test(s) ||
    /(набросок|наброск|рисунок|рисунк|нарисовал|схем|диаграмм|график|это|посмотри|проверь|что не так|карточк)/.test(s)
  );
}
