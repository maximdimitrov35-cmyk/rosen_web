// 4.3w Rosen Pro — 🧠 Memory Manager page. Everyone (signed in) sees what Rosen remembers, can delete
// items and pause memory. Adding and editing (and the 60-item cap) are Rosen Pro; the Worker checks it all.
import { useEffect, useState } from "react";
import { api } from "./api";
import { SettingsButton } from "./Settings";
import { useT } from "./i18n";
import { ProBadge, ProLock, usePro } from "./ProBits";
import { MEMORY_ITEM_MAX } from "./pro";

interface MemoryData {
  items: string[];
  paused: boolean;
  limit: number;
  pro: boolean;
}

/** Server messages → the app language (the Worker's English texts for this page). */
function memError(t: ReturnType<typeof useT>["t"], msg: string, limit: number): string {
  if (/^Rosen can remember up to \d+ things\.$/.test(msg)) return t("pro.memFull", { n: limit });
  if (/^Each memory can be up to \d+ characters\.$/.test(msg)) return t("pro.memTooLong", { n: MEMORY_ITEM_MAX });
  if (msg === "That memory changed. Refresh and try again.") return t("pro.memStale");
  if (msg === "Editing memories is a Rosen Pro feature.") return t("pro.memLocked");
  return t("pro.memSaveFailed");
}

export default function MemoryPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const { t } = useT();
  const { pro } = usePro();
  const [data, setData] = useState<MemoryData | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ index: number | null; text: string } | null>(null);

  async function load() {
    setLoadErr(false);
    try {
      setData(await api<MemoryData>("/api/memory"));
    } catch {
      setLoadErr(true);
    }
  }
  useEffect(() => {
    load();
  }, [pro]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e: any) {
      setErr(memError(t, String(e?.message || ""), data?.limit || 0));
      if (String(e?.message || "").startsWith("That memory changed")) load();
    } finally {
      setBusy(false);
    }
  }

  const remove = (i: number) =>
    run(async () => {
      const r = await api<{ items: string[] }>("/api/memory/delete", { method: "POST", body: JSON.stringify({ index: i, text: data!.items[i] }) });
      setData((d) => (d ? { ...d, items: r.items } : d));
    });
  const togglePause = () =>
    run(async () => {
      const r = await api<{ paused: boolean }>("/api/memory/paused", { method: "PUT", body: JSON.stringify({ paused: !data!.paused }) });
      setData((d) => (d ? { ...d, paused: r.paused } : d));
    });
  const saveEdit = () =>
    run(async () => {
      if (!editing || !data) return;
      const text = editing.text.trim();
      const next = data.items.slice();
      if (editing.index === null) {
        if (text) next.push(text);
      } else if (text) next[editing.index] = text;
      else next.splice(editing.index, 1);
      const r = await api<{ items: string[] }>("/api/memory", { method: "PUT", body: JSON.stringify({ items: next }) });
      setData((d) => (d ? { ...d, items: r.items } : d));
      setEditing(null);
    });

  const canEdit = pro && data?.pro !== false;
  const full = !!data && data.items.length >= data.limit;

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{t("pro.memTitle")}</div>
          <div className="subtitle">{t("pro.memHint")}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>
      <div className="memory-page">
        {loadErr && (
          <div className="memory-card">
            <p className="small">{t("pro.memLoadFailed")}</p>
            <button type="button" className="btn" onClick={load}>{t("common.retry")}</button>
          </div>
        )}
        {!data && !loadErr && <div className="skeleton" />}
        {data && (
          <>
            <div className="memory-card memory-top">
              <label className="memory-pause">
                <input type="checkbox" checked={data.paused} disabled={busy} onChange={togglePause} /> {t("pro.memPause")}
              </label>
              <span className="muted small" translate="no">{`${data.items.length}/${data.limit}`}</span>
              {pro && <ProBadge />}
            </div>
            {data.paused && <p className="small memory-paused" role="status">{t("pro.memPausedNote")}</p>}
            {!canEdit && <ProLock text={t("pro.memLocked")} />}
            {data.items.length > data.limit && <p className="muted small">{t("pro.memUsed", { n: data.limit })}</p>}
            {data.items.length === 0 && <p className="muted small">{t("pro.memEmpty")}</p>}
            <ul className="memory-list">
              {data.items.map((item, i) =>
                editing?.index === i ? (
                  <li key={i} className="memory-item editing">
                    <MemoryEditor value={editing.text} onChange={(text) => setEditing({ index: i, text })} onSave={saveEdit} onCancel={() => setEditing(null)} busy={busy} />
                  </li>
                ) : (
                  <li key={i} className={`memory-item ${i >= data.limit ? "unused" : ""}`}>
                    <span className="memory-text">{item}</span>
                    {canEdit && (
                      <button type="button" className="link small" disabled={busy} aria-label={t("pro.memEditLabel", { text: item })} onClick={() => setEditing({ index: i, text: item })}>
                        {t("common.edit")}
                      </button>
                    )}
                    <button type="button" className="link small danger" disabled={busy} aria-label={t("pro.memDeleteLabel", { text: item })} onClick={() => remove(i)}>
                      {t("common.delete")}
                    </button>
                  </li>
                ),
              )}
            </ul>
            {canEdit && editing?.index === null && (
              <div className="memory-item editing">
                <MemoryEditor value={editing.text} onChange={(text) => setEditing({ index: null, text })} onSave={saveEdit} onCancel={() => setEditing(null)} busy={busy} />
              </div>
            )}
            {canEdit && !editing && (
              <button type="button" className="btn memory-add" disabled={busy || full} onClick={() => setEditing({ index: null, text: "" })}>
                {full ? t("pro.memFull", { n: data.limit }) : t("pro.memAdd")}
              </button>
            )}
            {err && <p className="error small" role="alert">{err}</p>}
          </>
        )}
      </div>
    </>
  );
}

function MemoryEditor({ value, onChange, onSave, onCancel, busy }: { value: string; onChange: (v: string) => void; onSave: () => void; onCancel: () => void; busy: boolean }) {
  const { t } = useT();
  return (
    <div className="memory-editor">
      <textarea
        className="memory-textarea"
        rows={2}
        autoFocus
        maxLength={MEMORY_ITEM_MAX}
        value={value}
        placeholder={t("pro.memAddPh")}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
      />
      <div className="memory-editor-row">
        <span className="muted small" translate="no">{`${Array.from(value).length}/${MEMORY_ITEM_MAX}`}</span>
        <button type="button" className="btn small" disabled={busy} onClick={onSave}>{busy ? t("common.saving") : t("common.save")}</button>
        <button type="button" className="link small" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}
