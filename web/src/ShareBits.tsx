// 4.3w Rosen Pro Phase 3 — 👥 Shared Notes UI: the owner's Share dialog and the recipient's "Shared with me" list.
// Both live inside 🗒️ Notes, so they only work after the user's own Hash Pass (the Worker checks it on every call).
import { useCallback, useEffect, useState } from "react";
import { ApiError, type VaultCall } from "./api";
import { useT } from "./i18n";
import { ProLock, usePro } from "./ProBits";
import { noteHtml } from "./NotesPage";
import { SHARE_LIMITS, type SharePerm, type ShareRecipient, type SharedNote } from "./shares";

const msg = (e: unknown, fallback: string) => (e instanceof ApiError && e.message ? e.message : fallback);

/** Owner: who can see this Normal note. Adding / changing = Pro; removing always works. */
export function ShareDialog({ call, noteId, name, onClose }: { call: VaultCall; noteId: string; name: string; onClose: () => void }) {
  const { t } = useT();
  const { pro } = usePro();
  const [list, setList] = useState<ShareRecipient[] | null>(null);
  const [email, setEmail] = useState("");
  const [perm, setPerm] = useState<SharePerm>("view");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call<{ recipients: ShareRecipient[] }>(`/api/notes/shares/${noteId}`)
      .then((r) => setList(r.recipients))
      .catch((e) => setErr(msg(e, t("shares.loadFailed"))));
  }, [call, noteId]);

  async function run(fn: () => Promise<{ recipients: ShareRecipient[] }>) {
    setBusy(true);
    setErr("");
    try {
      setList((await fn()).recipients);
      return true;
    } catch (e) {
      setErr(msg(e, t("shares.saveFailed")));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const add = async () => {
    if (await run(() => call(`/api/notes/shares/${noteId}`, { method: "POST", body: JSON.stringify({ email: email.trim(), perm }) }))) setEmail("");
  };
  const change = (r: ShareRecipient, p: SharePerm) => run(() => call(`/api/notes/shares/${noteId}/${r.uid}`, { method: "PATCH", body: JSON.stringify({ perm: p }) }));
  const remove = (r: ShareRecipient) => run(() => call(`/api/notes/shares/${noteId}/${r.uid}`, { method: "DELETE" }));
  const full = (list?.length || 0) >= SHARE_LIMITS.recipients;

  return (
    <div className="modal-wrap share-backdrop" role="presentation" onClick={onClose}>
      <div className="modal share-dialog" role="dialog" aria-modal="true" aria-label={t("shares.dialogTitle", { name })} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h3>{t("shares.dialogTitle", { name })}</h3>
        <p className="muted small">{t("shares.dialogHint")}</p>
        {!pro && <ProLock text={list?.length ? t("shares.keptNote") : t("shares.locked")} />}
        {list === null && !err && <div className="skeleton" />}
        {list && (
          <>
            <div className="muted small" translate="no">{t("shares.people", { n: list.length, total: SHARE_LIMITS.recipients })}</div>
            {list.length === 0 && <p className="muted small">{t("shares.nobody")}</p>}
            <ul className="share-list">
              {list.map((r) => (
                <li key={r.uid} className="share-row">
                  <span className="share-email">{r.email}</span>
                  {pro ? (
                    <select value={r.perm} disabled={busy} aria-label={t("shares.permLabel", { email: r.email })} onChange={(e) => change(r, e.target.value as SharePerm)}>
                      <option value="view">{t("shares.permView")}</option>
                      <option value="edit">{t("shares.permEdit")}</option>
                    </select>
                  ) : (
                    <span className="muted small">{r.perm === "edit" ? t("shares.permEdit") : t("shares.permView")}</span>
                  )}
                  <button type="button" className="link small danger" disabled={busy} aria-label={t("shares.removeLabel", { email: r.email })} onClick={() => remove(r)}>{t("shares.remove")}</button>
                </li>
              ))}
            </ul>
            {pro && !full && (
              <div className="share-add">
                <input type="email" value={email} placeholder={t("shares.emailPh")} aria-label={t("shares.emailLabel")} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === "Enter" && email.trim() && add()} />
                <select value={perm} aria-label={t("shares.permLabel", { email: email || "…" })} onChange={(e) => setPerm(e.target.value as SharePerm)}>
                  <option value="view">{t("shares.permView")}</option>
                  <option value="edit">{t("shares.permEdit")}</option>
                </select>
                <button type="button" className="btn primary" disabled={busy || !email.trim()} onClick={add}>{t("shares.add")}</button>
              </div>
            )}
          </>
        )}
        {err && <p className="error small" role="alert">{err}</p>}
        <div className="fin-actions">
          <button type="button" className="btn" onClick={onClose}>{t("shares.close")}</button>
        </div>
      </div>
    </div>
  );
}

