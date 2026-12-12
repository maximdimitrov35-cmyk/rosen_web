// Rosen 5.0w Phase 4 — shared helpers for the Tasks and Calendar pages.
// Everything is shown in the browser's own timezone.
import { useEffect, useRef, useState } from "react";
import { api, cachedApi } from "./api";
import { dateLocale, t as tr, tp, type TKey } from "./i18n";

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
export type Repeat = "none" | "daily" | "weekly" | "monthly" | "yearly";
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
}
export type EventInput = Omit<CalEvent, "id">;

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
export const addEvent = (e: EventInput) => api<{ event: CalEvent }>("/api/events", { method: "POST", body: JSON.stringify(e) }).then((d) => d.event);
export const saveEvent = (id: string, e: EventInput) =>
  api<{ event: CalEvent }>(`/api/events/${id}`, { method: "PATCH", body: JSON.stringify(e) }).then((d) => d.event);
export const removeAllEvents = () => api<{ deleted: number }>("/api/events/all", { method: "DELETE" }).then((d) => d.deleted);
export const removeEvent = (id: string, keepalive = false) => api(`/api/events/${id}`, { method: "DELETE", keepalive });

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
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -d.getDay()); // Sunday start
export const sameDay = (a: Date, b: Date) => ymd(a) === ymd(b);
export const fmtTime = (d: Date) => d.toLocaleTimeString(dateLocale(), { hour: "numeric", minute: "2-digit" });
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

/** The n-th repeat of `base` in local wall-clock terms (months without that day are skipped → null). */
function nth(base: Date, repeat: Repeat, n: number): Date | null {
  const d = new Date(base);
  if (repeat === "daily") d.setDate(d.getDate() + n);
  else if (repeat === "weekly") d.setDate(d.getDate() + 7 * n);
  else if (repeat === "monthly") {
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const want = base.getDate();
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    if (want > last) return null;
    d.setDate(want);
  } else if (repeat === "yearly") {
    d.setDate(1);
    d.setFullYear(d.getFullYear() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    if (base.getDate() > last) return null; // Feb 29
    d.setDate(base.getDate());
  }
  return d;
}

const MAX_PERIOD: Record<Repeat, number> = { none: 1, daily: 86400000, weekly: 7 * 86400000, monthly: 31 * 86400000, yearly: 366 * 86400000 };

/** Every occurrence overlapping [from, to). */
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
    const diff = from.getTime() - dur - r.start.getTime();
    let n = Math.max(0, Math.floor(diff / MAX_PERIOD[ev.repeat]) - 1);
    for (let guard = 0; guard < 2000; guard++, n++) {
      const s = nth(r.start, ev.repeat, n);
      if (!s) continue;
      if (s >= to) break;
      let e: Date;
      if (ev.all_day) e = addDays(s, Math.round(dur / 86400000));
      else e = new Date(s.getTime() + dur);
      if (e > from) out.push({ ev, start: s, end: e, allDay: ev.all_day, key: `${ev.id}:${n}` });
    }
  }
  return out.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime());
}

/** Moves an event (or its whole series) by a number of minutes / days. */
export function shifted(ev: CalEvent, minutes: number, days: number, resizeEndMinutes = 0): EventInput {
  const { id: _id, ...rest } = ev;
  if (ev.all_day) {
    const s = addDays(parseYmd(ev.start_date!), days);
    const e = addDays(parseYmd(ev.end_date || ev.start_date!), days);
    return { ...rest, start_date: ymd(s), end_date: ymd(e) };
  }
  const s = new Date(ev.start!);
  const e = new Date(ev.end!);
  s.setDate(s.getDate() + days);
  e.setDate(e.getDate() + days);
  s.setMinutes(s.getMinutes() + minutes);
  e.setMinutes(e.getMinutes() + minutes + resizeEndMinutes);
  return { ...rest, start: s.toISOString(), end: e.toISOString() };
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
