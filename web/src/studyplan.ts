// 📚 Study Hub Phase 3 — calendar links: 📝 Test / Exam events, 📅 study plans, "📚 N due" badges.
// Pure code (no React, no DOM, no Firestore) shared by the browser and the Worker, so the planner can be tested alone.
//
// A study plan = 🎯 Focus time blocks titled "📚 Study: <deck>" on the user's own calendar, from today up to the exam.
// They go into free time only: never on busy events, Out of office days, school/class events, sleeping hours
// (default 22:00–08:00) or weekday school hours 08:00–15:30 on real school days (see SchoolMode; never during breaks). The browser ALWAYS shows a preview
// first; nothing is written until the user taps Accept. Free = 5 new plans per New York day, Pro = unlimited.
import { addDaysYmd, dayKey, daysBetween, type Deck, type DeckStats } from "./study";
import { occurrenceStarts, zonedParts, zonedToUtc, type EventLike } from "./calendarExtras";
import { containsWord, norm } from "./studygen";

export const PLAN_FREE_PER_DAY = 5; // Max, 16 Dec 2026: "Make study plans 5 a day for free and unlimited on Pro."
/** null = unlimited (Pro). */
export const studyPlanLimit = (pro: boolean): number | null => (pro ? null : PLAN_FREE_PER_DAY);
export const PLAN_LIMITS = { maxSessions: 60, minMinutes: 10, maxMinutes: 120, maxPerDay: 2, horizonDays: 120 } as const;
export const STUDY_TITLE_PREFIX = "📚 Study: ";
export const DEFAULT_SLEEP = { start: "22:00", end: "08:00" } as const;
export const SCHOOL_WINDOW = { start: "08:00", end: "15:30" } as const; // weekdays — see SchoolMode
/**
 * "Skip school hours" (Max, 16 Dec 2026: turn it off on breaks):
 *  - "auto" (default): weekday 08:00–15:30 is blocked only on days the calendar really has class/school events;
 *  - "on": every weekday is a school day;
 *  - "off": never.
 * Days inside an all-day Break / Holiday / Vacation event are never school days (in "auto" and "on").
 */
export type SchoolMode = "auto" | "on" | "off";
export const SCHOOL_MODES: SchoolMode[] = ["auto", "on", "off"];
/** Older saved values (P3 used a checkbox, default on): true → "auto" (the old default), false → "off". */
export function schoolModeOf(v: unknown, fallback: SchoolMode = "auto"): SchoolMode {
  if (v === "auto" || v === "on" || v === "off") return v;
  if (v === true) return "auto";
  if (v === false) return "off";
  return fallback;
}
export const DEFAULT_PREFERRED = "16:00"; // first try after school; the planner moves outwards from here
const PAD_MIN = 10; // keep this many minutes free before/after busy events
const GAP_MIN = 120; // two sessions on one day are at least 2 h apart
const STEP_MIN = 15;
const MIN = 60_000;

export interface PlanOptions {
  sleepStart: string; // "HH:MM"
  sleepEnd: string;
  perDay: 1 | 2;
  minutes: number;
  sessions: number;
  skipSchool: SchoolMode;
  preferred: string; // "HH:MM"
}
export interface Slot {
  start: string; // ISO (UTC)
  end: string;
  date: string; // local YYYY-MM-DD in the plan's time zone
}
export interface Busy {
  start: number;
  end: number;
}
export interface Suggestion {
  minutes: number;
  sessions: number;
  perDay: 1 | 2;
  notMastered: number;
  workload: number; // minutes, rough
}

