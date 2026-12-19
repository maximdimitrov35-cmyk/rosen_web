// 🖼️ Canvas Phase 1 — the Canvas list (from the 🖼️ sidebar tile): new 📝 / 💻 / 🎨 (Phase 4), open, rename, delete (with confirm).
// Opening a Canvas goes back to the chat with the Canvas panel open next to it.
import { useEffect, useState } from "react";
import { api } from "./api";
import { canvasLimitsFor, type CanvasLimits } from "./canvas";
import type { CanvasController, CanvasMeta } from "./canvasBus";
import { useT } from "./i18n";
import { SettingsButton } from "./Settings";

interface ListReply {
  canvases: CanvasMeta[];
  count: number;
  limits: CanvasLimits;
  pro: boolean;
}

export default function CanvasPage({ ctrl, guest, onBack, onMenu, onOpened }: { ctrl: CanvasController | null; guest: boolean; onBack: () => void; onMenu: () => void; onOpened: () => void }) {
  const { t } = useT();
  const [list, setList] = useState<ListReply | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setLoadErr(false);
    try {
      const r = await api<ListReply>("/api/canvas");
      setList(r);
      ctrl?.setLimits(r.limits, r.pro);
    } catch {
      setLoadErr(true);
    }
  }
  useEffect(() => {
    if (!guest && ctrl) load();
  }, [guest]);

  const header = (
    <header className="topbar">
      <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
      <div className="topbar-title">
        <div className="title">{t("canvas.nav")}</div>
        <div className="subtitle">{t("canvas.intro")}</div>
      </div>
      <SettingsButton />
      <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
    </header>
  );
  if (guest || !ctrl) {
    return (
      <>
        {header}
        <div className="canvas-page"><p className="muted">{t("canvas.signIn")}</p></div>
      </>
    );
  }

  const limits = list?.limits || canvasLimitsFor(ctrl.pro);
  const full = Boolean(list && list.count >= limits.canvases);

  async function make(kind: "doc" | "code" | "sketch") {
    if (busy || !ctrl) return;
    setBusy(true);
    try {
      const title = kind === "code" ? t("canvas.untitledCode") : kind === "sketch" ? t("canvas.untitledSketch") : t("canvas.untitledDoc");
      await ctrl.create({ kind, title, lang: kind === "code" ? "python" : "", content: "" });
      onOpened();
    } catch (e: any) {
      setNotice(e?.data?.kind === "canvases" ? t("canvas.limitReached", { max: limits.canvases }) : String(e?.message || t("common.somethingWrong")));
    } finally {
      setBusy(false);
    }
  }
  async function open(id: string) {
    if (await ctrl!.openById(id)) onOpened();
    else setNotice(t("canvas.loadFailed"));
  }
  async function saveName() {
    if (!renaming || !renaming.title.trim()) return;
    const r = renaming;
    setRenaming(null);
    try {
      await api(`/api/canvas/${r.id}`, { method: "PUT", body: JSON.stringify({ title: r.title.trim() }) });
      if (ctrl!.doc?.id === r.id) ctrl!.rename(r.title);
      setList((l) => (l ? { ...l, canvases: l.canvases.map((c) => (c.id === r.id ? { ...c, title: r.title.trim() } : c)) } : l));
    } catch (e: any) {
      setNotice(String(e?.message || t("common.somethingWrong")));
    }
  }
  async function remove(id: string) {
    setConfirm(null);
    try {
      await api(`/api/canvas/${id}`, { method: "DELETE" });
      ctrl!.forget(id);
      setList((l) => (l ? { ...l, count: l.count - 1, canvases: l.canvases.filter((c) => c.id !== id) } : l));
      setNotice(t("canvas.deleted"));
    } catch (e: any) {
      setNotice(String(e?.message || t("common.somethingWrong")));
    }
  }

  return (
    <>
      {header}
      <div className="canvas-page">
        <div className="cvp-row">
          <button type="button" className="btn primary" disabled={busy || full} onClick={() => make("doc")}>{t("canvas.newDoc")}</button>
          <button type="button" className="btn" disabled={busy || full} onClick={() => make("code")}>{t("canvas.newCode")}</button>
          <button type="button" className="btn" disabled={busy || full} onClick={() => make("sketch")}>{t("canvas.newSketch")}</button>
          {list && <span className="muted small cvp-count">{t("canvas.count", { n: list.count, max: limits.canvases })}</span>}
        </div>
        {full && <p className="small muted" role="note">{t("canvas.limitReached", { max: limits.canvases })}</p>}
        {notice && <p className="small cvp-notice" role="status">{notice}</p>}
        {loadErr ? (
          <p className="muted">{t("canvas.loadFailed")} <button type="button" className="link" onClick={load}>{t("common.retry")}</button></p>
        ) : !list ? (
          <p className="muted small" role="status">{t("common.loading")}</p>
        ) : list.canvases.length === 0 ? (
          <p className="muted cvp-empty">{t("canvas.empty")}</p>
        ) : (
          <ul className="cvp-list">
            {list.canvases.map((c) => (
              <li key={c.id} className="cvp-item">
                <span className="cvp-ico" aria-hidden="true">{c.kind === "sketch" ? "🎨" : c.kind === "code" ? "💻" : "📝"}</span>
                {renaming?.id === c.id ? (
                  <input
                    className="cvp-rename"
                    autoFocus
                    maxLength={80}
                    value={renaming.title}
                    aria-label={t("canvas.renamePh")}
                    onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveName();
                      if (e.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  <button type="button" className="cvp-open" onClick={() => open(c.id)}>
                    <span className="cvp-title">{c.title}</span>
                    <span className="muted small">
                      {c.kind === "code" && c.lang ? `${c.lang} · ` : ""}
                      {c.kind === "sketch" ? t("canvas.kindSketch") : t("canvas.chars", { n: (c.chars || 0).toLocaleString() })}
                      {c.updated_at ? ` · ${new Date(c.updated_at).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}
                    </span>
                  </button>
                )}
                <span className="cvp-actions">
                  {renaming?.id === c.id ? (
                    <>
                      <button type="button" className="btn small" onClick={saveName}>{t("canvas.save")}</button>
                      <button type="button" className="link small" onClick={() => setRenaming(null)}>{t("canvas.cancel")}</button>
                    </>
                  ) : confirm === c.id ? (
                    <>
                      <span className="small cvp-confirm">{t("canvas.deleteConfirm", { title: c.title })}</span>
                      <button type="button" className="btn small danger" onClick={() => remove(c.id)}>{t("canvas.delete")}</button>
                      <button type="button" className="link small" onClick={() => setConfirm(null)}>{t("canvas.cancel")}</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="link small" onClick={() => setRenaming({ id: c.id, title: c.title })}>{t("canvas.rename")}</button>
                      <button type="button" className="link small danger" onClick={() => setConfirm(c.id)}>{t("canvas.delete")}</button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
