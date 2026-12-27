// 4.3w Rosen Pro Phase 3 — 🤖 Automations: rules shared by the browser and the Worker.
// Jobs live in the top-level Firestore collection `automations/{id}` (see worker/automations.ts).
// Every check here runs again on the Worker; the browser only uses it to show mistakes early
// and to preview "next run".
//
// Times are the user's own wall-clock times in their IANA timezone (saved on the job), so a 07:00
// briefing stays at 07:00 across daylight-saving changes. Cron Triggers fire every 15 minutes (UTC),
// so a job runs within about 15 minutes after its time.

import { addDaysYmd, occurrenceDates, ruleFromFields } from "./recurrence";

export type AutoKind = "custom" | "briefing" | "weekly" | "study_daily" | "study_countdown" | "study_weekly" | "agent";
// 🧠 Agents Phase 1 (26 Dec 2026): "agent" = a goal + ticked tools + a schedule (src/agentCore.ts, worker/agents.ts).
// Every other kind is a "simple scheduled agent" on the 🤖 Agents page and keeps working exactly as before.
// 📚 Study Hub Phase 4 (16 Dec 2026): 📚 daily study reminder (+ 5-question mini quiz), ⏳ exam countdown, 📈 weekly study report.
// Made by code from the user's decks (no card text goes to the AI); they count toward every limit below like any automation.
export const STUDY_KINDS = ["study_daily", "study_countdown", "study_weekly"] as const;
export type StudyKind = (typeof STUDY_KINDS)[number];
export const isStudyKind = (k: unknown): k is StudyKind => typeof k === "string" && (STUDY_KINDS as readonly string[]).includes(k);
export const COUNTDOWN_DAYS = { min: 1, max: 30, default: 7 } as const;
export type RepeatType = "once" | "daily" | "weekly";
export interface Schedule {
  type: RepeatType;
  times: string[]; // "HH:MM", sorted, 1..6
  days: number[]; // weekly only: 0 = Sunday … 6 = Saturday (JS getDay)
  date: string | null; // once only: YYYY-MM-DD in the job's timezone
}
export interface AutoLink {
  kind: "event" | "task";
  id: string;
}
export interface AutoCity {
  name: string;
  lat: number;
  lon: number;
}
export type AutoStatus = "active" | "paused" | "done" | "missed";
export interface Automation {
  id: string;
  kind: AutoKind;
  title: string;
  prompt: string;
  schedule: Schedule;
  tz: string;
  city: AutoCity | null;
  search: boolean;
  chat_id: string | null; // null = the 🤖 Agents chat (agents get their own chat)
  link: AutoLink | null; // a Calendar event / task this one-off job belongs to
  enabled: boolean;
  status: AutoStatus;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null; // ok | missed | busy | paused_pro | paused_moderation | daily_cap | error | gone
  email_result: boolean; // 📧 "Also email me the result" (off by default)
  last_email_status: string | null; // sent | failed | cap_user | cap_global | no_email (null = email off / never tried)
  // 📨 Messaging apps (12 Dec 2026): also send the result to Discord / Telegram (off by default; connect first).
  send_discord: boolean;
  send_telegram: boolean;
  last_discord_status: string | null; // sent | failed | cap | busy | disconnected | not_connected (null = off / never tried)
  last_telegram_status: string | null;
  // 📚 Phase 4 study automations: one deck (null = all decks / every deck with an exam) and, for ⏳, how many days before.
  deck_id: string | null;
  days_before: number;
  // 🧠 Agents (kind "agent" only; missing on older automations)
  agent?: {
    tools: import("./agentCore").AgentToolGroup[];
    auto_send: boolean;
    webhook: string; // masked: "hooks.zapier.com/…" ("" = none). The full link never leaves the Worker.
    watch_url: string;
    memory: string; // the agent's own notes from its last run
    last_summary: string;
    // ⚡ Phase 2: what wakes it besides its schedule, and whether it has a schedule at all
    triggers: import("./agentCore").AgentTrigger[];
    events_only: boolean;
  };
}