const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isHm = (v: unknown): v is string => typeof v === "string" && HM_RE.test(v);
export const hmToMin = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
export const minToHm = (m: number) => {
  const x = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const round5 = (n: number) => Math.round(n / 5) * 5;

// ---------------------------------------------------------------- what a study block / exam looks like
export const studyTitle = (deckName: string) => `${STUDY_TITLE_PREFIX}${deckName}`.slice(0, 120);
/** School / class events (any language Rosen speaks) always block the planner, even when shown as free. */
const SCHOOL_RE =
  /(?<![\p{L}])(?:school|class(?:es)?|lectures?|lessons?|periods?|homeroom|seminars?|tutorials?|училище|клас|лекци\p{L}*|урок\p{L}*|час по|école|cours|classe|lycée|collège|школ\p{L}*|занят\p{L}*|пара)(?![\p{L}])/iu;
export const isSchoolEvent = (title: unknown) => SCHOOL_RE.test(String(title || ""));
/** All-day breaks: "Winter Break", "Spring holidays", "ваканция", "vacances", "каникулы"… */
const BREAK_RE =
  /(?<![\p{L}])(?:break|holidays?|vacations?|recess|half[- ]term|ваканци\p{L}*|празниц\p{L}*|vacances|congés?|férié\p{L}*|каникул\p{L}*|праздник\p{L}*)(?![\p{L}])/iu;
export const isBreakEvent = (title: unknown) => BREAK_RE.test(String(title || ""));

/** Local date (YYYY-MM-DD) of a 📝 exam event in `tz` (all-day events keep their own date). */
export function examYmdOf(ev: Pick<EventLike, "all_day" | "start" | "start_date">, tz: string): string {
  if (ev.all_day) return String(ev.start_date || "");
  if (!ev.start) return "";
  return zonedParts(new Date(ev.start), tz).date;
}
/** When the plan has to stop (ms): the exam's start, or the start of the exam day for all-day / date-only exams. */
export function examStartMs(ev: Pick<EventLike, "all_day" | "start" | "start_date"> | null, examYmd: string, tz: string): number {
  if (ev && !ev.all_day && ev.start) return Date.parse(ev.start);
  return zonedToUtc(examYmd, "00:00", tz).getTime();
}

// ---------------------------------------------------------------- options
export function cleanPlanOptions(raw: any, fallback: Partial<PlanOptions> = {}): PlanOptions {
  const r = raw && typeof raw === "object" ? raw : {};
  const num = (v: any, d: number, lo: number, hi: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && v !== null && v !== "" ? clamp(n, lo, hi) : d;
  };
  const minutes = num(r.minutes, fallback.minutes ?? 30, PLAN_LIMITS.minMinutes, PLAN_LIMITS.maxMinutes);
  return {
    sleepStart: isHm(r.sleepStart) ? r.sleepStart : fallback.sleepStart ?? DEFAULT_SLEEP.start,
    sleepEnd: isHm(r.sleepEnd) ? r.sleepEnd : fallback.sleepEnd ?? DEFAULT_SLEEP.end,
    perDay: Number(r.perDay ?? fallback.perDay) === 2 ? 2 : 1,
    minutes: round5(minutes) || PLAN_LIMITS.minMinutes,
    sessions: num(r.sessions, fallback.sessions ?? 5, 1, PLAN_LIMITS.maxSessions),
    skipSchool: schoolModeOf(r.skipSchool, schoolModeOf(fallback.skipSchool, "auto")),
    preferred: isHm(r.preferred) ? r.preferred : fallback.preferred ?? DEFAULT_PREFERRED,
  };
}

/** The days a plan may use: today … the day before the exam (or today, when the exam is later today). */
export function planDays(nowMs: number, examYmd: string, tz: string, endMs: number): string[] {
  const today = dayKey(nowMs, tz);
  const n = Math.min(daysBetween(today, examYmd), PLAN_LIMITS.horizonDays);
  if (n < 0) return []; // the exam is over
  if (n === 0) return endMs > nowMs + 30 * MIN ? [today] : [];
  return Array.from({ length: n }, (_, i) => addDaysYmd(today, i));
}

/**
 * Session length from the cards that aren't mastered yet + the reviews already due before the exam.
 * Rough minutes: a new card ≈ 1 min (it comes back a few times), a learning/young card ≈ 0.4 min, a due review ≈ 0.2 min.
 * Then 20–45 min per session, at least 3 sessions when there's time (spacing beats one long cram), at most 2 a day.
 */
export function suggestPlan(stats: DeckStats, days: number, examMs: number, nowMs: number): Suggestion {
  const items = stats.new + stats.learning + stats.review;
  const notMastered = Math.max(0, items - stats.mastered);
  const young = Math.max(0, stats.learning + stats.review - stats.mastered);
  const dueBefore = stats.due_at.filter((t) => t < examMs).length;
  void nowMs;
  const workload = Math.max(20, Math.round(stats.new * 1 + young * 0.4 + dueBefore * 0.2));
  const d = Math.max(1, days);
  let sessions = Math.max(Math.ceil(workload / 35), Math.min(d, 3));
  sessions = clamp(sessions, 1, Math.min(d * PLAN_LIMITS.maxPerDay, PLAN_LIMITS.maxSessions));
  const minutes = clamp(round5(workload / sessions), 20, 45);
  return { minutes, sessions, perDay: sessions > d ? 2 : 1, notMastered, workload };
}

// ---------------------------------------------------------------- busy time
export interface PlannerEvent extends EventLike {
  title?: string;
  show_as?: string;
  event_type?: string;
  study_plan_id?: string | null;
  role?: string;
  my_status?: string;
}
/**
 * Busy intervals between fromMs and toMs: timed events that show as busy, Out of office (timed or all-day),
 * and school/class events (even if shown as free). Other all-day events (birthdays, "Winter Break") don't block.
 * Declined invitations don't block. The plan being re-planned doesn't block itself.
 */
export function busyIntervals(events: PlannerEvent[], fromMs: number, toMs: number, tz: string, excludePlanId?: string | null): Busy[] {
  const out: Busy[] = [];
  for (const ev of events) {
    if (excludePlanId && ev.study_plan_id === excludePlanId) continue;
    if (ev.role === "guest" && ev.my_status === "declined") continue;
    const ooo = ev.event_type === "ooo";
    if (ev.all_day) {
      if (!ooo) continue;
    } else if (ev.show_as === "free" && !ooo && !isSchoolEvent(ev.title)) continue;
    for (const o of occurrenceStarts(ev, fromMs, toMs, tz)) out.push({ start: o.startMs, end: o.endMs });
  }
  return mergeBusy(out);
}
export function mergeBusy(list: Busy[]): Busy[] {
  const s = list.filter((b) => b.end > b.start).sort((a, b) => a.start - b.start);
  const out: Busy[] = [];
  for (const b of s) {
    const last = out[out.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else out.push({ ...b });
  }
  return out;
}

/**
 * Which plan days are school days for "auto" (class events that day) and which are inside a break (never school days).
 * Declined invitations don't count. Recurring classes count on each occurrence (deleted single days don't).
 */
export function schoolDayInfo(events: PlannerEvent[], days: string[], tz: string): { classDays: string[]; breakDays: string[] } {
  if (!days.length) return { classDays: [], breakDays: [] };
  const want = new Set(days);
  const from = zonedToUtc(days[0], "00:00", tz).getTime();
  const to = zonedToUtc(addDaysYmd(days[days.length - 1], 1), "00:00", tz).getTime();
  const classDays = new Set<string>();
  const breakDays = new Set<string>();
  for (const ev of events) {
    if (ev.role === "guest" && ev.my_status === "declined") continue;
    if (ev.all_day) {
      if (!isBreakEvent(ev.title)) continue;
      for (const o of occurrenceStarts(ev, from, to, tz)) {
        // All-day spans: every local day the occurrence covers (e.g. Winter Break 18 Dec – 4 Jan).
        const span = Math.max(1, Math.round((o.endMs - o.startMs) / 86_400_000));
        for (let k = 0; k < Math.min(span, 400); k++) {
          const d = addDaysYmd(o.date, k);
          if (want.has(d)) breakDays.add(d);
        }
      }
      continue;
    }
    if (!isSchoolEvent(ev.title)) continue;
    for (const o of occurrenceStarts(ev, from, to, tz)) {
      const d = zonedParts(new Date(o.startMs), tz).date;
      if (want.has(d)) classDays.add(d);
    }
  }
  return { classDays: [...classDays].sort(), breakDays: [...breakDays].sort() };
}

// ---------------------------------------------------------------- the planner
const inRange = (m: number, a: number, b: number) => (a <= b ? m >= a && m < b : m >= a || m < b); // [a,b) on a 24 h clock
const weekdayOfYmd = (ymd: string) => new Date(ymd + "T12:00:00Z").getUTCDay(); // 0 = Sunday

export interface PlanInput {
  busy: Busy[];
  nowMs: number;
  endMs: number; // nothing may end after this (exam start − 60 min, or the start of the exam day)
  days: string[];
  tz: string;
  opts: PlanOptions;
  /** From schoolDayInfo(); missing = no class days, no breaks known. */
  school?: { classDays: string[]; breakDays: string[] };
}

/** Whether a weekday counts as a school day under the plan's SchoolMode. */
export function isSchoolDay(ymd: string, mode: SchoolMode, school?: { classDays: string[]; breakDays: string[] }): boolean {
  const wd = weekdayOfYmd(ymd);
  if (mode === "off" || wd < 1 || wd > 5) return false;
  if (school?.breakDays.includes(ymd)) return false;
  return mode === "on" || !!school?.classDays.includes(ymd);
}

/** Whether [startMin, startMin+len) on `ymd` is awake time (and not school time when skipped). */
function wallOk(ymd: string, startMin: number, len: number, o: PlanOptions, schoolDay: boolean): boolean {
  const s0 = hmToMin(o.sleepStart);
  const s1 = hmToMin(o.sleepEnd);
  const sleeps = s0 !== s1;
  const school = schoolDay;
  const c0 = hmToMin(SCHOOL_WINDOW.start);
  const c1 = hmToMin(SCHOOL_WINDOW.end);
  for (let k = 0; k <= len; k += 5) {
    const m = (startMin + Math.min(k, len - 1)) % 1440;
    if (sleeps && inRange(m, s0, s1)) return false;
    if (school && startMin + k < 1440 && inRange(m, c0, c1)) return false;
  }
  return true;
}

function findSlot(ymd: string, taken: Busy[], sameDay: Busy[], inp: PlanInput): Busy | null {
  const { opts: o, tz } = inp;
  const len = o.minutes;
  const pref = hmToMin(o.preferred);
  const earliest = inp.nowMs + 15 * MIN;
  const cands: number[] = [];
  for (let m = 0; m + len <= 1440; m += STEP_MIN) cands.push(m);
  const schoolDay = isSchoolDay(ymd, o.skipSchool, inp.school);
  cands.sort((a, b) => Math.abs(a - pref) - Math.abs(b - pref) || a - b);
  for (const m of cands) {
    if (!wallOk(ymd, m, len, o, schoolDay)) continue;
    const start = zonedToUtc(ymd, minToHm(m), tz).getTime();
    const end = start + len * MIN;
    if (zonedParts(new Date(start), tz).date !== ymd) continue; // a DST gap moved it to another day
    if (start < earliest || end > inp.endMs) continue;
    if (inp.busy.some((b) => start < b.end + PAD_MIN * MIN && end > b.start - PAD_MIN * MIN)) continue;
    if (taken.some((b) => start < b.end && end > b.start)) continue;
    if (sameDay.some((b) => start < b.end + GAP_MIN * MIN && end > b.start - GAP_MIN * MIN)) continue;
    return { start, end };
  }
  return null;
}

/** How many sessions each day gets: spread evenly with the last one on the last day (the day before the exam). */
export function spread(n: number, days: number, perDay: number): number[] {
  const out = new Array(days).fill(0);
  if (days <= 0 || n <= 0) return out;
  if (n <= days) {
    for (let k = 0; k < n; k++) out[Math.max(0, Math.round(((k + 1) * days) / n) - 1)]++;
    return out;
  }
  const base = Math.floor(n / days);
  let extra = n - base * days;
  for (let i = days - 1; i >= 0; i--) {
    out[i] = base + (extra > 0 ? 1 : 0);
    if (extra > 0) extra--;
  }
  return out.map((x) => Math.min(x, perDay));
}

export function planSessions(inp: PlanInput): { slots: Slot[]; unplaced: number } {
  const { days, opts: o } = inp;
  const want = spread(Math.min(o.sessions, PLAN_LIMITS.maxSessions), days.length, o.perDay);
  const placedByDay: Busy[][] = days.map(() => []);
  const all: Busy[] = [];
  let unplaced = Math.max(0, Math.min(o.sessions, PLAN_LIMITS.maxSessions) - want.reduce((a, b) => a + b, 0));
  const tryDay = (i: number) => {
    if (i < 0 || i >= days.length || placedByDay[i].length >= o.perDay) return false;
    const slot = findSlot(days[i], all, placedByDay[i], inp);
    if (!slot) return false;
    placedByDay[i].push(slot);
    all.push(slot);
    return true;
  };
  for (let i = 0; i < days.length; i++) {
    for (let k = 0; k < want[i]; k++) {
      if (tryDay(i)) continue;
      // That day is full: the nearest day with room (earlier first — the day before the exam stays special).
      let ok = false;
      for (let dist = 1; dist < days.length && !ok; dist++) ok = tryDay(i - dist) || tryDay(i + dist);
      if (!ok) unplaced++;
    }
  }
  const slots = all
    .sort((a, b) => a.start - b.start)
    .map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString(), date: zonedParts(new Date(b.start), inp.tz).date }));
  return { slots, unplaced };
}

