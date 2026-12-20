// 📊 Admin stats for today (11 Dec 2026). Admins only: the button is shown when /api/me says isAdmin,
// and GET /api/admin/stats checks it again on the server (403 for everyone else).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useT, type TKey } from "./i18n";

/** Day the counters went live (America/New_York). Set to the push day. */
export const STATS_SINCE = "2026-12-11";

export type StatKey =
  | "messages"
  | "groq_tokens"
  | "groq_calls"
  | "active_users"
  | "signups"
  | "guest_sessions"
  | "searches"
  | "images"
  | "automation_runs"
  | "emails"
  | "router_calls"
  | "router_searches"
  | "router_tokens"
  | "app_messages";

export interface AdminStatsData {
  day: string;
  counters: Partial<Record<StatKey, number | null>>;
  groqAllowance: number;
  pro: { total: number; stripe: number; admin: number; expired: number; capped: boolean } | null;
  ai?: AiMeterRow[]; // 🔀 provider mix: per-model use today vs the approximate free allowance
  aiOverride?: AiOverride;
}

/** 🔀 One row of the AI meter (worker/ai.ts aiMeter). */
export interface AiMeterRow {
  key: string;
  label: string;
  provider: "gemini" | "groq" | "cf";
  used: number;
  limit: number;
  unit: "requests" | "minutes";
  resetAt: number;
  resetZone: string;
  cooling: boolean;
}
export type AiOverride = "auto" | "gemini" | "groq";
const OVERRIDE_LABELS: [AiOverride, TKey][] = [
  ["auto", "stats.overrideAuto"],
  ["gemini", "stats.overrideGemini"],
  ["groq", "stats.overrideGroq"],
];

/** Rows in the order they show (Groq tokens has its own row with calls + share of the daily allowance). */
const ROWS: { key: StatKey; label: TKey; icon: string }[] = [
  { key: "messages", label: "stats.messages", icon: "💬" },
  { key: "active_users", label: "stats.activeUsers", icon: "🙋" },
  { key: "signups", label: "stats.signups", icon: "✨" },
  { key: "guest_sessions", label: "stats.guestSessions", icon: "👤" },
  { key: "searches", label: "stats.searches", icon: "🔎" },
  { key: "images", label: "stats.images", icon: "🎨" },
  { key: "automation_runs", label: "stats.automationRuns", icon: "🤖" },
  { key: "emails", label: "stats.emails", icon: "✉️" },
  { key: "app_messages", label: "stats.appMessages", icon: "📨" },
];

/** 📊 next to the ⚙️ gear. Render it only for admins. Icon-only on phones. */
export function AdminStatsButton({ className = "" }: { className?: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`settings-btn admin-stats-btn ${className}`}
        aria-label={t("stats.open")}
        title={t("stats.open")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">📊</span>
        <span className="settings-btn-label">{t("stats.button")}</span>
      </button>
      {open && <AdminStatsPanel onClose={() => setOpen(false)} />}
    </>
  );
}

