// Rosen 5.0w Phase 3 — "🛡️ Moderation" page (admins only; the Worker enforces it too).
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { SettingsButton } from "./Settings";
import { dateLocale, t, tp, useT, type TKey } from "./i18n";
import { ProBadge } from "./ProBits";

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
  pro?: boolean; // 4.3w Rosen Pro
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

const ACTION_LABEL: Record<Action, TKey> = {
  warning: "admin.actWarn",
  "temporary suspension": "admin.actSuspend",
  "permanent ban": "admin.actBan",
  unban: "admin.actUnban",
};
const ACTION_APPLIED: Record<Action, TKey> = {
  warning: "admin.appliedWarn",
  "temporary suspension": "admin.appliedSuspend",
  "permanent ban": "admin.appliedBan",
  unban: "admin.appliedUnban",
};
const FILTER_LABEL: Record<(typeof FILTERS)[number], TKey> = {
  all: "admin.filterAll",
  warned: "admin.filterWarned",
  suspended: "admin.filterSuspended",
  banned: "admin.filterBanned",
  pro: "pro.filterPro",
};
const LOG_LABEL: Record<string, TKey> = {
  warning: "admin.logWarning",
  "temporary suspension": "admin.logSuspension",
  "permanent ban": "admin.logBan",
  unban: "admin.logUnban",
  "pro granted": "pro.logGranted",
  "pro removed": "pro.logRemoved",
};
const FILTERS = ["all", "warned", "suspended", "banned", "pro"] as const;
const DAY_CHIPS = [1, 3, 7, 14, 30, 90, 180, 365];

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(dateLocale(), { dateStyle: "medium", timeStyle: "short" }) : "—";
const ago = (iso: string | null) => {
  if (!iso) return t("admin.never");
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return tp("admin.minAgo", Math.max(1, Math.round(s / 60)));
  if (s < 86400) return tp("admin.hAgo", Math.round(s / 3600));
  if (s < 86400 * 60) return tp("admin.daysAgo", Math.round(s / 86400));
  return fmt(iso);
};

function Badge({ u }: { u: AdminUser }) {
  useT();
  if (u.status === "banned") return <span className="badge banned">{t("admin.badgeBanned")}</span>;
  if (u.status === "suspended") return <span className="badge suspended">{t("admin.badgeSuspended", { date: fmt(u.expires_at) })}</span>;
  if (u.warnings > 0) return <span className="badge warned">{tp("admin.badgeWarnings", u.warnings)}</span>;
  return <span className="badge active">{t("admin.badgeActive")}</span>;
}

