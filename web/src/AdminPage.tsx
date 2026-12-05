// Rosen 5.0w Phase 3 — "🛡️ Moderation" page (admins only; the Worker enforces it too).
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";

type Status = "active" | "suspended" | "banned";
interface AdminUser {
  uid: string;
  email: string;
  name: string;
  created: string | null;
  lastLogin: string | null;
  disabled: boolean;
  isAdmin: boolean;
  status: Status;
  warnings: number;
  last_warning: string | null;
  reason: string | null;
  expires_at: string | null;
}
interface LogEntry {
  id: string;
  action: string;
  reason: string;
  target_uid: string;
  target_email: string;
  admin_email: string;
  duration_days: number | null;
  created_at: string | null;
}
type Action = "warning" | "temporary suspension" | "permanent ban" | "unban";

const ACTION_LABEL: Record<Action, string> = {
  warning: "⚠️ Warn",
  "temporary suspension": "⏸️ Suspend",
  "permanent ban": "🚫 Ban",
  unban: "✅ Unban / lift",
};
const DAY_CHIPS = [1, 3, 7, 14, 30, 90, 180, 365];
const FILTERS = ["all", "warned", "suspended", "banned"] as const;

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} days ago`;
  return fmt(iso);
};

function Badge({ u }: { u: AdminUser }) {
  if (u.status === "banned") return <span className="badge banned">Banned</span>;
  if (u.status === "suspended") return <span className="badge suspended">Suspended until {fmt(u.expires_at)}</span>;
  if (u.warnings > 0) return <span className="badge warned">{u.warnings} warning{u.warnings === 1 ? "" : "s"}</span>;
  return <span className="badge active">Active</span>;
}

export default function AdminPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [tab, setTab] = useState<"users" | "log">("users");
  const [log, setLog] = useState<LogEntry[] | null>(null);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const data = await api<{ users: AdminUser[] }>("/api/admin/users");
      setUsers(data.users);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  async function loadLog() {
    setLog(null);
    try {
      const data = await api<{ log: LogEntry[] }>("/api/admin/log");
      setLog(data.log);
    } catch (e: any) {
      setError(e.message);
      setLog([]);
    }
  }
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (tab === "log" && log === null) loadLog();
  }, [tab]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return users.filter((u) => {
      if (s && !u.email.toLowerCase().includes(s) && !u.name.toLowerCase().includes(s) && !u.uid.toLowerCase().includes(s)) return false;
      if (filter === "warned") return u.warnings > 0;
      if (filter === "suspended") return u.status === "suspended";
      if (filter === "banned") return u.status === "banned";
      return true;
    });
  }, [users, q, filter]);

  const counts = useMemo(
    () => ({
      all: users.length,
      warned: users.filter((u) => u.warnings > 0).length,
      suspended: users.filter((u) => u.status === "suspended").length,
      banned: users.filter((u) => u.status === "banned").length,
    }),
    [users],
  );

  function updated(u: AdminUser, msg: string) {
    setUsers((list) => list.map((x) => (x.uid === u.uid ? u : x)));
    setNotice(msg);
    setLog(null);
    setTimeout(() => setNotice(""), 4000);
  }

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label="Open menu" onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">🛡️ Moderation</div>
          <div className="subtitle">Warnings, suspensions, bans and restoring access</div>
        </div>
        <button className="btn small-btn" onClick={onBack}>⬅ Back to chat</button>
      </header>

      <div className="admin">
        <div className="admin-tabs">
          <button className={tab === "users" ? "on" : ""} onClick={() => setTab("users")}>Users</button>
          <button className={tab === "log" ? "on" : ""} onClick={() => setTab("log")}>Moderation log</button>
        </div>

        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}

        {tab === "users" && (
          <>
            <div className="admin-tools">
              <input className="admin-search" placeholder="Search by email, name or UID…" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="btn small-btn" onClick={load} disabled={loading}>↻ Refresh</button>
            </div>
            <div className="admin-filters">
              {FILTERS.map((f) => (
                <button key={f} className={`pill ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
                  {f[0].toUpperCase() + f.slice(1)} <span className="muted">{counts[f]}</span>
                </button>
              ))}
            </div>

            {loading && [0, 1, 2, 3].map((i) => <div key={i} className="skeleton tall" />)}
            {!loading && !shown.length && <p className="muted small">No matching accounts.</p>}
            {!loading && <p className="muted small">{shown.length} account{shown.length === 1 ? "" : "s"}</p>}

            <div className="user-list">
              {!loading &&
                shown.map((u) => (
                  <UserRow key={u.uid} u={u} open={open === u.uid} onToggle={() => setOpen(open === u.uid ? null : u.uid)} onUpdated={updated} />
                ))}
            </div>
          </>
        )}

        {tab === "log" && (
          <div className="log">
            <div className="admin-tools">
              <span className="muted small">Latest 40 actions</span>
              <button className="btn small-btn" onClick={loadLog}>↻ Refresh</button>
            </div>
            {log === null && [0, 1, 2].map((i) => <div key={i} className="skeleton tall" />)}
            {log && !log.length && <p className="muted small">No moderation actions yet.</p>}
            {log?.map((e) => <LogRow key={e.id} e={e} showTarget />)}
          </div>
        )}
      </div>
    </>
  );
}

