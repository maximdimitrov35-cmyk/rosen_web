// 🔗 Share chats (16 Dec 2026): the Share dialog for one chat, and Settings → 🔗 Shared links.
// Loaded only when opened (lazy), so the main bundle stays the same size.
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { dateLocale, useT } from "./i18n";
import { shareUrl, type SharedLinkInfo } from "./shareCore";
import { copyText } from "./ChatApp";

const urlOf = (id: string) => shareUrl(location.origin, id);
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", year: "numeric" }) : "");

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const { t } = useT();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    return () => opener?.focus?.();
  }, []);
  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="settings-panel share-panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={box}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="settings-head">
          <h2>{title}</h2>
          <button type="button" className="settings-x" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function LinkTools({ link, onUpdate, onDelete, busy }: { link: SharedLinkInfo; onUpdate: () => void; onDelete: () => void; busy: boolean }) {
  const { t, tp } = useT();
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const url = urlOf(link.id);
  const canShare = typeof navigator !== "undefined" && typeof (navigator as any).share === "function";
  return (
    <div className="share-link">
      <input className="share-url" readOnly value={url} aria-label={t("sharechat.copy")} onFocus={(e) => e.currentTarget.select()} />
      <div className="share-row">
        <button type="button" className="btn small primary" onClick={async () => setCopied(await copyText(url))}>{copied ? t("sharechat.copied") : t("sharechat.copy")}</button>
        {canShare && (
          <button type="button" className="btn small" onClick={() => (navigator as any).share({ title: link.title, url }).catch(() => {})}>{t("sharechat.shareSheet")}</button>
        )}
        <a className="btn small" href={url} target="_blank" rel="noopener noreferrer">{t("sharechat.open")}</a>
      </div>
      <div className="muted small share-meta">
        {t("sharechat.sharedOn", { date: fmtDate(link.updated_at || link.created_at) })} · {tp("sharechat.messages", link.messages)} · {tp("sharechat.views", link.views)}
      </div>
      <div className="share-row">
        <button type="button" className="btn small" disabled={busy} onClick={onUpdate}>{busy ? t("sharechat.updating") : t("sharechat.update")}</button>
        <button
          type="button"
          className="btn small danger"
          disabled={busy}
          onClick={() => (confirm ? onDelete() : setConfirm(true))}
          onBlur={() => setConfirm(false)}
        >
          {confirm ? t("sharechat.confirmDelete") : t("sharechat.delete")}
        </button>
      </div>
    </div>
  );
}