export default function AdminPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  useT();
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
      if (filter === "pro") return u.pro === true;
      return true;
    });
  }, [users, q, filter]);

  const counts = useMemo(
    () => ({
      all: users.length,
      warned: users.filter((u) => u.warnings > 0).length,
      suspended: users.filter((u) => u.status === "suspended").length,
      banned: users.filter((u) => u.status === "banned").length,
      pro: users.filter((u) => u.pro === true).length,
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
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{t("admin.title")}</div>
          <div className="subtitle">{t("admin.subtitle")}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>

      <div className="admin">
        <div className="admin-tabs">
          <button className={tab === "users" ? "on" : ""} onClick={() => setTab("users")}>{t("admin.tabUsers")}</button>
          <button className={tab === "log" ? "on" : ""} onClick={() => setTab("log")}>{t("admin.tabLog")}</button>
        </div>

        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}

        {tab === "users" && (
          <>
            <div className="admin-tools">
              <input className="admin-search" placeholder={t("admin.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="btn small-btn" onClick={load} disabled={loading}>{t("admin.refresh")}</button>
            </div>
            <div className="admin-filters">
              {FILTERS.map((f) => (
                <button key={f} className={`pill ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
                  {t(FILTER_LABEL[f])} <span className="muted">{counts[f]}</span>
                </button>
              ))}
            </div>

            {loading && [0, 1, 2, 3].map((i) => <div key={i} className="skeleton tall" />)}
            {!loading && !shown.length && <p className="muted small">{t("admin.noMatches")}</p>}
            {!loading && <p className="muted small">{tp("admin.accounts", shown.length)}</p>}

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
              <span className="muted small">{t("admin.latest40")}</span>
              <button className="btn small-btn" onClick={loadLog}>{t("admin.refresh")}</button>
            </div>
            {log === null && [0, 1, 2].map((i) => <div key={i} className="skeleton tall" />)}
            {log && !log.length && <p className="muted small">{t("admin.noActions")}</p>}
            {log?.map((e) => <LogRow key={e.id} e={e} showTarget />)}
          </div>
        )}
      </div>
    </>
  );
}

function LogRow({ e, showTarget }: { e: LogEntry; showTarget?: boolean }) {
  useT();
  const label = LOG_LABEL[e.action] ? t(LOG_LABEL[e.action]) : e.action.replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <div className="log-row">
      <div className="log-head">
        <strong>{label}{e.duration_days ? ` · ${tp("admin.logDays", e.duration_days)}` : ""}</strong>
        {showTarget && <span> · {e.target_email || e.target_uid}</span>}
      </div>
      <div className="muted small">{fmt(e.created_at)} · {t("admin.by", { who: e.admin_email || t("admin.administrator") })}</div>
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
  useT();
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
      onUpdated(data.user, t(ACTION_APPLIED[action], { who: u.email || u.uid }));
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
      ? tp("admin.confirmSuspend", days, { email: u.email })
      : action === "permanent ban"
        ? t("admin.confirmBan", { email: u.email })
        : action === "warning"
          ? t("admin.confirmWarn", { email: u.email })
          : t("admin.confirmUnban", { email: u.email });

  return (
    <div className={`user-row ${open ? "open" : ""}`}>
      <button className="user-head" onClick={onToggle}>
        <div className="user-avatar">{(u.name || u.email || "?").slice(0, 1).toUpperCase()}</div>
        <div className="user-text">
          <div className="user-email">
            {u.email || t("admin.noEmail")} {u.isAdmin && <span className="badge admin">{t("admin.badgeAdmin")}</span>}
            {u.pro && <> <ProBadge /></>}
          </div>
          <div className="muted small">
            {u.name ? `${u.name} · ` : ""}{t("admin.lastSignIn", { when: ago(u.lastLogin) })}
          </div>
        </div>
        <Badge u={u} />
      </button>

      {open && (
        <div className="user-body">
          <div className="muted small mono">UID: {u.uid}</div>
          <div className="muted small">{t("admin.joined", { date: fmt(u.created), last: fmt(u.lastLogin) })}</div>
          {u.reason && <div className="small"><strong>{t("admin.currentReason")}</strong> {u.reason}</div>}
          {u.last_warning && <div className="small"><strong>{t("admin.latestWarning")}</strong> {u.last_warning}</div>}

          <ProToggle u={u} onUpdated={(nu, msg) => { onUpdated(nu, msg); setHistory(null); api<{ log: LogEntry[] }>(`/api/admin/users/${u.uid}/actions`).then((d) => setHistory(d.log)).catch(() => {}); }} />

          {locked ? (
            <p className="muted small">{t("admin.adminsLocked")}</p>
          ) : (
            <>
              <div className="action-row">
                {(Object.keys(ACTION_LABEL) as Action[]).map((a) => (
                  <button key={a} className={`pill ${action === a ? "on" : ""} ${a === "permanent ban" ? "danger" : ""}`} onClick={() => pick(a)}>
                    {t(ACTION_LABEL[a])}
                  </button>
                ))}
              </div>

              {action && (
                <div className="action-form">
                  {action === "temporary suspension" && (
                    <div className="days">
                      <label className="small muted">{t("admin.daysLabel")}</label>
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
                    placeholder={needsReason ? t("admin.reasonRequired") : t("admin.noteOptional")}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => { setReason(e.target.value); setConfirming(false); }}
                  />
                  {err && <p className="error small">{err}</p>}
                  {!confirming ? (
                    <button className="btn" disabled={!ready} onClick={() => setConfirming(true)}>{t("admin.continue")}</button>
                  ) : (
                    <div className="confirm">
                      <span className="small">{summary}</span>
                      <button className={`btn ${action === "unban" ? "primary" : "danger-btn"}`} disabled={busy} onClick={apply}>
                        {busy ? t("common.saving") : t("admin.yesApply")}
                      </button>
                      <button className="link small" onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          <div className="history">
            <div className="section-label">{t("admin.history")}</div>
            {history === null && <div className="skeleton" />}
            {history && !history.length && <p className="muted small">{t("admin.noHistory")}</p>}
            {history?.map((e) => <LogRow key={e.id} e={e} />)}
          </div>
          <AdminShares uid={u.uid} />
        </div>
      )}
    </div>
  );
}

/** 4.3w Rosen Pro: give / remove Pro (admins too, including yourself — it can't lock anyone out). Logged. */
function ProToggle({ u, onUpdated }: { u: AdminUser; onUpdated: (u: AdminUser, msg: string) => void }) {
  useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function toggle() {
    setBusy(true);
    setErr("");
    try {
      const data = await api<{ user: AdminUser }>(`/api/admin/users/${u.uid}/pro`, { method: "POST", body: JSON.stringify({ pro: !u.pro }) });
      onUpdated(data.user, t(data.user.pro ? "pro.adminGranted" : "pro.adminRevoked", { who: u.email || u.uid }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="pro-admin">
      <button type="button" className={`pill ${u.pro ? "on" : ""}`} disabled={busy} onClick={toggle}>
        {busy ? t("common.saving") : u.pro ? t("pro.adminRevoke") : t("pro.adminGrant")}
      </button>
      {u.isAdmin && <span className="muted small"> {t("pro.adminSelf")}</span>}
      {err && <p className="error small">{err}</p>}
    </div>
  );
}

/** 🔗 Share chats: this user's public shared links. Admins can open or remove them. */
function AdminShares({ uid }: { uid: string }) {
  useT();
  const [links, setLinks] = useState<{ id: string; title: string; views: number; messages: number; updated_at: string | null }[] | null>(null);
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    api<{ links: any[] }>(`/api/admin/users/${uid}/shares`)
      .then((d) => setLinks(d.links))
      .catch(() => setLinks([]));
  }, [uid]);
  async function remove(id: string) {
    if (confirm !== id) return setConfirm(id);
    setErr("");
    try {
      await api(`/api/admin/shares/${id}`, { method: "DELETE" });
      setLinks((ls) => (ls || []).filter((l) => l.id !== id));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setConfirm("");
    }
  }
  return (
    <div className="history admin-shares">
      <div className="section-label">{t("sharechat.manageTitle")}</div>
      {links === null && <div className="skeleton" />}
      {links && !links.length && <p className="muted small">{t("sharechat.noLinks")}</p>}
      {links?.map((l) => (
        <div key={l.id} className="admin-share-row">
          <a href={`/s/${l.id}`} target="_blank" rel="noopener noreferrer">{l.title || l.id}</a>
          <span className="muted small"> · {tp("sharechat.messages", l.messages)} · {tp("sharechat.views", l.views)}</span>
          <button type="button" className="btn small danger" onClick={() => remove(l.id)}>{confirm === l.id ? t("sharechat.confirmDelete") : t("sharechat.delete")}</button>
        </div>
      ))}
      {err && <p className="small error">{err}</p>}
    </div>
  );
}
