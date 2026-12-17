// Rosen 5.0w Phase 4 — "📅 Calendar" page. Fully custom: no Google Calendar sync.
// Events: users/{uid}/calendar_events. Tasks with due dates show up as tickable chips.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Toasts } from "./TasksPage";
import {
  removeAllEvents,
  COLORS,
  COLOR_HEX,
  addCalendar,
  addDays,
  blockOrganizer,
  emailGuests,
  addEventFull,
  atTime,
  freeBusy,
  leaveSharedCalendar,
  loadCalendarShares,
  loadCalendars,
  loadSharedCalendars,
  patchCalendar,
  removeCalendar,
  shareCalendar,
  unshareCalendar,
  rsvpEvent,
  saveEventFull,
  weekStartDay,
  expand,
  fmtDay,
  fmtTime,
  hm,
  loadEvents,
  loadTasks,
  parseYmd,
  patchTask,
  removeEvent,
  sameDay,
  shifted,
  startOfDay,
  startOfWeek,
  tzName,
  useIsMobile,
  useUndoDelete,
  ymd,
  type CalCalendar,
  type CalendarShareRecipient,
  type CalEvent,
  type Color,
  type EventInput,
  type Occurrence,
  type SharePerm,
  type Task,
} from "./planner";
import { SettingsButton } from "./Settings";
import CalFeedSection from "./CalFeedSection"; // 📡 private feed link
import { t as tr, useT, type PKey, type TKey } from "./i18n";
import {
  MAX_COUNT,
  MAX_INTERVAL,
  fieldsFromRule,
  noRepeat,
  presetOf,
  presetRule,
  ruleFromFields,
  weekdayOf,
  weekdayOrdinal,
  type RepeatFreq,
  type RepeatPreset,
  type RepeatRule,
} from "./recurrence";
import { api } from "./api";
import {
  buildIcs,
  cleanGuestInput,
  occurrencesBefore,
  parseIcs,
  reminderDueMs,
  ruleEndingBefore,
  zonedParts,
  zonedToUtc,
  CAL_LIMITS,
  type AttachmentLink,
  type EventGuest,
  type EventReminder,
  type EventType,
  type GuestPermissions,
  type GuestStatus,
  type ShowAs,
  type Visibility,
} from "./calendarExtras";
import { ProLock, usePro } from "./ProBits";
import { browserTz } from "./AutomationsPage";
import type { Automation } from "./automations";
import {
  DueBadge,
  StudyEventSection,
  StudyPlannerModal,
  loadStudyDecks,
  linkDeckToEvent,
  openDeckInStudyHub,
  removeStudyPlan,
} from "./StudyPlanner"; // 📚 Study Hub Phase 3
import { blockState, dueByDay } from "./studyplan";
import { addDaysYmd as addYmd, type Deck } from "./study";

// 📚 Study Hub Phase 3: the user's decks (cached stats only) → "📚 N due" day badges and ✓ on study blocks.
const StudyCtx = createContext<{ decks: Deck[]; due: Record<string, number> }>({ decks: [], due: {} });
const DayDue = ({ d }: { d: Date }) => <DueBadge n={useContext(StudyCtx).due[ymd(d)] || 0} />;
/** ✓ on a "📚 Study: <deck>" block when that deck was studied on the block's day. */
function StudyMark({ o }: { o: Occurrence }) {
  const { decks } = useContext(StudyCtx);
  if (!o.ev.study_plan_id) return null;
  const deck = decks.find((d) => d.id === o.ev.study_deck_id);
  if (!deck) return null;
  return blockState(o.start.getTime(), o.end.getTime(), deck.studied_days || [], Date.now(), tzName()) === "done" ? (
    <span className="study-done" role="img" aria-label="✓">✓ </span>
  ) : null;
}
// 4.3w Pro Phase 3: ids of events/tasks that have a 🤖 Rosen automation (shown as a small robot mark).
const RobotCtx = createContext<Set<string>>(new Set());
const RobotMark = ({ id }: { id: string }) => (useContext(RobotCtx).has(id) ? <span className="robot-mark" role="img" aria-label={tr("automations.scheduledMark")} title={tr("automations.scheduledMark")}>🤖</span> : null);

type View = "month" | "week" | "day" | "schedule" | "year";
const HOUR = 48; // px per hour in week/day view
const SNAP = 15; // minutes
const VIEW_KEY = "rosen_calendar_view";
const VIEW_LABEL: Record<View, TKey> = { month: "calendar.viewMonth", week: "calendar.viewWeek", day: "calendar.viewDay", schedule: "calendar.viewSchedule", year: "calendar.viewYear" };
const COLOR_LABEL: Record<Color, TKey> = {
  pink: "calendar.colorPink",
  purple: "calendar.colorPurple",
  blue: "calendar.colorBlue",
  green: "calendar.colorGreen",
  yellow: "calendar.colorYellow",
  orange: "calendar.colorOrange",
  red: "calendar.colorRed",
  gray: "calendar.colorGray",
};

export interface DraftGuest { email: string; optional: boolean; status?: GuestStatus; name?: string; comment?: string }
export interface Draft {
  id?: string;
  title: string;
  all_day: boolean;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  color: Color;
  location: string;
  notes: string;
  rule: RepeatRule;
  // Google-Calendar extras (15 Dec 2026)
  visibility: Visibility;
  show_as: ShowAs;
  event_type: EventType;
  meeting_url: string;
  timezone: string;
  calendar_id: string;
  guests: DraftGuest[];
  guest_permissions: GuestPermissions;
  reminders: EventReminder[];
  attachments: AttachmentLink[];
  exdates: string[];
  exception_of: string | null;
  exception_date: string | null;
  role?: "organizer" | "guest" | "shared";
  invite_id?: string;
  share_id?: string;
  share_perm?: SharePerm;
  organizer_email?: string;
  organizer_name?: string;
  my_status?: GuestStatus;
  /** Editing one occurrence / this-and-following of a series (organizer only). */
  scope?: "all" | "this" | "following";
  seriesId?: string;
  occurrenceDate?: string;
}

