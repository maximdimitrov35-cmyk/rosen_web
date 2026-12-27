// 4.3w Rosen Pro Phase 3 — 🤖 Automations page (🧠 renamed "Agents" 26 Dec 2026; agent-only bits live in AgentBits.tsx). Everyone (signed in) can see, pause and delete their jobs;
// creating, editing and resuming are Rosen Pro. The Worker checks every rule again (worker/automations.ts).
import { useEffect, useState } from "react";
import { api } from "./api";
import { SettingsButton } from "./Settings";
import { useT, type TKey } from "./i18n";
import { ProBadge, ProLock, usePro } from "./ProBits";
import { AUTOMATION_LIMITS as L, COUNTDOWN_DAYS, cleanAutomation, isStudyKind, nextRun, presetFor, type AutoKind, type Automation, type RepeatType, type StudyKind } from "./automations";
import MessagingCard from "./MessagingCard";
import type { MessagingState } from "./messaging";
import { AGENT_GOAL_MAX, AgentActivity, AgentFields, ApprovalsCard, agentBody, emptyAgentDraft, type AgentDraft } from "./AgentBits";

interface ListData {
  automations: Automation[];
  limit: number;
  pro: boolean;
  runsPerDay: number;
  agentLimit?: number;
  agentRunsPerDay?: number;
}
interface Draft {
  id: string | null;
  kind: AutoKind;
  title: string;
  prompt: string;
  type: RepeatType;
  times: string[];
  days: number[];
  date: string;
  city: string;
  search: boolean;
  chat_id: string;
  email_result: boolean;
  send_discord: boolean;
  send_telegram: boolean;
  deck_id: string; // 📚 study kinds ("" = all decks)
  days_before: number;
  agent: AgentDraft; // 🧠 kind "agent" only
}