/** Checks slots sent back by the browser (the user may have tweaked them). Returns an error message or the clean list. */
export function cleanSlots(raw: unknown, nowMs: number, endMs: number, tz: string): Slot[] | string {
  if (!Array.isArray(raw) || !raw.length) return "Pick at least one session.";
  if (raw.length > PLAN_LIMITS.maxSessions) return `A plan can have up to ${PLAN_LIMITS.maxSessions} sessions.`;
  const out: Slot[] = [];
  for (const r of raw) {
    const s = Date.parse(String((r as any)?.start || ""));
    const e = Date.parse(String((r as any)?.end || ""));
    if (!Number.isFinite(s) || !Number.isFinite(e)) return "A session time doesn't look right.";
    const len = (e - s) / MIN;
    if (len < PLAN_LIMITS.minMinutes || len > PLAN_LIMITS.maxMinutes) return `Sessions can be ${PLAN_LIMITS.minMinutes}–${PLAN_LIMITS.maxMinutes} minutes long.`;
    if (s < nowMs - 5 * MIN) return "One of the sessions is already in the past — re-plan first.";
    if (e > endMs) return "One of the sessions is after the exam starts.";
    out.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString(), date: zonedParts(new Date(s), tz).date });
  }
  out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  for (let i = 1; i < out.length; i++) if (Date.parse(out[i].start) < Date.parse(out[i - 1].end)) return "Two sessions overlap.";
  return out;
}
/** Slots that now clash with something busy (the calendar changed after the preview). */
export const clashes = (slots: Slot[], busy: Busy[]) => slots.filter((s) => busy.some((b) => Date.parse(s.start) < b.end && Date.parse(s.end) > b.start));

