// Rosen 5.0w Phase 4 — shared helpers for the Tasks and Calendar pages.
// Everything is shown in the browser's own timezone.
import { useEffect, useRef, useState } from "react";
import { api, cachedApi } from "./api";
import { dateLocale, t as tr, tp, type TKey } from "./i18n";
import { addDaysYmd, fieldsFromRule, occurrenceDates, ruleFromFields, type RepeatFreq } from "./recurrence";
import type { AttachmentLink, EventGuest, EventReminder, EventType, GuestPermissions, GuestStatus, ShowAs, Visibility } from "./calendarExtras";
export type { AttachmentLink, EventGuest, EventReminder, EventType, GuestPermissions, GuestStatus, ShowAs, Visibility };

export type Priority = "none" | "low" | "medium" | "high";
export interface Task {
  id: string;
  text: string;
  done: boolean;
  deadline: string | null; // ISO (UTC)
  has_time: boolean; // false = date-only (stored at 23:59 local)
  priority: Priority;
  created_at: string | null;
}
export type Repeat = RepeatFreq; // Google-style recurrence: see src/recurrence.ts
export type Color = "pink" | "purple" | "blue" | "green" | "yellow" | "orange" | "red" | "gray";
export interface CalEvent {
  id: string;
  title: string;
  all_day: boolean;
  start: string | null;
  end: string | null;
  start_date: string | null;
  end_date: string | null;
  color: Color;
  location: string;
  notes: string;
  repeat: Repeat;
  // Custom recurrence (15 Dec 2026); missing on events saved before then = every 1, never ends.
  repeat_interval?: number;
  repeat_days?: number[] | null;
  repeat_monthly?: "day" | "weekday" | null;
  repeat_end?: "never" | "on" | "after";
  repeat_until?: string | null;
  repeat_count?: number | null;
  // Google-Calendar extras (15 Dec 2026). Optional so events saved before then (and chat EVENT blocks) still fit;
  // the Worker always sends them with defaults filled in.
  visibility?: Visibility;
  show_as?: ShowAs;
  event_type?: EventType;
  meeting_url?: string;
  timezone?: string; // IANA zone the event's wall-clock times belong to ("" = viewer's)
  calendar_id?: string; // which of the user's calendars it sits on ("primary" = the main one)
  guests?: EventGuest[];
  guest_permissions?: GuestPermissions;
  reminders?: EventReminder[];
  attachments?: AttachmentLink[]; // links (Google Drive-style attachments are links in Rosen)
  exdates?: string[]; // occurrence dates (YYYY-MM-DD) deleted / edited on their own
  exception_of?: string | null; // series id when this event is one edited occurrence
  exception_date?: string | null;
  organizer_email?: string;
  organizer_name?: string;
  // 📚 Study Hub Phase 3 (set by the server only): the deck a 📝 Test is linked to / the plan a study block belongs to.
  study_deck_id?: string | null;
  study_plan_id?: string | null;
  // Filled in by the server for events someone else invited you to (never stored on your copy — there is no copy).
  role?: "organizer" | "guest" | "shared";
  invite_id?: string;
  share_id?: string; // shared-calendar events: which share they came through
  share_perm?: SharePerm;
  organizer_uid?: string;
  my_status?: GuestStatus;
}
export type EventInput = Omit<CalEvent, "id" | "role" | "invite_id" | "share_id" | "share_perm" | "organizer_uid" | "my_status" | "guests"> & {
  share_id?: string; // creating into a shared calendar you can edit
  guests?: { email: string; optional: boolean }[];
  send_updates?: boolean; // Google's "Send update to guests?" — a one-off choice, not stored
};
export type SharePerm = "freebusy" | "details" | "edit" | "manage";
export interface CalCalendar {
  id: string;
  name: string; // "" for the primary calendar (the UI shows its translated name)
  color: Color;
  visible: boolean;
  primary: boolean;
  default_reminder?: number | null; // minutes before, for new events on this calendar
  shared?: boolean; // someone else's calendar shared with me (id = share id)
  owner_email?: string;
  owner_name?: string;
  perm?: SharePerm;
  calendar_id?: string; // shared: the owner's calendar id
}
export interface CalendarShareRecipient { uid: string; email: string; perm: SharePerm }

