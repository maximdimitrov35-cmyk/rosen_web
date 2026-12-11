// Rosen 5.0w Phase 4 — "📅 Calendar" page. Fully custom: no Google Calendar sync.
// Events: users/{uid}/calendar_events. Tasks with due dates show up as tickable chips.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Toasts } from "./TasksPage";
import {
  removeAllEvents,
  COLORS,
  COLOR_HEX,
  REPEAT_LABEL,
  addDays,
  addEvent,
  atTime,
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
  saveEvent,
  shifted,
  startOfDay,
  startOfWeek,
  tzName,
  useIsMobile,
  useUndoDelete,
  ymd,
  type CalEvent,
  type Color,
  type EventInput,
  type Occurrence,
  type Repeat,
  type Task,
} from "./planner";
import { SettingsButton } from "./Settings";
import { t as tr, useT, type TKey } from "./i18n";
import { api } from "./api";
import { ProLock, usePro } from "./ProBits";
import { browserTz } from "./AutomationsPage";
import type { Automation } from "./automations";

// 4.3w Pro Phase 3: ids of events/tasks that have a 🤖 Rosen automation (shown as a small robot mark).
const RobotCtx = createContext<Set<string>>(new Set());
const RobotMark = ({ id }: { id: string }) => (useContext(RobotCtx).has(id) ? <span className="robot-mark" role="img" aria-label={tr("automations.scheduledMark")} title={tr("automations.scheduledMark")}>🤖</span> : null);

type View = "month" | "week" | "day";
const HOUR = 48; // px per hour in week/day view
const SNAP = 15; // minutes
const VIEW_KEY = "rosen_calendar_view";
const VIEW_LABEL: Record<View, TKey> = { month: "calendar.viewMonth", week: "calendar.viewWeek", day: "calendar.viewDay" };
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

interface Draft {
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
  repeat: Repeat;
}

