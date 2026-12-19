// 🖼️ Canvas Phase 1 — the open Canvas, shared by ChatApp (panel + send), the Canvas list page and the chat's
// [[ROSEN_CANVAS]] cards (via React context). Guests and shared pages get no context, so their cards are read-only.
//
// Saving: typing autosaves after a short pause (PUT); Rosen's edits are previewed in chat first and only applied on
// ✅ Accept (a version is kept just before, and one tap ↩️ Undo puts the old text back). The patch engine is in canvas.ts
// and supports instant edits too (for 🎙️ Voice in Phase 3).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import type { CanvasBlock } from "./blocks";
import { sketchBytes } from "./sketch";
import {
  applyEdits,
  buildCanvasContext,
  CANVAS_FREE,
  changedRange,
  cleanContent,
  guessTitle,
  type ApplyResult,
  type CanvasContext,
  type CanvasKind,
  type CanvasLimits,
  type Range,
} from "./canvas";

export interface CanvasDoc {
  id: string;
  title: string;
  kind: CanvasKind;
  lang: string;
  content: string;
  chars?: number;
  updated_at?: string | null;
}
export type CanvasMeta = Omit<CanvasDoc, "content">;
export type SaveState = "idle" | "saving" | "saved" | "error";
export type ApplyOutcome = { ok: true } | { ok: false; reason: Exclude<ApplyResult, { ok: true }>["reason"] | "not_open" | "save_failed" | "too_long"; message?: string };

export const SAVE_DELAY_MS = 1200;

export interface CanvasController {
  doc: CanvasDoc | null;
  panelOpen: boolean;
  mobileTab: "chat" | "canvas";
  saveState: SaveState;
  error: string;
  highlight: Range[];
  undo: { content: string; label: string } | null;
  limits: CanvasLimits;
  pro: boolean;
  setMobileTab: (t: "chat" | "canvas") => void;
  setSelection: (r: Range | null) => void;
  openById: (id: string) => Promise<boolean>;
  create: (c: { title?: string; kind: CanvasKind; lang?: string; content?: string }) => Promise<CanvasDoc | null>;
  close: () => void;
  setContent: (text: string) => void;
  rename: (title: string) => void;
  setLang: (lang: string) => void;
  /** Rosen's edit or rewrite. mode "preview" = the user already saw the diff and tapped Accept; "instant" = voice (Phase 3). */
  applyBlock: (b: CanvasBlock, mode?: "preview" | "instant") => Promise<ApplyOutcome>;
  /** What the edit would do to the current text, without changing anything (for the preview card). */
  dryRun: (b: CanvasBlock) => ApplyResult | { ok: false; reason: "not_open"; index: number };
  restore: (content: string) => Promise<void>;
  undoLast: () => void;
  clearHighlight: () => void;
  contextForSend: () => CanvasContext | null;
  /** 🎙️ Phase 3: what the user has selected in the Canvas right now (null = nothing). */
  selectionRange: () => Range | null;
  /** 🎨 Phase 4: the open Sketch board registers its own undo, so "undo that" by voice works while drawing. */
  setSketchUndo: (fn: (() => boolean) | null) => void;
  sketchUndo: () => boolean;
  flush: () => Promise<void>;
  setLimits: (l: CanvasLimits, pro: boolean) => void;
  forget: (id: string) => void;
}

export const CanvasBusContext = createContext<CanvasController | null>(null);
export const useCanvasBus = () => useContext(CanvasBusContext);

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e || ""));