export const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const todayIn = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export function fmtWhen(iso: string | null, locale?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function draftFrom(a: Automation | null, kind: AutoKind, t: (k: TKey) => string): Draft {
  if (a)
    return { id: a.id, kind: a.kind, title: a.title, prompt: a.prompt, type: a.schedule.type, times: a.schedule.times.length ? a.schedule.times : ["08:00"], days: a.schedule.days, date: a.schedule.date || todayIn(a.tz), city: a.city?.name || "", search: a.search, chat_id: a.chat_id || "", email_result: a.email_result === true, send_discord: a.send_discord === true, send_telegram: a.send_telegram === true, deck_id: a.deck_id || "", days_before: a.days_before || COUNTDOWN_DAYS.default, agent: a.agent ? { tools: a.agent.tools, auto_send: a.agent.auto_send, webhook_saved: a.agent.webhook, webhook_url: "", webhook_clear: false, watch_url: a.agent.watch_url || "", triggers: a.agent.triggers || [], events_only: a.agent.events_only === true } : emptyAgentDraft() };
  const tz = browserTz();
  if (isStudyKind(kind)) return studyDraft(kind, "", t);
  if (kind === "briefing") return { id: null, kind, title: t("automations.briefingName"), prompt: "", type: "daily", times: ["07:00"], days: [], date: todayIn(tz), city: "", search: false, chat_id: "", email_result: false, send_discord: false, send_telegram: false, deck_id: "", days_before: COUNTDOWN_DAYS.default, agent: emptyAgentDraft() };
  if (kind === "agent") return { id: null, kind, title: "", prompt: "", type: "daily", times: ["18:00"], days: [], date: todayIn(tz), city: "", search: false, chat_id: "", email_result: false, send_discord: false, send_telegram: false, deck_id: "", days_before: COUNTDOWN_DAYS.default, agent: emptyAgentDraft() };
  if (kind === "weekly") return { id: null, kind, title: t("automations.weeklyName"), prompt: "", type: "weekly", times: ["18:00"], days: [0], date: todayIn(tz), city: "", search: false, chat_id: "", email_result: false, send_discord: false, send_telegram: false, deck_id: "", days_before: COUNTDOWN_DAYS.default, agent: emptyAgentDraft() };
  return { id: null, kind, title: "", prompt: "", type: "daily", times: ["08:00"], days: [], date: todayIn(tz), city: "", search: false, chat_id: "", email_result: false, send_discord: false, send_telegram: false, deck_id: "", days_before: COUNTDOWN_DAYS.default, agent: emptyAgentDraft() };
}

const STUDY_NAMES: Record<StudyKind, TKey> = { study_daily: "studyauto.dailyName", study_countdown: "studyauto.countdownName", study_weekly: "studyauto.weeklyName" };
/** 📚 Phase 4: a study automation with sensible defaults (📚 17:00 daily, ⏳ 07:30 daily from 7 days before, 📈 Sunday 18:00). */
export function studyDraft(kind: StudyKind, deckId: string, t: (k: TKey) => string): Draft {
  const p = presetFor(kind);
  return { id: null, kind, title: t(STUDY_NAMES[kind]), prompt: "", type: p.schedule.type, times: p.schedule.times, days: p.schedule.days, date: todayIn(browserTz()), city: "", search: false, chat_id: "", email_result: false, send_discord: false, send_telegram: false, deck_id: deckId, days_before: COUNTDOWN_DAYS.default, agent: emptyAgentDraft() };
}
export const KIND_ICON: Record<AutoKind, string> = { briefing: "☀️ ", weekly: "📊 ", custom: "✨ ", study_daily: "📚 ", study_countdown: "⏳ ", study_weekly: "📈 ", agent: "🧠 " };

export function bodyFrom(d: Draft, tz: string, link?: Automation["link"]) {
  return {
    kind: d.kind,
    title: d.title,
    prompt: d.prompt,
    schedule: { type: d.type, times: d.times, days: d.type === "weekly" ? d.days : [], date: d.type === "once" ? d.date : null },
    tz,
    city: d.city.trim(),
    search: d.kind === "custom" && d.search,
    chat_id: d.chat_id || null,
    email_result: d.email_result === true,
    send_discord: d.send_discord === true,
    send_telegram: d.send_telegram === true,
    ...(isStudyKind(d.kind) ? { deck_id: d.deck_id || null, days_before: d.days_before } : {}),
    ...(d.kind === "agent" ? { ...agentBody(d.agent), city: "", search: false, chat_id: null, email_result: false, send_discord: false } : {}),
    ...(link ? { link } : {}),
  };
}

export default function AutomationsPage({ chats, onBack, onMenu }: { chats: { id: string; title: string }[]; onBack: () => void; onMenu: () => void }) {
  const { t, locale } = useT();
  const { pro } = usePro();
  const [data, setData] = useState<ListData | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  // ▶️ Run now: per-automation feedback (running / done note / error). Not saved anywhere: it's just this visit.
  const [runs, setRuns] = useState<Record<string, { state: "running" | "done" | "error"; text: string }>>({});
  // 📨 Discord / Telegram connections (null until loaded; a failed load just hides the card).
  const [msg, setMsg] = useState<MessagingState | null>(null);
  // 🧠 which agent's Activity is open, and a tick that reloads ✋ approvals after a run
  const [openLog, setOpenLog] = useState("");
  const [approvalTick, setApprovalTick] = useState(0);

  async function load() {
    setLoadErr(false);
    try {
      api<MessagingState>("/api/messaging").then(setMsg, () => {});
      setData(await api<ListData>("/api/automations"));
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
      setErr(String(e?.message || "") || t("automations.saveFailed"));
    } finally {
      setBusy(false);
    }
  }
  const replace = (a: Automation) => setData((d) => (d ? { ...d, automations: d.automations.some((x) => x.id === a.id) ? d.automations.map((x) => (x.id === a.id ? a : x)) : [...d.automations, a] } : d));

  const save = () =>
    run(async () => {
      if (!draft) return;
      const old = data?.automations.find((a) => a.id === draft.id);
      const tz = old?.tz || browserTz();
      const body = bodyFrom(draft, tz, old?.link);
      // No early check here: the Worker checks everything and answers in the app language.
      const r = draft.id
        ? await api<{ automation: Automation }>(`/api/automations/${draft.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api<{ automation: Automation }>("/api/automations", { method: "POST", body: JSON.stringify(body) });
      replace(r.automation);
      setDraft(null);
    });
  const setEnabled = (a: Automation, enabled: boolean) =>
    run(async () => {
      const r = await api<{ automation: Automation }>(`/api/automations/${a.id}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
      replace(r.automation);
    });
  const remove = (a: Automation) =>
    run(async () => {
      if (typeof window !== "undefined" && !window.confirm(t("automations.deleteConfirm", { name: a.title }))) return;
      await api(`/api/automations/${a.id}`, { method: "DELETE" });
      setData((d) => (d ? { ...d, automations: d.automations.filter((x) => x.id !== a.id) } : d));
    });

  const runNow = async (a: Automation) => {
    setRuns((r) => ({ ...r, [a.id]: { state: "running", text: "" } }));
    try {
      const r = await api<{ automation: Automation; chat_id: string; automations_chat: boolean; agent?: { status: string; summary: string } }>(`/api/automations/${a.id}/run`, { method: "POST", body: "{}" });
      if (r.automation) replace(r.automation);
      if (r.agent) {
        setApprovalTick((n) => n + 1);
        if (openLog === a.id) setOpenLog(""), setTimeout(() => setOpenLog(a.id), 0);
        setRuns((x) => ({ ...x, [a.id]: { state: "done", text: r.agent!.status === "ok" ? t("agents.ranAgent") : t("agents.ranNothing") } }));
        return;
      }
      const chat = !r.automations_chat ? chats.find((c) => c.id === r.chat_id) : undefined;
      setRuns((x) => ({ ...x, [a.id]: { state: "done", text: chat ? t("automations.ranChat", { chat: chat.title }) : t("automations.ranAuto") } }));
    } catch (e: any) {
      setRuns((x) => ({ ...x, [a.id]: { state: "error", text: String(e?.message || "") || t("automations.runFailed") } }));
    }
  };

  const canEdit = pro && data?.pro !== false;
  const full = !!data && data.automations.length >= data.limit;

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{t("automations.title")}</div>
          <div className="subtitle">{t("automations.hint")}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>
      <div className="memory-page auto-page">
        {loadErr && (
          <div className="memory-card">
            <p className="small">{t("automations.loadFailed")}</p>
            <button type="button" className="btn" onClick={load}>{t("common.retry")}</button>
          </div>
        )}
        {!data && !loadErr && <div className="skeleton" aria-label={t("automations.loading")} />}
        {data && (
          <>
            <div className="memory-card memory-top">
              <span className="muted small auto-limits">
                {t("automations.limitsNote", { jobs: data.limit, runs: data.runsPerDay })}
                {data.agentLimit ? <> {t("agents.limitsAgent", { agents: data.agentLimit, runs: data.agentRunsPerDay || 0 })}</> : null}
              </span>
              <span className="muted small" translate="no">{`${data.automations.length}/${data.limit}`}</span>
              {pro && <ProBadge />}
            </div>
            {msg && (canEdit || msg.discord.connected || msg.telegram.connected) && <MessagingCard state={msg} setState={setMsg} pro={canEdit} />}
            <ApprovalsCard pro={canEdit} refreshKey={approvalTick} />
            {!canEdit && <ProLock text={data.automations.length ? t("automations.keptLocked") : t("automations.locked")} />}
            {data.automations.length === 0 && !draft && <p className="muted small">{t("automations.empty")}</p>}
            <ul className="auto-list">
              {data.automations.map((a) =>
                draft?.id === a.id ? (
                  <li key={a.id} className="memory-card">
                    <Editor draft={draft} setDraft={setDraft} chats={chats} busy={busy} onSave={save} onCancel={() => setDraft(null)} tz={a.tz} msg={msg} />
                  </li>
                ) : (
                  <li key={a.id} className={`auto-item memory-card ${a.enabled && a.status === "active" ? "" : "off"}`}>
                    <div className="auto-row">
                      <span className="auto-name">
                        {KIND_ICON[a.kind] || "✨ "}
                        {a.title}
                      </span>
                      {!a.enabled && <span className="auto-status">{t("automations.statusPaused")}</span>}
                      {a.enabled && a.status === "done" && <span className="auto-status">{t("automations.statusDone")}</span>}
                      {a.enabled && a.status === "missed" && <span className="auto-status warn">{t("automations.statusMissed")}</span>}
                    </div>
                    <div className="muted small">
                      {a.agent?.events_only ? t("agents.eventsOnlyShort") : scheduleText(a, t)}
                      {a.agent && (a.agent.triggers || []).length > 0 && !a.agent.events_only && <> · {t("agents.wakesOn", { n: (a.agent.triggers || []).length })}</>}
                      {a.link && <> · {t("automations.linked")}</>}
                      {a.city && <> · ☁️ {a.city.name}</>}
                      {a.search && <> · 🔎</>}
                      {a.agent && <> · {t("agents.toolCount", { n: a.agent.tools.length })}</>}
                      {a.agent?.auto_send && <> · {t("agents.autoSendOn")}</>}
                      {a.email_result && <> · <span role="img" aria-label={t("automations.emailOn")} title={t("automations.emailOn")}>📧</span></>}
                      {a.send_discord && <> · <span role="img" aria-label={t("automations.discordOn")} title={t("automations.discordOn")}>💬</span></>}
                      {a.send_telegram && <> · <span role="img" aria-label={t("automations.telegramOn")} title={t("automations.telegramOn")}>✈️</span></>}
                    </div>
                    {a.enabled && a.next_run_at && <div className="small">{t("automations.next", { when: fmtWhen(a.next_run_at, locale) })}</div>}
                    {a.agent?.last_summary && <div className="small agent-summary">{a.agent.last_summary}</div>}
                    {a.last_status && <div className="muted small">{lastText(a.last_status, t)}{a.last_run_at ? ` ${t("automations.lastRun", { when: fmtWhen(a.last_run_at, locale) })}` : ""}</div>}
                    {a.email_result && a.last_email_status && a.last_email_status !== "sent" && <div className="muted small">{emailText(a.last_email_status, t)}</div>}
                    {a.send_discord && a.last_discord_status && a.last_discord_status !== "sent" && <div className="muted small">{appText("Discord", a.last_discord_status, t)}</div>}
                    {a.send_telegram && a.last_telegram_status && a.last_telegram_status !== "sent" && <div className="muted small">{appText("Telegram", a.last_telegram_status, t)}</div>}
                    <div className="auto-actions">
                      {canEdit && (
                        <button
                          type="button"
                          className="link small auto-run"
                          disabled={busy || runs[a.id]?.state === "running"}
                          aria-busy={runs[a.id]?.state === "running"}
                          aria-label={t("automations.runNowLabel", { name: a.title })}
                          onClick={() => runNow(a)}
                        >
                          {runs[a.id]?.state === "running" ? t("automations.running") : t("automations.runNow")}
                        </button>
                      )}
                      {a.enabled ? (
                        <button type="button" className="link small" disabled={busy} onClick={() => setEnabled(a, false)}>{t("automations.pause")}</button>
                      ) : (
                        canEdit && a.status !== "done" && <button type="button" className="link small" disabled={busy} onClick={() => setEnabled(a, true)}>{t("automations.resume")}</button>
                      )}
                      {canEdit && !a.link && (
                        <button type="button" className="link small" disabled={busy} aria-label={t("automations.editLabel", { name: a.title })} onClick={() => setDraft(draftFrom(a, a.kind, t))}>{t("common.edit")}</button>
                      )}
                      {a.kind === "agent" && (
                        <button type="button" className="link small" aria-expanded={openLog === a.id} onClick={() => setOpenLog(openLog === a.id ? "" : a.id)}>{openLog === a.id ? t("agents.activityHide") : t("agents.activity")}</button>
                      )}
                      <button type="button" className="link small danger" disabled={busy} aria-label={t("automations.deleteLabel", { name: a.title })} onClick={() => remove(a)}>{t("common.delete")}</button>
                    </div>
                    {a.kind === "agent" && openLog === a.id && <AgentActivity agentId={a.id} />}
                    {runs[a.id] && runs[a.id].state !== "running" && (
                      <p className={`small auto-run-note ${runs[a.id].state === "error" ? "error" : ""}`} role={runs[a.id].state === "error" ? "alert" : "status"}>{runs[a.id].text}</p>
                    )}
                  </li>
                ),
              )}
            </ul>
            {canEdit && draft && draft.id === null && (
              <div className="memory-card">
                <Editor draft={draft} setDraft={setDraft} chats={chats} busy={busy} onSave={save} onCancel={() => setDraft(null)} tz={browserTz()} msg={msg} />
              </div>
            )}
            {canEdit && !draft && (
              full ? (
                <p className="muted small">{t("automations.full", { n: data.limit })}</p>
              ) : (
                <div className="auto-presets" role="group" aria-label={t("automations.newTitle")}>
                  <button type="button" className="btn primary" disabled={busy} onClick={() => setDraft(draftFrom(null, "agent", t))}>{t("agents.presetAgent")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDraft(draftFrom(null, "briefing", t))}>{t("automations.presetBriefing")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDraft(draftFrom(null, "weekly", t))}>{t("automations.presetWeekly")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDraft(draftFrom(null, "custom", t))}>{t("automations.presetCustom")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDraft(draftFrom(null, "study_daily", t))}>{t("studyauto.presetDaily")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDraft(draftFrom(null, "study_countdown", t))}>{t("studyauto.presetCountdown")}</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setDraft(draftFrom(null, "study_weekly", t))}>{t("studyauto.presetWeekly")}</button>
                </div>
              )
            )}
            {err && <p className="error small" role="alert">{err}</p>}
          </>
        )}
      </div>
    </>
  );
}