/** Cost protection. All of these are enforced by the Worker; Max can change them here. */
export const AUTOMATION_LIMITS = {
  jobs: 5, // per Pro user (briefings, reports and calendar ones count too)
  runsPerDay: 6, // per user, across all jobs (user's local day)
  timesPerJob: 6,
  minGapMinutes: 60, // recurring jobs: at least 1 hour between two runs
  title: 60,
  prompt: 1000,
  city: 80,
  perTick: 3, // jobs handled by one cron invocation (every 15 min)
  maxAttempts: 3, // Groq busy (429) → retry on the next tick, give up after 3 ticks (marked missed)
  staleHours: 3, // a run more than 3 hours late is skipped (marked missed) instead of arriving at a silly time
  leaseMinutes: 10, // a job being run is hidden from other cron runs for 10 minutes
  runNowCooldownSeconds: 60, // ▶️ Run now: once a minute per automation (runs still count toward runsPerDay)
  emailsPerUserPerDay: 6, // 📧 result emails per user per local day (= runsPerDay)
  emailsPerDayTotal: 300, // 📧 result emails for the whole app per UTC day (Gmail ≈ 500/day, shared with sign-in codes)
} as const;

export const AUTOMATION_KINDS: AutoKind[] = ["custom", "briefing", "weekly", ...STUDY_KINDS, "agent"];
/** Kinds whose user text is the main thing (a prompt / an agent goal) and that may run several times a day. */
export const isFreeForm = (k: unknown) => k === "custom" || k === "agent";
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const isAutomationId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);