function LogRow({ e, showTarget }: { e: LogEntry; showTarget?: boolean }) {
  const label = e.action.replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <div className="log-row">
      <div className="log-head">
        <strong>{label}{e.duration_days ? ` · ${e.duration_days} day${e.duration_days === 1 ? "" : "s"}` : ""}</strong>
        {showTarget && <span> · {e.target_email || e.target_uid}</span>}
      </div>
      <div className="muted small">{fmt(e.created_at)} · by {e.admin_email || "administrator"}</div>
      {e.reason && <div className="small">{e.reason}</div>}
    </div>
  );
}

function UserRow({
  u,
  open,
  onToggle,
  onUpdated,
}: {
  u: AdminUser;
  open: boolean;
  onToggle: () => void;
  onUpdated: (u: AdminUser, msg: string) => void;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [days, setDays] = useState(7);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [history, setHistory] = useState<LogEntry[] | null>(null);

  useEffect(() => {
    if (open && history === null) {
      api<{ log: LogEntry[] }>(`/api/admin/users/${u.uid}/actions`)
        .then((d) => setHistory(d.log))
        .catch(() => setHistory([]));
    }
  }, [open]);

  function pick(a: Action) {
    setAction(action === a ? null : a);
    setConfirming(false);
    setErr("");
  }

  const needsReason = action !== null && action !== "unban";
  const daysOk = Number.isInteger(days) && days >= 1 && days <= 365;
  const ready = action !== null && (!needsReason || reason.trim()) && (action !== "temporary suspension" || daysOk);

  async function apply() {
    if (!action) return;
    setBusy(true);
    setErr("");
    try {
      const data = await api<{ user: AdminUser }>(`/api/admin/users/${u.uid}/action`, {
        method: "POST",
        body: JSON.stringify({ action, reason, days }),
      });
      onUpdated(data.user, `${ACTION_LABEL[action].replace(/^\S+\s/, "")} applied to ${u.email || u.uid}.`);
      setAction(null);
      setReason("");
      setConfirming(false);
      setHistory(null);
      api<{ log: LogEntry[] }>(`/api/admin/users/${u.uid}/actions`).then((d) => setHistory(d.log)).catch(() => {});
    } catch (e: any) {
      setErr(e.message);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  const locked = u.isAdmin;
  const summary =
    action === "temporary suspension"
      ? `Suspend ${u.email} for ${days} day${days === 1 ? "" : "s"}?`
      : action === "permanent ban"
        ? `Permanently ban ${u.email}?`
        : action === "warning"
          ? `Send ${u.email} a warning?`
          : `Restore access for ${u.email}?`;

  return (
    <div className={`user-row ${open ? "open" : ""}`}>
      <button className="user-head" onClick={onToggle}>
        <div className="user-avatar">{(u.name || u.email || "?").slice(0, 1).toUpperCase()}</div>
        <div className="user-text">
          <div className="user-email">
            {u.email || "(no email)"} {u.isAdmin && <span className="badge admin">Admin</span>}
          </div>
          <div className="muted small">
            {u.name ? `${u.name} · ` : ""}last sign-in {ago(u.lastLogin)}
          </div>
        </div>
        <Badge u={u} />
      </button>

      {open && (
        <div className="user-body">
          <div className="muted small mono">UID: {u.uid}</div>
          <div className="muted small">Joined {fmt(u.created)} · last sign-in {fmt(u.lastLogin)}</div>
          {u.reason && <div className="small"><strong>Current reason:</strong> {u.reason}</div>}
          {u.last_warning && <div className="small"><strong>Latest warning:</strong> {u.last_warning}</div>}

          {locked ? (
            <p className="muted small">Admins can't be moderated from here.</p>
          ) : (
            <>
              <div className="action-row">
                {(Object.keys(ACTION_LABEL) as Action[]).map((a) => (
                  <button key={a} className={`pill ${action === a ? "on" : ""} ${a === "permanent ban" ? "danger" : ""}`} onClick={() => pick(a)}>
                    {ACTION_LABEL[a]}
                  </button>
                ))}
              </div>

              {action && (
                <div className="action-form">
                  {action === "temporary suspension" && (
                    <div className="days">
                      <label className="small muted">Days (1–365)</label>
                      <div className="day-chips">
                        {DAY_CHIPS.map((d) => (
                          <button key={d} className={`pill ${days === d ? "on" : ""}`} onClick={() => { setDays(d); setConfirming(false); }}>{d}</button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={365}
                          value={days}
                          onChange={(e) => { setDays(Math.floor(Number(e.target.value))); setConfirming(false); }}
                        />
                      </div>
                    </div>
                  )}
                  <textarea
                    placeholder={needsReason ? "Reason (required — the user will see it)" : "Note (optional)"}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => { setReason(e.target.value); setConfirming(false); }}
                  />
                  {err && <p className="error small">{err}</p>}
                  {!confirming ? (
                    <button className="btn" disabled={!ready} onClick={() => setConfirming(true)}>Continue</button>
                  ) : (
                    <div className="confirm">
                      <span className="small">{summary}</span>
                      <button className={`btn ${action === "unban" ? "primary" : "danger-btn"}`} disabled={busy} onClick={apply}>
                        {busy ? "Saving…" : "Yes, apply"}
                      </button>
                      <button className="link small" onClick={() => setConfirming(false)}>Cancel</button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div className="history">
            <div className="section-label">HISTORY</div>
            {history === null && <div className="skeleton" />}
            {history && !history.length && <p className="muted small">No moderation history.</p>}
            {history?.map((e) => <LogRow key={e.id} e={e} />)}
          </div>
        </div>
      )}
    </div>
  );
}
