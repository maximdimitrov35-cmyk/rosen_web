// 🎨 Canvas plan Phase 4 — the Sketch board: a browser <canvas> + Pointer Events (no drawing library).
//  • finger, mouse and stylus; pen pressure → line width; once a pen has touched the board, finger touches don't draw
//    (palm rejection) but two fingers still pinch-zoom / pan.
//  • tools: ✏️ pen, 🖍️ highlighter, 🧽 eraser, shapes (line / box / circle / arrow), T text label, ✋ move;
//    8 colours, 4 widths, ↶ undo / ↷ redo, 🗑️ clear (asks first, and can be undone), 🔍 zoom (wheel, pinch, buttons).
//  • the drawing is saved as vector strokes (JSON, src/sketch.ts) through the normal Canvas autosave + versions.
// The paper is white in both themes (so what you see is what Rosen and the PNG see).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  SKETCH_COLORS,
  SKETCH_TEXT_MAX,
  SKETCH_WIDTHS,
  SketchHistory,
  addPoint,
  clampZoom,
  drawSketch,
  parseSketch,
  serializeSketch,
  sketchBounds,
  sketchBytes,
  toBoard,
  zoomAt,
  type SketchTool,
  type Stroke,
  type View,
} from "./sketch";
import { useT } from "./i18n";

type Tool = SketchTool | "pan";
const TOOLS: { id: Tool; icon: string; key: string }[] = [
  { id: "pen", icon: "✏️", key: "canvas.skPen" },
  { id: "highlighter", icon: "🖍️", key: "canvas.skHighlighter" },
  { id: "eraser", icon: "🧽", key: "canvas.skEraser" },
  { id: "line", icon: "╱", key: "canvas.skLine" },
  { id: "rect", icon: "▭", key: "canvas.skRect" },
  { id: "ellipse", icon: "◯", key: "canvas.skEllipse" },
  { id: "arrow", icon: "➚", key: "canvas.skArrow" },
  { id: "text", icon: "T", key: "canvas.skText" },
  { id: "pan", icon: "✋", key: "canvas.skPan" },
];

export interface SketchBoardProps {
  content: string;
  maxBytes: number;
  onChange: (json: string) => void;
  /** too big to add this stroke on the user's plan */
  onFull: () => void;
  registerUndo?: (fn: (() => boolean) | null) => void;
}

