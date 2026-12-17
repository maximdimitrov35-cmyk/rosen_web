// 📚 Study Hub Phase 3 (browser): the 📅 study-plan preview (list + mini calendar, tweak, one tap to accept), the chat
// STUDYPLAN card, the 📝 Test / study-block section of a calendar event card, and the deck view's calendar row.
// Plans are ALWAYS previewed first — nothing is written until Accept. The planner itself is src/studyplan.ts (same code
// the Worker runs); the Worker re-checks everything (limits, clashes, exam date) when a plan is accepted.
import { useEffect, useMemo, useState } from "react";
import { api, ApiError, invalidateCache } from "./api";
import { useT } from "./i18n";
import { ProLock } from "./ProBits";
import { weekStartDay, type CalEvent } from "./planner";
import { addDaysYmd, dayKey, daysBetween, type Deck } from "./study";
import { zonedParts, zonedToUtc } from "./calendarExtras";
import { PLAN_FREE_PER_DAY, PLAN_LIMITS, blockState, isHm, schoolModeOf, type PlanOptions, type Slot, type Suggestion } from "./studyplan";
import type { StudyPlanBlock } from "./blocks";

export interface PlanUsage { used: number; limit: number | null; left: number | null }
export interface PlanPreview {
  deck: { id: string; name: string; emoji: string };
  exam: { date: string; start: string | null; event_id: string | null; title: string };
  suggestion: Suggestion;
  options: PlanOptions;
  slots: Slot[];
  unplaced: number;
  days: number;
  tz: string;
  plan_id: string | null;
  usage: PlanUsage;
}
export interface PlanSaved { plan: { id: string; deck_id: string; sessions: number }; events: CalEvent[]; removed: string[]; usage: PlanUsage }
export interface StudyPlanInfo { id: string; deck_id: string; deck_name: string; exam_date: string; minutes: number; sessions: number }

export const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
  } catch {
    return "America/New_York";
  }
};

// ---------------------------------------------------------------- device preferences (sleep hours etc.)
const PREF_KEY = "rosen_study_plan_prefs";
type Prefs = Pick<PlanOptions, "sleepStart" | "sleepEnd" | "skipSchool" | "preferred">;
export function planPrefs(): Partial<Prefs> {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
    const out: Partial<Prefs> = {};
    if (isHm(p.sleepStart)) out.sleepStart = p.sleepStart;
    if (isHm(p.sleepEnd)) out.sleepEnd = p.sleepEnd;
    if (p.skipSchool !== undefined) out.skipSchool = schoolModeOf(p.skipSchool); // P3 saved true/false → "auto"/"off"
    if (isHm(p.preferred)) out.preferred = p.preferred;
    return out;
  } catch {
    return {};
  }
}
function savePrefs(o: PlanOptions) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ sleepStart: o.sleepStart, sleepEnd: o.sleepEnd, skipSchool: o.skipSchool, preferred: o.preferred }));
  } catch {
    /* private mode */
  }
}

// ---------------------------------------------------------------- API
const post = <T,>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });
export function previewStudyPlan(deckId: string, options: Partial<PlanOptions> = {}, planId: string | null = null) {
  return post<PlanPreview>("/api/study/plans/preview", { deck_id: deckId, tz: browserTz(), options: { ...planPrefs(), ...options }, plan_id: planId });
}
export async function acceptStudyPlan(deckId: string, slots: { start: string; end: string }[], options: Partial<PlanOptions>, planId: string | null = null) {
  const r = await post<PlanSaved>("/api/study/plans", { deck_id: deckId, tz: browserTz(), slots, options, plan_id: planId });
  invalidateCache("/api/events");
  return r;
}
export async function removeStudyPlan(id: string) {
  const r = await api<{ ok: boolean; removed: string[] }>(`/api/study/plans/${id}`, { method: "DELETE" });
  invalidateCache("/api/events");
  return r;
}
export async function linkDeckToEvent(deckId: string, eventId: string | null) {
  const r = await post<{ deck: Deck; event: CalEvent | null }>(`/api/study/decks/${deckId}/link`, { event_id: eventId, tz: browserTz() });
  invalidateCache("/api/events");
  return r;
}
export const loadStudyDecks = () => api<{ decks: Deck[] }>("/api/study").then((r) => r.decks || []);
export const loadStudyPlans = () => api<{ plans: StudyPlanInfo[]; usage: PlanUsage }>("/api/study/plans");