const lsGet = (k: string, fallback = "") => { try { return localStorage.getItem(k) ?? fallback; } catch { return fallback; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
export interface CalSettings { duration: number; reminder: number; showDeclined: boolean; weekNumbers: boolean; secondaryTz: string; invitedVisible: boolean; speedy: boolean }
export const calSettings = (): CalSettings => ({
  duration: [30, 60, 90, 120].includes(Number(lsGet("rosen_cal_duration"))) ? Number(lsGet("rosen_cal_duration")) : 60,
  reminder: lsGet("rosen_cal_reminder") === "" ? 10 : Number(lsGet("rosen_cal_reminder")),
  showDeclined: lsGet("rosen_cal_show_declined") === "1",
  weekNumbers: lsGet("rosen_cal_week_numbers") === "1",
  secondaryTz: lsGet("rosen_cal_secondary_tz"),
  invitedVisible: lsGet("rosen_cal_invited_visible", "1") !== "0",
  speedy: lsGet("rosen_cal_speedy") === "1",
});

function draftExtras(ev?: CalEvent) {
  return {
    visibility: ev?.visibility ?? ("default" as Visibility),
    show_as: ev?.show_as ?? ("busy" as ShowAs),
    event_type: ev?.event_type ?? ("event" as EventType),
    meeting_url: ev?.meeting_url ?? "",
    timezone: ev?.timezone ?? "",
    calendar_id: ev?.calendar_id ?? "primary",
    guests: (ev?.guests || []).map((g) => ({ email: g.email, optional: g.optional, status: g.status, name: g.name, comment: g.comment })),
    guest_permissions: ev?.guest_permissions ?? { modify: false, invite_others: true, see_guests: true },
    reminders: ev?.reminders ? ev.reminders.map((r) => ({ ...r })) : [],
    attachments: ev?.attachments ? ev.attachments.map((a) => ({ ...a })) : [],
    exdates: ev?.exdates ? [...ev.exdates] : [],
    exception_of: ev?.exception_of ?? null,
    exception_date: ev?.exception_date ?? null,
    role: ev?.role,
    invite_id: ev?.invite_id,
    share_id: ev?.share_id,
    share_perm: ev?.share_perm,
    organizer_email: ev?.organizer_email,
    organizer_name: ev?.organizer_name,
    my_status: ev?.my_status,
  };
}
function draftFrom(ev: CalEvent, occ?: Occurrence): Draft {
  const base = { id: ev.id, title: ev.title, color: ev.color, location: ev.location, notes: ev.notes, rule: ruleFromFields(ev as any), ...draftExtras(ev) };
  if (ev.all_day) {
    const start = occ ? occ.start : parseYmd(ev.start_date!);
    const span = Math.round((parseYmd(ev.end_date || ev.start_date!).getTime() - parseYmd(ev.start_date!).getTime()) / 86400000);
    return { ...base, all_day: true, date: ymd(start), endDate: ymd(addDays(start, span)), startTime: "09:00", endTime: "10:00" };
  }
  const s = occ ? occ.start : new Date(ev.start!);
  const e = occ ? occ.end : new Date(ev.end!);
  // Show the wall-clock time in the event's own time zone, like Google.
  if (ev.timezone && ev.timezone !== tzName()) {
    const sp = zonedParts(s, ev.timezone);
    const ep = zonedParts(e, ev.timezone);
    return { ...base, all_day: false, date: sp.date, endDate: ep.date, startTime: sp.time, endTime: ep.time };
  }
  return { ...base, all_day: false, date: ymd(s), endDate: ymd(e), startTime: hm(s), endTime: hm(e) };
}
function newDraft(start: Date, allDay: boolean, calendarId = "primary", color: Color = "pink"): Draft {
  const set = calSettings();
  const duration = set.speedy && set.duration === 30 ? 25 : set.speedy && set.duration === 60 ? 50 : set.duration;
  const end = new Date(start.getTime() + duration * 60000);
  return {
    title: "", all_day: allDay, date: ymd(start), endDate: ymd(allDay ? start : end), startTime: allDay ? "09:00" : hm(start),
    endTime: allDay ? "10:00" : hm(end), color, location: "", notes: "", rule: noRepeat(),
    ...draftExtras(undefined),
    calendar_id: calendarId,
    timezone: tzName(),
    reminders: set.reminder >= 0 ? [{ type: "popup", minutes: allDay ? 1440 : set.reminder, ...(allDay ? { time: "09:00" } : {}) }] : [],
  };
}
function draftToInput(d: Draft): EventInput | string {
  const guests = cleanGuestInput(d.guests ?? []);
  if (typeof guests === "string") return guests;
  const base = {
    title: d.title.trim(), color: d.color, location: d.location.trim(), notes: d.notes.trim(), ...fieldsFromRule(d.rule),
    visibility: d.visibility ?? "default", show_as: d.show_as ?? "busy", event_type: d.event_type ?? "event",
    meeting_url: (d.meeting_url ?? "").trim(), timezone: d.timezone ?? "", calendar_id: d.calendar_id ?? "primary",
    guests, guest_permissions: d.guest_permissions ?? { modify: false, invite_others: true, see_guests: true },
    reminders: d.reminders ?? [], attachments: (d.attachments ?? []).filter((a) => a.url.trim()),
    exdates: d.exdates ?? [], exception_of: d.exception_of ?? null, exception_date: d.exception_date ?? null,
  };
  if (!base.title) return tr("calendar.needTitle");
  if (d.rule.freq === "weekly" && d.rule.days !== null && !d.rule.days.length) return tr("calendar.repeatPickDay");
  if (d.rule.end === "on" && d.date && (!d.rule.until || d.rule.until < d.date)) return tr("calendar.repeatEndBeforeStart");
  if (d.all_day) {
    if (!d.date) return tr("calendar.needDate");
    const end = d.endDate && d.endDate >= d.date ? d.endDate : d.date;
    return { ...base, all_day: true, start_date: d.date, end_date: end, start: null, end: null };
  }
  if (!d.date || !d.startTime || !d.endTime) return tr("calendar.needTimes");
  const tz = d.timezone && d.timezone !== tzName() ? d.timezone : "";
  const s = tz ? zonedToUtc(d.date, d.startTime, tz) : atTime(d.date, d.startTime);
  const e = tz ? zonedToUtc(d.endDate || d.date, d.endTime, tz) : atTime(d.endDate || d.date, d.endTime);
  if (e <= s) return tr("calendar.endAfterStart");
  return { ...base, all_day: false, start: s.toISOString(), end: e.toISOString(), start_date: null, end_date: null };
}
/** A stored event back into an input (for scope edits that only touch the series rule/exdates). */
function eventToInput(ev: CalEvent): EventInput {
  const { id: _id, role: _r, invite_id: _i, organizer_uid: _o, my_status: _m, guests, ...rest } = ev as any;
  return { ...rest, guests: (guests || []).map((g: EventGuest) => ({ email: g.email, optional: g.optional })) };
}

function whenText(o: Occurrence) {
  if (o.allDay) {
    const last = addDays(o.end, -1);
    return tr("calendar.whenAllDay", {
      when: sameDay(o.start, last) ? fmtDay(o.start, { weekday: "long", month: "long", day: "numeric" }) : `${fmtDay(o.start)} – ${fmtDay(last)}`,
    });
  }
  if (sameDay(o.start, o.end)) return `${fmtDay(o.start, { weekday: "long", month: "long", day: "numeric" })} · ${fmtTime(o.start)} – ${fmtTime(o.end)}`;
  return `${fmtDay(o.start)} ${fmtTime(o.start)} – ${fmtDay(o.end)} ${fmtTime(o.end)}`;
}

// ---------- Google-style recurrence labels ----------
type Tr = typeof tr;
type Tp = (key: PKey, n: number, params?: Record<string, string | number>) => string;
const UNIT_KEY: Record<Exclude<RepeatFreq, "none">, PKey> = {
  daily: "calendar.unitDay", weekly: "calendar.unitWeek", monthly: "calendar.unitMonth", yearly: "calendar.unitYear",
};
const ORD_KEY: Record<string, TKey> = { "1": "calendar.ord1", "2": "calendar.ord2", "3": "calendar.ord3", "4": "calendar.ord4", "-1": "calendar.ordLast" };
/** Weekday name for 0 = Sunday … 6 = Saturday (4 Jan 2026 is a Sunday). */
const dowName = (day: number, locale: string | undefined, style: "long" | "short" | "narrow" = "long") =>
  new Intl.DateTimeFormat(locale, { weekday: style }).format(new Date(2026, 0, 4 + day));

function presetLabel(preset: Exclude<RepeatPreset, "custom">, startYmd: string, tr: Tr, locale: string | undefined): string {
  const start = parseYmd(startYmd);
  switch (preset) {
    case "none": return tr("planner.repeatNone");
    case "daily": return tr("calendar.repeatDaily");
    case "weekly": return tr("calendar.repeatWeeklyOn", { day: dowName(weekdayOf(startYmd), locale) });
    case "monthly": return tr("calendar.repeatMonthlyOn", { ordinal: tr(ORD_KEY[String(weekdayOrdinal(startYmd))]), day: dowName(weekdayOf(startYmd), locale) });
    case "yearly": return tr("calendar.repeatAnnuallyOn", { date: fmtDay(start, { month: "long", day: "numeric" }) });
    case "weekdays": return tr("calendar.repeatWeekdays");
  }
}

/** "Weekly on Monday, Wednesday, until 17 Mar 2027" / "Every 2 weeks · Mon, Wed, 13 times". */
function ruleSummary(rule: RepeatRule, startYmd: string, tr: Tr, tp: Tp, locale: string | undefined): string {
  const preset = presetOf(rule);
  if (preset !== "custom") return presetLabel(preset, startYmd, tr, locale);
  const start = parseYmd(startYmd);
  const days = (rule.days?.length ? rule.days : [weekdayOf(startYmd)]).map((d) => dowName(d, locale, rule.interval === 1 ? "long" : "short")).join(", ");
  let base: string;
  if (rule.interval === 1) {
    if (rule.freq === "daily") base = tr("calendar.repeatDaily");
    else if (rule.freq === "weekly") base = tr("calendar.repeatWeeklyOn", { day: days });
    else if (rule.freq === "monthly")
      base = rule.monthly === "weekday"
        ? tr("calendar.monthlyOnWeekday", { ordinal: tr(ORD_KEY[String(weekdayOrdinal(startYmd))]), day: dowName(weekdayOf(startYmd), locale) })
        : tr("calendar.monthlyOnDay", { n: start.getDate() });
    else base = tr("calendar.repeatAnnuallyOn", { date: fmtDay(start, { month: "long", day: "numeric" }) });
  } else {
    base = tr("calendar.sumEvery", { n: rule.interval, unit: tp(UNIT_KEY[rule.freq as Exclude<RepeatFreq, "none">], rule.interval) });
    if (rule.freq === "weekly") base += ` · ${days}`;
    else if (rule.freq === "monthly")
      base += " · " + (rule.monthly === "weekday"
        ? tr("calendar.monthlyOnWeekday", { ordinal: tr(ORD_KEY[String(weekdayOrdinal(startYmd))]), day: dowName(weekdayOf(startYmd), locale) })
        : tr("calendar.monthlyOnDay", { n: start.getDate() }));
    else if (rule.freq === "yearly") base += ` · ${fmtDay(start, { month: "long", day: "numeric" })}`;
  }
  if (rule.end === "on" && rule.until) base += tr("calendar.sumUntil", { date: fmtDay(parseYmd(rule.until), { day: "numeric", month: "short", year: "numeric" }) });
  if (rule.end === "after" && rule.count) base += tp("calendar.sumTimes", rule.count);
  return base;
}

/** "December 7 – 13, 2026" in English (unchanged); other languages use Intl's own range format. */
function weekLabel(s: Date, e: Date, locale: string | undefined): string {
  if (locale) {
    try {
      return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", year: "numeric" }).formatRange(s, e);
    } catch {
      /* falls through to the English-style label */
    }
  }
  return s.getMonth() === e.getMonth()
    ? `${s.toLocaleDateString(locale, { month: "long" })} ${s.getDate()} – ${e.getDate()}, ${e.getFullYear()}`
    : `${fmtDay(s, { month: "short", day: "numeric" })} – ${fmtDay(e, { month: "short", day: "numeric", year: "numeric" })}`;
}

export default function CalendarPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const { t: tr, tp, locale } = useT();
  const mobile = useIsMobile();
  const [view, setViewState] = useState<View>(() => {
    const v = localStorage.getItem(VIEW_KEY) as View;
    return ["month", "week", "day", "schedule", "year"].includes(v) ? v : "month";
  });
  const [cursor, setCursor] = useState(() => startOfDay(new Date()));
  const [selected, setSelected] = useState(() => startOfDay(new Date())); // mobile month agenda
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [calendars, setCalendars] = useState<CalCalendar[]>([]);
  const [sharedCalendars, setSharedCalendars] = useState<CalCalendar[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ occ: Occurrence; rect: DOMRect } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<null | "calendars" | "settings" | "mini">(null);
  const [scopeAsk, setScopeAsk] = useState<null | { kind: "edit" | "delete"; occ: Occurrence }>(null);
  const [shiftAsk, setShiftAsk] = useState<null | { occ: Occurrence; minutes: number; days: number; endMinutes: number }>(null);
  const [sendAsk, setSendAsk] = useState<null | { kind: "save" | "delete"; ev?: CalEvent }>(null);
  const [settingsTick, setSettingsTick] = useState(0);
  const [, tick] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const pendingSend = useRef(new Map<string, boolean>());

  const flash = (m: string) => {
    setError(m);
    setTimeout(() => setError(""), 6000);
  };
  const inform = (m: string) => {
    setNotice(m);
    setTimeout(() => setNotice(""), 6000);
  };
  const mailFlash = (mail?: { sent: number; failed: number; capped: boolean }) => {
    if (!mail) return;
    if (mail.capped) flash(tr("calendar.mailCapped"));
    else if (mail.failed) flash(tr("calendar.mailFailed"));
    else if (mail.sent) inform(tp("calendar.mailSent", mail.sent));
  };
  const [danger, setDanger] = useState<null | "ask" | "working">(null);
  // 4.3w Pro Phase 3: 🤖 automations linked to calendar items
  const { pro } = usePro();
  const [autos, setAutos] = useState<Automation[]>([]);
  useEffect(() => {
    api<{ automations: Automation[] }>("/api/automations").then((r) => setAutos(r.automations || [])).catch(() => {});
  }, []);
  const robotIds = useMemo(() => new Set(autos.filter((a) => a.link && a.enabled && a.status === "active").map((a) => a.link!.id)), [autos]);
  // 📚 Study Hub Phase 3: decks (cached stats only — no card reads) for day badges, ✓ marks and 📝 links.
  const [decks, setDecks] = useState<Deck[]>([]);
  const [planAsk, setPlanAsk] = useState<{ deckId: string; planId?: string | null; sessions?: number } | null>(null);
  useEffect(() => {
    loadStudyDecks().then(setDecks).catch(() => {});
  }, []);
  const studyCtx = useMemo(() => {
    const tz = browserTz();
    const today = ymd(new Date());
    const days = Array.from({ length: 61 }, (_, i) => addYmd(today, i));
    return { decks, due: dueByDay(decks, Date.now(), tz, days) };
  }, [decks]);
  function studyNow(deckId: string) {
    setPreview(null);
    openDeckInStudyHub(deckId);
  }
  async function removePlan(planId: string) {
    const r = await removeStudyPlan(planId);
    const gone = new Set(r.removed || []);
    setEvents((l) => (l || []).filter((e) => e.study_plan_id !== planId && !gone.has(e.id)));
    setPreview(null);
    inform(tp("studyplan.removed", gone.size));
  }
  function deckLinked(deck: Deck, event: CalEvent | null) {
    setDecks((l) => (l.some((d) => d.id === deck.id) ? l.map((d) => (d.id === deck.id ? deck : d)) : [...l, deck]));
    if (!event) return;
    setEvents((l) => (l || []).map((e) => (e.id === event.id ? { ...e, ...event, role: e.role } : e.study_deck_id === deck.id && e.id !== event.id && !e.study_plan_id ? { ...e, study_deck_id: null } : e)));
    setPreview((p) => (p && p.occ.ev.id === event.id ? { ...p, occ: { ...p.occ, ev: { ...p.occ.ev, ...event, role: p.occ.ev.role } } } : p));
  }
  async function createDeckFor(ev: CalEvent, occStart: Date) {
    const exam = ymd(occStart); // the occurrence day (all-day starts at local midnight)
    const r = await api<{ deck: Deck }>("/api/study/decks", { method: "POST", body: JSON.stringify({ deck: { name: Array.from(ev.title || "📝").slice(0, 60).join(""), emoji: "📚", exam_date: exam } }) });
    const l = await linkDeckToEvent(r.deck.id, ev.id);
    deckLinked(l.deck, l.event);
    inform(tr("studyplan.deckCreated"));
  }
  async function scheduleRosen(occ: Occurrence, prompt: string): Promise<string | null> {
    const tz = browserTz();
    const local = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(occ.start);
    const g = (k: string) => local.find((x) => x.type === k)?.value || "";
    const body = {
      kind: "custom",
      title: Array.from(occ.ev.title || "📅").slice(0, 60).join(""),
      prompt,
      schedule: { type: "once", times: [`${g("hour")}:${g("minute")}`], days: [], date: `${g("year")}-${g("month")}-${g("day")}` },
      tz,
      city: "",
      search: false,
      chat_id: null,
      link: { kind: "event", id: occ.ev.id },
    };
    try {
      const r = await api<{ automation: Automation }>("/api/automations", { method: "POST", body: JSON.stringify(body) });
      setAutos((l) => [...l, r.automation]);
      return null;
    } catch (e: any) {
      return e?.message || tr("automations.saveFailed");
    }
  }
  const [dangerText, setDangerText] = useState("");
  async function wipeAll() {
    setDanger("working");
    try {
      const n = await removeAllEvents();
      setEvents((l) => (l || []).filter((e) => e.role === "guest"));
      flash(tp("calendar.deletedEvents", n));
      setDanger(null);
      setDangerText("");
    } catch (e: any) {
      flash(e.message || tr("calendar.wipeFailed"));
      setDanger("ask");
    }
  }
  const del = useUndoDelete(
    (id, keepalive) =>
      removeEvent(id, keepalive, pendingSend.current.get(id) === true)
        .then((r: any) => {
          pendingSend.current.delete(id);
          mailFlash(r?.mail);
          setEvents((l) => l && l.filter((e) => e.id !== id));
        }),
    flash,
  );

  function setView(v: View) {
    setViewState(v);
    localStorage.setItem(VIEW_KEY, v);
  }

  useEffect(() => {
    loadEvents().then(setEvents).catch((e) => { setEvents([]); setError(e.message); });
    loadCalendars().then(setCalendars).catch(() => {});
    loadSharedCalendars().then(setSharedCalendars).catch(() => {});
    loadTasks().then(setTasks).catch(() => {});
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  // Pop-up reminders (Google's "Notification"): fire while Rosen is open, once each.
  useEffect(() => {
    if (!events?.length) return;
    const check = () => {
      const now = Date.now();
      const seen = new Set<string>(JSON.parse(lsGet("rosen_cal_reminded", "[]")) as string[]);
      let changed = false;
      for (const occ of expand(events, new Date(now - 2 * 86400000), new Date(now + 2 * 86400000))) {
        for (const r of occ.ev.reminders || []) {
          if (r.type !== "popup") continue;
          const due = reminderDueMs(occ.ev as any, ymd(occ.start), occ.start.getTime(), r, tzName());
          const key = `${occ.key}:${r.minutes}`;
          if (due > now - 90000 && due <= now && !seen.has(key)) {
            seen.add(key);
            changed = true;
            const when = occ.allDay ? tr("calendar.allDay") : fmtTime(occ.start);
            const text = tr("calendar.reminderToast", { title: occ.ev.title, when });
            if (typeof Notification !== "undefined" && Notification.permission === "granted") {
              try { new Notification(occ.ev.title, { body: when }); } catch { inform(text); }
            } else inform(text);
          }
        }
      }
      if (changed) lsSet("rosen_cal_reminded", JSON.stringify([...seen].slice(-200)));
    };
    check();
    const t = setInterval(check, 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events]);

  // keyboard: Google's shortcuts — ←/→ or P/N move, T today, D/W/M/Y/A views, C create, / search, Esc closes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setPreview(null); setDraft(null); setPanel(null); setScopeAsk(null); setSendAsk(null); return; }
      const el = e.target as HTMLElement;
      if (draft || el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" || e.key === "p") move(-1);
      else if (e.key === "ArrowRight" || e.key === "n") move(1);
      else if (e.key === "t" || e.key === "T") goToday();
      else if (e.key === "m") setView("month");
      else if (e.key === "w") setView("week");
      else if (e.key === "d") setView("day");
      else if (e.key === "y") setView("year");
      else if (e.key === "a") setView("schedule");
      else if (e.key === "c") create(atTime(ymd(cursor), "09:00"), false);
      else if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const range = useMemo(() => {
    if (view === "month") {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const from = startOfWeek(first);
      return { from, to: addDays(from, 42) };
    }
    if (view === "week") {
      const from = startOfWeek(cursor);
      return { from, to: addDays(from, 7) };
    }
    if (view === "schedule") return { from: startOfDay(cursor), to: addDays(startOfDay(cursor), 30) };
    if (view === "year") return { from: new Date(cursor.getFullYear(), 0, 1), to: new Date(cursor.getFullYear() + 1, 0, 1) };
    return { from: startOfDay(cursor), to: addDays(startOfDay(cursor), 1) };
  }, [view, cursor, settingsTick]);

  const visibleEvents = useMemo(() => {
    const set = calSettings();
    const hiddenCals = new Set(calendars.filter((c) => !c.visible).map((c) => c.id));
    return (events || []).filter((e) => {
      if (del.hidden.has(e.id)) return false;
      if (e.role === "guest") {
        if (!set.invitedVisible) return false;
        if (e.my_status === "declined" && !set.showDeclined) return false;
      } else if (e.role === "shared") {
        const hiddenShared = new Set(JSON.parse(lsGet("rosen_cal_hidden_shared", "[]")) as string[]);
        if (hiddenShared.has(e.share_id || "")) return false;
      } else if (hiddenCals.has(e.calendar_id || "primary")) return false;
      return true;
    });
  }, [events, del.hidden, calendars, settingsTick]);
  const occs = useMemo(() => expand(visibleEvents, range.from, range.to), [visibleEvents, range]);
  const tasksByDay = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const t of tasks) {
      if (!t.deadline) continue;
      const k = ymd(new Date(t.deadline));
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(t);
    }
    for (const list of m.values()) list.sort((a, b) => Number(a.done) - Number(b.done) || Date.parse(a.deadline!) - Date.parse(b.deadline!));
    return m;
  }, [tasks]);

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q.length < 2 || !events) return null;
    const hits = events.filter((e) =>
      [e.title, e.location, e.notes, ...(e.guests || []).map((g) => g.email)].join(" ").toLowerCase().includes(q),
    );
    const from = addDays(startOfDay(new Date()), -30);
    return expand(hits, from, addDays(from, 395)).slice(0, 50);
  }, [search, events]);

  function move(dir: number) {
    setPreview(null);
    if (view === "month") setCursor((c) => new Date(c.getFullYear(), c.getMonth() + dir, 1));
    else if (view === "year") setCursor((c) => new Date(c.getFullYear() + dir, c.getMonth(), 1));
    else setCursor((c) => addDays(c, view === "week" ? 7 * dir : view === "schedule" ? 30 * dir : dir));
  }
  function goToday() {
    setPreview(null);
    const t = startOfDay(new Date());
    setCursor(t);
    setSelected(t);
  }
  function openDay(d: Date) {
    setPreview(null);
    setCursor(startOfDay(d));
    setView("day");
  }

  async function toggleTask(t: Task) {
    setTasks((l) => l.map((x) => (x.id === t.id ? { ...x, done: !t.done } : x)));
    try {
      await patchTask(t.id, { done: !t.done });
    } catch (e: any) {
      setTasks((l) => l.map((x) => (x.id === t.id ? t : x)));
      flash(e.message);
    }
  }

  async function commitShift(ev: CalEvent, minutes: number, days: number, endMinutes = 0, occ?: Occurrence, scope?: "this" | "all") {
    if (!minutes && !days && !endMinutes) return;
    if (ev.role === "guest" && ev.guest_permissions?.modify !== true) return flash(tr("calendar.guestCantEdit"));
    if (ev.role === "shared" && ev.share_perm !== "edit" && ev.share_perm !== "manage") return flash(tr("calendar.guestCantEdit"));
    // Google asks when you drag one occurrence of a series.
    if (ev.repeat !== "none" && ev.role !== "guest" && occ && !scope) return setShiftAsk({ occ, minutes, days, endMinutes });
    if (scope === "this" && occ) {
      try {
        const occDate = ymd(occ.start);
        const exdates = [...new Set([...(ev.exdates || []), occDate])].sort();
        const { event: savedSeries } = await saveEventFull(ev.id, { ...eventToInput(ev), exdates });
        upsert({ ...savedSeries, role: "organizer" });
        const single: CalEvent = {
          ...ev, repeat: "none", exdates: [],
          start: occ.allDay ? null : occ.start.toISOString(), end: occ.allDay ? null : occ.end.toISOString(),
          start_date: occ.allDay ? ymd(occ.start) : null, end_date: occ.allDay ? ymd(addDays(occ.end, -1)) : null,
        };
        const input = shifted(single, minutes, days, endMinutes);
        const { event: exception } = await addEventFull({ ...input, exception_of: ev.id, exception_date: occDate, exdates: [] });
        upsert({ ...exception, role: "organizer" });
      } catch (e: any) {
        flash(e.message);
      }
      return;
    }
    const input = shifted(ev, minutes, days, endMinutes);
    const before = ev;
    setEvents((l) => (l || []).map((e) => (e.id === ev.id ? { ...e, ...input, guests: e.guests } : e)));
    try {
      const { event: saved } = await saveEventFull(ev.id, input, ev.role === "guest" ? ev.invite_id : undefined, ev.role === "shared" ? ev.share_id : undefined);
      setEvents((l) => (l || []).map((e) => (e.id === ev.id ? { ...saved, role: ev.role, invite_id: ev.invite_id, share_id: ev.share_id, share_perm: ev.share_perm, calendar_id: ev.calendar_id, my_status: ev.my_status } : e)));
    } catch (e: any) {
      setEvents((l) => (l || []).map((x) => (x.id === ev.id ? before : x)));
      flash(e.message);
    }
  }

  const upsert = (saved: CalEvent) =>
    setEvents((l) => {
      const list = l || [];
      return list.some((e) => e.id === saved.id && e.role === saved.role)
        ? list.map((e) => (e.id === saved.id && e.role === saved.role ? saved : e))
        : [...list, saved];
    });

  async function saveDraft(sendUpdates?: boolean) {
    if (!draft || saving) return;
    const input = draftToInput(draft);
    if (typeof input === "string") return flash(input);
    // Google asks before emailing guests about a new/changed event.
    if (sendUpdates === undefined && (draft.guests?.length || 0) > 0) return setSendAsk({ kind: "save" });
    setSendAsk(null);
    setSaving(true);
    try {
      const withSend = { ...input, send_updates: sendUpdates === true };
      if (draft.scope === "this" && draft.seriesId && draft.occurrenceDate) {
        const series = (events || []).find((e) => e.id === draft.seriesId);
        if (!series) throw new Error(tr("calendar.wipeFailed"));
        const exdates = [...new Set([...(series.exdates || []), draft.occurrenceDate])].sort();
        const { event: savedSeries } = await saveEventFull(series.id, { ...eventToInput(series), exdates });
        upsert({ ...savedSeries, role: "organizer" });
        const { event: exception, mail } = await addEventFull({
          ...withSend, ...fieldsFromRule(noRepeat()),
          exception_of: series.id, exception_date: draft.occurrenceDate, exdates: [],
        });
        upsert({ ...exception, role: "organizer" });
        mailFlash(mail);
      } else if (draft.scope === "following" && draft.seriesId && draft.occurrenceDate) {
        const series = (events || []).find((e) => e.id === draft.seriesId);
        if (!series) throw new Error(tr("calendar.wipeFailed"));
        const before = occurrencesBefore(series as any, draft.occurrenceDate, tzName());
        if (before === 0) {
          const { event: saved, mail } = await saveEventFull(series.id, withSend);
          upsert({ ...saved, role: "organizer" });
          mailFlash(mail);
        } else {
          const truncated = { ...eventToInput(series), ...fieldsFromRule(ruleEndingBefore(ruleFromFields(series as any), draft.occurrenceDate)) };
          const { event: savedSeries } = await saveEventFull(series.id, truncated);
          upsert({ ...savedSeries, role: "organizer" });
          const rule = { ...draft.rule };
          if (rule.end === "after" && rule.count) rule.count = Math.max(1, rule.count - before);
          const { event: created, mail } = await addEventFull({ ...withSend, ...fieldsFromRule(rule), exception_of: null, exception_date: null, exdates: [] });
          upsert({ ...created, role: "organizer" });
          mailFlash(mail);
        }
      } else if (draft.id) {
        const { event: saved, mail } = await saveEventFull(
          draft.id, withSend,
          draft.role === "guest" ? draft.invite_id : undefined,
          draft.role === "shared" ? draft.share_id : undefined,
        );
        upsert({ ...saved, role: draft.role || "organizer", invite_id: draft.invite_id, share_id: draft.share_id, share_perm: draft.share_perm, calendar_id: draft.role === "shared" ? draft.share_id : saved.calendar_id, my_status: draft.my_status });
        mailFlash(mail);
      } else {
        const sharedCal = sharedCalendars.find((c) => c.id === draft.calendar_id);
        const { event: saved, mail } = await addEventFull(sharedCal ? { ...withSend, share_id: sharedCal.id } : withSend);
        upsert(sharedCal ? { ...saved, role: "shared", share_id: sharedCal.id, share_perm: sharedCal.perm, calendar_id: sharedCal.id } : { ...saved, role: "organizer" });
        mailFlash(mail);
      }
      setDraft(null);
    } catch (e: any) {
      flash(e.message);
    } finally {
      setSaving(false);
    }
  }

  function deleteEvent(ev: CalEvent, occ?: Occurrence) {
    setPreview(null);
    setDraft(null);
    if (ev.role === "shared") {
      if (ev.share_perm !== "edit" && ev.share_perm !== "manage") return flash(tr("calendar.guestCantEdit"));
      setEvents((l) => (l || []).filter((e) => e !== ev));
      removeEvent(ev.id, false, false, undefined, ev.share_id).catch((e: any) => flash(e.message));
      return;
    }
    if (ev.role === "guest") {
      // Taking an invited event off my calendar = declining it (the organizer sees that).
      if (!ev.invite_id) return;
      setEvents((l) => (l || []).filter((e) => e !== ev));
      removeEvent(ev.id, false, false, ev.invite_id).catch((e: any) => flash(e.message));
      return;
    }
    if (ev.repeat !== "none" && occ) return setScopeAsk({ kind: "delete", occ });
    if ((ev.guests?.length || 0) > 0) return setSendAsk({ kind: "delete", ev });
    del.schedule(ev.id, ev.title);
  }
  async function deleteScoped(scope: "this" | "following" | "all", occ: Occurrence) {
    setScopeAsk(null);
    setPreview(null);
    const ev = occ.ev;
    const occDate = ymd(occ.start);
    try {
      if (scope === "all") {
        if ((ev.guests?.length || 0) > 0) return setSendAsk({ kind: "delete", ev });
        return del.schedule(ev.id, ev.title);
      }
      if (scope === "this") {
        const exdates = [...new Set([...(ev.exdates || []), occDate])].sort();
        const { event: saved } = await saveEventFull(ev.id, { ...eventToInput(ev), exdates });
        upsert({ ...saved, role: "organizer" });
        // An edited single occurrence of this date goes too.
        const exception = (events || []).find((e) => e.exception_of === ev.id && e.exception_date === occDate);
        if (exception) {
          await removeEvent(exception.id);
          setEvents((l) => (l || []).filter((e) => e.id !== exception.id));
        }
      } else {
        if (occurrencesBefore(ev as any, occDate, tzName()) === 0) {
          if ((ev.guests?.length || 0) > 0) return setSendAsk({ kind: "delete", ev });
          return del.schedule(ev.id, ev.title);
        }
        const truncated = { ...eventToInput(ev), ...fieldsFromRule(ruleEndingBefore(ruleFromFields(ev as any), occDate)) };
        const { event: saved } = await saveEventFull(ev.id, truncated);
        upsert({ ...saved, role: "organizer" });
      }
    } catch (e: any) {
      flash(e.message);
    }
  }
  function editEvent(occ: Occurrence) {
    setPreview(null);
    if (occ.ev.repeat !== "none" && occ.ev.role !== "guest" && occ.ev.role !== "shared") return setScopeAsk({ kind: "edit", occ });
    setDraft(draftFrom(occ.ev, occ));
  }
  function editScoped(scope: "this" | "following" | "all", occ: Occurrence) {
    setScopeAsk(null);
    const d = draftFrom(occ.ev, scope === "all" ? undefined : occ);
    if (scope !== "all") {
      d.scope = scope;
      d.seriesId = occ.ev.id;
      d.occurrenceDate = ymd(occ.start);
      if (scope === "this") d.rule = noRepeat();
      delete d.id;
    }
    setDraft(d);
  }
  function duplicateEvent(occ: Occurrence) {
    setPreview(null);
    const d = draftFrom(occ.ev, occ);
    delete d.id;
    d.role = "organizer";
    d.invite_id = undefined;
    d.share_id = undefined;
    d.share_perm = undefined;
    if (occ.ev.role === "shared") d.calendar_id = "primary";
    d.exception_of = null;
    d.exception_date = null;
    d.exdates = [];
    d.guests = (d.guests || []).map((g) => ({ email: g.email, optional: g.optional }));
    setDraft(d);
  }
  async function answerRsvp(occ: Occurrence, status: GuestStatus, comment: string) {
    if (!occ.ev.invite_id) return;
    try {
      const saved = await rsvpEvent(occ.ev.id, occ.ev.invite_id, status, comment);
      upsert(saved);
      setPreview((p) => (p ? { ...p, occ: { ...p.occ, ev: saved } } : p));
    } catch (e: any) {
      flash(e.message);
    }
  }

  const showPreview = (occ: Occurrence, el: HTMLElement) => setPreview({ occ, rect: el.getBoundingClientRect() });
  const create = (start: Date, allDay: boolean) => {
    setPreview(null);
    const primary = calendars.find((c) => c.primary);
    const d = newDraft(start, allDay, "primary", primary?.color || "pink");
    if (primary?.default_reminder !== null && primary?.default_reminder !== undefined)
      d.reminders = [{ type: "popup", minutes: allDay ? 1440 : primary.default_reminder, ...(allDay ? { time: "09:00" } : {}) }];
    setDraft(d);
  };

  function exportIcs(list: CalEvent[], filename: string) {
    const body = list
      .map((ev) => buildIcs(ev as any, { uid: `${ev.id}@rosen-ai`, organizerEmail: ev.organizer_email, organizerName: ev.organizer_name }))
      .join("");
    const blob = new Blob([body], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function importIcs(file: File) {
    try {
      const parsed = parseIcs(await file.text(), tzName()).slice(0, 200);
      if (!parsed.length) return flash(tr("calendar.importNone"));
      let n = 0;
      for (const p of parsed) {
        const { rule, ...rest } = p;
        const { event: saved } = await addEventFull({
          ...rest, color: "blue", calendar_id: "primary", guest_permissions: { modify: false, invite_others: true, see_guests: true },
          attachments: [], exception_of: null, exception_date: null, event_type: "event", ...fieldsFromRule(rule),
        } as EventInput);
        upsert({ ...saved, role: "organizer" });
        n++;
      }
      inform(tp("calendar.importedEvents", n));
    } catch {
      flash(tr("calendar.importFailed"));
    }
  }

  const label =
    view === "month"
      ? cursor.toLocaleDateString(locale, { month: "long", year: "numeric" })
      : view === "week"
        ? weekLabel(startOfWeek(cursor), addDays(startOfWeek(cursor), 6), locale)
        : view === "year"
          ? String(cursor.getFullYear())
          : view === "schedule"
            ? weekLabel(range.from, addDays(range.to, -1), locale)
            : fmtDay(cursor, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  return (
    <RobotCtx.Provider value={robotIds}>
    <StudyCtx.Provider value={studyCtx}>
      <header className="topbar">
        <button className="menu-btn" aria-label={tr("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{tr("calendar.title")}</div>
          <div className="subtitle">{tr("calendar.subtitle", { tz: tzName() })}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{tr("common.backToChat")}</button>
      </header>

      <div className={panel ? "cal cal-has-panel" : "cal"}>
        <div className="cal-toolbar">
          <div className="cal-nav">
            <button className="btn small-btn" onClick={goToday}>{tr("calendar.today")}</button>
            <button className="icon-btn" aria-label={tr("calendar.previous")} onClick={() => move(-1)}>‹</button>
            <button className="icon-btn" aria-label={tr("calendar.next")} onClick={() => move(1)}>›</button>
            <div className="cal-label">{label}</div>
          </div>
          <div className="cal-actions">
            <input
              ref={searchRef}
              className="cal-search"
              type="search"
              placeholder={tr("calendar.searchPlaceholder")}
              aria-label={tr("common.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="seg cal-views">
              {(["day", "week", "month", "year", "schedule"] as View[]).map((v) => (
                <button key={v} className={view === v ? "on" : ""} onClick={() => setView(v)}>{tr(VIEW_LABEL[v])}</button>
              ))}
            </div>
            <button className="btn small-btn" aria-label={tr("calendar.miniCalendar")} title={tr("calendar.miniCalendar")} onClick={() => setPanel(panel === "mini" ? null : "mini")}>🗓</button>
            <button className="btn small-btn" onClick={() => setPanel(panel === "calendars" ? null : "calendars")}>🗂 {tr("calendar.calendars")}</button>
            <button className="btn small-btn" aria-label={tr("calendar.calendarSettings")} onClick={() => setPanel(panel === "settings" ? null : "settings")}>⚙️</button>
            <button className="btn primary small-btn" onClick={() => create(atTime(ymd(view === "month" && mobile ? selected : cursor), "09:00"), false)}>{tr("calendar.newEventBtn")}</button>
          </div>
        </div>
        {error && <p className="error cal-error">{error}</p>}
        {notice && <p className="cal-notice">{notice}</p>}
        {panel === "mini" && (
          <MiniCalendar
            cursor={cursor}
            onPick={(d) => { setPanel(null); setCursor(startOfDay(d)); setSelected(startOfDay(d)); if (view === "year" || view === "schedule") setView("month"); }}
          />
        )}
        {panel === "calendars" && (
          <CalendarsPanel
            calendars={calendars}
            sharedCalendars={sharedCalendars}
            onChange={setCalendars}
            onSharedChange={setSharedCalendars}
            onError={flash}
            onCreateEvent={(cal) => {
              setPanel(null);
              const d = newDraft(atTime(ymd(cursor), "09:00"), false, cal.id, cal.color);
              if (cal.default_reminder !== null && cal.default_reminder !== undefined) d.reminders = [{ type: "popup", minutes: cal.default_reminder }];
              setDraft(d);
            }}
            onInvitedToggle={() => setSettingsTick((n) => n + 1)}
          />
        )}
        {panel === "settings" && (
          <CalendarSettingsPanel
            onChanged={() => setSettingsTick((n) => n + 1)}
            onExport={() => exportIcs((events || []).filter((e) => e.role !== "guest"), "rosen-calendar.ics")}
            onImport={() => importRef.current?.click()}
            onDanger={() => { setPanel(null); setDangerText(""); setDanger("ask"); }}
          />
        )}
        <input
          ref={importRef}
          type="file"
          accept=".ics,text/calendar"
          hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) importIcs(f); e.target.value = ""; }}
        />
        {danger && (
          <div className="danger-scrim" onClick={() => danger !== "working" && setDanger(null)}>
            <div className="danger-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="danger-title">{tr("calendar.dangerZone")}</div>
              <p>
                {tr("calendar.dangerLead")} <b>{tp("calendar.dangerAll", (events || []).filter((e) => e.role !== "guest").length)}</b> {tr("calendar.dangerRest")}{" "}
                <b>{tr("calendar.dangerNoUndo")}</b>
              </p>
              <p className="danger-hint">
                {(() => {
                  const [before, after = ""] = tr("calendar.typeToConfirm").split("{word}");
                  return <>{before}<b>DELETE</b>{after}</>;
                })()}
              </p>
              <input
                className="danger-input"
                value={dangerText}
                autoFocus
                onChange={(e) => setDangerText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && dangerText === "DELETE" && danger !== "working") wipeAll(); if (e.key === "Escape") setDanger(null); }}
                placeholder="DELETE"
              />
              <div className="danger-actions">
                <button className="btn small-btn" disabled={danger === "working"} onClick={() => setDanger(null)}>{tr("common.cancel")}</button>
                <button className="btn small-btn danger-solid" disabled={dangerText !== "DELETE" || danger === "working"} onClick={wipeAll}>
                  {danger === "working" ? tr("calendar.deleting") : tr("calendar.deleteEverything")}
                </button>
              </div>
            </div>
          </div>
        )}

        {events === null ? (
          <div className="cal-loading"><div className="spinner" /></div>
        ) : searchResults ? (
          <ScheduleView occs={searchResults} tasksByDay={new Map()} onPreview={showPreview} onToggleTask={toggleTask} emptyText={tr("calendar.searchNoResults", { q: search.trim() })} />
        ) : view === "month" ? (
          <MonthView
            cursor={cursor}
            from={range.from}
            occs={occs}
            tasksByDay={tasksByDay}
            mobile={mobile}
            selected={selected}
            onSelect={setSelected}
            onCreate={(d) => create(d, true)}
            onOpenDay={openDay}
            onPreview={showPreview}
            onToggleTask={toggleTask}
          />
        ) : view === "schedule" ? (
          <ScheduleView occs={occs} tasksByDay={tasksByDay} onPreview={showPreview} onToggleTask={toggleTask} emptyText={tr("calendar.scheduleEmpty")} />
        ) : view === "year" ? (
          <YearView year={cursor.getFullYear()} occs={occs} onOpenDay={openDay} onOpenMonth={(d) => { setCursor(d); setView("month"); }} />
        ) : (
          <TimeGrid
            days={view === "week" ? Array.from({ length: 7 }, (_, i) => addDays(range.from, i)) : [range.from]}
            occs={occs}
            tasksByDay={tasksByDay}
            onCreate={create}
            onOpenDay={openDay}
            onPreview={showPreview}
            onToggleTask={toggleTask}
            onShift={commitShift}
          />
        )}
      </div>

      {preview && (
        <Preview
          occ={preview.occ}
          rect={preview.rect}
          mobile={mobile}
          pro={pro}
          scheduled={robotIds.has(preview.occ.ev.id)}
          onSchedule={(prompt) => scheduleRosen(preview.occ, prompt)}
          onClose={() => setPreview(null)}
          onEdit={() => editEvent(preview.occ)}
          onDelete={() => deleteEvent(preview.occ.ev, preview.occ)}
          onDuplicate={() => duplicateEvent(preview.occ)}
          onRsvp={(status, comment) => answerRsvp(preview.occ, status, comment)}
          onExport={() => exportIcs([preview.occ.ev], "event.ics")}
          extra={
            preview.occ.ev.study_plan_id || preview.occ.ev.event_type === "exam" ? (
              <StudyEventSection
                ev={preview.occ.ev}
                occStart={preview.occ.start}
                occEnd={preview.occ.end}
                decks={decks}
                events={events || []}
                onStudyNow={studyNow}
                onPlan={(a) => { setPreview(null); setPlanAsk(a); }}
                onRemovePlan={removePlan}
                onLinked={deckLinked}
                onCreateDeck={() => createDeckFor(preview.occ.ev, preview.occ.start)}
              />
            ) : undefined
          }
          onEmailGuests={async (message) => {
            try {
              const r = await emailGuests(preview.occ.ev.id, message, preview.occ.ev.role === "guest" ? preview.occ.ev.invite_id : undefined);
              mailFlash(r.mail);
              if (r.mail?.sent) inform(tp("calendar.mailSent", r.mail.sent));
            } catch (e: any) { flash(e.message); }
          }}
          onBlock={preview.occ.ev.role === "guest" && preview.occ.ev.organizer_uid ? async () => {
            try {
              await blockOrganizer(preview.occ.ev.organizer_uid!);
              inform(tr("calendar.blockedDone"));
            } catch (e: any) { flash(e.message); }
          } : undefined}
        />
      )}
      {planAsk && (
        <StudyPlannerModal
          deckId={planAsk.deckId}
          planId={planAsk.planId}
          sessions={planAsk.sessions}
          onClose={() => setPlanAsk(null)}
          onDone={(r) => {
            const gone = new Set(r.removed || []);
            setEvents((l) => [...(l || []).filter((e) => !gone.has(e.id)), ...r.events]);
            setPlanAsk(null);
            inform(tp("studyplan.added", r.events.length));
          }}
        />
      )}
      {draft && (
        <Editor
          draft={draft}
          saving={saving}
          calendars={[...calendars, ...sharedCalendars.filter((c) => c.perm === "edit" || c.perm === "manage")]}
          onChange={setDraft}
          onSave={() => saveDraft()}
          onClose={() => setDraft(null)}
          onDelete={draft.id ? () => { const ev = (events || []).find((e) => e.id === draft.id && e.role === draft.role); if (ev) deleteEvent(ev); } : undefined}
          onDuplicate={draft.id ? () => { const ev = (events || []).find((e) => e.id === draft.id); if (ev) duplicateEvent({ ev, start: draft.date ? parseYmd(draft.date) : new Date(), end: new Date(), allDay: draft.all_day, key: ev.id }); } : undefined}
        />
      )}
      {scopeAsk && (
        <ScopeDialog
          kind={scopeAsk.kind}
          onPick={(scope) => (scopeAsk.kind === "edit" ? editScoped(scope, scopeAsk.occ) : deleteScoped(scope, scopeAsk.occ))}
          onCancel={() => setScopeAsk(null)}
        />
      )}
      {shiftAsk && (
        <ScopeDialog
          kind="edit"
          options={["this", "all"]}
          onPick={(scope) => {
            const ask = shiftAsk;
            setShiftAsk(null);
            commitShift(ask.occ.ev, ask.minutes, ask.days, ask.endMinutes, ask.occ, scope === "this" ? "this" : "all");
          }}
          onCancel={() => setShiftAsk(null)}
        />
      )}
      {sendAsk && (
        <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && setSendAsk(null)}>
          <div className="modal custom-modal" role="dialog" aria-modal="true" aria-label={tr(sendAsk.kind === "save" && !draft?.id ? "calendar.sendInviteQ" : "calendar.sendUpdateQ")}>
            <div className="modal-head"><strong>{tr(sendAsk.kind === "save" && !draft?.id ? "calendar.sendInviteQ" : "calendar.sendUpdateQ")}</strong></div>
            <div className="modal-actions">
              <button className="btn small-btn" onClick={() => setSendAsk(null)}>{tr("common.cancel")}</button>
              <span style={{ flex: 1 }} />
              <button
                className="btn small-btn"
                onClick={() => {
                  if (sendAsk.kind === "save") saveDraft(false);
                  else if (sendAsk.ev) { setSendAsk(null); del.schedule(sendAsk.ev.id, sendAsk.ev.title); }
                }}
              >
                {tr("calendar.dontSendBtn")}
              </button>
              <button
                className="btn primary small-btn"
                onClick={() => {
                  if (sendAsk.kind === "save") saveDraft(true);
                  else if (sendAsk.ev) {
                    pendingSend.current.set(sendAsk.ev.id, true);
                    setSendAsk(null);
                    del.schedule(sendAsk.ev.id, sendAsk.ev.title);
                  }
                }}
              >
                {tr("calendar.sendBtn")}
              </button>
            </div>
          </div>
        </div>
      )}
      <Toasts toasts={del.toasts} onUndo={del.undo} noun="Event" text={tr("calendar.eventDeleted")} />
    </StudyCtx.Provider>
    </RobotCtx.Provider>
  );
}