export function useCanvasController(enabled: boolean): CanvasController {
  const [doc, setDoc] = useState<CanvasDoc | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "canvas">("canvas");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState("");
  const [highlight, setHighlight] = useState<Range[]>([]);
  const [undo, setUndo] = useState<{ content: string; label: string } | null>(null);
  const [limits, setLimitsState] = useState<CanvasLimits>(CANVAS_FREE);
  const [pro, setPro] = useState(false);
  const docRef = useRef<CanvasDoc | null>(null);
  docRef.current = doc;
  const selection = useRef<Range | null>(null);
  const sketchUndoRef = useRef<(() => boolean) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef<{ id: string; fields: Record<string, string> } | null>(null);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const d = dirty.current;
    if (!d) return;
    dirty.current = null;
    setSaveState("saving");
    try {
      await api(`/api/canvas/${d.id}`, { method: "PUT", body: JSON.stringify(d.fields) });
      setSaveState("saved");
      setError("");
    } catch (e) {
      // keep the change queued so the next keystroke / flush tries again
      const newer = dirty.current as { id: string; fields: Record<string, string> } | null; // typed while the save was running
      dirty.current = { id: d.id, fields: { ...d.fields, ...(newer && newer.id === d.id ? newer.fields : {}) } };
      setSaveState("error");
      setError(errText(e));
      throw e;
    }
  }, []);

  const queue = useCallback(
    (fields: Record<string, string>, now = false) => {
      const d = docRef.current;
      if (!d) return;
      dirty.current = { id: d.id, fields: { ...(dirty.current?.id === d.id ? dirty.current.fields : {}), ...fields } };
      setSaveState("saving");
      if (timer.current) clearTimeout(timer.current);
      if (now) save().catch(() => {});
      else timer.current = setTimeout(() => save().catch(() => {}), SAVE_DELAY_MS);
    },
    [save],
  );

  const flush = useCallback(() => save().catch(() => {}), [save]);

  // Save before the tab closes / the page hides.
  useEffect(() => {
    if (!enabled) return;
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [enabled, flush]);

  const show = (d: CanvasDoc) => {
    setDoc(d);
    setPanelOpen(true);
    setMobileTab("canvas");
    setHighlight([]);
    setUndo(null);
    setError("");
    setSaveState("idle");
    selection.current = null;
  };

  const openById = useCallback(
    async (id: string) => {
      if (!enabled) return false;
      await flush();
      try {
        const r = await api<{ canvas: CanvasDoc }>(`/api/canvas/${id}`);
        show(r.canvas);
        return true;
      } catch (e) {
        setError(errText(e));
        return false;
      }
    },
    [enabled, flush],
  );

  const create = useCallback(
    async (c: { title?: string; kind: CanvasKind; lang?: string; content?: string }) => {
      if (!enabled) return null;
      await flush();
      const content = cleanContent(c.content || "");
      try {
        const r = await api<{ canvas: CanvasDoc }>("/api/canvas", {
          method: "POST",
          body: JSON.stringify({ title: c.title || guessTitle(content, c.kind), kind: c.kind, lang: c.lang || "", content }),
        });
        show(r.canvas);
        return r.canvas;
      } catch (e) {
        setError(errText(e));
        throw e;
      }
    },
    [enabled, flush],
  );

  const close = useCallback(() => {
    flush();
    setPanelOpen(false);
    setHighlight([]);
    setUndo(null);
  }, [flush]);

  const setContent = useCallback(
    (text: string) => {
      const d = docRef.current;
      if (!d) return;
      const content = cleanContent(text);
      if (d.kind === "sketch") {
        // 🎨 sketches are capped by the size of their stroke JSON (may stay as big as they are, never grow past the plan)
        const bytes = sketchBytes(content);
        if (bytes > limits.sketchBytes && bytes > sketchBytes(d.content)) {
          setError(`sketchmax:${limits.sketchBytes}`);
          return;
        }
      } else if (content.length > limits.chars && content.length > d.content.length) {
        setError(`max:${limits.chars}`);
        return;
      }
      setDoc({ ...d, content, chars: content.length });
      docRef.current = { ...d, content };
      setHighlight([]);
      queue({ content });
    },
    [queue, limits.chars, limits.sketchBytes],
  );

  const rename = useCallback(
    (title: string) => {
      const d = docRef.current;
      if (!d || !title.trim()) return;
      setDoc({ ...d, title: title.trim().slice(0, 80) });
      docRef.current = { ...d, title: title.trim().slice(0, 80) };
      queue({ title: title.trim().slice(0, 80) }, true);
    },
    [queue],
  );

  const setLang = useCallback(
    (lang: string) => {
      const d = docRef.current;
      if (!d || d.kind !== "code") return;
      setDoc({ ...d, lang });
      docRef.current = { ...d, lang };
      queue({ lang }, true);
    },
    [queue],
  );

  const target = (b: CanvasBlock) => {
    const d = docRef.current;
    if (!d) return null;
    if (b.canvasId && b.canvasId !== d.id) return null;
    return d;
  };

  const dryRun = useCallback((b: CanvasBlock) => {
    const d = target(b);
    if (!d || d.kind === "sketch") return { ok: false as const, reason: "not_open" as const, index: 0 };
    if (b.action === "rewrite") return { ok: true as const, text: b.content, ranges: changedRange(d.content, b.content) };
    return applyEdits(d.content, b.edits, { selection: selection.current, maxChars: Math.max(limits.chars, d.content.length) });
  }, [limits.chars]);

  const applyBlock = useCallback(
    async (b: CanvasBlock, mode: "preview" | "instant" = "preview"): Promise<ApplyOutcome> => {
      const d = target(b);
      if (!d) return { ok: false, reason: "not_open" };
      const r = dryRun(b);
      if (!r.ok) return { ok: false, reason: r.reason };
      if (r.text.length > Math.max(limits.chars, d.content.length)) return { ok: false, reason: "too_long" };
      await flush();
      // 🕘 keep the text from just before Rosen's edit (best effort; the edit still works if this fails)
      await api(`/api/canvas/${d.id}/versions`, { method: "POST", body: JSON.stringify({ content: d.content, reason: "rosen" }) }).catch(() => {});
      const before = d.content;
      const next = { ...d, content: r.text, chars: r.text.length };
      setDoc(next);
      docRef.current = next;
      setHighlight(r.ranges);
      setUndo({ content: before, label: b.summary || "" });
      setPanelOpen(true);
      setMobileTab(mode === "instant" ? "chat" : "canvas");
      queue({ content: r.text }, true);
      return { ok: true };
    },
    [dryRun, flush, queue, limits.chars],
  );

  const restore = useCallback(
    async (content: string) => {
      const d = docRef.current;
      if (!d) return;
      await flush();
      await api(`/api/canvas/${d.id}/versions`, { method: "POST", body: JSON.stringify({ content: d.content, reason: "restore" }) }).catch(() => {});
      const next = { ...d, content, chars: content.length };
      setDoc(next);
      docRef.current = next;
      setUndo({ content: d.content, label: "" });
      setHighlight(changedRange(d.content, content));
      queue({ content }, true);
    },
    [flush, queue],
  );

  const undoLast = useCallback(() => {
    const d = docRef.current;
    if (!d || !undo) return;
    const next = { ...d, content: undo.content, chars: undo.content.length };
    setDoc(next);
    docRef.current = next;
    setUndo(null);
    setHighlight([]);
    queue({ content: undo.content }, true);
  }, [undo, queue]);

  const contextForSend = useCallback((): CanvasContext | null => {
    const d = docRef.current;
    if (!enabled || !panelOpen || !d || d.kind === "sketch") return null; // 🎨 a sketch goes as a picture, only when asked about
    return buildCanvasContext(d, selection.current);
  }, [enabled, panelOpen]);

  return useMemo(
    () => ({
      doc,
      panelOpen,
      mobileTab,
      saveState,
      error,
      highlight,
      undo,
      limits,
      pro,
      setMobileTab,
      setSelection: (r: Range | null) => {
        selection.current = r && r.end > r.start ? r : null;
      },
      selectionRange: () => selection.current,
      setSketchUndo: (fn: (() => boolean) | null) => {
        sketchUndoRef.current = fn;
      },
      sketchUndo: () => (sketchUndoRef.current ? sketchUndoRef.current() : false),
      openById,
      create,
      close,
      setContent,
      rename,
      setLang,
      applyBlock,
      dryRun,
      restore,
      undoLast,
      clearHighlight: () => setHighlight([]),
      contextForSend,
      flush,
      setLimits: (l: CanvasLimits, p: boolean) => {
        setLimitsState(l);
        setPro(p);
      },
      forget: (id: string) => {
        if (docRef.current?.id === id) {
          dirty.current = null;
          setDoc(null);
          setPanelOpen(false);
        }
      },
    }),
    [doc, panelOpen, mobileTab, saveState, error, highlight, undo, limits, pro, openById, create, close, setContent, rename, setLang, applyBlock, dryRun, restore, undoLast, contextForSend, flush],
  );
}