/** 🔗 Share one chat: create / copy / update / delete its link. */
export function ShareDialog({ chatId, title, onClose }: { chatId: string; title: string; onClose: () => void }) {
  const { t, tp } = useT();
  const [state, setState] = useState<{ link: SharedLinkInfo | null; count: number; limit: number; pro: boolean } | null>(null);
  const [showName, setShowName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    api<{ link: SharedLinkInfo | null; count: number; limit: number; pro: boolean }>(`/api/shares?chat=${encodeURIComponent(chatId)}`)
      .then((r) => {
        setState(r);
        setShowName(r.link?.show_name === true);
      })
      .catch((e) => setErr(e.message));
  }, [chatId]);

  async function save() {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const r = await api<{ link: SharedLinkInfo; trimmed: number; updated: boolean; count: number; limit: number }>("/api/shares", {
        method: "POST",
        body: JSON.stringify({ chat_id: chatId, show_name: showName }),
      });
      setState((s) => ({ link: r.link, count: r.count, limit: r.limit, pro: s?.pro ?? false }));
      setMsg([r.updated ? t("sharechat.updated") : "", r.trimmed ? tp("sharechat.trimmed", r.trimmed) : ""].filter(Boolean).join(" "));
    } catch (e: any) {
      setErr(e instanceof ApiError ? e.message : t("common.somethingWrong"));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!state?.link) return;
    setBusy(true);
    setErr("");
    try {
      await api(`/api/shares/${state.link.id}`, { method: "DELETE" });
      setState((s) => (s ? { ...s, link: null, count: Math.max(0, s.count - 1) } : s));
      setMsg(t("sharechat.deleted"));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleName(v: boolean) {
    setShowName(v);
    if (!state?.link) return;
    try {
      await api(`/api/shares/${state.link.id}`, { method: "PATCH", body: JSON.stringify({ show_name: v }) });
      setState((s) => (s && s.link ? { ...s, link: { ...s.link, show_name: v } } : s));
    } catch (e: any) {
      setShowName(!v);
      setErr(e.message);
    }
  }

  return (
    <Dialog title={t("sharechat.dialogTitle", { name: title })} onClose={onClose}>
      <p className="muted small">{t("sharechat.dialogHint")}</p>
      <p className="small share-warn" role="note">⚠️ {t("sharechat.warn")}</p>
      <p className="muted small">{t("sharechat.never")}</p>
      <label className="share-toggle">
        <input type="checkbox" checked={showName} disabled={busy || !state} onChange={(e) => toggleName(e.target.checked)} />
        <span>{t("sharechat.showName")}</span>
      </label>
      {!showName && <p className="muted small share-sub">{t("sharechat.showNameHint")}</p>}
      {!state && !err && <div className="center-inline"><div className="spinner" /></div>}
      {state && state.link && <LinkTools link={state.link} busy={busy} onUpdate={save} onDelete={remove} />}
      {state && !state.link && (
        <button type="button" className="btn primary" disabled={busy || state.count >= state.limit} onClick={save}>
          {busy ? t("sharechat.creating") : t("sharechat.create")}
        </button>
      )}
      {state && (
        <p className="muted small">
          {t("sharechat.limitNote", { n: state.count, max: state.limit })}
          {!state.pro && <> · 💎 {t("sharechat.limitPro", { max: 50 })}</>}
        </p>
      )}
      {msg && <p className="small share-ok" role="status">{msg}</p>}
      {err && <p className="small error" role="alert">{err}</p>}
    </Dialog>
  );
}

/** Settings → 🔗 Shared links: every link, with open / copy / update / delete. */
export function SharedLinksDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const [links, setLinks] = useState<SharedLinkInfo[] | null>(null);
  const [meta, setMeta] = useState<{ count: number; limit: number } | null>(null);
  const [busyId, setBusyId] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    api<{ links: SharedLinkInfo[]; count: number; limit: number }>("/api/shares")
      .then((r) => {
        setLinks(r.links);
        setMeta({ count: r.count, limit: r.limit });
      })
      .catch(() => setErr(t("sharechat.loadFailed")));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function update(l: SharedLinkInfo) {
    setBusyId(l.id);
    setErr("");
    try {
      const r = await api<{ link: SharedLinkInfo }>("/api/shares", { method: "POST", body: JSON.stringify({ chat_id: l.chat_id, show_name: l.show_name }) });
      setLinks((ls) => (ls || []).map((x) => (x.id === l.id ? r.link : x)));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId("");
    }
  }
  async function remove(l: SharedLinkInfo) {
    setBusyId(l.id);
    setErr("");
    try {
      await api(`/api/shares/${l.id}`, { method: "DELETE" });
      setLinks((ls) => (ls || []).filter((x) => x.id !== l.id));
      setMeta((m) => (m ? { ...m, count: Math.max(0, m.count - 1) } : m));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId("");
    }
  }

  return (
    <Dialog title={t("sharechat.manageTitle")} onClose={onClose}>
      <p className="muted small">{t("sharechat.manageHint")}</p>
      {meta && <p className="muted small">{t("sharechat.limitNote", { n: meta.count, max: meta.limit })}</p>}
      {!links && !err && <div className="center-inline"><div className="spinner" /></div>}
      {links && links.length === 0 && <p className="muted">{t("sharechat.noLinks")}</p>}
      {links && links.length > 0 && (
        <ul className="share-list">
          {links.map((l) => (
            <li key={l.id}>
              <div className="share-list-title">{l.title}</div>
              <LinkTools link={l} busy={busyId === l.id} onUpdate={() => update(l)} onDelete={() => remove(l)} />
            </li>
          ))}
        </ul>
      )}
      {err && <p className="small error" role="alert">{err}</p>}
    </Dialog>
  );
}

export default ShareDialog;