function draftFrom(ev: CalEvent): Draft {
  if (ev.all_day)
    return {
      id: ev.id, title: ev.title, all_day: true, date: ev.start_date!, endDate: ev.end_date || ev.start_date!,
      startTime: "09:00", endTime: "10:00", color: ev.color, location: ev.location, notes: ev.notes, repeat: ev.repeat,
    };
  const s = new Date(ev.start!);
  const e = new Date(ev.end!);
  return {
    id: ev.id, title: ev.title, all_day: false, date: ymd(s), endDate: ymd(e), startTime: hm(s), endTime: hm(e),
    color: ev.color, location: ev.location, notes: ev.notes, repeat: ev.repeat,
  };
}
function newDraft(start: Date, allDay: boolean): Draft {
  const end = new Date(start.getTime() + 60 * 60000);
  return {
    title: "", all_day: allDay, date: ymd(start), endDate: ymd(allDay ? start : end), startTime: allDay ? "09:00" : hm(start),
    endTime: allDay ? "10:00" : hm(end), color: "pink", location: "", notes: "", repeat: "none",
  };
}
function draftToInput(d: Draft): EventInput | string {
  const base = { title: d.title.trim(), color: d.color, location: d.location.trim(), notes: d.notes.trim(), repeat: d.repeat };
  if (!base.title) return tr("calendar.needTitle");
  if (d.all_day) {
    if (!d.date) return tr("calendar.needDate");
    const end = d.endDate && d.endDate >= d.date ? d.endDate : d.date;
    return { ...base, all_day: true, start_date: d.date, end_date: end, start: null, end: null };
  }
  if (!d.date || !d.startTime || !d.endTime) return tr("calendar.needTimes");
  const s = atTime(d.date, d.startTime);
  const e = atTime(d.endDate || d.date, d.endTime);
  if (e <= s) return tr("calendar.endAfterStart");
  return { ...base, all_day: false, start: s.toISOString(), end: e.toISOString(), start_date: null, end_date: null };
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
  const [view, setViewState] = useState<View>(() => (localStorage.getItem(VIEW_KEY) as View) || "month");
  const [cursor, setCursor] = useState(() => startOfDay(new Date()));
  const [selected, setSelected] = useState(() => startOfDay(new Date())); // mobile month agenda
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ occ: Occurrence; rect: DOMRect } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [, tick] = useState(0);

  const flash = (m: string) => {
    setError(m);
    setTimeout(() => setError(""), 5000);
  };
  const [danger, setDanger] = useState<null | "ask" | "working">(null);
  // 4.3w Pro Phase 3: 🤖 automations linked to calendar items
  const { pro } = usePro();
  const [autos, setAutos] = useState<Automation[]>([]);
  useEffect(() => {
    api<{ automations: Automation[] }>("/api/automations").then((r) => setAutos(r.automations || [])).catch(() => {});
  }, []);
  const robotIds = useMemo(() => new Set(autos.filter((a) => a.link && a.enabled && a.status === "active").map((a) => a.link!.id)), [autos]);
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
      setEvents([]);
      flash(tp("calendar.deletedEvents", n));
      setDanger(null);
      setDangerText("");
    } catch (e: any) {
      flash(e.message || tr("calendar.wipeFailed"));
      setDanger("ask");
    }
  }
  const del = useUndoDelete((id, keepalive) => removeEvent(id, keepalive).then(() => setEvents((l) => l && l.filter((e) => e.id !== id))), flash);

  function setView(v: View) {
    setViewState(v);
    localStorage.setItem(VIEW_KEY, v);
  }

  useEffect(() => {
    loadEvents().then(setEvents).catch((e) => { setEvents([]); setError(e.message); });
    loadTasks().then(setTasks).catch(() => {});
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  // keyboard: ← → move, T today, M/W/D views, Esc closes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setPreview(null); setDraft(null); return; }
      const el = e.target as HTMLElement;
      if (draft || el.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft") move(-1);
      else if (e.key === "ArrowRight") move(1);
      else if (e.key === "t" || e.key === "T") goToday();
      else if (e.key === "m") setView("month");
      else if (e.key === "w") setView("week");
      else if (e.key === "d") setView("day");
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
    return { from: startOfDay(cursor), to: addDays(startOfDay(cursor), 1) };
  }, [view, cursor]);

  const visibleEvents = useMemo(() => (events || []).filter((e) => !del.hidden.has(e.id)), [events, del.hidden]);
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

  function move(dir: number) {
    setPreview(null);
    if (view === "month") setCursor((c) => new Date(c.getFullYear(), c.getMonth() + dir, 1));
    else setCursor((c) => addDays(c, view === "week" ? 7 * dir : dir));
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

  async function commitShift(ev: CalEvent, minutes: number, days: number, endMinutes = 0) {
    if (!minutes && !days && !endMinutes) return;
    const input = shifted(ev, minutes, days, endMinutes);
    const before = ev;
    setEvents((l) => (l || []).map((e) => (e.id === ev.id ? { ...e, ...input } : e)));
    try {
      const saved = await saveEvent(ev.id, input);
      setEvents((l) => (l || []).map((e) => (e.id === ev.id ? saved : e)));
    } catch (e: any) {
      setEvents((l) => (l || []).map((x) => (x.id === ev.id ? before : x)));
      flash(e.message);
    }
  }

  async function saveDraft() {
    if (!draft || saving) return;
    const input = draftToInput(draft);
    if (typeof input === "string") return flash(input);
    setSaving(true);
    try {
      if (draft.id) {
        const saved = await saveEvent(draft.id, input);
        setEvents((l) => (l || []).map((e) => (e.id === saved.id ? saved : e)));
      } else {
        const saved = await addEvent(input);
        setEvents((l) => [...(l || []), saved]);
      }
      setDraft(null);
    } catch (e: any) {
      flash(e.message);
    } finally {
      setSaving(false);
    }
  }

  function deleteEvent(ev: CalEvent) {
    setPreview(null);
    setDraft(null);
    del.schedule(ev.id, ev.title);
  }

  const showPreview = (occ: Occurrence, el: HTMLElement) => setPreview({ occ, rect: el.getBoundingClientRect() });
  const create = (start: Date, allDay: boolean) => { setPreview(null); setDraft(newDraft(start, allDay)); };

  const label =
    view === "month"
      ? cursor.toLocaleDateString(locale, { month: "long", year: "numeric" })
      : view === "week"
        ? (() => {
            const s = startOfWeek(cursor);
            return weekLabel(s, addDays(s, 6), locale);
          })()
        : fmtDay(cursor, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  return (
    <RobotCtx.Provider value={robotIds}>
      <header className="topbar">
        <button className="menu-btn" aria-label={tr("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{tr("calendar.title")}</div>
          <div className="subtitle">{tr("calendar.subtitle", { tz: tzName() })}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{tr("common.backToChat")}</button>
      </header>

      <div className="cal">
        <div className="cal-toolbar">
          <div className="cal-nav">
            <button className="btn small-btn" onClick={goToday}>{tr("calendar.today")}</button>
            <button className="icon-btn" aria-label={tr("calendar.previous")} onClick={() => move(-1)}>‹</button>
            <button className="icon-btn" aria-label={tr("calendar.next")} onClick={() => move(1)}>›</button>
            <div className="cal-label">{label}</div>
          </div>
          <div className="cal-actions">
            <div className="seg">
              {(["month", "week", "day"] as View[]).map((v) => (
                <button key={v} className={view === v ? "on" : ""} onClick={() => setView(v)}>{tr(VIEW_LABEL[v])}</button>
              ))}
            </div>
            <button className="btn small-btn danger-btn" title={tr("calendar.dangerTitle")} onClick={() => { setDangerText(""); setDanger("ask"); }}>{tr("calendar.dangerZone")}</button>
            <button className="btn primary small-btn" onClick={() => create(atTime(ymd(view === "month" && mobile ? selected : cursor), "09:00"), false)}>{tr("calendar.newEventBtn")}</button>
          </div>
        </div>
        {error && <p className="error cal-error">{error}</p>}
        {danger && (
          <div className="danger-scrim" onClick={() => danger !== "working" && setDanger(null)}>
            <div className="danger-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="danger-title">{tr("calendar.dangerZone")}</div>
              <p>
                {tr("calendar.dangerLead")} <b>{tp("calendar.dangerAll", events?.length ?? 0)}</b> {tr("calendar.dangerRest")}{" "}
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
          onEdit={() => { setDraft(draftFrom(preview.occ.ev)); setPreview(null); }}
          onDelete={() => deleteEvent(preview.occ.ev)}
        />
      )}
      {draft && (
        <Editor
          draft={draft}
          saving={saving}
          onChange={setDraft}
          onSave={saveDraft}
          onClose={() => setDraft(null)}
          onDelete={draft.id ? () => { const ev = (events || []).find((e) => e.id === draft.id); if (ev) deleteEvent(ev); } : undefined}
        />
      )}
      <Toasts toasts={del.toasts} onUndo={del.undo} noun="Event" text={tr("calendar.eventDeleted")} />
    </RobotCtx.Provider>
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

function EventPill({ o, onPreview }: { o: Occurrence; onPreview: (o: Occurrence, el: HTMLElement) => void }) {
  const c = COLOR_HEX[o.ev.color];
  return (
    <button
      className={`ev-pill ${o.allDay ? "all-day" : ""}`}
      style={{ ["--c" as any]: c }}
      title={o.ev.title}
      onClick={(e) => { e.stopPropagation(); onPreview(o, e.currentTarget); }}
    >
      {!o.allDay && <span className="ev-dot" />}
      {!o.allDay && <span className="ev-time">{fmtTime(o.start).replace(":00", "")}</span>}
      <span className="chip-text">{o.ev.title}</span>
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
  // weekday headers from Intl (Sunday first); English keeps "Sun"/"S" as before
  const dows = useMemo(() => {
    const loc = locale ?? "en-US";
    const short = new Intl.DateTimeFormat(loc, { weekday: "short" });
    const narrow = new Intl.DateTimeFormat(loc, { weekday: "narrow" });
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(2026, 0, 4 + i); // 4 Jan 2026 is a Sunday
      return { key: i, short: short.format(d), narrow: narrow.format(d) };
    });
  }, [locale]);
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
              <button className="mday" onClick={(e) => { e.stopPropagation(); mobile ? onSelect(d) : onOpenDay(d); }}>{d.getDate()}</button>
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
  onShift: (ev: CalEvent, minutes: number, days: number, endMinutes?: number) => void;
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
    if (g) onShift(d.o.ev, g.min, g.days, g.endMin);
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
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="tg-hour" style={{ top: h * HOUR }}>
                {h === 0 ? "" : new Date(2000, 0, 1, h).toLocaleTimeString(locale, { hour: "numeric" })}
              </div>
            ))}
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
                      className={`tg-ev ${g ? "dragging" : ""} ${height < 34 ? "short" : ""}`}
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
                      <div className="tg-ev-title"><RobotMark id={p.o.ev.id} />{p.o.ev.title}</div>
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

// ---------------------------------------------------------------- Preview card
export function Preview({
  occ, rect, mobile, onClose, onEdit, onDelete, pro = false, scheduled = false, onSchedule,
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
}) {
  const W = 320;
  let style: React.CSSProperties = {};
  if (!mobile) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right + 10;
    if (left + W > vw - 10) left = rect.left - W - 10;
    if (left < 10) left = Math.max(10, Math.min(vw - W - 10, rect.left));
    const top = Math.max(10, Math.min(vh - 260, rect.top));
    style = { left, top, width: W };
  }
  const ev = occ.ev;
  const { t: tr } = useT();
  return (
    <>
      <div className="pop-scrim" onClick={onClose} />
      <div className={`pop ${mobile ? "sheet" : ""}`} style={style} role="dialog" aria-label={ev.title}>
        <div className="pop-top">
          <span className="pop-color" style={{ background: COLOR_HEX[ev.color] }} />
          <div className="pop-title">{ev.title}</div>
          <button className="icon-btn" aria-label={tr("common.close")} onClick={onClose}>✕</button>
        </div>
        <div className="pop-line">{whenText(occ)}</div>
        {ev.repeat !== "none" && <div className="pop-line muted">↻ {REPEAT_LABEL[ev.repeat]}</div>}
        {ev.location && <div className="pop-line">📍 {ev.location}</div>}
        {ev.notes && <div className="pop-notes">{ev.notes}</div>}
        {onSchedule && <ScheduleRosen occ={occ} pro={pro} scheduled={scheduled} onSchedule={onSchedule} />}
        <div className="pop-actions">
          <button className="btn small-btn" onClick={onEdit}>{tr("calendar.editBtn")}</button>
          <button className="btn small-btn danger-text" onClick={onDelete}>{tr(ev.repeat !== "none" ? "calendar.deleteAllBtn" : "calendar.deleteBtn")}</button>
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
  draft, saving, onChange, onSave, onClose, onDelete,
}: {
  draft: Draft;
  saving: boolean;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const { t: tr } = useT();
  const set = (c: Partial<Draft>) => onChange({ ...draft, ...c });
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
  return (
    <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={tr(draft.id ? "calendar.editEvent" : "calendar.newEvent")}>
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
          onChange={(e) => set({ title: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && onSave()}
        />
        <label className="toggle">
          <input type="checkbox" checked={draft.all_day} onChange={(e) => set({ all_day: e.target.checked })} />
          <span className="toggle-ui" /> {tr("calendar.allDay")}
        </label>
        {draft.all_day ? (
          <div className="form-row">
            <label>{tr("calendar.from")}<input type="date" value={draft.date} onChange={(e) => setDate(e.target.value)} /></label>
            <label>{tr("calendar.to")}<input type="date" value={draft.endDate} min={draft.date} onChange={(e) => set({ endDate: e.target.value })} /></label>
          </div>
        ) : (
          <>
            <div className="form-row">
              <label>{tr("calendar.starts")}<input type="date" value={draft.date} onChange={(e) => setDate(e.target.value)} /></label>
              <label>&nbsp;<input type="time" step={300} value={draft.startTime} onChange={(e) => setStartTime(e.target.value)} /></label>
            </div>
            <div className="form-row">
              <label>{tr("calendar.ends")}<input type="date" value={draft.endDate} min={draft.date} onChange={(e) => set({ endDate: e.target.value })} /></label>
              <label>&nbsp;<input type="time" step={300} value={draft.endTime} onChange={(e) => set({ endTime: e.target.value })} /></label>
            </div>
          </>
        )}
        <div className="form-row">
          <label>{tr("calendar.repeat")}
            <select value={draft.repeat} onChange={(e) => set({ repeat: e.target.value as Repeat })}>
              {(Object.keys(REPEAT_LABEL) as Repeat[]).map((r) => <option key={r} value={r}>{REPEAT_LABEL[r]}</option>)}
            </select>
          </label>
        </div>
        <div className="swatches" role="radiogroup" aria-label={tr("calendar.colour")}>
          {COLORS.map((c) => (
            <button key={c} type="button" className={`swatch ${draft.color === c ? "on" : ""}`} style={{ background: COLOR_HEX[c] }} aria-label={tr(COLOR_LABEL[c])} onClick={() => set({ color: c })} />
          ))}
        </div>
        <input className="field" placeholder={tr("calendar.location")} value={draft.location} maxLength={200} onChange={(e) => set({ location: e.target.value })} />
        <textarea className="field" placeholder={tr("calendar.notes")} value={draft.notes} maxLength={2000} onChange={(e) => set({ notes: e.target.value })} />
        {draft.id && draft.repeat !== "none" && <p className="muted tiny">{tr("calendar.repeatsHint")}</p>}
        <div className="modal-actions">
          {onDelete && <button className="btn small-btn danger-text" onClick={onDelete}>{tr("calendar.deleteBtn")}</button>}
          <span style={{ flex: 1 }} />
          <button className="btn small-btn" onClick={onClose}>{tr("common.cancel")}</button>
          <button className="btn primary small-btn" onClick={onSave} disabled={saving || !draft.title.trim()}>{saving ? tr("common.saving") : tr("common.save")}</button>
        </div>
      </div>
    </div>
  );
}