const DAY_KEYS = ["automations.day0", "automations.day1", "automations.day2", "automations.day3", "automations.day4", "automations.day5", "automations.day6"] as const;

function scheduleText(a: Automation, t: (k: TKey, v?: Record<string, string | number>) => string) {
  const s = a.schedule;
  const times = s.times.join(", ");
  if (s.type === "once") return `${t("automations.once")} · ${s.date || ""} ${times}`;
  if (s.type === "weekly") return `${t("automations.weekly")} · ${s.days.map((d) => t(DAY_KEYS[d])).join(", ")} ${times}`;
  return `${t("automations.daily")} · ${times}`;
}
function emailText(status: string, t: (k: TKey) => string) {
  if (status === "cap_user" || status === "cap_global") return t("automations.email_cap");
  if (status === "no_email") return t("automations.email_none");
  return t("automations.email_failed");
}
function appText(app: string, status: string, t: (k: TKey, v?: Record<string, string | number>) => string) {
  const known = ["failed", "cap", "busy", "disconnected", "not_connected"];
  return t((known.includes(status) ? `automations.app_${status}` : "automations.app_failed") as TKey, { app });
}
function lastText(status: string, t: (k: TKey) => string) {
  if (status === "skipped") return t("studyauto.last_skipped");
  const key = `automations.last_${status}` as TKey;
  if (status === "nothing" || status === "unchanged" || status === "agent_cap") return t(`agents.last_${status}` as TKey);
  const known = ["ok", "busy", "daily_cap", "paused_pro", "paused_moderation", "gone", "error", "missed"];
  return t(known.includes(status) ? key : "automations.last_error");
}