function ScopeDialog({ kind, onPick, onCancel, options = ["this", "following", "all"] }: { kind: "edit" | "delete"; onPick: (s: "this" | "following" | "all") => void; onCancel: () => void; options?: ("this" | "following" | "all")[] }) {
  const { t: tr } = useT();
  return (
    <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal custom-modal" role="dialog" aria-modal="true" aria-label={tr(kind === "edit" ? "calendar.editScopeQ" : "calendar.deleteScopeQ")}>
        <div className="modal-head"><strong>{tr(kind === "edit" ? "calendar.editScopeQ" : "calendar.deleteScopeQ")}</strong></div>
        {(["this", "following", "all"] as const).map((scope) => (
          <button key={scope} className="btn scope-btn" onClick={() => onPick(scope)}>
            {tr(scope === "this" ? "calendar.scopeThis" : scope === "following" ? "calendar.scopeFollowing" : "calendar.scopeAll")}
          </button>
        ))}
        <div className="modal-actions">
          <span style={{ flex: 1 }} />
          <button className="btn small-btn" onClick={onCancel}>{tr("common.cancel")}</button>
        </div>
      </div>
    </div>
  );
}


// ---------------------------------------------------------------- Month
function TaskChip({ t, onToggle, compact }: { t: Task; onToggle: (t: Task) => void; compact?: boolean }) {
  useT();
  const time = t.has_time ? fmtTime(new Date(t.deadline!)) + " " : "";
  return (
    <button
      className={`task-chip ${t.done ? "done" : ""} ${compact ? "compact" : ""}`}
      title={tr(t.done ? "calendar.taskDone" : "calendar.taskTitle", { text: t.text })}
      onClick={(e) => { e.stopPropagation(); onToggle(t); }}
    >
      <span className={`mini-check ${t.done ? "on" : ""}`} aria-hidden="true">{t.done ? "✓" : ""}</span>
      <span className="chip-text">{time}{t.text}</span>
      <RobotMark id={t.id} />
    </button>
  );
}