// ---------------------------------------------------------------- "▶️ Study now" → Study Hub
let pendingOpen: { deckId: string } | null = null;
export function openDeckInStudyHub(deckId: string) {
  pendingOpen = { deckId };
  window.dispatchEvent(new CustomEvent("rosen:open-study"));
}
export function takeStudyOpen(): { deckId: string } | null {
  const p = pendingOpen;
  pendingOpen = null;
  return p;
}

// ---------------------------------------------------------------- helpers
const MIN = 60_000;
const slotHm = (iso: string, tz: string) => zonedParts(new Date(iso), tz).time;
function fmtSlot(iso: string, tz: string, locale?: string) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  } catch {
    return iso;
  }
}
function fmtYmd(ymd: string, locale?: string) {
  try {
    return new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(ymd + "T12:00:00Z"));
  } catch {
    return ymd;
  }
}
const errText = (e: any, fallback: string) => String(e?.message || fallback);

/** Mini month-ish grid from this week to the exam week: dots for sessions, 📝 on the exam day. */
export function MiniPlanCalendar({ slots, examDate, tz }: { slots: { start: string }[]; examDate: string; tz: string }) {
  const { t, locale } = useT();
  const today = dayKey(Date.now(), tz);
  const count = new Map<string, number>();
  for (const s of slots) {
    const k = dayKey(Date.parse(s.start), tz);
    count.set(k, (count.get(k) || 0) + 1);
  }
  const first = weekStartDay();
  const dow = (ymd: string) => new Date(ymd + "T12:00:00Z").getUTCDay();
  const start = addDaysYmd(today, -((dow(today) - first + 7) % 7));
  const lastDay = examDate && examDate >= today ? examDate : slots.length ? dayKey(Date.parse(slots[slots.length - 1].start), tz) : today;
  const weeks = Math.min(18, Math.max(1, Math.ceil((daysBetween(start, lastDay) + 1) / 7)));
  const heads = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" }).format(new Date(addDaysYmd(start, i) + "T12:00:00Z")));
  return (
    <div className="sp-mini" role="img" aria-label={t("studyplan.miniLabel")}>
      {heads.map((h, i) => <span key={`h${i}`} className="sp-mini-h">{h}</span>)}
      {Array.from({ length: weeks * 7 }, (_, i) => {
        const k = addDaysYmd(start, i);
        const n = count.get(k) || 0;
        const exam = k === examDate;
        const cls = ["sp-mini-d", k === today ? "today" : "", k < today ? "past" : "", n ? "has" : "", exam ? "exam" : ""].filter(Boolean).join(" ");
        return (
          <span key={k} className={cls} title={exam ? t("studyplan.legendExam") : n ? t("studyplan.legendSession") : undefined}>
            <span className="sp-mini-n">{Number(k.slice(8, 10))}</span>
            <span className="sp-mini-m">{exam ? "📝" : n ? "●".repeat(Math.min(n, 2)) : ""}</span>
          </span>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- the planner (preview → tweak → accept)
export function StudyPlannerModal({
  deckId, planId = null, sessions, minutes, onClose, onDone,
}: {
  deckId: string;
  planId?: string | null;
  sessions?: number; // reshuffle: how many sessions to place
  minutes?: number;
  onClose: () => void;
  onDone: (r: PlanSaved) => void;
}) {
  const { t, tp, locale } = useT();
  const [p, setP] = useState<PlanPreview | null>(null);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [opts, setOpts] = useState<PlanOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [capped, setCapped] = useState(false);
  const [clash, setClash] = useState(false);
  const [showOpts, setShowOpts] = useState(false);

  async function run(o: Partial<PlanOptions>) {
    setBusy(true);
    setErr("");
    setClash(false);
    try {
      const r = await previewStudyPlan(deckId, o, planId);
      setP(r);
      setSlots(r.slots);
      setOpts(r.options);
    } catch (e) {
      setErr(errText(e, t("studyplan.failed")));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const o: Partial<PlanOptions> = {};
    if (sessions) o.sessions = sessions;
    if (minutes) o.minutes = minutes;
    run(o);
  }, [deckId, planId]);

  function setTime(i: number, hm: string) {
    if (!p || !isHm(hm)) return;
    setSlots((l) =>
      l.map((s, j) => {
        if (j !== i) return s;
        const len = Date.parse(s.end) - Date.parse(s.start);
        const start = zonedToUtc(s.date, hm, p.tz).getTime();
        return { ...s, start: new Date(start).toISOString(), end: new Date(start + len).toISOString() };
      }),
    );
  }
  async function accept() {
    if (!p || !opts || !slots.length) return;
    setBusy(true);
    setErr("");
    setCapped(false);
    setClash(false);
    try {
      savePrefs(opts);
      const r = await acceptStudyPlan(deckId, slots.map((s) => ({ start: s.start, end: s.end })), opts, planId);
      onDone(r);
    } catch (e) {
      const d = e instanceof ApiError ? (e.data as any) : null;
      if (d?.limit === "plans") setCapped(true);
      else if (d?.clash) setClash(true);
      else setErr(errText(e, t("studyplan.failed")));
    } finally {
      setBusy(false);
    }
  }
  const usage = p?.usage;
  const daysLeft = p ? Math.max(0, daysBetween(dayKey(Date.now(), p.tz), p.exam.date)) : 0;
  const examWhen = p ? (p.exam.start ? fmtSlot(p.exam.start, p.tz, locale) : fmtYmd(p.exam.date, locale)) : "";

  return (
    <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal sp-modal" role="dialog" aria-label={t("studyplan.title")}>
        <div className="modal-head">
          <strong>{p ? t("studyplan.planFor", { deck: `${p.deck.emoji} ${p.deck.name}` }) : t("studyplan.title")}</strong>
          <button className="icon-btn" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        {!p && busy && <p className="muted small" aria-live="polite">{t("studyplan.loading")}</p>}
        {!p && err && <p className="error small" role="alert">{err}</p>}
        {p && opts && (
          <>
            <p className="small">
              {p.exam.title ? t("studyplan.exam", { title: p.exam.title, date: examWhen }) : t("studyplan.examNoTitle", { date: examWhen })}
              {" · "}
              <span className="sh-exam">{tp("studyplan.daysLeft", daysLeft)}</span>
            </p>
            <p className="small muted">{t("studyplan.suggest", { n: p.suggestion.notMastered, sessions: p.suggestion.sessions, minutes: p.suggestion.minutes })}</p>
            <button type="button" className="link small sp-adjust" aria-expanded={showOpts} onClick={() => setShowOpts((v) => !v)}>{t("studyplan.adjust")}</button>
            {showOpts && (
              <div className="sp-opts">
                <label>{t("studyplan.sessions")}
                  <input type="number" min={1} max={PLAN_LIMITS.maxSessions} value={opts.sessions} onChange={(e) => setOpts({ ...opts, sessions: Math.max(1, Math.min(PLAN_LIMITS.maxSessions, Number(e.target.value) || 1)) })} />
                </label>
                <label>{t("studyplan.minutes")}
                  <select value={opts.minutes} onChange={(e) => setOpts({ ...opts, minutes: Number(e.target.value) })}>
                    {[10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 75, 90, 120].map((m) => <option key={m} value={m}>{t("studyplan.min", { n: m })}</option>)}
                  </select>
                </label>
                <label>{t("studyplan.perDay")}
                  <select value={opts.perDay} onChange={(e) => setOpts({ ...opts, perDay: Number(e.target.value) === 2 ? 2 : 1 })}>
                    <option value={1}>1</option>
                    <option value={2}>2</option>
                  </select>
                </label>
                <label>{t("studyplan.preferred")}
                  <input type="time" step={900} value={opts.preferred} onChange={(e) => isHm(e.target.value) && setOpts({ ...opts, preferred: e.target.value })} />
                </label>
                <label>{t("studyplan.sleepFrom")}
                  <input type="time" step={900} value={opts.sleepStart} onChange={(e) => isHm(e.target.value) && setOpts({ ...opts, sleepStart: e.target.value })} />
                </label>
                <label>{t("studyplan.sleepTo")}
                  <input type="time" step={900} value={opts.sleepEnd} onChange={(e) => isHm(e.target.value) && setOpts({ ...opts, sleepEnd: e.target.value })} />
                </label>
                <label className="sp-school">{t("studyplan.skipSchool")}
                  <select value={opts.skipSchool} onChange={(e) => setOpts({ ...opts, skipSchool: schoolModeOf(e.target.value) })}>
                    <option value="auto">{t("studyplan.schoolAuto")}</option>
                    <option value="on">{t("studyplan.schoolOn")}</option>
                    <option value="off">{t("studyplan.schoolOff")}</option>
                  </select>
                </label>
                <button type="button" className="btn small-btn" disabled={busy} onClick={() => run(opts)}>{t("studyplan.recalc")}</button>
              </div>
            )}
            {slots.length === 0 ? (
              <p className="small error" role="alert">{t("studyplan.none")}</p>
            ) : (
              <ol className="sp-list">
                {slots.map((s, i) => (
                  <li key={s.start + i} className="sp-row">
                    <span className="sp-when">{fmtYmd(s.date, locale)}</span>
                    <input type="time" step={300} aria-label={t("studyplan.timeLabel")} value={slotHm(s.start, p.tz)} onChange={(e) => setTime(i, e.target.value)} />
                    <span className="small muted">{t("studyplan.min", { n: Math.round((Date.parse(s.end) - Date.parse(s.start)) / MIN) })}</span>
                    <button type="button" className="icon-btn" aria-label={t("studyplan.remove")} title={t("studyplan.remove")} onClick={() => setSlots((l) => l.filter((_, j) => j !== i))}>✕</button>
                  </li>
                ))}
              </ol>
            )}
            {p.unplaced > 0 && <p className="small muted">{tp("studyplan.unplaced", p.unplaced)}</p>}
            <MiniPlanCalendar slots={slots} examDate={p.exam.date} tz={p.tz} />
            {usage && usage.limit !== null && !planId && <p className="small muted">{t("studyplan.left", { n: usage.left ?? 0, max: usage.limit ?? PLAN_FREE_PER_DAY })}</p>}
            {capped && <ProLock text={`${t("studyplan.limit", { max: usage?.limit ?? PLAN_FREE_PER_DAY })} ${t("studyplan.proMore")}`} />}
            {clash && (
              <p className="small error" role="alert">
                {t("studyplan.clash")} <button type="button" className="link small" onClick={() => run(opts)}>{t("studyplan.recalc")}</button>
              </p>
            )}
            {err && <p className="error small" role="alert">{err}</p>}
            <div className="pop-actions">
              <button type="button" className="btn small-btn primary" disabled={busy || !slots.length} onClick={accept}>
                {busy ? t("studyplan.accepting") : tp("studyplan.accept", slots.length)}
              </button>
              <button type="button" className="btn small-btn" onClick={onClose}>{t("common.cancel")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- chat: STUDYPLAN card
export function StudyPlanCard({ b, added, onAdded, canPlan }: { b: StudyPlanBlock; added: boolean; onAdded: () => void; canPlan: boolean }) {
  const { t, tp, locale } = useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [capped, setCapped] = useState(false);
  const [adjust, setAdjust] = useState(false);
  const tz = b.tz || browserTz();
  const shown = b.sessions.slice(0, 8);
  async function accept() {
    setBusy(true);
    setErr("");
    setCapped(false);
    try {
      await acceptStudyPlan(b.deckId, b.sessions, { minutes: b.minutes, perDay: b.perDay, sessions: b.sessions.length, ...planPrefs() });
      onAdded();
    } catch (e) {
      const d = e instanceof ApiError ? (e.data as any) : null;
      if (d?.limit === "plans") setCapped(true);
      else setErr(errText(e, t("studyplan.failed")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rb rb-studyplan">
      <div className="rb-title"><span aria-hidden>📅</span> {t("studyplan.planFor", { deck: `${b.emoji} ${b.deck}` })}</div>
      {b.examDate && <p className="small muted">{b.examTitle ? t("studyplan.exam", { title: b.examTitle, date: fmtYmd(b.examDate, locale) }) : t("studyplan.examNoTitle", { date: fmtYmd(b.examDate, locale) })}</p>}
      <ol className="sp-list">
        {shown.map((s) => (
          <li key={s.start} className="sp-row">
            <span className="sp-when">{fmtSlot(s.start, tz, locale)}</span>
            <span className="small muted">{t("studyplan.min", { n: Math.round((Date.parse(s.end) - Date.parse(s.start)) / MIN) })}</span>
          </li>
        ))}
      </ol>
      {b.sessions.length > shown.length && <p className="small muted">{tp("studyplan.cardMore", b.sessions.length - shown.length)}</p>}
      {b.unplaced > 0 && <p className="small muted">{tp("studyplan.unplaced", b.unplaced)}</p>}
      <MiniPlanCalendar slots={b.sessions} examDate={b.examDate} tz={tz} />
      {added ? (
        <p className="small sh-ok">{t("studyplan.cardAdded")}</p>
      ) : !canPlan ? (
        <p className="small muted">{t("studyplan.cardSignIn")}</p>
      ) : (
        <div className="pop-actions">
          <button type="button" className="btn small-btn primary" disabled={busy} onClick={accept}>{busy ? t("studyplan.accepting") : tp("studyplan.accept", b.sessions.length)}</button>
          <button type="button" className="btn small-btn" disabled={busy} onClick={() => setAdjust(true)}>{t("studyplan.adjust")}</button>
        </div>
      )}
      {capped && <ProLock text={`${t("studyplan.limit", { max: PLAN_FREE_PER_DAY })} ${t("studyplan.proMore")}`} />}
      {err && <p className="error small" role="alert">{err}</p>}
      {adjust && (
        <StudyPlannerModal
          deckId={b.deckId}
          sessions={b.sessions.length}
          minutes={b.minutes}
          onClose={() => setAdjust(false)}
          onDone={() => {
            setAdjust(false);
            onAdded();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- calendar event card: 📝 Test / study block
export function StudyEventSection({
  ev, occStart, occEnd, decks, events, onStudyNow, onPlan, onRemovePlan, onLinked, onCreateDeck,
}: {
  ev: CalEvent;
  occStart: Date;
  occEnd: Date;
  decks: Deck[];
  events: CalEvent[];
  onStudyNow: (deckId: string) => void;
  onPlan: (a: { deckId: string; planId?: string | null; sessions?: number }) => void;
  onRemovePlan: (planId: string) => Promise<void>;
  onLinked: (deck: Deck, event: CalEvent | null) => void;
  onCreateDeck: () => Promise<void>;
}) {
  const { t, tp } = useT();
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const tz = browserTz();
  const now = Date.now();
  const own = !ev.role || ev.role === "organizer";
  const planEvents = useMemo(() => (ev.study_plan_id ? events.filter((e) => e.study_plan_id === ev.study_plan_id) : []), [events, ev.study_plan_id]);
  if (!own) return null;
  const deckId = ev.study_deck_id || "";
  const deck = deckId ? decks.find((d) => d.id === deckId) || null : null;
  const dueNow = deck ? deck.stats.due_at.filter((x) => x <= now).length : 0;
  const wrap = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(errText(e, t("common.somethingWrong")));
    } finally {
      setBusy(false);
    }
  };

  // ---- a "📚 Study: <deck>" block
  if (ev.study_plan_id) {
    const state = blockState(occStart.getTime(), occEnd.getTime(), deck?.studied_days || [], now, tz);
    const future = planEvents.filter((e) => Date.parse(e.start || "") > now).length;
    return (
      <div className="pop-study">
        {!deck ? (
          <p className="pop-line muted">{t("studyplan.deckGone")}</p>
        ) : (
          <>
            {state === "done" && <p className="pop-line sh-ok">{t("studyplan.done")}</p>}
            {state === "missed" && <p className="pop-line muted">{t("studyplan.missed")}</p>}
            {state === "missed" && future > 0 && (
              <div className="rsvp-box">
                <div className="pop-line">{tp("studyplan.reshuffleAsk", future)}</div>
                <button type="button" className="btn small-btn" onClick={() => onPlan({ deckId: deck.id, planId: ev.study_plan_id, sessions: future + 1 })}>{t("studyplan.reshuffle")}</button>
              </div>
            )}
            <div className="pop-line muted">{`${deck.emoji} ${deck.name}`} · {tp("study.due", dueNow)}</div>
          </>
        )}
        <div className="pop-actions">
          {deck && <button type="button" className="btn small-btn primary" onClick={() => onStudyNow(deck.id)}>{t("studyplan.studyNow")}</button>}
          {deck && <button type="button" className="btn small-btn" onClick={() => onPlan({ deckId: deck.id, planId: ev.study_plan_id })}>{t("studyplan.replan")}</button>}
          <button
            type="button"
            className="btn small-btn danger-text"
            disabled={busy}
            onClick={() => (confirmRemove ? wrap(() => onRemovePlan(ev.study_plan_id!)) : setConfirmRemove(true))}
          >
            {confirmRemove ? tp("studyplan.removePlanConfirm", planEvents.length || 1) : t("studyplan.removePlan")}
          </button>
        </div>
        {err && <p className="error small" role="alert">{err}</p>}
      </div>
    );
  }

  // ---- a 📝 Test / Exam event
  if (ev.event_type !== "exam") return null;
  const planOf = deck ? events.find((e) => e.study_deck_id === deck.id && e.study_plan_id)?.study_plan_id || null : null;
  return (
    <div className="pop-study">
      {deck ? (
        <>
          <div className="pop-line"><strong>{t("studyplan.linkedDeck")}</strong> {`${deck.emoji} ${deck.name}`} · {tp("study.due", dueNow)}</div>
          <div className="pop-actions">
            <button type="button" className="btn small-btn primary" onClick={() => onStudyNow(deck.id)}>{t("studyplan.studyNow")}</button>
            <button type="button" className="btn small-btn" onClick={() => onPlan({ deckId: deck.id, planId: planOf })}>{planOf ? t("studyplan.replan") : t("studyplan.makePlan")}</button>
            {planOf && (
              <button type="button" className="btn small-btn danger-text" disabled={busy} onClick={() => (confirmRemove ? wrap(() => onRemovePlan(planOf)) : setConfirmRemove(true))}>
                {confirmRemove ? tp("studyplan.removePlanConfirm", events.filter((e) => e.study_plan_id === planOf).length || 1) : t("studyplan.removePlan")}
              </button>
            )}
            <button type="button" className="btn small-btn" disabled={busy} onClick={() => wrap(async () => { const r = await linkDeckToEvent(deck.id, null); onLinked(r.deck, { ...ev, study_deck_id: null }); })}>{t("studyplan.unlink")}</button>
          </div>
        </>
      ) : (
        <>
          <div className="pop-line"><strong>{t("studyplan.linkDeck")}</strong></div>
          <p className="small muted">{t("studyplan.linkHint")}</p>
          <div className="pop-actions">
            {decks.length > 0 ? (
              <>
                <select value={pick} aria-label={t("studyplan.pickDeck")} onChange={(e) => setPick(e.target.value)}>
                  <option value="">{t("studyplan.pickDeck")}</option>
                  {decks.map((d) => <option key={d.id} value={d.id}>{`${d.emoji} ${d.name}`}</option>)}
                </select>
                <button type="button" className="btn small-btn primary" disabled={!pick || busy} onClick={() => wrap(async () => { const r = await linkDeckToEvent(pick, ev.id); onLinked(r.deck, r.event); })}>{t("studyplan.linkBtn")}</button>
              </>
            ) : (
              <span className="small muted">{t("studyplan.noDecks")}</span>
            )}
            <button type="button" className="btn small-btn" disabled={busy} onClick={() => wrap(onCreateDeck)}>{t("studyplan.createDeck")}</button>
          </div>
        </>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- Study Hub deck view: the calendar row
export function DeckCalendarRow({ deck, plans, onPlan, onRemovePlan, onUnlink }: {
  deck: Deck;
  plans: StudyPlanInfo[];
  onPlan: (planId: string | null) => void;
  onRemovePlan: (planId: string) => Promise<void>;
  onUnlink: () => Promise<void>;
}) {
  const { t, tp, locale } = useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const plan = plans.find((p) => p.deck_id === deck.id) || null;
  const wrap = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(errText(e, t("common.somethingWrong")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sh-panel sp-deckrow">
      {deck.calendar_event_id ? (
        <p className="small">{t("studyplan.deckLinked", { date: deck.exam_date ? fmtYmd(deck.exam_date, locale) : "—" })} <span className="muted">{t("studyplan.deckLinkedHint")}</span></p>
      ) : !deck.exam_date ? (
        <p className="small muted">{t("studyplan.deckNoExam")}</p>
      ) : null}
      {plan && <p className="small">{tp("studyplan.planExists", plan.sessions)}</p>}
      <div className="sh-row">
        {deck.exam_date && <button type="button" className="btn small" disabled={busy} onClick={() => onPlan(plan?.id || null)}>{plan ? t("studyplan.replan") : t("studyplan.makePlan")}</button>}
        {plan && <button type="button" className="btn small danger-text" disabled={busy} onClick={() => wrap(() => onRemovePlan(plan.id))}>{t("studyplan.removePlan")}</button>}
        {deck.calendar_event_id && <button type="button" className="btn small" disabled={busy} onClick={() => wrap(onUnlink)}>{t("studyplan.unlink")}</button>}
      </div>
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- calendar marks
/** "📚 N due" for one day (from decks' cached due times; nothing is read). */
export function DueBadge({ n }: { n: number }) {
  const { tp } = useT();
  if (!n) return null;
  return <span className="due-badge" title={tp("studyplan.dueBadge", n)} aria-label={tp("studyplan.dueBadge", n)}>📚 {n}</span>;
}
export function useStudyClock() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 5 * 60_000);
    return () => clearInterval(id);
  }, []);
}