export function AdminStatsPanel({ onClose }: { onClose: () => void }) {
  const { t, tp, locale } = useT();
  const [data, setData] = useState<AdminStatsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [ovBusy, setOvBusy] = useState(false);
  const [ovFailed, setOvFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const d = await api<AdminStatsData>("/api/admin/stats");
      if (alive.current) setData(d);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    opener.current = document.activeElement;
    box.current?.focus({ preventScroll: true });
    void load();
    return () => {
      alive.current = false;
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [load]);

  const loc = locale ?? "en-GB";
  const num = (n: number) => n.toLocaleString(loc);
  const show = (v: number | null | undefined) => (typeof v === "number" ? num(v) : "—");
  const fmtDay = (day: string) => {
    const d = new Date(`${day}T12:00:00Z`);
    if (isNaN(d.getTime())) return day;
    return new Intl.DateTimeFormat(loc, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  };

  async function setOverride(mode: AiOverride) {
    if (ovBusy || data?.aiOverride === mode) return;
    setOvBusy(true);
    setOvFailed(false);
    try {
      const r = await api<{ aiOverride: AiOverride }>("/api/admin/ai-override", { method: "POST", body: JSON.stringify({ mode }) });
      if (alive.current) setData((d) => (d ? { ...d, aiOverride: r.aiOverride } : d));
    } catch {
      if (alive.current) setOvFailed(true);
    } finally {
      if (alive.current) setOvBusy(false);
    }
  }
  const fmtReset = (ms: number) =>
    new Intl.DateTimeFormat(loc, { weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(ms));

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  }

  const c = data?.counters || {};
  const tokens = typeof c.groq_tokens === "number" ? c.groq_tokens : null;
  const allowance = data?.groqAllowance || 200_000;
  const pct = tokens === null ? null : Math.min(999, Math.round((tokens / allowance) * 100));

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings-panel admin-stats" role="dialog" aria-modal="true" aria-labelledby="admin-stats-title" ref={box} tabIndex={-1} onKeyDown={onKey}>
        <div className="settings-head">
          <h2 id="admin-stats-title">📊 {t("stats.title")}</h2>
          <button type="button" className="settings-x" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        <div className="as-bar">
          <span className="muted small as-day">{data ? t("stats.day", { date: fmtDay(data.day) }) : "\u00a0"}</span>
          <button type="button" className="btn small as-refresh" onClick={() => void load()} disabled={loading}>
            {loading && data ? t("stats.refreshing") : t("stats.refresh")}
          </button>
        </div>

        {failed && <p className="small as-error" role="alert">{t("stats.loadFailed")}</p>}
        {!data && loading && <div className="center-inline as-loading"><div className="spinner" /></div>}

        {data && (
          <dl className="as-list" aria-busy={loading}>
            <div className="as-row as-groq">
              <dt><span aria-hidden="true">⚡</span> {t("stats.groqTokens")}</dt>
              <dd>
                <strong className="as-num" data-stat="groq_tokens">{show(tokens)}</strong>
                <span className="as-sub muted small">
                  {tp("stats.groqCalls", typeof c.groq_calls === "number" ? c.groq_calls : 0)}
                  {pct !== null && <> · {t("stats.groqShare", { pct, allowance: num(allowance) })}</>}
                </span>
                {pct !== null && (
                  <span className={`as-meter ${pct >= 80 ? "hot" : ""}`} aria-hidden="true">
                    <span style={{ width: `${Math.min(100, pct)}%` }} />
                  </span>
                )}
              </dd>
            </div>
            <div className="as-row as-router">
              <dt><span aria-hidden="true">🧭</span> {t("stats.routerChecks")}</dt>
              <dd>
                <strong className="as-num" data-stat="router_calls">{show(c.router_calls)}</strong>
                <span className="as-sub muted small">
                  {t("stats.routerSub", {
                    yes: num(typeof c.router_searches === "number" ? c.router_searches : 0),
                    tokens: num(typeof c.router_tokens === "number" ? c.router_tokens : 0),
                  })}
                </span>
              </dd>
            </div>
            {ROWS.map((r) => (
              <div className="as-row" key={r.key}>
                <dt><span aria-hidden="true">{r.icon}</span> {t(r.label)}</dt>
                <dd><strong className="as-num" data-stat={r.key}>{show(c[r.key])}</strong></dd>
              </div>
            ))}
            <div className="as-row as-pro">
              <dt><span aria-hidden="true">💎</span> {t("stats.proUsers")}</dt>
              <dd>
                <strong className="as-num" data-stat="pro_total">{data.pro ? num(data.pro.total) : "—"}</strong>
                {data.pro && (
                  <span className="as-sub muted small">
                    {t("stats.proSplit", { stripe: num(data.pro.stripe), admin: num(data.pro.admin) })}
                    {data.pro.expired > 0 && <> · {tp("stats.proExpired", data.pro.expired)}</>}
                  </span>
                )}
                {data.pro?.capped && <span className="as-sub muted small">{t("stats.proCapped", { n: num(data.pro.total + data.pro.expired) })}</span>}
              </dd>
            </div>
          </dl>
        )}

        {data?.ai && data.ai.length > 0 && (
          <>
            <h3 className="as-ai-head">{t("stats.aiTitle")}</h3>
            <dl className="as-list as-ai" aria-busy={loading}>
              {data.ai.map((r) => {
                const share = r.limit > 0 ? Math.min(999, Math.round((r.used / r.limit) * 100)) : 0;
                return (
                  <div className={`as-row as-ai-row ${r.cooling ? "cool" : ""}`} key={r.key} title={r.cooling ? t("stats.aiCooling") : undefined}>
                    <dt>{r.label}</dt>
                    <dd>
                      <strong className="as-num" data-stat={`ai_${r.key}`}>
                        {t("stats.aiUsed", { used: num(r.used), limit: num(r.limit), unit: t(r.unit === "minutes" ? "stats.aiMin" : "stats.aiReq") })}
                      </strong>
                      <span className="as-sub muted small">{t("stats.aiReset", { time: fmtReset(r.resetAt) })}</span>
                      <span className={`as-meter ${share >= 80 ? "hot" : ""}`} aria-hidden="true">
                        <span style={{ width: `${Math.min(100, share)}%` }} />
                      </span>
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="muted small settings-hint">{t("stats.aiNote")}</p>
            <div className="settings-label" id="as-override-label">{t("stats.override")}</div>
            <div className="as-override" role="group" aria-labelledby="as-override-label">
              {OVERRIDE_LABELS.map(([mode, label]) => (
                <button key={mode} type="button" aria-pressed={(data.aiOverride || "auto") === mode} disabled={ovBusy} onClick={() => void setOverride(mode)}>
                  {t(label)}
                </button>
              ))}
            </div>
            <p className="muted small settings-hint">{t("stats.overrideHint")}</p>
            {ovFailed && <p className="small as-error" role="alert">{t("stats.overrideFailed")}</p>}
          </>
        )}

        <p className="muted small settings-hint as-foot">{t("stats.since", { date: fmtDay(STATS_SINCE) })}</p>
      </div>
    </div>
  );
}