const clean = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max + 1);
/** Prompt text keeps single line breaks (lists read better) but loses control characters and our block markers. */
export function cleanPrompt(v: unknown, max: number = AUTOMATION_LIMITS.prompt): string {
  return String(v ?? "")
    .replace(/\r/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/<<<|>>>|"""|```|\[\[|\]\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .trim()
    .slice(0, max + 1);
}

export function validTz(tz: unknown): string | null {
  const t = String(tz || "");
  if (!t || t.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: t });
    return t;
  } catch {
    return null;
  }
}

const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

export type Clean<T> = { ok: true; value: T } | { ok: false; message: string };

export function cleanSchedule(raw: any, kind: AutoKind): Clean<Schedule> {
  const type = raw?.type;
  if (type !== "once" && type !== "daily" && type !== "weekly") return { ok: false, message: "Pick when it should run." };
  const times = [...new Set((Array.isArray(raw?.times) ? raw.times : []).map((x: unknown) => String(x)))].sort() as string[];
  if (!times.length || !times.every((x) => TIME_RE.test(x))) return { ok: false, message: "Pick a time." };
  if (times.length > AUTOMATION_LIMITS.timesPerJob) return { ok: false, message: `An automation can run at most ${AUTOMATION_LIMITS.timesPerJob} times a day.` };
  if (!isFreeForm(kind) && times.length !== 1) return { ok: false, message: "Briefings and reports run once a day." };
  if (type === "once" && times.length !== 1) return { ok: false, message: "A one-time automation has one time." };
  // Recurring: at least an hour between two runs (also across midnight).
  if (type !== "once" && times.length > 1) {
    const mins = times.map(toMin);
    for (let i = 1; i < mins.length; i++) if (mins[i] - mins[i - 1] < AUTOMATION_LIMITS.minGapMinutes) return { ok: false, message: "Leave at least 1 hour between two times." };
    if (mins[0] + 1440 - mins[mins.length - 1] < AUTOMATION_LIMITS.minGapMinutes) return { ok: false, message: "Leave at least 1 hour between two times." };
  }
  let days: number[] = [];
  if (type === "weekly") {
    days = ([...new Set((Array.isArray(raw?.days) ? raw.days : []).map((x: unknown) => Number(x)))] as number[]).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) return { ok: false, message: "Pick at least one day." };
  }
  if ((kind === "weekly" || kind === "study_weekly") && (type !== "weekly" || days.length !== 1)) return { ok: false, message: "A weekly report runs on one day of the week." };
  if ((kind === "briefing" || kind === "study_daily" || kind === "study_countdown") && type === "once") return { ok: false, message: "Pick when it should run." };
  let date: string | null = null;
  if (type === "once") {
    date = String(raw?.date || "");
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(date + "T00:00:00Z"))) return { ok: false, message: "Pick a date." };
  }
  return { ok: true, value: { type, times, days, date } };
}

export interface AutomationInput {
  kind: AutoKind;
  title: string;
  prompt: string;
  schedule: Schedule;
  tz: string;
  city: string; // typed city name ("" = none); the Worker turns it into coordinates
  search: boolean;
  chat_id: string | null;
  link: AutoLink | null;
  email_result: boolean;
  send_discord: boolean;
  send_telegram: boolean;
  deck_id: string | null;
  days_before: number;
}

/** Checks everything the user can send. The Worker also checks that the next run is in the future. */
export function cleanAutomation(body: any): Clean<AutomationInput> {
  const kind = body?.kind;
  if (!AUTOMATION_KINDS.includes(kind)) return { ok: false, message: "Unknown automation type." };
  const title = clean(body?.title, AUTOMATION_LIMITS.title);
  if (!title) return { ok: false, message: "Give the automation a name." };
  if (title.length > AUTOMATION_LIMITS.title) return { ok: false, message: `Keep the name under ${AUTOMATION_LIMITS.title} characters.` };
  const prompt = cleanPrompt(body?.prompt);
  if (prompt.length > AUTOMATION_LIMITS.prompt) return { ok: false, message: `Keep the prompt under ${AUTOMATION_LIMITS.prompt.toLocaleString("en-US")} characters.` };
  if (kind === "custom" && !prompt) return { ok: false, message: "Write what Rosen should do." };
  if (kind === "agent" && !prompt) return { ok: false, message: "Write the agent's goal." };
  const s = cleanSchedule(body?.schedule, kind);
  if (!s.ok) return s;
  const tz = validTz(body?.tz);
  if (!tz) return { ok: false, message: "Unknown timezone." };
  const city = clean(body?.city, AUTOMATION_LIMITS.city);
  if (city.length > AUTOMATION_LIMITS.city) return { ok: false, message: "That city name is too long." };
  const chat = body?.chat_id ?? null;
  if (chat !== null && !isAutomationId(chat)) return { ok: false, message: "That chat no longer exists." };
  let link: AutoLink | null = null;
  if (body?.link) {
    const k = body.link.kind;
    if ((k !== "event" && k !== "task") || !isAutomationId(body.link.id)) return { ok: false, message: "That calendar item no longer exists." };
    if (s.value.type !== "once" || kind !== "custom") return { ok: false, message: "A calendar automation runs once." };
    link = { kind: k, id: body.link.id };
  }
  let deck_id: string | null = null;
  let days_before: number = COUNTDOWN_DAYS.default;
  if (isStudyKind(kind)) {
    const d = body?.deck_id ?? null;
    if (d !== null && d !== "" && !isAutomationId(d)) return { ok: false, message: "That deck no longer exists." };
    deck_id = d ? String(d) : null;
    if (kind === "study_countdown") {
      const n = body?.days_before === undefined || body?.days_before === null || body?.days_before === "" ? COUNTDOWN_DAYS.default : Number(body.days_before);
      if (!Number.isInteger(n) || n < COUNTDOWN_DAYS.min || n > COUNTDOWN_DAYS.max) return { ok: false, message: `Pick ${COUNTDOWN_DAYS.min}–${COUNTDOWN_DAYS.max} days before the exam.` };
      days_before = n;
    }
  }
  return {
    ok: true,
    value: {
      kind,
      title,
      prompt: isFreeForm(kind) ? prompt : prompt.slice(0, 300), // briefings: an optional short "also mention…" line
      schedule: s.value,
      tz,
      city,
      search: kind === "custom" && body?.search === true,
      chat_id: chat,
      link,
      email_result: body?.email_result === true,
      send_discord: body?.send_discord === true,
      send_telegram: body?.send_telegram === true,
      deck_id,
      days_before,
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Time zones (no libraries): Intl gives the wall clock of an instant; we invert it with two passes.
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
/** Wall clock of instant `t` (ms) in `tz`. */
export function localParts(t: number, tz: string): { ymd: string; hm: string; dow: number; y: number; m: number; d: number; h: number; mi: number } {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(t))) p[x.type] = x.value;
  const h = Number(p.hour) % 24;
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${String(h).padStart(2, "0")}:${p.minute}`, dow: WD[p.weekday] ?? 0, y: Number(p.year), m: Number(p.month), d: Number(p.day), h, mi: Number(p.minute) };
}
/** tz offset (local − UTC) at instant t, in ms. */
function offsetAt(t: number, tz: string) {
  const l = localParts(t, tz);
  return Date.UTC(l.y, l.m - 1, l.d, l.h, l.mi) - Math.floor(t / 60000) * 60000;
}
/**
 * The instant when the wall clock in `tz` shows `ymd hm`.
 * Spring-forward gap (e.g. 02:30 that doesn't exist): moves forward by the gap (03:30).
 * Fall-back overlap (01:30 happens twice): the first one.
 */
export function zonedToUtc(ymd: string, hm: string, tz: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Number(hm.slice(0, 2)), Number(hm.slice(3, 5)));
  const off1 = offsetAt(guess, tz);
  const t1 = guess - off1;
  const off2 = offsetAt(t1, tz);
  if (off2 === off1) return t1;
  const t2 = guess - off2;
  if (offsetAt(t2, tz) === off2) return t2; // the guess sat on the other side of a change
  return Math.max(t1, t2); // in the gap: the wall clock jumps over this time, so use the same time after the jump
}
export function addDays(ymd: string, n: number) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dowOf = (ymd: string) => new Date(ymd + "T12:00:00Z").getUTCDay();

/** Next run strictly after `after` (ms), or null (a one-time job whose time has passed). */
export function nextRun(s: Schedule, tz: string, after: number): number | null {
  const times = [...s.times].sort();
  const days = s.type === "once" ? [s.date!] : Array.from({ length: 9 }, (_, i) => addDays(localParts(after, tz).ymd, i - 1));
  for (const day of days) {
    if (!day) continue;
    if (s.type === "weekly" && !s.days.includes(dowOf(day))) continue;
    for (const hm of times) {
      const t = zonedToUtc(day, hm, tz);
      if (t > after) return t;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Briefings & weekly reports: computed by code (cheap), plus a short AI summary on top.
export type BLang = "en" | "bg" | "fr" | "ru";
const BT = {
  briefTitle: { en: "☀️ Morning briefing", bg: "☀️ Сутрешен брифинг", fr: "☀️ Brief du matin", ru: "☀️ Утренний брифинг" },
  weekTitle: { en: "📊 Weekly report", bg: "📊 Седмичен отчет", fr: "📊 Bilan de la semaine", ru: "📊 Недельный отчёт" },
  dueToday: { en: "✅ Due today", bg: "✅ За днес", fr: "✅ À faire aujourd'hui", ru: "✅ На сегодня" },
  overdue: { en: "⚠️ Overdue", bg: "⚠️ Просрочени", fr: "⚠️ En retard", ru: "⚠️ Просрочено" },
  eventsToday: { en: "📅 Today's events", bg: "📅 Събития днес", fr: "📅 Événements du jour", ru: "📅 События сегодня" },
  deadlines: { en: "⏳ Coming up (next 3 days)", bg: "⏳ Предстоящи (следващите 3 дни)", fr: "⏳ À venir (3 prochains jours)", ru: "⏳ Скоро (следующие 3 дня)" },
  weather: { en: "🌤️ Weather", bg: "🌤️ Времето", fr: "🌤️ Météo", ru: "🌤️ Погода" },
  doneWeek: { en: "🏁 Done in the last 7 days", bg: "🏁 Свършени за последните 7 дни", fr: "🏁 Fait ces 7 derniers jours", ru: "🏁 Сделано за 7 дней" },
  upcomingWeek: { en: "🗓️ Due in the next 7 days", bg: "🗓️ Срокове през следващите 7 дни", fr: "🗓️ À rendre dans les 7 jours", ru: "🗓️ Сроки на ближайшие 7 дней" },
  eventsWeek: { en: "📅 Events in the next 7 days", bg: "📅 Събития през следващите 7 дни", fr: "📅 Événements des 7 prochains jours", ru: "📅 События на 7 дней" },
  none: { en: "nothing", bg: "няма", fr: "rien", ru: "ничего" },
  more: { en: "…and {n} more", bg: "…и още {n}", fr: "…et {n} de plus", ru: "…и ещё {n}" },
  noWeather: { en: "couldn't get the weather right now", bg: "не успях да взема прогнозата", fr: "météo indisponible pour l'instant", ru: "не удалось получить погоду" },
} as const;
export const bt = (lang: BLang, key: keyof typeof BT, n?: number) => (BT[key][lang] || BT[key].en).replace("{n}", String(n ?? ""));

export interface PlainTask {
  text: string;
  done: boolean;
  deadline: string | null;
  has_time?: boolean;
  done_at?: string | null;
}
export interface PlainEvent {
  title: string;
  all_day: boolean;
  start: string | null;
  start_date: string | null;
  end_date: string | null;
  repeat: string;
  // Google-style custom recurrence (15 Dec 2026); missing on older events.
  repeat_interval?: number;
  repeat_days?: number[] | null;
  repeat_monthly?: "day" | "weekday" | null;
  repeat_end?: "never" | "on" | "after";
  repeat_until?: string | null;
  repeat_count?: number | null;
  exdates?: string[]; // occurrences deleted / edited on their own (15 Dec 2026)
}
const short = (s: string, n = 80) => String(s || "").replace(/\s+/g, " ").replace(/\[\[/g, "[ [").trim().slice(0, n);
const LIST_MAX = 8;
function list(lang: BLang, title: string, lines: string[]) {
  const shown = lines.slice(0, LIST_MAX).map((l) => `- ${l}`);
  if (lines.length > LIST_MAX) shown.push(`- ${bt(lang, "more", lines.length - LIST_MAX)}`);
  return `**${title}** (${lines.length})\n${shown.length ? shown.join("\n") : `- ${bt(lang, "none")}`}`;
}
const LOCALES: Record<BLang, string> = { en: "en-GB", bg: "bg-BG", fr: "fr-FR", ru: "ru-RU" };

/** Event occurrences on local day `ymd` (Google-style repeats, same rules as the calendar). */
function occursOn(e: PlainEvent, ymd: string, tz: string): boolean {
  const first = e.all_day ? String(e.start_date || "") : e.start ? localParts(Date.parse(e.start), tz).ymd : "";
  if (!DATE_RE.test(first) || ymd < first) return false;
  const rule = ruleFromFields(e as any);
  if (rule.freq === "none") return ymd === first || (e.all_day && !!e.end_date && ymd <= e.end_date);
  // All-day events can span several days, so an occurrence may start before `ymd`.
  const spanDays = e.all_day && e.end_date && DATE_RE.test(e.end_date) ? Math.max(0, Math.round((Date.parse(e.end_date) - Date.parse(first)) / 86400000)) : 0;
  const ex = new Set(e.exdates || []);
  return occurrenceDates(rule, first, addDaysYmd(ymd, 1), addDaysYmd(ymd, -spanDays)).some((occ) => !ex.has(occ) && occ <= ymd && ymd <= addDaysYmd(occ, spanDays));
}

export interface BriefFacts {
  text: string; // the code-made part (Markdown)
  counts: Record<string, number>;
}

export function computeBriefing(tasks: PlainTask[], events: PlainEvent[], tz: string, now: number, lang: BLang, weather?: string | null): BriefFacts {
  const today = localParts(now, tz).ymd;
  const in3 = addDays(today, 3);
  const loc = LOCALES[lang];
  const time = (iso: string) => new Intl.DateTimeFormat(loc, { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const day = (iso: string) => new Intl.DateTimeFormat(loc, { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
  const open = tasks.filter((t) => !t.done && t.text).sort((a, b) => (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity));
  const dueToday: string[] = [];
  const overdue: string[] = [];
  const soon: string[] = [];
  for (const t of open) {
    if (!t.deadline) continue;
    const ms = Date.parse(t.deadline);
    const ymd = localParts(ms, tz).ymd;
    const withTime = t.has_time !== false;
    if (ymd < today) overdue.push(`${short(t.text)} · ${day(t.deadline)}`);
    else if (ymd === today) dueToday.push(withTime ? `${short(t.text)} · ${time(t.deadline)}` : short(t.text));
    else if (ymd <= in3) soon.push(`${short(t.text)} · ${day(t.deadline)}${withTime ? " " + time(t.deadline) : ""}`);
  }
  const evs: { key: string; line: string }[] = [];
  for (const e of events) {
    if (!occursOn(e, today, tz)) continue;
    const hm = !e.all_day && e.start ? localParts(Date.parse(e.start), tz).hm : "00:00";
    evs.push({ key: hm, line: `${short(e.title)}${!e.all_day && e.start ? " · " + hm : ""}` });
  }
  evs.sort((a, b) => a.key.localeCompare(b.key));
  const parts = [
    `### ${bt(lang, "briefTitle")} — ${new Intl.DateTimeFormat(loc, { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date(now))}`,
    list(lang, bt(lang, "eventsToday"), evs.map((x) => x.line)),
    list(lang, bt(lang, "dueToday"), dueToday),
  ];
  if (overdue.length) parts.push(list(lang, bt(lang, "overdue"), overdue));
  if (soon.length) parts.push(list(lang, bt(lang, "deadlines"), soon));
  if (weather !== undefined) parts.push(`**${bt(lang, "weather")}**\n- ${weather || bt(lang, "noWeather")}`);
  return { text: parts.join("\n\n"), counts: { events: evs.length, dueToday: dueToday.length, overdue: overdue.length, soon: soon.length } };
}

export function computeWeekly(tasks: PlainTask[], events: PlainEvent[], tz: string, now: number, lang: BLang): BriefFacts {
  const today = localParts(now, tz).ymd;
  const weekAgo = now - 7 * 86400_000;
  const in7 = addDays(today, 7);
  const loc = LOCALES[lang];
  const day = (iso: string) => new Intl.DateTimeFormat(loc, { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
  const done = tasks.filter((t) => t.done && t.text && t.done_at && Date.parse(t.done_at) >= weekAgo).map((t) => short(t.text));
  const open = tasks.filter((t) => !t.done && t.text && t.deadline).sort((a, b) => Date.parse(a.deadline!) - Date.parse(b.deadline!));
  const overdue = open.filter((t) => localParts(Date.parse(t.deadline!), tz).ymd < today).map((t) => `${short(t.text)} · ${day(t.deadline!)}`);
  const upcoming = open
    .filter((t) => {
      const y = localParts(Date.parse(t.deadline!), tz).ymd;
      return y >= today && y < in7;
    })
    .map((t) => `${short(t.text)} · ${day(t.deadline!)}`);
  const evLines: string[] = [];
  for (let i = 0; i < 7; i++) {
    const ymd = addDays(today, i);
    for (const e of events) if (occursOn(e, ymd, tz)) evLines.push(`${short(e.title)} · ${new Intl.DateTimeFormat(loc, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"))}`);
  }
  const parts = [
    `### ${bt(lang, "weekTitle")}`,
    list(lang, bt(lang, "doneWeek"), done),
    list(lang, bt(lang, "overdue"), overdue),
    list(lang, bt(lang, "upcomingWeek"), upcoming),
    list(lang, bt(lang, "eventsWeek"), evLines),
  ];
  return { text: parts.join("\n\n"), counts: { done: done.length, overdue: overdue.length, upcoming: upcoming.length, events: evLines.length } };
}

/** Starter values the editor offers for each kind (the user can change everything). */
export function presetFor(kind: AutoKind): { title: string; schedule: Schedule } {
  if (kind === "briefing") return { title: "Morning briefing", schedule: { type: "daily", times: ["07:00"], days: [], date: null } };
  if (kind === "weekly") return { title: "Weekly report", schedule: { type: "weekly", times: ["18:00"], days: [0], date: null } };
  if (kind === "study_daily") return { title: "Daily study reminder", schedule: { type: "daily", times: ["17:00"], days: [], date: null } };
  if (kind === "study_countdown") return { title: "Exam countdown", schedule: { type: "daily", times: ["07:30"], days: [], date: null } };
  if (kind === "study_weekly") return { title: "Weekly study report", schedule: { type: "weekly", times: ["18:00"], days: [0], date: null } };
  return { title: "", schedule: { type: "daily", times: ["08:00"], days: [], date: null } };
}