/** Recipient: notes other people shared with me. Rosen's AI never reads these. */
export function SharedWithMe({ call }: { call: VaultCall }) {
  const { t } = useT();
  const [notes, setNotes] = useState<SharedNote[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; title: string; body: string } | null>(null);

  const load = useCallback(async () => {
    setErr("");
    try {
      setNotes((await call<{ notes: SharedNote[] }>("/api/notes/shared")).notes);
    } catch (e) {
      setErr(msg(e, t("shares.loadFailed")));
    }
  }, [call]);
  useEffect(() => {
    load();
  }, [load]);

  async function save() {
    if (!editing) return;
    setBusy(true);
    setErr("");
    try {
      const r = await call<{ note: SharedNote }>(`/api/notes/shared/${editing.id}`, { method: "PATCH", body: JSON.stringify({ title: editing.title, body: editing.body }) });
      setNotes((ns) => (ns || []).map((n) => (n.share_id === editing.id ? { ...n, ...r.note } : n)));
      setEditing(null);
    } catch (e) {
      setErr(msg(e, t("shares.saveFailed")));
    } finally {
      setBusy(false);
    }
  }
  async function leave(n: SharedNote) {
    if (typeof window !== "undefined" && !window.confirm(t("shares.leaveConfirm", { name: n.title || t("notes.untitled") }))) return;
    setBusy(true);
    try {
      await call(`/api/notes/shared/${n.share_id}`, { method: "DELETE" });
      setNotes((ns) => (ns || []).filter((x) => x.share_id !== n.share_id));
    } catch (e) {
      setErr(msg(e, t("shares.saveFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shared-notes">
      {err && <p className="error small" role="alert">{err}</p>}
      {notes === null && !err ? (
        <div className="center-inline"><div className="spinner" /></div>
      ) : !notes?.length ? (
        <p className="muted small">{t("shares.empty")}</p>
      ) : (
        <div className="note-grid">
          {notes.map((n) =>
            editing?.id === n.share_id ? (
              <article key={n.share_id} className="note-card note-editor">
                <input className="note-title-input" value={editing.title} maxLength={120} aria-label={t("notes.titlePh")} placeholder={t("notes.titlePh")} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
                <textarea className="note-textarea" value={editing.body} aria-label={t("notes.bodyAria")} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                <div className="fin-actions">
                  <button className="btn primary" disabled={busy} onClick={save}>{busy ? t("common.saving") : t("notes.saveNote")}</button>
                  <button className="btn" disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</button>
                </div>
              </article>
            ) : (
              <article key={n.share_id} className="note-card shared">
                <div className="note-card-top">
                  <h3>{n.title || t("notes.untitled")}</h3>
                  <span className="fin-cat" title={n.perm === "edit" ? t("shares.permEdit") : t("shares.permView")}>{n.perm === "edit" ? "✏️" : "👁"}</span>
                </div>
                <div className="muted small">{t("shares.from", { email: n.owner_email })} · {n.perm === "edit" ? t("shares.permEdit") : t("shares.permView")}</div>
                <div className="note-body md" dangerouslySetInnerHTML={{ __html: noteHtml(n.body.length > 1500 ? n.body.slice(0, 1500) + "…" : n.body) }} />
                {n.tags.length > 0 && <div className="note-card-tags">{n.tags.map((tg) => <span key={tg} className="fin-cat">#{tg}</span>)}</div>}
                <div className="fin-row-btns">
                  {n.perm === "edit" && <button className="btn small-btn" disabled={busy} onClick={() => setEditing({ id: n.share_id, title: n.title, body: n.body })}>{t("common.edit")}</button>}
                  <button className="btn small-btn" disabled={busy} aria-label={t("shares.leaveLabel", { name: n.title || t("notes.untitled") })} onClick={() => leave(n)}>{t("shares.leave")}</button>
                </div>
              </article>
            ),
          )}
        </div>
      )}
    </div>
  );
}