// ---------------------------------------------------------------- after the plan exists
/** ✓ when the deck was studied on the block's day; "missed" when the block is over and it wasn't. */
export function blockState(startMs: number, endMs: number, studiedDays: string[], nowMs: number, tz: string): "done" | "missed" | "upcoming" | "now" {
  const day = dayKey(startMs, tz);
  if (studiedDays.includes(day)) return "done";
  if (endMs <= nowMs) return dayKey(nowMs, tz) === day ? "now" : "missed"; // later the same day still counts
  return startMs <= nowMs ? "now" : "upcoming";
}

/** "📚 N due" per day for the visible days: from each deck's cached due times (no card reads). Today includes overdue. */
export function dueByDay(decks: Pick<Deck, "stats">[], nowMs: number, tz: string, days: string[]): Record<string, number> {
  const want = new Set(days);
  const today = dayKey(nowMs, tz);
  const out: Record<string, number> = {};
  for (const d of decks)
    for (const t of d.stats.due_at) {
      const k = t <= nowMs ? today : dayKey(t, tz);
      if (want.has(k)) out[k] = (out[k] || 0) + 1;
    }
  return out;
}

// ---------------------------------------------------------------- Phase 4 helper (morning briefing / automations)
export interface StudyDaySummary {
  date: string;
  due: number;
  exams: { deck: string; date: string; days: number }[];
  sessions: { deck: string; start: string; end: string }[];
}
/** One day's study picture for later (Phase 4: morning briefing / automations). Pure: give it decks + events. */
export function studyDay(decks: Deck[], events: PlannerEvent[], nowMs: number, tz: string, spanDays = 1): StudyDaySummary {
  // spanDays > 1 (📈 weekly study report): study blocks from today through today + spanDays − 1.
  const date = dayKey(nowMs, tz);
  const due = dueByDay(decks, nowMs, tz, [date])[date] || 0;
  const exams = decks
    .filter((d) => d.exam_date && d.exam_date >= date)
    .map((d) => ({ deck: d.name, date: d.exam_date, days: daysBetween(date, d.exam_date) }))
    .sort((a, b) => a.days - b.days)
    .slice(0, 5);
  const from = zonedToUtc(date, "00:00", tz).getTime();
  const to = zonedToUtc(addDaysYmd(date, Math.max(1, Math.min(14, spanDays))), "00:00", tz).getTime();
  const byId = new Map(decks.map((d) => [d.id, d.name]));
  const sessions = events
    .filter((e: any) => e.study_plan_id && e.study_deck_id)
    .flatMap((e: any) => occurrenceStarts(e, from, to, tz).map((o) => ({ deck: byId.get(e.study_deck_id) || String(e.title || "").replace(STUDY_TITLE_PREFIX, ""), start: new Date(o.startMs).toISOString(), end: new Date(o.endMs).toISOString() })))
    .sort((a, b) => a.start.localeCompare(b.start));
  return { date, due, exams, sessions };
}