const TYPE_ICON: Record<string, string> = { focus: "🎯 ", ooo: "🌴 ", working: "🏠 ", exam: "📝 " };
/** Study blocks already start with 📚, so they skip the 🎯 focus icon. */
const evIcon = (ev: CalEvent) => (ev.study_plan_id ? "" : TYPE_ICON[ev.event_type || "event"] || "");
function EventPill({ o, onPreview }: { o: Occurrence; onPreview: (o: Occurrence, el: HTMLElement) => void }) {
  const c = COLOR_HEX[o.ev.color];
  const declined = o.ev.role === "guest" && o.ev.my_status === "declined";
  const tentative = o.ev.role === "guest" && o.ev.my_status === "tentative";
  return (
    <button
      className={`ev-pill ${o.allDay ? "all-day" : ""} ${declined ? "declined" : ""} ${tentative ? "tentative" : ""}`}
      style={{ ["--c" as any]: c }}
      title={o.ev.title}
      onClick={(e) => { e.stopPropagation(); onPreview(o, e.currentTarget); }}
    >
      {!o.allDay && <span className="ev-dot" />}
      {!o.allDay && <span className="ev-time">{fmtTime(o.start).replace(":00", "")}</span>}
      <span className="chip-text"><StudyMark o={o} />{evIcon(o.ev)}{o.ev.title}</span>
      <RobotMark id={o.ev.id} />
    </button>
  );
}