export default function SketchBoard({ content, maxBytes, onChange, onFull, registerUndo }: SketchBoardProps) {
  const { t } = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const hist = useRef<SketchHistory>(new SketchHistory(parseSketch(content).strokes));
  const lastJson = useRef(content);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(SKETCH_COLORS[0]);
  const [width, setWidth] = useState(SKETCH_WIDTHS[1]);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [, setTick] = useState(0);
  const live = useRef<Stroke | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const penSeen = useRef(false);
  const drawingId = useRef<number | null>(null);
  const panFrom = useRef<{ x: number; y: number; view: View } | null>(null);
  const pinch = useRef<{ d: number; mx: number; my: number; view: View } | null>(null);
  const frame = useRef(0);

  // Someone else changed the sketch (restored a version, another tab): start again from it.
  useEffect(() => {
    if (content === lastJson.current) return;
    lastJson.current = content;
    hist.current = new SketchHistory(parseSketch(content).strokes);
    setTick((n) => n + 1);
  }, [content]);

  const commit = () => {
    const json = serializeSketch(hist.current.data);
    lastJson.current = json;
    onChange(json);
    setTick((n) => n + 1);
  };
  const undo = () => {
    const ok = hist.current.undo();
    if (ok) commit();
    return ok;
  };
  const redo = () => {
    if (hist.current.redo()) commit();
  };
  useEffect(() => {
    registerUndo?.(undo);
    return () => registerUndo?.(null);
  });

  // size the bitmap to the box (sharp on retina)
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const fit = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const paint = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const cv = cvRef.current;
      const g = cv?.getContext?.("2d");
      if (!cv || !g) return;
      const dpr = window.devicePixelRatio || 1;
      if (cv.width !== Math.round(size.w * dpr) || cv.height !== Math.round(size.h * dpr)) {
        cv.width = Math.round(size.w * dpr);
        cv.height = Math.round(size.h * dpr);
      }
      drawSketch(g as any, hist.current.data, viewRef.current, dpr, size.w, size.h, live.current);
    });
  };
  useEffect(paint);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = cvRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const finishStroke = () => {
    const s = live.current;
    live.current = null;
    drawingId.current = null;
    if (!s) return paint();
    const shape = s.t === "line" || s.t === "rect" || s.t === "ellipse" || s.t === "arrow";
    if (shape && Math.hypot(s.p[2] - s.p[0], s.p[3] - s.p[1]) < 3) return paint();
    const next = { v: 1 as const, strokes: [...hist.current.strokes, s] };
    if (sketchBytes(next) > maxBytes) {
      onFull();
      return paint();
    }
    hist.current.add(s);
    commit();
  };

  function onDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const p = local(e);
    if (e.pointerType === "pen") penSeen.current = true;
    pointers.current.set(e.pointerId, { ...p, type: e.pointerType });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const touches = [...pointers.current.values()].filter((q) => q.type === "touch");
    // two fingers: pinch-zoom / pan (drops a stroke a finger may have started)
    if (e.pointerType === "touch" && touches.length >= 2) {
      if (drawingId.current !== null && pointers.current.get(drawingId.current)?.type === "touch") {
        live.current = null;
        drawingId.current = null;
      }
      const [a, b] = touches;
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: viewRef.current };
      panFrom.current = null;
      return paint();
    }
    // palm rejection: with a stylus around, a resting hand doesn't draw
    if (e.pointerType === "touch" && (penSeen.current || drawingId.current !== null)) {
      panFrom.current = penSeen.current && tool === "pan" ? { x: p.x, y: p.y, view: viewRef.current } : null;
      return;
    }
    if (drawingId.current !== null) return;
    if (tool === "pan" || e.button === 1 || (e.pointerType === "mouse" && e.button !== 0)) {
      panFrom.current = { x: p.x, y: p.y, view: viewRef.current };
      return;
    }
    const b = toBoard(viewRef.current, p.x, p.y);
    if (tool === "text") {
      const text = (window.prompt(t("canvas.skTextPrompt")) || "").trim().slice(0, SKETCH_TEXT_MAX);
      pointers.current.delete(e.pointerId);
      if (!text) return;
      live.current = { t: "text", c: color, w: width, p: [Math.round(b.x), Math.round(b.y)], s: text };
      return finishStroke();
    }
    drawingId.current = e.pointerId;
    const pr = e.pointerType === "pen" ? e.pressure || 0.5 : 0.5;
    if (tool === "pen" || tool === "highlighter" || tool === "eraser") {
      const pts: number[] = [];
      addPoint(pts, b.x, b.y, pr);
      live.current = { t: tool, c: color, w: width, p: pts };
    } else live.current = { t: tool, c: color, w: width, p: [Math.round(b.x), Math.round(b.y), Math.round(b.x), Math.round(b.y)] };
    paint();
  }

  function onMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e);
    pointers.current.set(e.pointerId, { ...p, type: e.pointerType });
    if (pinch.current) {
      const touches = [...pointers.current.values()].filter((q) => q.type === "touch");
      if (touches.length < 2) return;
      const [a, b] = touches;
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const s = pinch.current;
      const z = zoomAt(s.view, s.mx, s.my, s.view.zoom * (d / s.d));
      setView({ ...z, x: z.x - (mx - s.mx) / z.zoom, y: z.y - (my - s.my) / z.zoom });
      return;
    }
    if (panFrom.current) {
      const f = panFrom.current;
      setView({ ...f.view, x: f.view.x - (p.x - f.x) / f.view.zoom, y: f.view.y - (p.y - f.y) / f.view.zoom });
      return;
    }
    if (e.pointerId !== drawingId.current || !live.current) return;
    const s = live.current;
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [];
    const list = events.length ? events : [e.nativeEvent];
    for (const ev of list) {
      const q = local(ev);
      const b = toBoard(viewRef.current, q.x, q.y);
      if (s.t === "pen" || s.t === "highlighter" || s.t === "eraser") addPoint(s.p, b.x, b.y, e.pointerType === "pen" ? ev.pressure || 0.5 : 0.5, 1.5 / viewRef.current.zoom);
      else {
        let x = b.x;
        let y = b.y;
        if (ev.shiftKey && (s.t === "rect" || s.t === "ellipse")) {
          const m = Math.max(Math.abs(x - s.p[0]), Math.abs(y - s.p[1]));
          x = s.p[0] + Math.sign(x - s.p[0] || 1) * m;
          y = s.p[1] + Math.sign(y - s.p[1] || 1) * m;
        }
        s.p[2] = Math.round(x);
        s.p[3] = Math.round(y);
      }
    }
    paint();
  }

  function onUp(e: React.PointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if ([...pointers.current.values()].filter((q) => q.type === "touch").length < 2) pinch.current = null;
      return;
    }
    panFrom.current = null;
    if (e.pointerId === drawingId.current) {
      if (e.type === "pointercancel") {
        live.current = null;
        drawingId.current = null;
        return paint();
      }
      finishStroke();
    }
  }

  // wheel: scroll = move, Ctrl/⌘ + wheel (and trackpad pinch) = zoom at the pointer
  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) setView(zoomAt(v, e.clientX - r.left, e.clientY - r.top, v.zoom * Math.exp(-e.deltaY * 0.01)));
      else setView({ ...v, x: v.x + e.deltaX / v.zoom, y: v.y + e.deltaY / v.zoom });
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    return () => cv.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (f: number) => setView(zoomAt(view, size.w / 2, size.h / 2, clampZoom(view.zoom * f)));
  const fit = () => {
    const box = sketchBounds(hist.current.data);
    if (!box || !size.w) return setView({ x: 0, y: 0, zoom: 1 });
    const z = clampZoom(Math.min(2, (size.w - 40) / Math.max(1, box.w), (size.h - 40) / Math.max(1, box.h)));
    setView({ zoom: z, x: box.x + box.w / 2 - size.w / 2 / z, y: box.y + box.h / 2 - size.h / 2 / z });
  };
  const clear = () => {
    if (!hist.current.strokes.length) return;
    if (!window.confirm(t("canvas.skClearConfirm"))) return;
    hist.current.clear();
    commit();
  };

  // keyboard: Ctrl/⌘+Z undo, Ctrl/⌘+Shift+Z / Ctrl+Y redo (only while the board has focus)
  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
    }
  };

  const empty = hist.current.strokes.length === 0;
  const h = hist.current;
  // a stroke preview dot for the width picker
  const dot = (w: number) => Math.max(3, Math.min(16, w));
  return (
    <div className="sk" onKeyDown={onKey}>
      <div className="sk-bar" role="toolbar" aria-label={t("canvas.skToolbar")}>
        <div className="sk-row sk-tools">
          {TOOLS.map((x) => (
            <button
              key={x.id}
              type="button"
              className={`sk-btn ${tool === x.id ? "on" : ""}`}
              aria-pressed={tool === x.id}
              aria-label={t(x.key as any)}
              title={t(x.key as any)}
              onClick={() => setTool(x.id)}
            >
              <span aria-hidden="true">{x.icon}</span>
            </button>
          ))}
        </div>
        <div className="sk-row sk-style">
          <div className="sk-colors" role="radiogroup" aria-label={t("canvas.skColor")}>
            {SKETCH_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={c}
                className={`sk-swatch ${color === c ? "on" : ""}`}
                style={{ background: c }}
                onClick={() => {
                  setColor(c);
                  if (tool === "eraser" || tool === "pan") setTool("pen");
                }}
              />
            ))}
          </div>
          <div className="sk-widths" role="radiogroup" aria-label={t("canvas.skWidth")}>
            {SKETCH_WIDTHS.map((w) => (
              <button key={w} type="button" role="radio" aria-checked={width === w} aria-label={`${w}px`} className={`sk-width ${width === w ? "on" : ""}`} onClick={() => setWidth(w)}>
                <span style={{ width: dot(w), height: dot(w) }} />
              </button>
            ))}
          </div>
          <span className="sk-gap" />
          <button type="button" className="sk-btn" disabled={!h.canUndo} aria-label={t("canvas.skUndo")} title={t("canvas.skUndo")} onClick={undo}>↶</button>
          <button type="button" className="sk-btn" disabled={!h.canRedo} aria-label={t("canvas.skRedo")} title={t("canvas.skRedo")} onClick={redo}>↷</button>
          <button type="button" className="sk-btn" disabled={empty} aria-label={t("canvas.skClear")} title={t("canvas.skClear")} onClick={clear}><span aria-hidden="true">🗑️</span></button>
        </div>
      </div>
      <div className="sk-paper" ref={wrapRef}>
        <canvas
          ref={cvRef}
          className={`sk-canvas tool-${tool}`}
          style={{ width: size.w, height: size.h }}
          tabIndex={0}
          aria-label={t("canvas.skBoardLabel")}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onContextMenu={(e) => e.preventDefault()}
        />
        {empty && !live.current && <div className="sk-empty" aria-hidden="true">{t("canvas.skEmpty")}</div>}
        <div className="sk-zoom">
          <button type="button" className="sk-btn" aria-label={t("canvas.skZoomOut")} onClick={() => zoomBy(1 / 1.25)}>−</button>
          <button type="button" className="sk-zoom-pct" aria-label={t("canvas.skFit")} title={t("canvas.skFit")} onClick={fit}>{Math.round(view.zoom * 100)}%</button>
          <button type="button" className="sk-btn" aria-label={t("canvas.skZoomIn")} onClick={() => zoomBy(1.25)}>+</button>
        </div>
      </div>
    </div>
  );
}