export const COLOR_HEX: Record<Color, string> = {
  pink: "#f472b6",
  purple: "#a78bfa",
  blue: "#60a5fa",
  green: "#4ade80",
  yellow: "#facc15",
  orange: "#fb923c",
  red: "#f87171",
  gray: "#9ca3af",
};
export const COLORS = Object.keys(COLOR_HEX) as Color[];
export const PRIORITY_HEX: Record<Priority, string> = { none: "#4b4b57", low: "#60a5fa", medium: "#fb923c", high: "#f87171" };
/** Label maps whose values are translated each time they are read (so they follow the chosen language). */
function liveLabels<K extends string>(keys: Record<K, TKey>): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const k of Object.keys(keys) as K[]) Object.defineProperty(out, k, { get: () => tr(keys[k]), enumerable: true });
  return out;
}
export const PRIORITY_LABEL: Record<Priority, string> = liveLabels<Priority>({
  none: "planner.prioNone",
  low: "planner.prioLow",
  medium: "planner.prioMedium",
  high: "planner.prioHigh",
});
export const REPEAT_LABEL: Record<Repeat, string> = liveLabels<Repeat>({
  none: "planner.repeatNone",
  daily: "planner.repeatDaily",
  weekly: "planner.repeatWeekly",
  monthly: "planner.repeatMonthly",
  yearly: "planner.repeatYearly",
});

// ---------- API ----------
export const loadTasks = () => cachedApi<{ tasks: Task[] }>("/api/tasks").then((d) => d.tasks); // QoL 12 Dec: cached ~2 min
export const addTask = (t: Partial<Task>) => api<{ task: Task }>("/api/tasks", { method: "POST", body: JSON.stringify(t) }).then((d) => d.task);
export const patchTask = (id: string, t: Partial<Task>) =>
  api<{ task: Task }>(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify(t) }).then((d) => d.task);
export const removeTask = (id: string, keepalive = false) => api(`/api/tasks/${id}`, { method: "DELETE", keepalive });
export const loadEvents = () => cachedApi<{ events: CalEvent[] }>("/api/events").then((d) => d.events);
export interface MailReport { sent: number; failed: number; capped: boolean }
export const addEventFull = (e: EventInput) =>
  api<{ event: CalEvent; mail?: MailReport }>("/api/events", { method: "POST", body: JSON.stringify(e) });