export function MonthView({
  cursor, from, occs, tasksByDay, mobile, selected, onSelect, onCreate, onOpenDay, onPreview, onToggleTask,
}: {
  cursor: Date;
  from: Date;
  occs: Occurrence[];
  tasksByDay: Map<string, Task[]>;
  mobile: boolean;
  selected: Date;
  onSelect: (d: Date) => void;
  onCreate: (d: Date) => void;
  onOpenDay: (d: Date) => void;
  onPreview: (o: Occurrence, el: HTMLElement) => void;
  onToggleTask: (t: Task) => void;
}) {
  const { t: tr, tp, locale } = useT();
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const today = new Date();
  const first = weekStartDay();
  const dows = useMemo(() => {
    const loc = locale ?? "en-US";
    const short = new Intl.DateTimeFormat(loc, { weekday: "short" });
    const narrow = new Intl.DateTimeFormat(loc, { weekday: "narrow" });
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(2026, 0, 4 + ((first + i) % 7)); // 4 Jan 2026 is a Sunday
      return { key: i, short: short.format(d), narrow: narrow.format(d) };
    });
  }, [locale, first]);
  const weekNumbers = calSettings().weekNumbers;
  const weekNo = (d: Date) => {
    const thursday = addDays(startOfWeek(d, 1), 3);
    const jan1 = new Date(thursday.getFullYear(), 0, 1);
    return 1 + Math.round(((thursday.getTime() - jan1.getTime()) / 86400000 - 3 + ((jan1.getDay() + 6) % 7)) / 7);
  };
  const byDay = useMemo(() => {
    const m = new Map<string, Occurrence[]>();
    for (const o of occs) {
      const last = o.allDay ? addDays(o.end, -1) : new Date(o.end.getTime() - 1);
      for (let d = startOfDay(o.start); d <= last; d = addDays(d, 1)) {
        const k = ymd(d);
        if (!m.has(k)) m.set(k, []);
        m.get(k)!.push(o);
      }
    }
    return m;
  }, [occs]);
  const selKey = ymd(selected);
  const MAX = 3;

  return (
    <div className="month-wrap">
      <div className="month">
        {dows.map((d) => (
          <div key={d.key} className="dow">{mobile ? d.narrow : d.short}</div>
        ))}
        {days.map((d) => {
          const k = ymd(d);
          const evs = byDay.get(k) || [];
          const ts = tasksByDay.get(k) || [];
          const out = d.getMonth() !== cursor.getMonth();
          const isToday = sameDay(d, today);
          const total = evs.length + ts.length;
          return (
            <div
              key={k}
              className={`mcell ${out ? "out" : ""} ${isToday ? "today" : ""} ${mobile && k === selKey ? "sel" : ""}`}
              onClick={() => (mobile ? onSelect(d) : onCreate(d))}
            >
              <span className="mday-row">
                <button className="mday" onClick={(e) => { e.stopPropagation(); mobile ? onSelect(d) : onOpenDay(d); }}>{d.getDate()}</button>
                {weekNumbers && d.getDay() === first && <span className="week-no">{tr("calendar.weekNumber", { n: weekNo(d) })}</span>}
                {!out && <DayDue d={d} />}
              </span>
              {mobile ? (
                <div className="mdots">
                  {evs.slice(0, 3).map((o) => <span key={o.key} className="mdot" style={{ background: COLOR_HEX[o.ev.color] }} />)}
                  {ts.some((t) => !t.done) && <span className="mdot task" />}
                </div>
              ) : (
                <div className="mitems">
                  {evs.slice(0, MAX).map((o) => <EventPill key={o.key} o={o} onPreview={onPreview} />)}
                  {ts.slice(0, Math.max(0, MAX - evs.length)).map((t) => <TaskChip key={t.id} t={t} onToggle={onToggleTask} compact />)}
                  {total > MAX && (
                    <button className="more" onClick={(e) => { e.stopPropagation(); onOpenDay(d); }}>{tp("calendar.more", total - MAX)}</button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {mobile && (
        <div className="agenda">
          <div className="agenda-head">
            <strong>{fmtDay(selected, { weekday: "long", month: "long", day: "numeric" })}</strong>
            <DayDue d={selected} />
            <button className="btn small-btn" onClick={() => onCreate(selected)}>{tr("calendar.addShort")}</button>
          </div>
          {!(byDay.get(selKey) || []).length && !(tasksByDay.get(selKey) || []).length && <p className="muted small">{tr("calendar.nothingPlanned")}</p>}
          {(byDay.get(selKey) || []).map((o) => (
            <button key={o.key} className="agenda-item" style={{ ["--c" as any]: COLOR_HEX[o.ev.color] }} onClick={(e) => onPreview(o, e.currentTarget)}>
              <span className="agenda-bar" />
              <span className="agenda-time">{o.allDay ? tr("calendar.allDay") : fmtTime(o.start)}</span>
              <span className="agenda-title"><RobotMark id={o.ev.id} />{o.ev.title}{o.ev.location && <span className="muted"> · {o.ev.location}</span>}</span>
            </button>
          ))}
          {(tasksByDay.get(selKey) || []).map((t) => <TaskChip key={t.id} t={t} onToggle={onToggleTask} />)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Week / Day
interface Placed {
  o: Occurrence;
  top: number;
  height: number;
  col: number;
  cols: number;
}
function layoutDay(occs: Occurrence[], day: Date): Placed[] {
  const ds = startOfDay(day).getTime();
  const de = addDays(startOfDay(day), 1).getTime();
  const items = occs
    .filter((o) => !o.allDay && o.start.getTime() < de && o.end.getTime() > ds)
    .map((o) => {
      const s = Math.max(o.start.getTime(), ds);
      const e = Math.min(o.end.getTime(), de);
      return { o, s, e, top: ((s - ds) / 3600000) * HOUR, height: Math.max(((e - s) / 3600000) * HOUR, 18), col: 0, cols: 1 };
    })
    .sort((a, b) => a.s - b.s || b.e - a.e);
  // group overlapping events into clusters, then give each a column
  let cluster: typeof items = [];
  let clusterEnd = -1;
  const flush = () => {
    const ends: number[] = [];
    for (const it of cluster) {
      let c = ends.findIndex((end) => end <= it.s);
      if (c === -1) { c = ends.length; ends.push(it.e); } else ends[c] = it.e;
      it.col = c;
    }
    for (const it of cluster) it.cols = ends.length;
    cluster = [];
  };
  for (const it of items) {
    if (it.s >= clusterEnd && cluster.length) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.e);
  }
  if (cluster.length) flush();
  return items;
}

interface DragState {
  o: Occurrence;
  mode: "move" | "resize";
  x: number;
  y: number;
  colWidth: number;
  dayIndex: number;
  moved: boolean;
  touch: boolean;
  el: HTMLElement;
}

export function TimeGrid({
  days, occs, tasksByDay, onCreate, onOpenDay, onPreview, onToggleTask, onShift,
}: {
  days: Date[];
  occs: Occurrence[];
  tasksByDay: Map<string, Task[]>;
  onCreate: (start: Date, allDay: boolean) => void;
  onOpenDay: (d: Date) => void;
  onPreview: (o: Occurrence, el: HTMLElement) => void;
  onToggleTask: (t: Task) => void;
  onShift: (ev: CalEvent, minutes: number, days: number, endMinutes?: number, occ?: Occurrence) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const drag = useRef<DragState | null>(null);
  const [ghost, setGhost] = useState<{ key: string; min: number; days: number; endMin: number } | null>(null);
  const { t: tr, locale } = useT();
  const now = new Date();

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = Math.max(0, (Math.min(now.getHours(), 17) - 1.5) * HOUR);
  }, []);

  const snap = (px: number) => Math.round(((px / HOUR) * 60) / SNAP) * SNAP;

  function down(e: React.PointerEvent<HTMLElement>, o: Occurrence, mode: "move" | "resize", dayIndex: number) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const touch = e.pointerType === "touch";
    const colWidth = (colsRef.current?.getBoundingClientRect().width || 700) / days.length;
    drag.current = { o, mode, x: e.clientX, y: e.clientY, colWidth, dayIndex, moved: false, touch, el: e.currentTarget };
    // mouse/pen: drag straight away. touch: taps open the card; only the resize handle drags (so the page can still scroll).
    if (!touch || mode === "resize") e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moveP(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    if (d.touch && d.mode === "move") { drag.current = null; return; } // a touch swipe = scrolling
    d.moved = true;
    if (d.mode === "move") {
      const shiftDays = days.length > 1 ? Math.max(-d.dayIndex, Math.min(days.length - 1 - d.dayIndex, Math.round(dx / d.colWidth))) : 0;
      setGhost({ key: d.o.key, min: snap(dy), days: shiftDays, endMin: 0 });
    } else {
      const durMin = (d.o.end.getTime() - d.o.start.getTime()) / 60000;
      setGhost({ key: d.o.key, min: 0, days: 0, endMin: Math.max(snap(dy), SNAP - durMin) });
    }
  }
  function up() {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      if (d.mode === "move") onPreview(d.o, d.el);
      setGhost(null);
      return;
    }
    const g = ghost;
    setGhost(null);
    if (g) onShift(d.o.ev, g.min, g.days, g.endMin, d.o);
  }
  function cancel() {
    drag.current = null;
    setGhost(null);
  }

  function clickColumn(e: React.MouseEvent<HTMLDivElement>, day: Date) {
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = Math.floor((((e.clientY - rect.top) / HOUR) * 60) / 30) * 30;
    const s = startOfDay(day);
    s.setMinutes(Math.min(minutes, 23 * 60 + 30));
    onCreate(s, false);
  }

  const nowTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR;
  const allDayFor = (d: Date) => occs.filter((o) => o.allDay && o.start <= d && o.end > d);

  return (
    <div className={`tgrid ${days.length === 1 ? "single" : ""}`}>
      <div className="tg-head">
        <div className="tg-gutter" />
        {days.map((d) => (
          <button key={ymd(d)} className={`tg-day ${sameDay(d, now) ? "today" : ""}`} onClick={() => onOpenDay(d)}>
            <span className="tg-dow">{fmtDay(d, { weekday: "short" })}</span>
            <span className="tg-num">{d.getDate()}</span>
            <DayDue d={d} />
          </button>
        ))}
      </div>
      <div className="tg-allday">
        <div className="tg-gutter small muted">{tr("calendar.allDayShort")}</div>
        {days.map((d) => (
          <div key={ymd(d)} className="tg-allcell" onClick={() => onCreate(d, true)}>
            {allDayFor(d).map((o) => <EventPill key={o.key} o={o} onPreview={onPreview} />)}
            {(tasksByDay.get(ymd(d)) || []).map((t) => <TaskChip key={t.id} t={t} onToggle={onToggleTask} compact />)}
          </div>
        ))}
      </div>
      <div className="tg-scroll" ref={scrollRef}>
        <div className="tg-body" style={{ height: HOUR * 24 }}>
          <div className="tg-gutter hours">
            {Array.from({ length: 24 }, (_, h) => {
              const secondary = calSettings().secondaryTz;
              const base = new Date(days[0].getFullYear(), days[0].getMonth(), days[0].getDate(), h);
              return (
                <div key={h} className="tg-hour" style={{ top: h * HOUR }}>
                  {h === 0 ? "" : base.toLocaleTimeString(locale, { hour: "numeric" })}
                  {secondary && h !== 0 && (
                    <span className="tg-hour-2">{base.toLocaleTimeString(locale, { hour: "numeric", timeZone: secondary })}</span>
                  )}
                </div>
              );
            })}
          </div>
          <div className="tg-cols" ref={colsRef} onPointerMove={moveP} onPointerUp={up} onPointerCancel={cancel}>
            {days.map((d, di) => (
              <div key={ymd(d)} className={`tg-col ${sameDay(d, now) ? "today" : ""}`} onClick={(e) => clickColumn(e, d)}>
                {Array.from({ length: 24 }, (_, h) => <div key={h} className="tg-line" style={{ top: h * HOUR }} />)}
                {sameDay(d, now) && <div className="now-line" style={{ top: nowTop }} />}
                {layoutDay(occs, d).map((p) => {
                  const g = ghost && ghost.key === p.o.key ? ghost : null;
                  const top = p.top + (g ? (g.min / 60) * HOUR : 0);
                  const height = Math.max(p.height + (g ? (g.endMin / 60) * HOUR : 0), 14);
                  const leftShift = g ? g.days * 100 : 0;
                  const s = g ? new Date(p.o.start.getTime() + g.min * 60000) : p.o.start;
                  const e = g ? new Date(p.o.end.getTime() + (g.min + g.endMin) * 60000) : p.o.end;
                  return (
                    <div
                      key={p.o.key}
                      className={`tg-ev ${g ? "dragging" : ""} ${height < 34 ? "short" : ""} ${p.o.ev.role === "guest" && p.o.ev.my_status === "declined" ? "declined" : ""} ${p.o.ev.role === "guest" && p.o.ev.my_status === "tentative" ? "tentative" : ""}`}
                      style={{
                        ["--c" as any]: COLOR_HEX[p.o.ev.color],
                        top,
                        height,
                        left: `calc(${(p.col / p.cols) * 100}% + ${leftShift}% + 2px)`,
                        width: `calc(${100 / p.cols}% - 4px)`,
                      }}
                      onPointerDown={(ev) => down(ev, p.o, "move", di)}
                      onClick={(ev) => ev.stopPropagation()}
                      title={p.o.ev.title}
                    >
                      <div className="tg-ev-title"><RobotMark id={p.o.ev.id} /><StudyMark o={p.o} />{evIcon(p.o.ev)}{p.o.ev.title}</div>
                      <div className="tg-ev-time">{fmtTime(s)} – {fmtTime(e)}{p.o.ev.repeat !== "none" ? " ↻" : ""}</div>
                      {p.o.ev.location && height >= 60 && <div className="tg-ev-time">{p.o.ev.location}</div>}
                      <div className="tg-resize" onPointerDown={(ev) => down(ev, p.o, "resize", di)} />
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Schedule / Year
export function ScheduleView({
  occs, tasksByDay, onPreview, onToggleTask, emptyText,
}: {
  occs: Occurrence[];
  tasksByDay: Map<string, Task[]>;
  onPreview: (o: Occurrence, el: HTMLElement) => void;
  onToggleTask: (t: Task) => void;
  emptyText: string;
}) {
  const { t: tr } = useT();
  const days = useMemo(() => {
    const m = new Map<string, { date: Date; occs: Occurrence[]; tasks: Task[] }>();
    for (const o of occs) {
      const k = ymd(o.start);
      if (!m.has(k)) m.set(k, { date: startOfDay(o.start), occs: [], tasks: [] });
      m.get(k)!.occs.push(o);
    }
    for (const [k, ts] of tasksByDay) {
      if (!m.has(k)) continue; // tasks only on days already in the schedule range
      m.get(k)!.tasks = ts;
    }
    return [...m.values()].sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [occs, tasksByDay]);
  if (!days.length) return <div className="schedule"><p className="muted">{emptyText}</p></div>;
  return (
    <div className="schedule">
      {days.map(({ date, occs: dayOccs, tasks }) => (
        <div key={ymd(date)} className="sched-day">
          <div className={`sched-date ${sameDay(date, new Date()) ? "today" : ""}`}>
            <span className="sched-num">{date.getDate()}</span>
            <span className="sched-dow">{fmtDay(date, { weekday: "short", month: "short" })}</span>
          </div>
          <div className="sched-items">
            {dayOccs.map((o) => (
              <button key={o.key} className="agenda-item" style={{ ["--c" as any]: COLOR_HEX[o.ev.color] }} onClick={(e) => onPreview(o, e.currentTarget)}>
                <span className="agenda-bar" />
                <span className="agenda-time">{o.allDay ? tr("calendar.allDay") : `${fmtTime(o.start)} – ${fmtTime(o.end)}`}</span>
                <span className="agenda-title">
                  <RobotMark id={o.ev.id} /><StudyMark o={o} />{evIcon(o.ev)}{o.ev.title}
                  {o.ev.location && <span className="muted"> · {o.ev.location}</span>}
                  {(o.ev.guests?.length || 0) > 0 && <span className="muted"> · 👥 {o.ev.guests!.length}</span>}
                </span>
              </button>
            ))}
            {tasks.map((t) => <TaskChip key={t.id} t={t} onToggle={onToggleTask} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

export function YearView({
  year, occs, onOpenDay, onOpenMonth,
}: {
  year: number;
  occs: Occurrence[];
  onOpenDay: (d: Date) => void;
  onOpenMonth: (d: Date) => void;
}) {
  const { locale } = useT();
  const busyDays = useMemo(() => new Set(occs.map((o) => ymd(o.start))), [occs]);
  const first = weekStartDay();
  const today = new Date();
  return (
    <div className="year">
      {Array.from({ length: 12 }, (_, m) => {
        const monthStart = new Date(year, m, 1);
        const from = startOfWeek(monthStart, first);
        const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
        return (
          <div key={m} className="year-month">
            <button className="year-month-name" onClick={() => onOpenMonth(monthStart)}>
              {monthStart.toLocaleDateString(locale, { month: "long" })}
            </button>
            <div className="year-grid">
              {Array.from({ length: 7 }, (_, i) => (
                <span key={i} className="year-dow">
                  {new Date(2026, 0, 4 + ((first + i) % 7)).toLocaleDateString(locale, { weekday: "narrow" })}
                </span>
              ))}
              {days.map((d) => (
                <button
                  key={ymd(d)}
                  className={`year-day ${d.getMonth() !== m ? "out" : ""} ${sameDay(d, today) ? "today" : ""} ${busyDays.has(ymd(d)) ? "busy" : ""}`}
                  onClick={() => onOpenDay(d)}
                >
                  {d.getDate()}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Calendars + settings panels
function MiniCalendar({ cursor, onPick }: { cursor: Date; onPick: (d: Date) => void }) {
  const { locale } = useT();
  const [month, setMonth] = useState(() => new Date(cursor.getFullYear(), cursor.getMonth(), 1));
  const first = weekStartDay();
  const from = startOfWeek(month, first);
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const today = new Date();
  return (
    <div className="cal-panel mini-cal">
      <div className="cal-panel-row">
        <button className="icon-btn" aria-label="‹" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
        <strong>{month.toLocaleDateString(locale, { month: "long", year: "numeric" })}</strong>
        <button className="icon-btn" aria-label="›" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
      </div>
      <div className="year-grid">
        {Array.from({ length: 7 }, (_, i) => (
          <span key={i} className="year-dow">{new Date(2026, 0, 4 + ((first + i) % 7)).toLocaleDateString(locale, { weekday: "narrow" })}</span>
        ))}
        {days.map((d) => (
          <button
            key={ymd(d)}
            className={`year-day ${d.getMonth() !== month.getMonth() ? "out" : ""} ${sameDay(d, today) ? "today" : ""} ${sameDay(d, cursor) ? "picked" : ""}`}
            onClick={() => onPick(d)}
          >
            {d.getDate()}
          </button>
        ))}
      </div>
    </div>
  );
}

const SHARE_PERM_LABEL: Record<SharePerm, TKey> = {
  freebusy: "calendar.permFreeBusy",
  details: "calendar.permDetails",
  edit: "calendar.permEdit",
  manage: "calendar.permManage",
};

function CalendarsPanel({
  calendars, sharedCalendars = [], onChange, onSharedChange, onError, onCreateEvent, onInvitedToggle,
}: {
  calendars: CalCalendar[];
  sharedCalendars?: CalCalendar[];
  onChange: (c: CalCalendar[]) => void;
  onSharedChange?: (c: CalCalendar[]) => void;
  onError: (m: string) => void;
  onCreateEvent: (c: CalCalendar) => void;
  onInvitedToggle?: () => void;
}) {
  const { t: tr } = useT();
  const [name, setName] = useState("");
  const [color, setColor] = useState<Color>("blue");
  const [invitedVisible, setInvitedVisible] = useState(calSettings().invitedVisible);
  const [shareOpen, setShareOpen] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Record<string, CalendarShareRecipient[]>>({});
  const [shareEmail, setShareEmail] = useState("");
  const [sharePerm, setSharePerm] = useState<SharePerm>("details");
  const [hiddenShared, setHiddenShared] = useState<Set<string>>(() => new Set(JSON.parse(lsGet("rosen_cal_hidden_shared", "[]")) as string[]));
  const label = (c: CalCalendar) => c.name || tr("calendar.myCalendar");
  async function toggle(c: CalCalendar) {
    onChange(calendars.map((x) => (x.id === c.id ? { ...x, visible: !c.visible } : x)));
    try {
      await patchCalendar(c.id, { visible: !c.visible });
    } catch (e: any) {
      onChange(calendars);
      onError(e.message);
    }
  }
  async function openShare(c: CalCalendar) {
    if (shareOpen === c.id) return setShareOpen(null);
    setShareOpen(c.id);
    if (!recipients[c.id]) {
      try {
        const list = await loadCalendarShares(c.id);
        setRecipients((r) => ({ ...r, [c.id]: list }));
      } catch (e: any) { onError(e.message); }
    }
  }
  return (
    <div className="cal-panel">
      <strong>{tr("calendar.calendars")}</strong>
      {calendars.map((c) => (
        <div key={c.id} className="cal-panel-cal">
          <div className="cal-panel-row">
            <label className="cal-check">
              <input type="checkbox" checked={c.visible} onChange={() => toggle(c)} aria-label={tr("calendar.showCalendar", { name: label(c) })} />
              <span className="cal-swatch" style={{ background: COLOR_HEX[c.color] }} />
              <span>{label(c)}</span>
            </label>
            {!c.primary && (
              <input
                className="field cal-rename"
                defaultValue={c.name}
                maxLength={60}
                aria-label={tr("calendar.renameCalendar")}
                title={tr("calendar.renameCalendar")}
                onBlur={async (e) => {
                  const next = e.target.value.trim();
                  if (!next || next === c.name) return;
                  onChange(calendars.map((x) => (x.id === c.id ? { ...x, name: next } : x)));
                  try { await patchCalendar(c.id, { name: next }); } catch (err: any) { onError(err.message); }
                }}
              />
            )}
            <span style={{ flex: 1 }} />
            <div className="swatches small-swatches">
              {COLORS.map((col) => (
                <button
                  key={col}
                  type="button"
                  className={`swatch ${c.color === col ? "on" : ""}`}
                  style={{ background: COLOR_HEX[col] }}
                  aria-label={tr(COLOR_LABEL[col])}
                  onClick={async () => {
                    onChange(calendars.map((x) => (x.id === c.id ? { ...x, color: col } : x)));
                    try { await patchCalendar(c.id, { color: col }); } catch (e: any) { onError(e.message); }
                  }}
                />
              ))}
            </div>
            <select
              className="cal-default-reminder"
              value={c.default_reminder ?? ""}
              aria-label={tr("calendar.defaultReminderCal")}
              title={tr("calendar.defaultReminderCal")}
              onChange={async (e) => {
                const v = e.target.value === "" ? null : Number(e.target.value);
                onChange(calendars.map((x) => (x.id === c.id ? { ...x, default_reminder: v } : x)));
                try { await patchCalendar(c.id, { default_reminder: v } as any); } catch (err: any) { onError(err.message); }
              }}
            >
              <option value="">🔔 —</option>
              {[0, 5, 10, 15, 30, 60, 1440].map((m) => (
                <option key={m} value={m}>🔔 {m === 0 ? "0" : m < 60 ? `${m}m` : m === 60 ? "1h" : "1d"}</option>
              ))}
            </select>
            <button className="btn small-btn" onClick={() => onCreateEvent(c)}>{tr("calendar.newEventBtn")}</button>
            <button className="btn small-btn" onClick={() => openShare(c)}>👥 {tr("calendar.shareCalendar")}</button>
            {!c.primary && (
              <button
                className="btn small-btn danger-text"
                title={`${tr("calendar.deleteCalendar")} — ${tr("calendar.deleteCalendarHint", { name: tr("calendar.myCalendar") })}`}
                onClick={async () => {
                  try {
                    await removeCalendar(c.id);
                    onChange(calendars.filter((x) => x.id !== c.id));
                  } catch (e: any) { onError(e.message); }
                }}
              >
                🗑
              </button>
            )}
          </div>
          {shareOpen === c.id && (
            <div className="share-box">
              {(recipients[c.id] || []).map((r) => (
                <div key={r.uid} className="guest-row">
                  <span className="guest-email">{r.email}</span>
                  <span className="muted small">{tr(SHARE_PERM_LABEL[r.perm])}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={tr("calendar.removeAccess", { email: r.email })}
                    onClick={async () => {
                      try {
                        const list = await unshareCalendar(c.id, r.uid);
                        setRecipients((x) => ({ ...x, [c.id]: list }));
                      } catch (e: any) { onError(e.message); }
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
              <form
                className="guest-add"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!shareEmail.trim()) return;
                  try {
                    const list = await shareCalendar(c.id, shareEmail.trim(), sharePerm);
                    setRecipients((x) => ({ ...x, [c.id]: list }));
                    setShareEmail("");
                  } catch (err: any) { onError(err.message); }
                }}
              >
                <input className="field" type="email" placeholder={tr("calendar.shareEmailPh")} value={shareEmail} onChange={(e) => setShareEmail(e.target.value)} />
                <select value={sharePerm} aria-label={tr("calendar.shareCalendar")} onChange={(e) => setSharePerm(e.target.value as SharePerm)}>
                  {(Object.keys(SHARE_PERM_LABEL) as SharePerm[]).map((perm) => (
                    <option key={perm} value={perm}>{tr(SHARE_PERM_LABEL[perm])}</option>
                  ))}
                </select>
                <button className="btn small-btn primary" type="submit" disabled={!shareEmail.trim()}>{tr("common.add")}</button>
              </form>
            </div>
          )}
        </div>
      ))}
      {sharedCalendars.length > 0 && <strong>{tr("calendar.sharedWithMe")}</strong>}
      {sharedCalendars.map((c) => (
        <div key={c.id} className="cal-panel-row">
          <label className="cal-check">
            <input
              type="checkbox"
              checked={!hiddenShared.has(c.id)}
              aria-label={tr("calendar.showCalendar", { name: label(c) })}
              onChange={(e) => {
                const next = new Set(hiddenShared);
                if (e.target.checked) next.delete(c.id); else next.add(c.id);
                setHiddenShared(next);
                lsSet("rosen_cal_hidden_shared", JSON.stringify([...next]));
                onInvitedToggle?.();
              }}
            />
            <span className="cal-swatch" style={{ background: COLOR_HEX[c.color] }} />
            <span>{label(c)}</span>
          </label>
          <span className="muted small">
            {tr("calendar.sharedBy", { who: c.owner_name || c.owner_email || "" })} · {c.perm ? tr(SHARE_PERM_LABEL[c.perm]) : ""}
          </span>
          <span style={{ flex: 1 }} />
          {(c.perm === "edit" || c.perm === "manage") && (
            <button className="btn small-btn" onClick={() => onCreateEvent(c)}>{tr("calendar.newEventBtn")}</button>
          )}
          <button
            className="btn small-btn danger-text"
            onClick={async () => {
              try {
                await leaveSharedCalendar(c.id);
                onSharedChange?.(sharedCalendars.filter((x) => x.id !== c.id));
              } catch (e: any) { onError(e.message); }
            }}
          >
            {tr("calendar.leaveCalendar")}
          </button>
        </div>
      ))}
      <div className="cal-panel-row">
        <label className="cal-check">
          <input
            type="checkbox"
            checked={invitedVisible}
            onChange={(e) => { setInvitedVisible(e.target.checked); lsSet("rosen_cal_invited_visible", e.target.checked ? "1" : "0"); onInvitedToggle?.(); }}
            aria-label={tr("calendar.showCalendar", { name: tr("calendar.invitedCalendar") })}
          />
          <span className="cal-swatch" style={{ background: COLOR_HEX.purple }} />
          <span>👥 {tr("calendar.invitedCalendar")}</span>
        </label>
      </div>
      <form
        className="cal-panel-row"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          try {
            const created = await addCalendar(name.trim(), color);
            onChange([...calendars, created]);
            setName("");
          } catch (err: any) { onError(err.message); }
        }}
      >
        <input className="field cal-panel-input" placeholder={tr("calendar.calendarName")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <div className="swatches small-swatches">
          {COLORS.map((col) => (
            <button key={col} type="button" className={`swatch ${color === col ? "on" : ""}`} style={{ background: COLOR_HEX[col] }} aria-label={tr(COLOR_LABEL[col])} onClick={() => setColor(col)} />
          ))}
        </div>
        <button className="btn small-btn primary" type="submit" disabled={!name.trim()}>{tr("calendar.newCalendar")}</button>
      </form>
    </div>
  );
}


const COMMON_TZS = ["", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Sofia", "Europe/Paris", "Europe/Moscow", "Asia/Dubai", "Asia/Tokyo", "Australia/Sydney", "UTC"];
function CalendarSettingsPanel({
  onChanged, onExport, onImport, onDanger,
}: {
  onChanged: () => void;
  onExport: () => void;
  onImport: () => void;
  onDanger: () => void;
}) {
  const { t: tr } = useT();
  const [, force] = useState(0);
  const set = calSettings();
  const update = (k: string, v: string) => { lsSet(k, v); force((n) => n + 1); onChanged(); };
  const notifState = typeof Notification === "undefined" ? "unsupported" : Notification.permission;
  return (
    <div className="cal-panel">
      <strong>{tr("calendar.calendarSettings")}</strong>
      <div className="cal-settings-grid">
        <label>{tr("calendar.weekStartsOn")}
          <select value={weekStartDay()} onChange={(e) => update("rosen_cal_week_start", e.target.value)}>
            <option value={0}>{tr("calendar.sunday")}</option>
            <option value={1}>{tr("calendar.monday")}</option>
            <option value={6}>{tr("calendar.saturday")}</option>
          </select>
        </label>
        <label>{tr("calendar.defaultDuration")}
          <select value={set.duration} onChange={(e) => update("rosen_cal_duration", e.target.value)}>
            <option value={30}>{tr("calendar.minutesShort", { n: 30 })}</option>
            <option value={60}>{tr("calendar.hourShort")}</option>
            <option value={90}>{tr("calendar.minutesShort", { n: 90 })}</option>
            <option value={120}>{tr("calendar.hoursShort", { n: 2 })}</option>
          </select>
        </label>
        <label>{tr("calendar.defaultReminder")}
          <select value={set.reminder} onChange={(e) => update("rosen_cal_reminder", e.target.value)}>
            <option value={-1}>{tr("calendar.noneOption")}</option>
            {[0, 5, 10, 15, 30, 60, 1440].map((m) => (
              <option key={m} value={m}>{reminderAmount(m, tr, (k, n) => tr(k as any, { n }))}</option>
            ))}
          </select>
        </label>
        <label>{tr("calendar.timeFormat")}
          <select value={lsGet("rosen_cal_time_format")} onChange={(e) => update("rosen_cal_time_format", e.target.value)}>
            <option value="">{tr("calendar.timeFormatAuto")}</option>
            <option value="12">12h</option>
            <option value="24">24h</option>
          </select>
        </label>
        <label>{tr("calendar.secondaryTz")}
          <select value={set.secondaryTz} onChange={(e) => update("rosen_cal_secondary_tz", e.target.value)}>
            {COMMON_TZS.map((tz) => <option key={tz || "none"} value={tz}>{tz || tr("calendar.noneOption")}</option>)}
          </select>
        </label>
      </div>
      <label className="cal-check">
        <input type="checkbox" checked={set.showDeclined} onChange={(e) => update("rosen_cal_show_declined", e.target.checked ? "1" : "0")} />
        {tr("calendar.showDeclined")}
      </label>
      <label className="cal-check">
        <input type="checkbox" checked={set.weekNumbers} onChange={(e) => update("rosen_cal_week_numbers", e.target.checked ? "1" : "0")} />
        {tr("calendar.showWeekNumbers")}
      </label>
      <label className="cal-check">
        <input type="checkbox" checked={set.speedy} onChange={(e) => update("rosen_cal_speedy", e.target.checked ? "1" : "0")} />
        {tr("calendar.speedyMeetings")}
      </label>
      <p className="muted small">{tr("calendar.popupHint")}</p>
      {notifState === "default" && (
        <button className="btn small-btn" onClick={async () => { await Notification.requestPermission().catch(() => {}); force((n) => n + 1); }}>
          {tr("calendar.enableNotifs")}
        </button>
      )}
      {notifState === "granted" && <p className="muted small">{tr("calendar.notifsOn")}</p>}
      {notifState === "denied" && <p className="muted small">{tr("calendar.notifsBlocked")}</p>}
      <CalFeedSection />
      <div className="cal-panel-row">
        <button className="btn small-btn" onClick={onExport}>{tr("calendar.exportIcs")}</button>
        <button className="btn small-btn" onClick={onImport}>{tr("calendar.importIcs")}</button>
        <button className="btn small-btn" onClick={() => window.print()}>{tr("calendar.printBtn")}</button>
        <span style={{ flex: 1 }} />
        <button className="btn small-btn danger-btn" title={tr("calendar.dangerTitle")} onClick={onDanger}>{tr("calendar.dangerZone")}</button>
      </div>
    </div>
  );
}

/** "10 minutes" / "1 hour" / "1 day" for a reminder amount. */
function reminderAmount(minutes: number, tr: Tr, tp: Tp): string {
  if (minutes === 0) return tr("calendar.notifAtStart");
  if (minutes % 10080 === 0) return tr("calendar.notifBefore", { amount: `${minutes / 10080} ${tp("calendar.unitWeek", minutes / 10080)}` });
  if (minutes % 1440 === 0) return tr("calendar.notifBefore", { amount: `${minutes / 1440} ${tp("calendar.unitDay", minutes / 1440)}` });
  if (minutes % 60 === 0) return tr("calendar.notifBefore", { amount: `${minutes / 60} ${tp("calendar.unitHour", minutes / 60)}` });
  return tr("calendar.notifBefore", { amount: `${minutes} ${tp("calendar.unitMinute", minutes)}` });
}
function reminderLabel(r: EventReminder, allDay: boolean, tr: Tr, tp: Tp): string {
  const kind = tr(r.type === "email" ? "calendar.notifEmail" : "calendar.notifPopup");
  if (allDay) {
    const days = Math.round(r.minutes / 1440);
    const when = days === 0 ? tr("calendar.onTheDay") : tp("calendar.daysBefore", days);
    return `${kind} · ${tr("calendar.allDayReminder", { days: when, time: r.time || "09:00" })}`;
  }
  return `${kind} · ${reminderAmount(r.minutes, tr, tp)}`;
}


// ---------------------------------------------------------------- Preview card
const STATUS_ICON: Record<GuestStatus, string> = { accepted: "✅", declined: "❌", tentative: "❔", needsAction: "⏳" };
export function Preview({
  occ, rect, mobile, onClose, onEdit, onDelete, pro = false, scheduled = false, onSchedule, onDuplicate, onRsvp, onExport, onEmailGuests, onBlock, extra,
}: {
  occ: Occurrence;
  rect: DOMRect;
  mobile: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  pro?: boolean; // 4.3w Pro Phase 3: "🤖 Schedule Rosen" (once, at the event's start)
  scheduled?: boolean;
  onSchedule?: (prompt: string) => Promise<string | null>;
  onDuplicate?: () => void;
  onRsvp?: (status: GuestStatus, comment: string) => void;
  onExport?: () => void;
  onEmailGuests?: (message: string) => void;
  onBlock?: () => void;
  extra?: React.ReactNode; // 📚 Phase 3: 📝 Test / study-block actions
}) {
  const W = 340;
  let style: React.CSSProperties = {};
  if (!mobile) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right + 10;
    if (left + W > vw - 10) left = rect.left - W - 10;
    if (left < 10) left = Math.max(10, Math.min(vw - W - 10, rect.left));
    const top = Math.max(10, Math.min(vh - 340, rect.top));
    style = { left, top, width: W };
  }
  const ev = occ.ev;
  const { t: tr, tp, locale } = useT();
  const [comment, setComment] = useState("");
  const [guestMessage, setGuestMessage] = useState<string | null>(null);
  const isGuest = ev.role === "guest";
  const canEdit = ev.role === "shared"
    ? ev.share_perm === "edit" || ev.share_perm === "manage"
    : !isGuest || ev.guest_permissions?.modify === true || ev.guest_permissions?.invite_others !== false;
  const statusLabel = (st: GuestStatus) =>
    tr(st === "accepted" ? "calendar.statusAccepted" : st === "declined" ? "calendar.statusDeclined" : st === "tentative" ? "calendar.statusTentative" : "calendar.statusWaiting");
  return (
    <>
      <div className="pop-scrim" onClick={onClose} />
      <div className={`pop ${mobile ? "sheet" : ""}`} style={style} role="dialog" aria-label={ev.title}>
        <div className="pop-top">
          <span className="pop-color" style={{ background: COLOR_HEX[ev.color] }} />
          <div className="pop-title">{evIcon(ev)}{ev.title}</div>
          <button className="icon-btn" aria-label={tr("common.close")} onClick={onClose}>✕</button>
        </div>
        <div className="pop-line">{whenText(occ)}{ev.timezone && ev.timezone !== tzName() ? ` (${ev.timezone})` : ""}</div>
        {ev.repeat !== "none" && (
          <div className="pop-line muted">↻ {ruleSummary(ruleFromFields(ev as any), ev.start_date || ymd(new Date(ev.start!)), tr, tp, locale)}</div>
        )}
        {(ev.show_as === "free" || ev.visibility === "private" || ev.visibility === "public") && (
          <div className="pop-line muted">
            {[
              ev.show_as === "free" ? tr("calendar.free") : "",
              ev.visibility === "private" ? `🔒 ${tr("calendar.visPrivate")}` : ev.visibility === "public" ? tr("calendar.visPublic") : "",
            ].filter(Boolean).join(" · ")}
          </div>
        )}
        {ev.meeting_url && (
          <div className="pop-line">
            <a className="btn small-btn primary join-btn" href={ev.meeting_url} target="_blank" rel="noreferrer">{tr("calendar.joinMeeting")}</a>
          </div>
        )}
        {ev.location && (
          <div className="pop-line">
            📍 {ev.location}{" "}
            <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ev.location)}`} target="_blank" rel="noreferrer">
              {tr("calendar.mapLink")}
            </a>
          </div>
        )}
        {ev.notes && <div className="pop-notes">{ev.notes}</div>}
        {(ev.attachments?.length || 0) > 0 && (
          <div className="pop-line">
            {ev.attachments!.map((a, i) => (
              <div key={i}>📎 <a href={a.url} target="_blank" rel="noreferrer">{a.name}</a></div>
            ))}
          </div>
        )}
        {(ev.reminders?.length || 0) > 0 && (
          <div className="pop-line muted">🔔 {ev.reminders!.map((r) => reminderLabel(r, ev.all_day, tr, tp)).join(" · ")}</div>
        )}
        {isGuest && (
          <div className="pop-line muted">{tr("calendar.invitedBy", { who: ev.organizer_name || ev.organizer_email || "" })}</div>
        )}
        {(ev.guests?.length || 0) > 0 && (
          <div className="pop-guests">
            <div className="pop-line"><strong>{tr("calendar.guests")}</strong> ({ev.guests!.length})</div>
            {ev.guests!.map((g) => (
              <div key={g.email} className="pop-guest" title={statusLabel(g.status)}>
                <span aria-hidden="true">{STATUS_ICON[g.status]}</span>
                <span className="pop-guest-name">{g.name ? `${g.name} · ` : ""}{g.email}{g.optional ? ` (${tr("calendar.optionalGuest").toLowerCase()})` : ""}</span>
                {g.comment && <span className="muted">“{g.comment}”</span>}
              </div>
            ))}
          </div>
        )}
        {isGuest && onRsvp && (
          <div className="rsvp-box">
            <div className="pop-line"><strong>{tr("calendar.goingQuestion")}</strong></div>
            <div className="rsvp-btns">
              {(["accepted", "declined", "tentative"] as GuestStatus[]).map((st) => (
                <button
                  key={st}
                  className={`btn small-btn ${ev.my_status === st ? "primary" : ""}`}
                  aria-pressed={ev.my_status === st}
                  onClick={() => onRsvp(st, comment)}
                >
                  {tr(st === "accepted" ? "calendar.rsvpYes" : st === "declined" ? "calendar.rsvpNo" : "calendar.rsvpMaybe")}
                </button>
              ))}
            </div>
            <input
              className="field"
              placeholder={tr("calendar.rsvpCommentPh")}
              value={comment}
              maxLength={500}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
        )}
        {ev.role === "shared" && (
          <div className="pop-line muted">{tr("calendar.sharedBy", { who: ev.organizer_name || ev.organizer_email || "" })}</div>
        )}
        {guestMessage !== null && onEmailGuests && (
          <div className="rsvp-box">
            <textarea className="field" placeholder={tr("calendar.emailGuestsPh")} value={guestMessage} maxLength={2000} autoFocus onChange={(e) => setGuestMessage(e.target.value)} />
            <div className="rsvp-btns">
              <button className="btn small-btn primary" disabled={!guestMessage.trim()} onClick={() => { onEmailGuests(guestMessage.trim()); setGuestMessage(null); }}>{tr("calendar.sendBtn")}</button>
              <button className="btn small-btn" onClick={() => setGuestMessage(null)}>{tr("common.cancel")}</button>
            </div>
          </div>
        )}
        {extra}
        {onSchedule && <ScheduleRosen occ={occ} pro={pro} scheduled={scheduled} onSchedule={onSchedule} />}
        <div className="pop-actions">
          {canEdit && <button className="btn small-btn" onClick={onEdit}>{tr("calendar.editBtn")}</button>}
          {onDuplicate && <button className="btn small-btn" onClick={onDuplicate}>{tr("calendar.duplicate")}</button>}
          {onExport && <button className="btn small-btn" onClick={onExport} title={tr("calendar.exportIcs")}>⬇ .ics</button>}
          {onEmailGuests && (ev.guests?.length || 0) > 0 && (
            <button className="btn small-btn" onClick={() => setGuestMessage("")}>{tr("calendar.emailGuests")}</button>
          )}
          {onBlock && <button className="btn small-btn danger-text" onClick={onBlock}>{tr("calendar.blockOrganizer")}</button>}
          <span style={{ flex: 1 }} />
          <button className="btn small-btn danger-text" onClick={onDelete}>
            {isGuest ? tr("calendar.removeFromMine") : tr(ev.repeat !== "none" && ev.role !== "shared" ? "calendar.deleteAllBtn" : "calendar.deleteBtn")}
          </button>
        </div>
      </div>
    </>
  );
}


/** 4.3w Pro Phase 3: a one-off 🤖 automation at the event's start (posts into the 🤖 Automations chat). */
function ScheduleRosen({ occ, pro, scheduled, onSchedule }: { occ: Occurrence; pro: boolean; scheduled: boolean; onSchedule: (prompt: string) => Promise<string | null> }) {
  const { t: tr } = useT();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (scheduled) return <div className="pop-line robot-line">{tr("automations.scheduled")}</div>;
  if (occ.allDay || occ.start.getTime() <= Date.now()) return null; // needs a start time in the future
  if (!pro) return <ProLock className="pop-line" text={tr("automations.locked")} />;
  if (!open) return <button className="btn small-btn robot-btn" onClick={() => setOpen(true)}>{tr("automations.scheduleRosen")}</button>;
  return (
    <div className="robot-box">
      <p className="muted small">{tr("automations.scheduleHint", { name: occ.ev.title })}</p>
      <textarea className="memory-textarea" rows={2} maxLength={1000} autoFocus value={prompt} placeholder={tr("automations.schedulePh")} aria-label={tr("automations.promptLabel")} onChange={(e) => setPrompt(e.target.value)} />
      {err && <p className="error small" role="alert">{err}</p>}
      <div className="pop-actions">
        <button
          className="btn small-btn primary"
          disabled={busy || !prompt.trim()}
          onClick={async () => {
            setBusy(true);
            setErr("");
            const e = await onSchedule(prompt.trim());
            setBusy(false);
            if (e) setErr(e);
          }}
        >
          {busy ? tr("common.saving") : tr("common.save")}
        </button>
        <button className="btn small-btn" onClick={() => setOpen(false)}>{tr("common.cancel")}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Editor
export function Editor({
  draft, saving, onChange, onSave, onClose, onDelete, onDuplicate, calendars = [],
}: {
  draft: Draft;
  saving: boolean;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onClose: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
  calendars?: CalCalendar[];
}) {
  const { t: tr, tp, locale } = useT();
  const [custom, setCustom] = useState<RepeatRule | null>(null); // the separate "Custom recurrence" menu
  const [guestEmail, setGuestEmail] = useState("");
  const [busyCheck, setBusyCheck] = useState<null | "loading" | { email: string; known: boolean; busy: { start: string; end: string }[] }[]>(null);
  const set = (c: Partial<Draft>) => onChange({ ...draft, ...c });
  const startYmd = draft.date || ymd(new Date());
  const preset = presetOf(draft.rule);
  const guests = draft.guests ?? [];
  const reminders = draft.reminders ?? [];
  const attachments = draft.attachments ?? [];
  const perms = draft.guest_permissions ?? { modify: false, invite_others: true, see_guests: true };
  const locked =
    (draft.role === "guest" && perms.modify !== true) ||
    (draft.role === "shared" && draft.share_perm !== "edit" && draft.share_perm !== "manage");
  function openCustom() {
    // Like Google: Custom starts from the current rule, or "every week on the start day".
    const r = draft.rule.freq === "none" ? { ...noRepeat(), freq: "weekly" as RepeatFreq, days: [weekdayOf(startYmd)] } : { ...draft.rule };
    if (r.freq === "weekly" && !r.days) r.days = [weekdayOf(startYmd)];
    if (r.freq === "monthly" && !r.monthly) r.monthly = "weekday";
    setCustom(r);
  }
  function setDate(v: string) {
    // keep the same length when the start date moves
    if (!v) return set({ date: v });
    const span = draft.endDate && draft.date ? Math.round((parseYmd(draft.endDate).getTime() - parseYmd(draft.date).getTime()) / 86400000) : 0;
    set({ date: v, endDate: ymd(addDays(parseYmd(v), Math.max(0, span))) });
  }
  function setStartTime(v: string) {
    if (!v || !draft.startTime || !draft.endTime) return set({ startTime: v });
    const dur = atTime(draft.endDate || draft.date, draft.endTime).getTime() - atTime(draft.date, draft.startTime).getTime();
    const e = new Date(atTime(draft.date, v).getTime() + Math.max(dur, 15 * 60000));
    set({ startTime: v, endTime: hm(e), endDate: ymd(e) });
  }
  function addGuest() {
    const email = guestEmail.trim().toLowerCase();
    if (!email || guests.some((g) => g.email === email) || guests.length >= CAL_LIMITS.guests) return;
    set({ guests: [...guests, { email, optional: false }] });
    setGuestEmail("");
    setBusyCheck(null);
  }
  async function checkBusy() {
    setBusyCheck("loading");
    try {
      const dayStart = atTime(draft.date || ymd(new Date()), "00:00");
      const results = await freeBusy(guests.map((g) => g.email), dayStart.toISOString(), addDays(dayStart, 1).toISOString());
      setBusyCheck(results);
    } catch {
      setBusyCheck([]);
    }
  }
  const draftRange = () => {
    if (draft.all_day) return null;
    const s = atTime(draft.date, draft.startTime).getTime();
    const e = atTime(draft.endDate || draft.date, draft.endTime).getTime();
    return { s, e };
  };
  const tzOptions = [...new Set([draft.timezone || tzName(), tzName(), ...COMMON_TZS.filter(Boolean)])];
  return (
    <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal ev-modal" role="dialog" aria-label={tr(draft.id ? "calendar.editEvent" : "calendar.newEvent")}>
        <div className="modal-head">
          <strong>{tr(draft.id ? "calendar.editEvent" : "calendar.newEvent")}</strong>
          <button className="icon-btn" aria-label={tr("common.close")} onClick={onClose}>✕</button>
        </div>
        <input
          autoFocus
          className="ev-title-input"
          placeholder={tr("calendar.titlePlaceholder")}
          value={draft.title}
          maxLength={120}
          disabled={locked}
          onChange={(e) => set({ title: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && onSave()}
        />
        <div className="form-row">
          <label>{tr("calendar.eventType")}
            <select value={draft.event_type ?? "event"} disabled={locked} onChange={(e) => set({ event_type: e.target.value as EventType })}>
              <option value="event">{tr("calendar.typeEvent")}</option>
              <option value="focus">{tr("calendar.typeFocus")}</option>
              <option value="ooo">{tr("calendar.typeOoo")}</option>
              <option value="working">{tr("calendar.typeWorking")}</option>
              <option value="exam">{tr("calendar.typeExam")}</option>
            </select>
          </label>
          <label className="toggle ev-allday">
            <input type="checkbox" checked={draft.all_day} disabled={locked} onChange={(e) => set({ all_day: e.target.checked })} />
            <span className="toggle-ui" /> {tr("calendar.allDay")}
          </label>
        </div>
        {draft.all_day ? (
          <div className="form-row">
            <label>{tr("calendar.from")}<input type="date" value={draft.date} disabled={locked} onChange={(e) => setDate(e.target.value)} /></label>
            <label>{tr("calendar.to")}<input type="date" value={draft.endDate} min={draft.date} disabled={locked} onChange={(e) => set({ endDate: e.target.value })} /></label>
          </div>
        ) : (
          <>
            <div className="form-row">
              <label>{tr("calendar.starts")}<input type="date" value={draft.date} disabled={locked} onChange={(e) => setDate(e.target.value)} /></label>
              <label>&nbsp;<input type="time" step={300} value={draft.startTime} disabled={locked} onChange={(e) => setStartTime(e.target.value)} /></label>
            </div>
            <div className="form-row">
              <label>{tr("calendar.repeatEnds")}<input type="date" value={draft.endDate} min={draft.date} disabled={locked} onChange={(e) => set({ endDate: e.target.value })} /></label>
              <label>&nbsp;<input type="time" step={300} value={draft.endTime} disabled={locked} onChange={(e) => set({ endTime: e.target.value })} /></label>
            </div>
          </>
        )}
        <div className="form-row repeat-row">
          <label>{tr("calendar.repeat")}
            <select
              value={preset}
              disabled={locked}
              onChange={(e) => {
                const v = e.target.value as RepeatPreset;
                if (v === "custom") openCustom();
                else set({ rule: presetRule(v, startYmd) });
              }}
            >
              {(["none", "daily", "weekly", "monthly", "yearly", "weekdays"] as const).map((r) => (
                <option key={r} value={r}>{presetLabel(r, startYmd, tr, locale)}</option>
              ))}
              <option value="custom">{preset === "custom" ? ruleSummary(draft.rule, startYmd, tr, tp, locale) : tr("calendar.repeatCustom")}</option>
            </select>
          </label>
          <button type="button" className="btn small-btn repeat-edit-btn" title={tr("calendar.customTitle")} aria-label={tr("calendar.customTitle")} disabled={locked} onClick={openCustom}>
            ↻
          </button>
        </div>
        <div className="form-row">
          <label>{tr("calendar.calendars")}
            <select
              value={draft.calendar_id ?? "primary"}
              disabled={locked}
              onChange={(e) => {
                const cal = calendars.find((c) => c.id === e.target.value);
                set({ calendar_id: e.target.value, ...(cal ? { color: cal.color } : {}) });
              }}
            >
              {(calendars.length ? calendars : [{ id: "primary", name: "", color: "pink" as Color, visible: true, primary: true }]).map((c) => (
                <option key={c.id} value={c.id}>{(c.name || tr("calendar.myCalendar")) + (c.shared ? ` (${c.owner_name || c.owner_email})` : "")}</option>
              ))}
            </select>
          </label>
          <div className="swatches ev-swatches" role="radiogroup" aria-label={tr("calendar.colour")}>
            {COLORS.map((c) => (
              <button key={c} type="button" disabled={locked} className={`swatch ${draft.color === c ? "on" : ""}`} style={{ background: COLOR_HEX[c] }} aria-label={tr(COLOR_LABEL[c])} onClick={() => set({ color: c })} />
            ))}
          </div>
        </div>
        <input className="field" placeholder={tr("calendar.location")} value={draft.location} maxLength={200} disabled={locked} onChange={(e) => set({ location: e.target.value })} />
        <input className="field" placeholder={tr("calendar.meetingLink")} value={draft.meeting_url ?? ""} maxLength={1000} disabled={locked} onChange={(e) => set({ meeting_url: e.target.value })} />

        <div className="ev-section">
          <div className="ev-section-head">
            <strong>👥 {tr("calendar.guests")}</strong>
            <span className="muted tiny">{tr("calendar.guestLimit", { n: CAL_LIMITS.guests })}</span>
          </div>
          {draft.role === "guest" && (
            <p className="muted small">{tr("calendar.invitedBy", { who: draft.organizer_name || draft.organizer_email || "" })}</p>
          )}
          {guests.map((g) => (
            <div key={g.email} className="guest-row">
              <span aria-hidden="true">{STATUS_ICON[g.status || "needsAction"]}</span>
              <span className="guest-email">{g.name ? `${g.name} · ` : ""}{g.email}</span>
              <label className="guest-optional">
                <input
                  type="checkbox"
                  checked={g.optional}
                  disabled={locked}
                  onChange={(e) => set({ guests: guests.map((x) => (x.email === g.email ? { ...x, optional: e.target.checked } : x)) })}
                />
                {tr("calendar.optionalGuest")}
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label={tr("calendar.removeGuest", { email: g.email })}
                disabled={locked && draft.role === "guest"}
                onClick={() => set({ guests: guests.filter((x) => x.email !== g.email) })}
              >
                ✕
              </button>
            </div>
          ))}
          <div className="guest-add">
            <input
              className="field"
              type="email"
              placeholder={tr("calendar.guestEmailPh")}
              aria-label={tr("calendar.addGuest")}
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addGuest(); } }}
            />
            <button type="button" className="btn small-btn" onClick={addGuest} disabled={!guestEmail.trim() || guests.length >= CAL_LIMITS.guests}>
              {tr("common.add")}
            </button>
          </div>
          {guests.length > 0 && draft.role !== "guest" && (
            <>
              <div className="guest-perms">
                <span className="muted small">{tr("calendar.guestPermissions")}</span>
                {([
                  ["modify", "calendar.permModify"],
                  ["invite_others", "calendar.permInvite"],
                  ["see_guests", "calendar.permSeeGuests"],
                ] as const).map(([key, labelKey]) => (
                  <label key={key} className="cal-check">
                    <input
                      type="checkbox"
                      checked={perms[key]}
                      onChange={(e) => set({ guest_permissions: { ...perms, [key]: e.target.checked } })}
                    />
                    {tr(labelKey)}
                  </label>
                ))}
              </div>
              <button type="button" className="btn small-btn" onClick={checkBusy} disabled={busyCheck === "loading"}>
                {busyCheck === "loading" ? tr("calendar.checking") : tr("calendar.findTime")}
              </button>
              {Array.isArray(busyCheck) && (
                <div className="busy-box">
                  <p className="muted tiny">{tr("calendar.findTimeHint")}</p>
                  {busyCheck.map((r) => {
                    const range = draftRange();
                    const conflict = range ? r.busy.some((b) => Date.parse(b.start) < range.e && range.s < Date.parse(b.end)) : false;
                    return (
                      <div key={r.email} className="busy-row">
                        <span className="guest-email">{r.email}</span>
                        <span className="muted small">
                          {!r.known
                            ? tr("calendar.unknownGuest")
                            : r.busy.length
                              ? r.busy.map((b) => `${fmtTime(new Date(b.start))} – ${fmtTime(new Date(b.end))}`).join(", ")
                              : tr("calendar.freeAllDay")}
                        </span>
                        {conflict && <span className="error small">{tr("calendar.conflictWarn", { email: r.email })}</span>}
                      </div>
                    );
                  })}
                  {(() => {
                    const range = draftRange();
                    const anyConflict = range && busyCheck.some((r) => r.busy.some((b) => Date.parse(b.start) < range.e && range.s < Date.parse(b.end)));
                    return range && !anyConflict ? <p className="small">{tr("calendar.noConflict")}</p> : null;
                  })()}
                </div>
              )}
            </>
          )}
        </div>

        <div className="ev-section">
          <div className="ev-section-head"><strong>🔔 {tr("calendar.reminders")}</strong></div>
          {reminders.map((r, i) => (
            <ReminderRow
              key={i}
              reminder={r}
              allDay={draft.all_day}
              disabled={locked}
              onChange={(next) => set({ reminders: reminders.map((x, j) => (j === i ? next : x)) })}
              onRemove={() => set({ reminders: reminders.filter((_, j) => j !== i) })}
            />
          ))}
          {reminders.length < CAL_LIMITS.reminders && (
            <button
              type="button"
              className="btn small-btn"
              disabled={locked}
              onClick={() => set({ reminders: [...reminders, draft.all_day ? { type: "popup", minutes: 1440, time: "09:00" } : { type: "popup", minutes: 10 }] })}
            >
              {tr("calendar.addNotification")}
            </button>
          )}
        </div>

        <div className="form-row">
          <label>{tr("calendar.showAs")}
            <select value={draft.show_as ?? "busy"} disabled={locked} onChange={(e) => set({ show_as: e.target.value as ShowAs })}>
              <option value="busy">{tr("calendar.busy")}</option>
              <option value="free">{tr("calendar.free")}</option>
            </select>
          </label>
          <label>{tr("calendar.visibility")}
            <select value={draft.visibility ?? "default"} disabled={locked} onChange={(e) => set({ visibility: e.target.value as Visibility })}>
              <option value="default">{tr("calendar.visDefault")}</option>
              <option value="public">{tr("calendar.visPublic")}</option>
              <option value="private">{tr("calendar.visPrivate")}</option>
            </select>
          </label>
          <label>{tr("calendar.timeZone")}
            <select value={draft.timezone || tzName()} disabled={locked} onChange={(e) => set({ timezone: e.target.value })}>
              {tzOptions.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
            </select>
          </label>
        </div>

        <div className="ev-section">
          <div className="ev-section-head"><strong>📎 {tr("calendar.attachments")}</strong></div>
          {attachments.map((a, i) => (
            <div key={i} className="guest-add">
              <input
                className="field"
                placeholder={tr("calendar.attachmentNamePh")}
                value={a.name}
                maxLength={120}
                disabled={locked}
                onChange={(e) => set({ attachments: attachments.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
              />
              <input
                className="field"
                placeholder={tr("calendar.attachmentUrlPh")}
                value={a.url}
                maxLength={1000}
                disabled={locked}
                onChange={(e) => set({ attachments: attachments.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })}
              />
              <button type="button" className="icon-btn" aria-label={tr("calendar.removeNotification")} disabled={locked} onClick={() => set({ attachments: attachments.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          {attachments.length < CAL_LIMITS.attachments && (
            <button type="button" className="btn small-btn" disabled={locked} onClick={() => set({ attachments: [...attachments, { name: "", url: "" }] })}>
              {tr("calendar.addAttachment")}
            </button>
          )}
        </div>

        <textarea className="field" placeholder={tr("calendar.description")} aria-label={tr("calendar.description")} value={draft.notes} maxLength={2000} disabled={locked} onChange={(e) => set({ notes: e.target.value })} />
        {draft.id && draft.rule.freq !== "none" && !draft.scope && <p className="muted tiny">{tr("calendar.repeatsHint")}</p>}
        {locked && <p className="muted tiny">{tr("calendar.guestCantEdit")}</p>}
        <div className="modal-actions">
          {onDelete && <button className="btn small-btn danger-text" onClick={onDelete}>{draft.role === "guest" ? tr("calendar.removeFromMine") : tr("calendar.deleteBtn")}</button>}
          {onDuplicate && <button className="btn small-btn" onClick={onDuplicate}>{tr("calendar.duplicate")}</button>}
          <span style={{ flex: 1 }} />
          <button className="btn small-btn" onClick={onClose}>{tr("common.cancel")}</button>
          <button className="btn primary small-btn" onClick={onSave} disabled={saving || !draft.title.trim()}>{saving ? tr("common.saving") : tr("common.save")}</button>
        </div>
      </div>
      {custom && (
        <CustomRecurrence
          initial={custom}
          startYmd={startYmd}
          onCancel={() => setCustom(null)}
          onDone={(rule) => { set({ rule }); setCustom(null); }}
        />
      )}
    </div>
  );
}

function ReminderRow({
  reminder, allDay, disabled, onChange, onRemove,
}: {
  reminder: EventReminder;
  allDay: boolean;
  disabled?: boolean;
  onChange: (r: EventReminder) => void;
  onRemove: () => void;
}) {
  const { t: tr, tp } = useT();
  const unit = reminder.minutes % 10080 === 0 && reminder.minutes > 0 ? 10080 : reminder.minutes % 1440 === 0 && reminder.minutes > 0 ? 1440 : reminder.minutes % 60 === 0 && reminder.minutes > 0 ? 60 : 1;
  const amount = reminder.minutes / unit;
  if (allDay) {
    const days = Math.round(reminder.minutes / 1440);
    return (
      <div className="reminder-row">
        <select value={reminder.type} disabled={disabled} aria-label={tr("calendar.reminders")} onChange={(e) => onChange({ ...reminder, type: e.target.value as EventReminder["type"] })}>
          <option value="popup">{tr("calendar.notifPopup")}</option>
          <option value="email">{tr("calendar.notifEmail")}</option>
        </select>
        <input
          type="number" min={0} max={28} className="custom-num" value={days} disabled={disabled} aria-label={tp("calendar.unitDay", days)}
          onChange={(e) => onChange({ ...reminder, minutes: Math.max(0, Math.min(28, Math.trunc(Number(e.target.value) || 0))) * 1440 })}
        />
        <span className="muted small">{tp("calendar.daysBefore", days).replace(/^\d+\s*/, "")}</span>
        <input
          type="time" value={reminder.time || "09:00"} disabled={disabled} aria-label={tr("calendar.notifAtStart")}
          onChange={(e) => onChange({ ...reminder, time: e.target.value || "09:00" })}
        />
        <button type="button" className="icon-btn" aria-label={tr("calendar.removeNotification")} disabled={disabled} onClick={onRemove}>✕</button>
      </div>
    );
  }
  return (
    <div className="reminder-row">
      <select value={reminder.type} disabled={disabled} aria-label={tr("calendar.reminders")} onChange={(e) => onChange({ ...reminder, type: e.target.value as EventReminder["type"] })}>
        <option value="popup">{tr("calendar.notifPopup")}</option>
        <option value="email">{tr("calendar.notifEmail")}</option>
      </select>
      <input
        type="number" min={0} max={40320} className="custom-num" value={amount} disabled={disabled} aria-label={tr("calendar.reminders")}
        onChange={(e) => onChange({ ...reminder, minutes: Math.max(0, Math.min(40320, Math.trunc(Number(e.target.value) || 0) * unit)) })}
      />
      <select
        value={unit}
        disabled={disabled}
        aria-label={tr("calendar.reminders")}
        onChange={(e) => onChange({ ...reminder, minutes: Math.min(40320, amount * Number(e.target.value)) })}
      >
        <option value={1}>{tp("calendar.unitMinute", amount)}</option>
        <option value={60}>{tp("calendar.unitHour", amount)}</option>
        <option value={1440}>{tp("calendar.unitDay", amount)}</option>
        <option value={10080}>{tp("calendar.unitWeek", amount)}</option>
      </select>
      <span className="muted small">{reminder.minutes === 0 ? tr("calendar.notifAtStart") : ""}</span>
      <button type="button" className="icon-btn" aria-label={tr("calendar.removeNotification")} disabled={disabled} onClick={onRemove}>✕</button>
    </div>
  );
}


/** Google's separate "Custom recurrence" menu: repeat every N, repeat on, ends never/on/after. */
export function CustomRecurrence({
  initial, startYmd, onDone, onCancel,
}: {
  initial: RepeatRule;
  startYmd: string;
  onDone: (rule: RepeatRule) => void;
  onCancel: () => void;
}) {
  const { t: tr, tp, locale } = useT();
  const [rule, setRule] = useState<RepeatRule>(initial);
  const set = (c: Partial<RepeatRule>) => setRule((r) => ({ ...r, ...c }));
  const freq = rule.freq === "none" ? "weekly" : rule.freq;
  const defaultCount = { daily: 30, weekly: 13, monthly: 12, yearly: 5 }[freq];
  const defaultUntil = () => {
    const d = parseYmd(startYmd);
    const m = new Date(d.getFullYear(), d.getMonth() + 3, 1);
    m.setDate(Math.min(d.getDate(), new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate()));
    return ymd(m);
  };
  function setFreq(f: Exclude<RepeatFreq, "none">) {
    set({
      freq: f,
      days: f === "weekly" ? rule.days?.length ? rule.days : [weekdayOf(startYmd)] : null,
      monthly: f === "monthly" ? rule.monthly ?? "weekday" : null,
    });
  }
  function setEnd(end: RepeatRule["end"]) {
    if (end === "on") set({ end, until: rule.until && rule.until >= startYmd ? rule.until : defaultUntil(), count: null });
    else if (end === "after") set({ end, count: rule.count ?? defaultCount, until: null });
    else set({ end, until: null, count: null });
  }
  const valid =
    Number.isInteger(rule.interval) && rule.interval >= 1 && rule.interval <= MAX_INTERVAL &&
    (freq !== "weekly" || !!rule.days?.length) &&
    (rule.end !== "on" || (!!rule.until && rule.until >= startYmd)) &&
    (rule.end !== "after" || (Number.isInteger(rule.count) && (rule.count as number) >= 1 && (rule.count as number) <= MAX_COUNT));
  const num = (v: string) => (v === "" ? NaN : Math.trunc(Number(v)));
  return (
    <div className="modal-wrap custom-wrap" onMouseDown={(e) => e.target === e.currentTarget && onCancel()} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onCancel())}>
      <div className="modal custom-modal" role="dialog" aria-modal="true" aria-label={tr("calendar.customTitle")}>
        <div className="modal-head">
          <strong>{tr("calendar.customTitle")}</strong>
          <button className="icon-btn" aria-label={tr("common.close")} onClick={onCancel}>✕</button>
        </div>
        <div className="custom-row">
          <span>{tr("calendar.repeatEvery")}</span>
          <input
            type="number" min={1} max={MAX_INTERVAL} step={1} className="custom-num" aria-label={tr("calendar.repeatEvery")}
            value={Number.isNaN(rule.interval) ? "" : rule.interval}
            onChange={(e) => set({ interval: num(e.target.value) })}
          />
          <select value={freq} aria-label={tr("calendar.repeat")} onChange={(e) => setFreq(e.target.value as Exclude<RepeatFreq, "none">)}>
            {(["daily", "weekly", "monthly", "yearly"] as const).map((f) => (
              <option key={f} value={f}>{tp(UNIT_KEY[f], Number.isNaN(rule.interval) ? 1 : rule.interval)}</option>
            ))}
          </select>
        </div>
        {freq === "weekly" && (
          <div className="custom-sec">
            <div className="custom-label">{tr("calendar.repeatOn")}</div>
            <div className="dow-pick" role="group" aria-label={tr("calendar.repeatOn")}>
              {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                const on = !!rule.days?.includes(d);
                return (
                  <button
                    key={d} type="button" className={`dow-btn ${on ? "on" : ""}`} aria-pressed={on} aria-label={dowName(d, locale)}
                    onClick={() => {
                      const days = on ? (rule.days || []).filter((x) => x !== d) : [...(rule.days || []), d].sort((a, b) => a - b);
                      if (days.length) set({ days }); // at least one day, like Google
                    }}
                  >
                    {dowName(d, locale, "narrow")}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {freq === "monthly" && (
          <div className="custom-sec">
            <select className="custom-wide" value={rule.monthly ?? "weekday"} aria-label={tr("calendar.repeat")} onChange={(e) => set({ monthly: e.target.value as RepeatRule["monthly"] })}>
              <option value="day">{tr("calendar.monthlyOnDay", { n: parseYmd(startYmd).getDate() })}</option>
              <option value="weekday">
                {tr("calendar.monthlyOnWeekday", { ordinal: tr(ORD_KEY[String(weekdayOrdinal(startYmd))]), day: dowName(weekdayOf(startYmd), locale) })}
              </option>
            </select>
          </div>
        )}
        <div className="custom-sec">
          <div className="custom-label">{tr("calendar.repeatEnds")}</div>
          <label className="custom-end">
            <input type="radio" name="repeat-end" checked={rule.end === "never"} onChange={() => setEnd("never")} /> {tr("calendar.endsNever")}
          </label>
          <label className="custom-end">
            <input type="radio" name="repeat-end" checked={rule.end === "on"} onChange={() => setEnd("on")} /> {tr("calendar.endsOn")}
            <input
              type="date" className="custom-date" min={startYmd} disabled={rule.end !== "on"}
              value={rule.until ?? defaultUntil()} aria-label={tr("calendar.endsOn")}
              onChange={(e) => set({ until: e.target.value || null })}
            />
          </label>
          <label className="custom-end">
            <input type="radio" name="repeat-end" checked={rule.end === "after"} onChange={() => setEnd("after")} /> {tr("calendar.endsAfter")}
            <input
              type="number" min={1} max={MAX_COUNT} step={1} className="custom-num" disabled={rule.end !== "after"}
              value={rule.count ?? defaultCount} aria-label={tr("calendar.endsAfter")}
              onChange={(e) => set({ count: num(e.target.value) })}
            />
            <span className="muted">{tp("calendar.occurrences", rule.count ?? defaultCount)}</span>
          </label>
          {rule.end === "on" && rule.until && rule.until < startYmd && <p className="error small">{tr("calendar.repeatEndBeforeStart")}</p>}
        </div>
        <div className="modal-actions">
          <span style={{ flex: 1 }} />
          <button className="btn small-btn" onClick={onCancel}>{tr("common.cancel")}</button>
          <button className="btn primary small-btn" disabled={!valid} onClick={() => onDone({ ...rule, freq })}>{tr("calendar.done")}</button>
        </div>
      </div>
    </div>
  );
}
