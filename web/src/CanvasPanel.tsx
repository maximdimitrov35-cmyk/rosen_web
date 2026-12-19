// 🖼️ Canvas Phase 1 — the panel next to the chat (desktop) / full-screen sheet with a 💬 ↔ 🖼️ switch (phones ≤768px).
// One light editor: a plain <textarea> over a mirror <div> that draws the highlight of Rosen's last change.
// 📝 documents have 👁️ Preview (same marked + DOMPurify + maths path as Study Hub cards); 💻 code has a language label.
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { api, type Upload } from "./api";
import { parseSketch, sketchBytes } from "./sketch";
import { downloadSketchPng, sketchUpload } from "./sketchImage";
const SketchBoard = lazy(() => import("./SketchBoard")); // 🎨 Phase 4: loaded only when a sketch is open
import { CODE_LANGS, exportName, highlightPieces } from "./canvas";
import type { CanvasController } from "./canvasBus";
import { useT } from "./i18n";
import { cardHtml } from "./studyRender";
import { setPendingMakeText } from "./studyHandoff";

interface Version {
  id: string;
  title: string;
  reason: string;
  chars: number;
  created_at: string | null;
}

export function downloadText(name: string, text: string, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const kb = (n: number) => `${Math.max(0, Math.round(n / 1000)).toLocaleString()} KB`;

export default function CanvasPanel({
  ctrl,
  onFlashcards,
  onSketchToChat,
}: {
  ctrl: CanvasController;
  onFlashcards: () => void;
  /** 🎨 "ask" = put the sketch picture on the message box; "cards" = send it asking for flashcards */
  onSketchToChat?: (img: Upload, mode: "ask" | "cards") => void;
}) {
  const { t } = useT();
  const doc = ctrl.doc;
  const [previewing, setPreviewing] = useState(false);
  const [menu, setMenu] = useState<null | "more" | "download">(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [title, setTitle] = useState(doc?.title || "");
  const taRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);

  useEffect(() => setTitle(doc?.title || ""), [doc?.id, doc?.title]);
  useEffect(() => {
    setPreviewing(false);
    setVersionsOpen(false);
    setVersions(null);
    setMenu(null);
  }, [doc?.id]);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(id);
  }, [notice]);
  // After Rosen's change: show the edited part (switch out of Preview so the highlight is visible).
  useEffect(() => {
    if (!ctrl.highlight.length) return;
    setPreviewing(false);
    const ta = taRef.current;
    if (!ta) return;
    const start = ctrl.highlight[0].start;
    const lines = (doc?.content || "").slice(0, start).split("\n").length;
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    ta.scrollTop = Math.max(0, (lines - 3) * lh);
    if (mirrorRef.current) mirrorRef.current.scrollTop = ta.scrollTop;
  }, [ctrl.highlight]);

  const html = useMemo(() => (previewing && doc?.kind === "doc" ? cardHtml(doc.content) : ""), [previewing, doc?.content, doc?.kind]);
  const pieces = useMemo(() => (doc && ctrl.highlight.length ? highlightPieces(doc.content, ctrl.highlight) : null), [doc?.content, ctrl.highlight]);

  if (!doc) return null;
  const isCode = doc.kind === "code";
  const isSketch = doc.kind === "sketch";
  const bytes = isSketch ? sketchBytes(doc.content) : 0;
  const strokes = isSketch ? parseSketch(doc.content).strokes.length : 0;
  const over = isSketch ? bytes > ctrl.limits.sketchBytes : doc.content.length > ctrl.limits.chars;
  const saveLabel = ctrl.saveState === "saving" ? t("canvas.saving") : ctrl.saveState === "saved" ? t("canvas.saved") : ctrl.saveState === "error" ? t("canvas.saveFailed") : "";
  const errorText = ctrl.error.startsWith("max:")
    ? t("canvas.tooLong", { max: ctrl.limits.chars.toLocaleString() })
    : ctrl.error.startsWith("sketchmax:")
      ? t("canvas.skFull", { max: kb(ctrl.limits.sketchBytes) })
      : ctrl.error;
  const sketchImg = () => {
    const img = sketchUpload(doc.content, doc.title);
    if (!img) setNotice(t(strokes ? "canvas.skNoImage" : "canvas.skEmptyAsk"));
    return img;
  };

  const select = () => {
    const ta = taRef.current;
    if (ta) ctrl.setSelection({ start: ta.selectionStart, end: ta.selectionEnd });
  };

  async function loadVersions() {
    setVersionsOpen(true);
    setVersions(null);
    try {
      await ctrl.flush();
      setVersions((await api<{ versions: Version[] }>(`/api/canvas/${doc!.id}/versions`)).versions);
    } catch {
      setVersions([]);
    }
  }
  async function keepVersion() {
    setMenu(null);
    try {
      await ctrl.flush();
      const r = await api<{ versions: Version[] }>(`/api/canvas/${doc!.id}/versions`, { method: "POST", body: JSON.stringify({ content: doc!.content, reason: "manual" }) });
      setNotice(t("canvas.kept"));
      if (versionsOpen) setVersions(r.versions);
    } catch (e: any) {
      setNotice(String(e?.message || t("common.somethingWrong")));
    }
  }
  async function restore(v: Version) {
    try {
      const r = await api<{ version: { content: string } }>(`/api/canvas/${doc!.id}/versions/${v.id}`);
      await ctrl.restore(r.version.content);
      setVersionsOpen(false);
      setNotice(t("canvas.restored"));
    } catch (e: any) {
      setNotice(String(e?.message || t("common.somethingWrong")));
    }
  }
  async function toNotes() {
    setMenu(null);
    try {
      await ctrl.flush();
      await api(`/api/canvas/${doc!.id}/note`, { method: "POST", body: JSON.stringify({ content: doc!.content }) });
      setNotice(t("canvas.toNotesDone"));
    } catch (e: any) {
      setNotice(String(e?.message || t("common.somethingWrong")));
    }
  }
  function flashcards() {
    setMenu(null);
    setPendingMakeText(doc!.content);
    onFlashcards();
  }
  const reasonLabel = (r: string) => t(r === "rosen" ? "canvas.reasonRosen" : r === "manual" ? "canvas.reasonManual" : r === "restore" ? "canvas.reasonRestore" : "canvas.reasonAuto");
  const ext = exportName(doc.title, "code", doc.lang, "code").split(".").pop() || "txt";

  return (
    <section className={`canvas-panel ${ctrl.mobileTab === "canvas" ? "on-top" : ""}`} aria-label={t("canvas.panelLabel")}>
      <header className="cv-head">
        <button type="button" className="cv-mobile-switch" onClick={() => ctrl.setMobileTab("chat")}>{t("canvas.showChat")}</button>
        <span className="cv-kind" title={isSketch ? t("canvas.kindSketch") : isCode ? t("canvas.kindCode") : t("canvas.kindDoc")} aria-hidden="true">{isSketch ? "🎨" : isCode ? "💻" : "📝"}</span>
        <input
          className="cv-title"
          value={title}
          maxLength={80}
          aria-label={t("canvas.renamePh")}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title.trim() !== doc.title ? ctrl.rename(title) : setTitle(doc.title)}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <span className={`cv-save ${ctrl.saveState}`} role="status" aria-live="polite">{saveLabel}</span>
        <button type="button" className="icon-btn cv-close" aria-label={t("canvas.close")} title={t("canvas.close")} onClick={ctrl.close}>✕</button>
      </header>
      <div className="cv-toolbar">
        {isSketch ? (
          <div className="cv-sketch-actions">
            <button type="button" className="btn small primary" disabled={!strokes} title={t("canvas.skAskHint")} onClick={() => { const img = sketchImg(); if (img) onSketchToChat?.(img, "ask"); }}>{t("canvas.skAsk")}</button>
            <button type="button" className="btn small" disabled={!strokes} onClick={() => { const img = sketchImg(); if (img) onSketchToChat?.(img, "cards"); }}>{t("canvas.skCards")}</button>
          </div>
        ) : isCode ? (
          <label className="cv-lang">
            <span className="muted small">{t("canvas.language")}</span>
            <select value={doc.lang || "text"} onChange={(e) => ctrl.setLang(e.target.value)}>
              {(CODE_LANGS.includes(doc.lang) || !doc.lang ? CODE_LANGS : [doc.lang, ...CODE_LANGS]).map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
        ) : (
          <div className="cv-seg" role="group">
            <button type="button" className={!previewing ? "on" : ""} aria-pressed={!previewing} onClick={() => setPreviewing(false)}>{t("canvas.edit")}</button>
            <button type="button" className={previewing ? "on" : ""} aria-pressed={previewing} onClick={() => setPreviewing(true)}>{t("canvas.preview")}</button>
          </div>
        )}
        <span className="cv-spacer" />
        <button type="button" className="btn small" onClick={() => (versionsOpen ? setVersionsOpen(false) : loadVersions())} aria-expanded={versionsOpen}>{t("canvas.versions")}</button>
        <div className="cv-menu-wrap">
          <button type="button" className="btn small" aria-haspopup="menu" aria-expanded={menu !== null} onClick={() => setMenu(menu ? null : "more")}>⋯ {t("canvas.more")}</button>
          {menu === "more" && (
            <div className="cv-menu" role="menu">
              {isSketch ? (
                <button type="button" role="menuitem" disabled={!strokes} onClick={() => { setMenu(null); if (!downloadSketchPng(doc.content, exportName(doc.title, "doc", "", "png"))) setNotice(t("canvas.skNoImage")); }}>{t("canvas.skDownloadPng")}</button>
              ) : (
                <>
                  <button type="button" role="menuitem" onClick={() => setMenu("download")}>{t("canvas.download")} ›</button>
                  <button type="button" role="menuitem" title={t("canvas.toNotesHint")} onClick={toNotes}>{t("canvas.toNotes")}</button>
                  <button type="button" role="menuitem" onClick={flashcards} disabled={doc.content.trim().length < 20}>{t("canvas.flashcards")}</button>
                </>
              )}
              <button type="button" role="menuitem" onClick={keepVersion}>{t("canvas.keepVersion")}</button>
            </div>
          )}
          {menu === "download" && (
            <div className="cv-menu" role="menu">
              {isCode && <button type="button" role="menuitem" onClick={() => { downloadText(exportName(doc.title, "code", doc.lang, "code"), doc.content); setMenu(null); }}>{t("canvas.downloadCode", { ext })}</button>}
              {!isCode && <button type="button" role="menuitem" onClick={() => { downloadText(exportName(doc.title, "doc", "", "md"), doc.content, "text/markdown"); setMenu(null); }}>{t("canvas.downloadMd")}</button>}
              <button type="button" role="menuitem" onClick={() => { downloadText(exportName(doc.title, doc.kind, doc.lang, "txt"), doc.content); setMenu(null); }}>{t("canvas.downloadTxt")}</button>
            </div>
          )}
        </div>
      </div>
      {ctrl.undo && (
        <div className="cv-undo" role="status">
          <span>{ctrl.undo.label ? `✨ ${ctrl.undo.label}` : t("canvas.changed")}</span>
          <button type="button" className="btn small" onClick={() => { ctrl.undoLast(); setNotice(t("canvas.undone")); }}>{t("canvas.undo")}</button>
        </div>
      )}
      {versionsOpen && (
        <div className="cv-versions">
          <div className="cv-versions-head"><strong>{t("canvas.versionsTitle")}</strong> <span className="muted small">{t("canvas.versionsKept", { n: ctrl.limits.versions })}</span></div>
          {versions === null ? (
            <div className="muted small">{t("common.loading")}</div>
          ) : versions.length === 0 ? (
            <div className="muted small">{t("canvas.versionsEmpty")}</div>
          ) : (
            <ul>
              {versions.map((v) => (
                <li key={v.id}>
                  <span>{v.created_at ? new Date(v.created_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "—"}</span>
                  <span className="muted small">{reasonLabel(v.reason)} · {isSketch ? kb(v.chars) : t("canvas.chars", { n: v.chars.toLocaleString() })}</span>
                  <button type="button" className="btn small" onClick={() => restore(v)}>{t("canvas.restore")}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className={`cv-body ${isSketch ? "sketch" : isCode ? "code" : "doc"}`}>
        {isSketch ? (
          <Suspense fallback={<div className="sk-loading muted small">{t("common.loading")}</div>}>
            <SketchBoard
              key={doc.id}
              content={doc.content}
              maxBytes={Math.max(ctrl.limits.sketchBytes, bytes)}
              onChange={(json) => ctrl.setContent(json)}
              onFull={() => setNotice(t("canvas.skFull", { max: kb(ctrl.limits.sketchBytes) }))}
              registerUndo={ctrl.setSketchUndo}
            />
          </Suspense>
        ) : previewing && !isCode ? (
          <div className="cv-preview md" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <div className="cv-editor">
            <div className="cv-mirror" ref={mirrorRef} aria-hidden="true">
              {pieces ? pieces.map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>)) : null}
              {"\n"}
            </div>
            <textarea
              ref={taRef}
              className="cv-text"
              value={doc.content}
              spellCheck={!isCode}
              wrap={isCode ? "off" : "soft"}
              placeholder={isCode ? t("canvas.placeholderCode") : t("canvas.placeholderDoc")}
              aria-label={doc.title}
              onChange={(e) => ctrl.setContent(e.target.value)}
              onSelect={select}
              onKeyUp={select}
              onMouseUp={select}
              onScroll={(e) => {
                if (mirrorRef.current) {
                  mirrorRef.current.scrollTop = e.currentTarget.scrollTop;
                  mirrorRef.current.scrollLeft = e.currentTarget.scrollLeft;
                }
              }}
              onKeyDown={(e) => {
                if (isCode && e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                  e.preventDefault();
                  const ta = e.currentTarget;
                  const s = ta.selectionStart;
                  const v = ta.value;
                  ctrl.setContent(v.slice(0, s) + "  " + v.slice(ta.selectionEnd));
                  requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2));
                }
              }}
            />
          </div>
        )}
      </div>
      <footer className="cv-foot">
        {isSketch ? (
          <>
            <span className={`small ${over ? "danger" : "muted"}`}>{t("canvas.skStrokes", { n: strokes.toLocaleString() })} · {kb(bytes)} / {kb(ctrl.limits.sketchBytes)}</span>
            <span className="muted small cv-tip">{t("canvas.skTip")}</span>
          </>
        ) : (
          <>
            <span className={`small ${over ? "danger" : "muted"}`}>{doc.content.length.toLocaleString()} / {ctrl.limits.chars.toLocaleString()}</span>
            <span className="muted small cv-tip">{t("canvas.selectionHint")}</span>
          </>
        )}
      </footer>
      {(notice || errorText) && <div className={`cv-notice ${errorText && !notice ? "err" : ""}`} role="status">{notice || errorText}</div>}
    </section>
  );
}
