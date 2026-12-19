// 🖼️ Canvas Phase 1 — Rosen's [[ROSEN_CANVAS]] block in chat.
//  • create  → a preview of the new Canvas + "🖼️ Open in Canvas" (nothing is saved until tapped).
//  • edit    → each change as − old / + new, with ✅ Accept / Reject (preview-first). Accept re-checks every anchor
//              against the CURRENT text: if the user changed that part meanwhile, it refuses and nothing changes.
//  • rewrite → a line diff of the whole Canvas, same buttons.
// Model text is only ever rendered as React text. Without a Canvas context (guests, shared pages) it is read-only.
import { useMemo, useState } from "react";
import type { CanvasBlock, UiValue } from "./blocks";
import { lineDiff } from "./canvas";
import { useCanvasBus } from "./canvasBus";
import { useT } from "./i18n";

const PREVIEW_LINES = 8;

export function CanvasCard({ b, value, onChange, canPlan }: { b: CanvasBlock; value?: UiValue; onChange: (v: UiValue) => void; canPlan: boolean }) {
  const { t } = useT();
  const bus = useCanvasBus();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const live = canPlan && bus ? bus : null;
  const icon = b.docKind === "code" ? "💻" : "📝";
  const before = live?.doc && (!b.canvasId || b.canvasId === live.doc.id) ? live.doc.content : "";
  const diff = useMemo(() => (b.action === "rewrite" ? lineDiff(before, b.content) : []), [b.action, before, b.content]);

  const reasonText = (r: string) =>
    r === "anchor_missing" ? t("canvas.anchorMissing")
      : r === "anchor_ambiguous" ? t("canvas.anchorAmbiguous")
      : r === "overlap" ? t("canvas.overlap")
      : r === "not_open" ? t("canvas.notOpen")
      : r === "empty" ? t("canvas.emptyEdit")
      : r === "too_long" ? t("canvas.tooLong", { max: (bus?.limits.chars || 0).toLocaleString() })
      : t("canvas.applyFailed");

  if (b.action === "create") {
    const lines = b.content.split("\n");
    const opened = value === "added";
    const open = async () => {
      if (!live || busy) return;
      setBusy(true);
      setErr("");
      try {
        await live.create({ title: b.title, kind: b.docKind, lang: b.lang, content: b.content });
        onChange("added");
      } catch (e: any) {
        setErr(e?.data?.kind === "canvases" ? t("canvas.limitNew") : String(e?.message || t("canvas.applyFailed")));
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="rb rb-canvas" translate="no">
        <div className="rb-canvas-head">
          <span aria-hidden="true">{icon}</span>
          <span className="rb-canvas-kicker">{t("canvas.cardNew")}</span>
          <strong className="rb-canvas-title">{b.title}</strong>
          {b.lang && <span className="rb-canvas-lang">{b.lang}</span>}
        </div>
        <pre className={`rb-canvas-peek ${b.docKind}`}>{lines.slice(0, PREVIEW_LINES).join("\n")}{lines.length > PREVIEW_LINES ? "\n…" : ""}</pre>
        <div className="rb-canvas-actions">
          {live ? (
            opened ? (
              <>
                <span className="muted small">{t("canvas.cardOpened")}</span>
                <button type="button" className="link small" disabled={busy} onClick={open}>{t("canvas.cardOpenAgain")}</button>
              </>
            ) : (
              <button type="button" className="btn primary small" disabled={busy} onClick={open}>{t("canvas.cardOpen")}</button>
            )
          ) : (
            <span className="muted small">{canPlan ? t("canvas.sharedReadOnly") : t("canvas.guestReadOnly")}</span>
          )}
        </div>
        {err && <div className="rb-canvas-err" role="alert">{err}</div>}
      </div>
    );
  }

  // edit / rewrite
  // 1 accepted, 0 rejected, 2 = 🎙️ applied by hands-free voice (Phase 3: no Accept tap; Undo stays one tap away)
  const raw = Array.isArray(value) ? value[0] : undefined;
  const byVoice = raw === 2;
  const decided = byVoice ? 1 : raw;
  const check = live && decided === undefined ? live.dryRun(b) : null;
  const accept = async () => {
    if (!live || busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await live.applyBlock(b, "preview");
      if (r.ok) onChange([1]);
      else setErr(reasonText(r.reason));
    } finally {
      setBusy(false);
    }
  };
  const notOpen = check && !check.ok && check.reason === "not_open";
  return (
    <div className={`rb rb-canvas edit ${decided === 1 ? "done" : decided === 0 ? "rejected" : ""}`} translate="no">
      <div className="rb-canvas-head">
        <span aria-hidden="true">✏️</span>
        <span className="rb-canvas-kicker">{b.action === "rewrite" ? t("canvas.cardRewrite") : t("canvas.cardEdit")}</span>
        {b.summary && <strong className="rb-canvas-title">{b.summary}</strong>}
        {b.action === "edit" && <span className="rb-canvas-lang">{t("canvas.editsCount", { n: b.edits.length })}</span>}
      </div>
      {decided === undefined && (
        <div className="rb-canvas-diff" role="group">
          {b.action === "edit"
            ? b.edits.map((e, i) => (
                <div key={i} className="cv-hunk">
                  {e.find && <pre className="cv-del" aria-label={t("canvas.remove")}>{e.find}</pre>}
                  {e.replace && <pre className="cv-add" aria-label={t("canvas.add")}>{e.replace}</pre>}
                </div>
              ))
            : diff.filter((d, i) => d.type !== "same" || diff[i - 1]?.type !== "same" || diff[i + 1]?.type !== "same").slice(0, 200).map((d, i) => (
                <pre key={i} className={d.type === "add" ? "cv-add" : d.type === "del" ? "cv-del" : "cv-same"}>{d.text || " "}</pre>
              ))}
        </div>
      )}
      {decided === 1 && !byVoice && <div className="muted small">{t("canvas.accepted")}</div>}
      {byVoice && (
        <div className="rb-canvas-actions">
          <span className="muted small">{t("canvas.appliedVoice")}</span>
          {live?.undo && (!b.canvasId || b.canvasId === live.doc?.id) && (
            <button type="button" className="btn small" onClick={() => live.undoLast()}>{t("canvas.undo")}</button>
          )}
        </div>
      )}
      {decided === 0 && <div className="muted small">{t("canvas.rejected")}</div>}
      {decided === undefined && (
        <div className="rb-canvas-actions">
          {!live ? (
            <span className="muted small">{canPlan ? t("canvas.sharedReadOnly") : t("canvas.guestReadOnly")}</span>
          ) : notOpen ? (
            <>
              <span className="muted small">{t("canvas.notOpen")}</span>
              {b.canvasId && <button type="button" className="btn small" onClick={() => live.openById(b.canvasId)}>{t("canvas.openTarget")}</button>}
            </>
          ) : (
            <>
              <button type="button" className="btn primary small" disabled={busy || (check !== null && !check.ok)} onClick={accept}>{t("canvas.accept")}</button>
              <button type="button" className="btn small" disabled={busy} onClick={() => onChange([0])}>{t("canvas.reject")}</button>
            </>
          )}
        </div>
      )}
      {decided === undefined && check && !check.ok && !notOpen && !err && <div className="rb-canvas-err" role="alert">{reasonText(check.reason)}</div>}
      {err && <div className="rb-canvas-err" role="alert">{err}</div>}
    </div>
  );
}