function Editor({ draft, setDraft, chats, busy, onSave, onCancel, tz, msg }: { draft: Draft; setDraft: (d: Draft) => void; chats: { id: string; title: string }[]; busy: boolean; onSave: () => void; onCancel: () => void; tz: string; msg?: MessagingState | null }) {
  const { t, locale } = useT();
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  const isAgent = draft.kind === "agent";
  const custom = draft.kind === "custom" || isAgent; // 🧠 agents schedule like a custom prompt
  const noSched = isAgent && draft.agent.events_only && draft.agent.triggers.length > 0; // ⚡ "only when something happens"
  const study = isStudyKind(draft.kind);
  // 📚 the deck picker (loaded once when a study automation is being edited)
  const [decks, setDecks] = useState<{ id: string; name: string; emoji: string; exam_date: string }[] | null>(null);
  useEffect(() => {
    if (study && decks === null) api<{ decks: { id: string; name: string; emoji: string; exam_date: string }[] }>("/api/study").then((r) => setDecks(r.decks || []), () => setDecks([]));
  }, [study]);
  const next = (() => {
    const c = cleanAutomation(bodyFrom(draft, tz));
    if (!c.ok) return null;
    const n = nextRun(c.value.schedule, tz, Date.now());
    return n ? new Date(n).toISOString() : null;
  })();
  return (
    <div className="auto-editor">
      <div className="section-label">{draft.id ? t("automations.editTitle") : t("automations.newTitle")}</div>
      {isAgent && <p className="muted small">{t("agents.about")}</p>}
      {!custom && (
        <p className="muted small">
          {draft.kind === "briefing" ? t("automations.briefingAbout") : draft.kind === "weekly" ? t("automations.weeklyAbout") : draft.kind === "study_daily" ? t("studyauto.dailyAbout") : draft.kind === "study_countdown" ? t("studyauto.countdownAbout") : t("studyauto.weeklyAbout")}
        </p>
      )}
      {study && draft.kind !== "study_weekly" && (
        <label className="auto-field">
          {t("studyauto.deckLabel")}
          <select value={draft.deck_id} onChange={(e) => set({ deck_id: e.target.value })}>
            <option value="">{draft.kind === "study_countdown" ? t("studyauto.deckAllExams") : t("studyauto.deckAll")}</option>
            {(decks || []).filter((d) => draft.kind !== "study_countdown" || d.exam_date || d.id === draft.deck_id).map((d) => (
              <option key={d.id} value={d.id}>{d.emoji} {d.name}</option>
            ))}
            {draft.deck_id && decks && !decks.some((d) => d.id === draft.deck_id) && <option value={draft.deck_id}>…</option>}
          </select>
        </label>
      )}
      {draft.kind === "study_countdown" && (
        <label className="auto-field">
          {t("studyauto.daysBeforeLabel")}
          <input type="number" min={COUNTDOWN_DAYS.min} max={COUNTDOWN_DAYS.max} value={draft.days_before} onChange={(e) => set({ days_before: Math.max(COUNTDOWN_DAYS.min, Math.min(COUNTDOWN_DAYS.max, Number(e.target.value) || COUNTDOWN_DAYS.default)) })} />
        </label>
      )}
      <label className="auto-field">
        {t("automations.nameLabel")}
        <input value={draft.title} maxLength={L.title} placeholder={t("automations.namePh")} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label className="auto-field">
        {isAgent ? t("agents.goalLabel") : custom ? t("automations.promptLabel") : t("automations.extraLabel")}
        <textarea className="memory-textarea" rows={isAgent ? 4 : custom ? 3 : 2} maxLength={isAgent ? AGENT_GOAL_MAX : L.prompt} value={draft.prompt} placeholder={isAgent ? t("agents.goalPh") : custom ? t("automations.promptPh") : ""} onChange={(e) => set({ prompt: e.target.value })} />
      </label>
      {isAgent && <AgentFields value={draft.agent} set={(p) => set({ agent: { ...draft.agent, ...p } })} />}
      {custom && !noSched && (
        <label className="auto-field">
          {t("automations.repeatLabel")}
          <select value={draft.type} onChange={(e) => set({ type: e.target.value as RepeatType, times: draft.times.slice(0, e.target.value === "once" ? 1 : L.timesPerJob) })}>
            <option value="once">{t("automations.once")}</option>
            <option value="daily">{t("automations.daily")}</option>
            <option value="weekly">{t("automations.weekly")}</option>
          </select>
        </label>
      )}
      {!noSched && draft.type === "once" && (
        <label className="auto-field">
          {t("automations.dateLabel")}
          <input type="date" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
      )}
      {!noSched && draft.type === "weekly" && (
        <div className="auto-field">
          {t("automations.daysLabel")}
          <div className="auto-days" role="group" aria-label={t("automations.daysLabel")}>
            {[1, 2, 3, 4, 5, 6, 0].map((d) => {
              const on = draft.days.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  className={`chip${on ? " on" : ""}`}
                  aria-pressed={on}
                  onClick={() => set({ days: draft.kind === "weekly" || draft.kind === "study_weekly" ? [d] : on ? draft.days.filter((x) => x !== d) : [...draft.days, d].sort() })}
                >
                  {t(DAY_KEYS[d])}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {!noSched && (
      <div className="auto-field">
        {t("automations.timesLabel")}
        <div className="auto-times">
          {draft.times.map((tm, i) => (
            <span key={i} className="auto-time">
              <input type="time" value={tm} onChange={(e) => set({ times: draft.times.map((x, j) => (j === i ? e.target.value : x)) })} />
              {draft.times.length > 1 && (
                <button type="button" className="link small" aria-label={t("automations.removeTime", { time: tm })} onClick={() => set({ times: draft.times.filter((_, j) => j !== i) })}>✕</button>
              )}
            </span>
          ))}
          {custom && draft.type !== "once" && draft.times.length < L.timesPerJob && (
            <button type="button" className="link small" onClick={() => set({ times: [...draft.times, "20:00"] })}>{t("automations.addTime")}</button>
          )}
        </div>
        <span className="muted small">{t("automations.tzNote", { tz })}</span>
      </div>
      )}
      {draft.kind !== "weekly" && !study && !isAgent && (
        <label className="auto-field">
          {t("automations.cityLabel")}
          <input value={draft.city} maxLength={L.city} placeholder={t("automations.cityPh")} onChange={(e) => set({ city: e.target.value })} />
        </label>
      )}
      {custom && !isAgent && (
        <label className="auto-check">
          <input type="checkbox" checked={draft.search} onChange={(e) => set({ search: e.target.checked })} /> {t("automations.searchLabel")}
        </label>
      )}
      {!isAgent && <label className="auto-check">
        <input type="checkbox" checked={draft.email_result} onChange={(e) => set({ email_result: e.target.checked })} />
        <span>
          {t("automations.emailLabel")}
          <span className="muted small auto-hint">{t("automations.emailHint")}</span>
        </span>
      </label>}
      {!isAgent && (msg?.discord.connected || draft.send_discord) && (
        <label className="auto-check">
          <input type="checkbox" checked={draft.send_discord} onChange={(e) => set({ send_discord: e.target.checked })} /> {t("automations.sendDiscordLabel")}
        </label>
      )}
      {(msg?.telegram.connected || draft.send_telegram) && (
        <label className="auto-check">
          <input type="checkbox" checked={draft.send_telegram} onChange={(e) => set({ send_telegram: e.target.checked })} /> {isAgent ? t("agents.reportTelegram") : t("automations.sendTelegramLabel")}
        </label>
      )}
      {msg && !msg.discord.connected && !msg.telegram.connected && !draft.send_discord && !draft.send_telegram && <p className="muted small">{t("automations.sendAppsHint")}</p>}
      {!isAgent && <label className="auto-field">
        {t("automations.chatLabel")}
        <select value={draft.chat_id} onChange={(e) => set({ chat_id: e.target.value })}>
          <option value="">{t("automations.chatAuto")}</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>{c.title}</option>
          ))}
        </select>
      </label>}
      {next && !noSched && <p className="small">{t("automations.next", { when: fmtWhen(next, locale) })}</p>}
      <div className="memory-editor-row">
        <button type="button" className="btn primary" disabled={busy} onClick={onSave}>{busy ? t("common.saving") : t("common.save")}</button>
        <button type="button" className="link small" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}