// ---------------------------------------------------------------- Rosen chat: "make a study plan for my Bio test"
const PLAN_ASK_RE =
  /(?<![\p{L}])(?:(?:study|studying|revision|review|exam|test)[- ](?:plan|schedule|timetable|sessions?)|plan (?:out )?(?:my |the )?(?:revisions?|reviews?)|schedule (?:my |some )?(?:study|revision|review)(?: sessions?| time)?|учебен план|план за (?:учене|подготовка|преговор\p{L}*)|график за (?:учене|подготовка)|plan(?:ning)? de révision|programme de révision|plan d'(?:étude|etude)s?|planifi\p{L}* (?:mes |des |les )?(?:révisions|revisions|séances)|план (?:подготовки|занятий|учёбы|учебы|повторени\p{L}*)|учебный план|расписание (?:занятий|подготовки|учёбы|учебы))(?![\p{L}])/iu;
export const isStudyPlanAsk = (message: string) => !!message && message.length <= 500 && PLAN_ASK_RE.test(message);
const EXAM_WORD_RE = /(?<![\p{L}])(?:tests?|exams?|finals?|quiz(?:zes)?|midterms?|тест\p{L}*|изпит\p{L}*|контролн\p{L}*|examens?|contrôles?|controles?|экзамен\p{L}*|контрольн\p{L}*|зачёт\p{L}*)(?![\p{L}])/iu;

export interface PlanTargetDeck { id: string; name: string; subject?: string; exam_date?: string }
/**
 * Which deck a study-plan ask is about: a deck name (or subject) the user wrote, or the title of the 📝 Test event the
 * deck is linked to ("my Bio test"). With no name at all, "my test" picks the only deck with an upcoming exam.
 * Returns null when it isn't clear — Rosen then answers normally.
 */
export function studyPlanTarget(message: string, decks: PlanTargetDeck[], examTitles: Record<string, string>, today: string): PlanTargetDeck | null {
  const msg = norm(message);
  let best: PlanTargetDeck | null = null;
  let bestLen = 0;
  const consider = (d: PlanTargetDeck, needle: string) => {
    const n = norm(needle);
    if (n.length >= 2 && n.length > bestLen && containsWord(msg, n)) {
      best = d;
      bestLen = n.length;
    }
  };
  for (const d of decks) {
    consider(d, d.name);
    if (d.subject && norm(d.subject).length >= 3) consider(d, d.subject);
    const title = examTitles[d.id];
    if (title) {
      consider(d, title);
      // "Bio test" also matches an event called "Bio Test 2" / "Biology test": first word of the title + an exam word
      const first = norm(title).split(" ")[0];
      if (first && first.length >= 3 && EXAM_WORD_RE.test(message)) consider(d, first);
    }
  }
  if (best) return best;
  if (!EXAM_WORD_RE.test(message)) return null;
  const upcoming = decks.filter((d) => d.exam_date && d.exam_date >= today);
  return upcoming.length === 1 ? upcoming[0] : null;
}

export interface StudyPlanBlockData {
  deck_id: string;
  deck: string;
  emoji: string;
  exam_date: string;
  exam_title: string;
  tz: string;
  minutes: number;
  per_day: 1 | 2;
  sessions: { start: string; end: string }[];
  unplaced: number;
}
export const studyPlanBlock = (d: StudyPlanBlockData) => `[[ROSEN_STUDYPLAN]]${JSON.stringify(d)}[[/ROSEN_STUDYPLAN]]`;