export const addEvent = (e: EventInput) => addEventFull(e).then((d) => d.event);
export const saveEventFull = (id: string, e: EventInput, inviteId?: string, shareId?: string) =>
  api<{ event: CalEvent; mail?: MailReport }>(`/api/events/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ ...e, ...(inviteId ? { invite_id: inviteId } : {}), ...(shareId ? { share_id: shareId } : {}) }),
  });
export const saveEvent = (id: string, e: EventInput) => saveEventFull(id, e).then((d) => d.event);
export const removeAllEvents = () => api<{ deleted: number }>("/api/events/all", { method: "DELETE" }).then((d) => d.deleted);
export const removeEvent = (id: string, keepalive = false, sendUpdates = false, inviteId?: string, shareId?: string) =>
  api(`/api/events/${id}?${inviteId ? `invite=${encodeURIComponent(inviteId)}` : shareId ? `share=${encodeURIComponent(shareId)}` : sendUpdates ? "send=1" : ""}`, { method: "DELETE", keepalive });
export const rsvpEvent = (id: string, inviteId: string, status: GuestStatus, comment = "") =>
  api<{ event: CalEvent }>(`/api/events/${id}/rsvp`, { method: "POST", body: JSON.stringify({ invite_id: inviteId, status, comment }) }).then((d) => d.event);
export const loadCalendars = () => api<{ calendars: CalCalendar[] }>("/api/calendars").then((d) => d.calendars);
export const addCalendar = (name: string, color: Color) =>
  api<{ calendar: CalCalendar }>("/api/calendars", { method: "POST", body: JSON.stringify({ name, color }) }).then((d) => d.calendar);
export const patchCalendar = (id: string, c: Partial<CalCalendar>) =>
  api<{ calendar: CalCalendar }>(`/api/calendars/${id}`, { method: "PATCH", body: JSON.stringify(c) }).then((d) => d.calendar);
export const removeCalendar = (id: string) => api(`/api/calendars/${id}`, { method: "DELETE" });
export const loadSharedCalendars = () => api<{ calendars: CalCalendar[] }>("/api/calendars/shared").then((d) => d.calendars);
export const loadCalendarShares = (id: string) =>
  api<{ recipients: CalendarShareRecipient[] }>(`/api/calendars/${id}/shares`).then((d) => d.recipients);
export const shareCalendar = (id: string, email: string, perm: SharePerm) =>
  api<{ recipients: CalendarShareRecipient[] }>(`/api/calendars/${id}/shares`, { method: "POST", body: JSON.stringify({ email, perm }) }).then((d) => d.recipients);
export const unshareCalendar = (id: string, uid: string) =>
  api<{ recipients: CalendarShareRecipient[] }>(`/api/calendars/${id}/shares/${uid}`, { method: "DELETE" }).then((d) => d.recipients);
export const leaveSharedCalendar = (shareId: string) => api(`/api/calendars/shared/${shareId}`, { method: "DELETE" });
export const emailGuests = (id: string, message: string, inviteId?: string) =>
  api<{ mail?: MailReport }>(`/api/events/${id}/email-guests`, { method: "POST", body: JSON.stringify({ message, invite_id: inviteId }) });
export const blockOrganizer = (organizerUid: string) =>
  api("/api/events/block", { method: "POST", body: JSON.stringify({ organizer_uid: organizerUid }) });
export interface FreeBusyResult { email: string; known: boolean; busy: { start: string; end: string }[] }
export const freeBusy = (emails: string[], start: string, end: string) =>
  api<{ results: FreeBusyResult[] }>("/api/events/freebusy", { method: "POST", body: JSON.stringify({ emails, start, end }) }).then((d) => d.results);

// ---------- Dates (local time) ----------
const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function atTime(dateStr: string, timeStr: string): Date {
  const d = parseYmd(dateStr);
  const [h, mi] = (timeStr || "00:00").split(":").map(Number);
  d.setHours(h || 0, mi || 0, 0, 0);
  return d;
}
export function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
export function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
/** Week start is a calendar setting (0 = Sunday, 1 = Monday, 6 = Saturday), kept on this device. */
export const weekStartDay = () => {
  try {
    const v = Number(localStorage.getItem("rosen_cal_week_start"));
    return v === 1 || v === 6 ? v : 0;
  } catch {
    return 0;
  }
};
export const startOfWeek = (d: Date, first = weekStartDay()) => addDays(startOfDay(d), -((d.getDay() - first + 7) % 7));
export const sameDay = (a: Date, b: Date) => ymd(a) === ymd(b);
export const fmtTime = (d: Date) => {
  let hour12: boolean | undefined;
  try {
    const v = localStorage.getItem("rosen_cal_time_format");
    if (v === "24") hour12 = false;
    else if (v === "12") hour12 = true;
  } catch { /* locale default */ }
  return d.toLocaleTimeString(dateLocale(), { hour: "numeric", minute: "2-digit", ...(hour12 === undefined ? {} : { hour12 }) });
};
export const fmtDay = (d: Date, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) =>
  d.toLocaleDateString(dateLocale(), opts);
export const tzName = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "Today 3:00 PM", "Tomorrow", "Mon, Dec 7", "2 days overdue"… */
export function dueLabel(t: Task, now = new Date()): { text: string; tone: "overdue" | "today" | "soon" | "later" } {
  if (!t.deadline) return { text: "", tone: "later" };
  const d = new Date(t.deadline);
  const days = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86400000);
  const time = t.has_time ? " " + fmtTime(d) : "";
  if (!t.done && d.getTime() < now.getTime()) {
    if (days === 0) return { text: tr("planner.dueTodayOverdue", { time }), tone: "overdue" };
    const n = Math.max(1, -days);
    return { text: tp("planner.daysOverdue", n), tone: "overdue" };
  }
  if (days === 0) return { text: tr("planner.dueToday", { time }), tone: "today" };
  if (days === 1) return { text: tr("planner.dueTomorrow", { time }), tone: "soon" };
  if (days > 1 && days < 7) return { text: `${fmtDay(d, { weekday: "long" })}${time}`, tone: "soon" };
  return { text: `${fmtDay(d, { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) })}${time}`, tone: "later" };
}

/** Date-only tasks are stored at 23:59 local time (has_time: false), like an end-of-day deadline. */
export function makeDeadline(date: string, time: string): { deadline: string | null; has_time: boolean } {
  if (!date) return { deadline: null, has_time: true };
  if (!time) return { deadline: atTime(date, "23:59").toISOString(), has_time: false };
  return { deadline: atTime(date, time).toISOString(), has_time: true };
}

// ---------- Repeating events, expanded in the browser ----------
export interface Occurrence {
  ev: CalEvent;
  start: Date;
  end: Date; // exclusive for all-day
  allDay: boolean;
  key: string;
}

function baseRange(ev: CalEvent): { start: Date; end: Date } | null {
  if (ev.all_day) {
    if (!ev.start_date) return null;
    return { start: parseYmd(ev.start_date), end: addDays(parseYmd(ev.end_date || ev.start_date), 1) };
  }
  if (!ev.start || !ev.end) return null;
  return { start: new Date(ev.start), end: new Date(ev.end) };
}

/** Every occurrence overlapping [from, to), expanded with the Google-style rules in recurrence.ts. */
export function expand(events: CalEvent[], from: Date, to: Date): Occurrence[] {
  const out: Occurrence[] = [];
  for (const ev of events) {
    const r = baseRange(ev);
    if (!r) continue;
    const dur = r.end.getTime() - r.start.getTime();
    if (ev.repeat === "none") {
      if (r.start < to && r.end > from) out.push({ ev, start: r.start, end: r.end, allDay: ev.all_day, key: ev.id });
      continue;
    }
    // An occurrence can start before the window and still overlap it (multi-day events).
    const earliest = new Date(from.getTime() - dur);
    const dates = occurrenceDates(ruleFromFields(ev as any), ymd(r.start), ymd(addDays(to, 1)), ymd(earliest));
    const ex = new Set(ev.exdates || []);
    for (const date of dates) {
      if (ex.has(date)) continue; // this occurrence was deleted or edited on its own
      const d = parseYmd(date);
      const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), r.start.getHours(), r.start.getMinutes(), r.start.getSeconds(), r.start.getMilliseconds());
      const e = ev.all_day ? addDays(s, Math.round(dur / 86400000)) : new Date(s.getTime() + dur);
      if (s < to && e > from) out.push({ ev, start: s, end: e, allDay: ev.all_day, key: `${ev.id}:${date}` });
    }
  }
  return out.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime());
}

/** Moves an event (or its whole series) by a number of minutes / days. */
export function shifted(ev: CalEvent, minutes: number, days: number, resizeEndMinutes = 0): EventInput {
  const { id: _id, role: _r, invite_id: _i, organizer_uid: _o, my_status: _m, guests, ...rest } = ev;
  const guestInput = (guests || []).map((g) => ({ email: g.email, optional: g.optional }));
  if (days && ev.repeat !== "none") {
    // Dragging the whole series moves its chosen weekdays and its end date with it.
    const rule = ruleFromFields(ev as any);
    if (rule.days) rule.days = rule.days.map((d) => (((d + days) % 7) + 7) % 7).sort((a, b) => a - b);
    if (rule.until) rule.until = addDaysYmd(rule.until, days);
    Object.assign(rest, fieldsFromRule(rule));
    if (rest.exdates?.length) rest.exdates = rest.exdates.map((d) => addDaysYmd(d, days));
  }
  if (ev.all_day) {
    const s = addDays(parseYmd(ev.start_date!), days);
    const e = addDays(parseYmd(ev.end_date || ev.start_date!), days);
    return { ...rest, guests: guestInput, start_date: ymd(s), end_date: ymd(e) };
  }
  const s = new Date(ev.start!);
  const e = new Date(ev.end!);
  s.setDate(s.getDate() + days);
  e.setDate(e.getDate() + days);
  s.setMinutes(s.getMinutes() + minutes);
  e.setMinutes(e.getMinutes() + minutes + resizeEndMinutes);
  return { ...rest, guests: guestInput, start: s.toISOString(), end: e.toISOString() };
}

// ---------- Delete with ~5 s Undo ----------
export interface UndoToast {
  id: string;
  label: string;
}
/**
 * Hides an item straight away and only really deletes it after 5 seconds, unless Undo is pressed.
 * Anything still waiting is deleted when the page closes.
 */
export function useUndoDelete(commit: (id: string, keepalive: boolean) => Promise<unknown>, onError: (msg: string) => void) {
  const [toasts, setToasts] = useState<UndoToast[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const timers = useRef(new Map<string, number>());
  const commitRef = useRef(commit);
  commitRef.current = commit;

  function finish(id: string, keepalive = false) {
    timers.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
    commitRef.current(id, keepalive).catch((e: any) => {
      setHidden((h) => {
        const n = new Set(h);
        n.delete(id);
        return n;
      });
      onError(e?.message || tr("planner.deleteFailed"));
    });
  }
  function schedule(id: string, label: string) {
    setHidden((h) => new Set(h).add(id));
    setToasts((t) => [...t.filter((x) => x.id !== id), { id, label }]);
    timers.current.set(id, window.setTimeout(() => finish(id), 5000));
  }
  function undo(id: string) {
    const tm = timers.current.get(id);
    if (tm) clearTimeout(tm);
    timers.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
    setHidden((h) => {
      const n = new Set(h);
      n.delete(id);
      return n;
    });
  }
  useEffect(() => {
    const flush = () => {
      for (const [id, tm] of timers.current) {
        clearTimeout(tm);
        commitRef.current(id, true).catch(() => {});
      }
      timers.current.clear();
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  return { toasts, hidden, schedule, undo };
}

export function useIsMobile() {
  const q = "(max-width: 768px)";
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}
