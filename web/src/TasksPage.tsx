// Rosen 5.0w Phase 4 — "✅ Tasks" page. Same tasks as the Streamlit app (users/{uid}/tasks).
import { useEffect, useMemo, useRef, useState } from "react";
import {
  PRIORITY_HEX,
  PRIORITY_LABEL,
  addDays,
  addTask,
  dueLabel,
  hm,
  loadTasks,
  makeDeadline,
  patchTask,
  removeTask,
  startOfDay,
  tzName,
  useUndoDelete,
  ymd,
  type Priority,
  type Task,
} from "./planner";

const PRIORITIES: Priority[] = ["none", "low", "medium", "high"];
type Filter = "all" | "high" | "medium" | "low" | "dated";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "high", label: "High" },
  { id: "medium", label: "Medium" },
  { id: "low", label: "Low" },
  { id: "dated", label: "Has a due date" },
];
const RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2, none: 3 };

function PriorityPicker({ value, onChange }: { value: Priority; onChange: (p: Priority) => void }) {
  return (
    <div className="prio-picker" role="radiogroup" aria-label="Priority">
      {PRIORITIES.map((p) => (
        <button
          key={p}
          type="button"
          className={`prio-dot ${value === p ? "on" : ""}`}
          style={{ ["--c" as any]: PRIORITY_HEX[p] }}
          title={PRIORITY_LABEL[p]}
          aria-label={PRIORITY_LABEL[p]}
          onClick={() => onChange(p)}
        >
          {p === "none" ? "–" : p[0].toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export default function TasksPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [showDone, setShowDone] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [justDone, setJustDone] = useState<Set<string>>(new Set());
  // quick add
  const [text, setText] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [prio, setPrio] = useState<Priority>("none");
  const [adding, setAdding] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [, tick] = useState(0);

  const flash = (m: string) => {
    setError(m);
    setTimeout(() => setError(""), 5000);
  };
  const del = useUndoDelete((id, keepalive) => removeTask(id, keepalive).then(() => setTasks((l) => l && l.filter((t) => t.id !== id))), flash);

  function load() {
    loadTasks().then(setTasks).catch((e) => setError(e.message));
  }
  useEffect(() => {
    load();
    const t = setInterval(() => tick((n) => n + 1), 60_000); // keeps "overdue" labels fresh
    return () => clearInterval(t);
  }, []);

  async function quickAdd() {
    const name = text.trim();
    if (!name || adding) return;
    setAdding(true);
    const temp: Task = { id: "tmp-" + Date.now(), text: name, done: false, priority: prio, created_at: new Date().toISOString(), ...makeDeadline(date, time) };
    setTasks((l) => [...(l || []), temp]);
    setText("");
    setTime("");
    try {
      const saved = await addTask({ text: name, priority: prio, ...makeDeadline(date, time) });
      setTasks((l) => (l || []).map((t) => (t.id === temp.id ? saved : t)));
    } catch (e: any) {
      setTasks((l) => (l || []).filter((t) => t.id !== temp.id));
      setText(name);
      flash(e.message);
    } finally {
      setAdding(false);
      inputRef.current?.focus();
    }
  }

  async function update(t: Task, change: Partial<Task>) {
    const before = t;
    setTasks((l) => (l || []).map((x) => (x.id === t.id ? { ...x, ...change } : x)));
    try {
      const saved = await patchTask(t.id, change);
      setTasks((l) => (l || []).map((x) => (x.id === t.id ? saved : x)));
    } catch (e: any) {
      setTasks((l) => (l || []).map((x) => (x.id === t.id ? before : x)));
      flash(e.message);
    }
  }

  function toggle(t: Task) {
    if (!t.done) {
      // little tick animation before it slides into Completed
      setJustDone((s) => new Set(s).add(t.id));
      setTimeout(() => {
        setJustDone((s) => {
          const n = new Set(s);
          n.delete(t.id);
          return n;
        });
        update(t, { done: true });
      }, 380);
    } else update(t, { done: false });
  }

  const now = new Date();
  const todayEnd = addDays(startOfDay(now), 1).getTime();
  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (tasks || []).filter((t) => {
      if (del.hidden.has(t.id)) return false;
      if (term && !t.text.toLowerCase().includes(term)) return false;
      if (filter === "dated") return Boolean(t.deadline);
      if (filter !== "all") return t.priority === filter;
      return true;
    });
  }, [tasks, q, filter, del.hidden]);

  const byDue = (a: Task, b: Task) =>
    (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity) || RANK[a.priority] - RANK[b.priority];
  const open = visible.filter((t) => !t.done || justDone.has(t.id));
  const sections = [
    { id: "overdue", title: "Overdue", items: open.filter((t) => t.deadline && Date.parse(t.deadline) < now.getTime()).sort(byDue) },
    { id: "today", title: "Today", items: open.filter((t) => t.deadline && Date.parse(t.deadline) >= now.getTime() && Date.parse(t.deadline) < todayEnd).sort(byDue) },
    { id: "upcoming", title: "Upcoming", items: open.filter((t) => t.deadline && Date.parse(t.deadline) >= todayEnd).sort(byDue) },
    { id: "nodate", title: "No deadline", items: open.filter((t) => !t.deadline).sort((a, b) => RANK[a.priority] - RANK[b.priority]) },
  ];
  const done = visible.filter((t) => t.done && !justDone.has(t.id)).reverse();
  const openCount = (tasks || []).filter((t) => !t.done && !del.hidden.has(t.id)).length;
  const doneCount = (tasks || []).filter((t) => t.done && !del.hidden.has(t.id)).length;
  const today = ymd(now);

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label="Open menu" onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">✅ Tasks</div>
          <div className="subtitle">{tasks ? `${openCount} open · ${doneCount} done` : "Loading…"}</div>
        </div>
        <button className="btn small-btn" onClick={onBack}>⬅ Back to chat</button>
      </header>

      <div className="planner">
        <div className="quick-add">
          <div className="qa-row">
            <span className="qa-plus">＋</span>
            <input
              ref={inputRef}
              className="qa-input"
              placeholder="Add a task… (Enter to save)"
              value={text}
              maxLength={200}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && quickAdd()}
            />
            <button className="btn primary small-btn" onClick={quickAdd} disabled={!text.trim() || adding}>Add</button>
          </div>
          <div className="qa-row wrap">
            <div className="qa-chips">
              <button className={`pill ${date === today ? "on" : ""}`} onClick={() => setDate(date === today ? "" : today)}>Today</button>
              <button className={`pill ${date === ymd(addDays(now, 1)) ? "on" : ""}`} onClick={() => setDate(date === ymd(addDays(now, 1)) ? "" : ymd(addDays(now, 1)))}>Tomorrow</button>
              <button className={`pill ${date === ymd(addDays(now, 7)) ? "on" : ""}`} onClick={() => setDate(date === ymd(addDays(now, 7)) ? "" : ymd(addDays(now, 7)))}>Next week</button>
            </div>
            <input type="date" className="qa-field" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Due date" />
            <input type="time" className="qa-field" value={time} disabled={!date} onChange={(e) => setTime(e.target.value)} aria-label="Due time" />
            {date && <button className="link small" onClick={() => { setDate(""); setTime(""); }}>clear</button>}
            <PriorityPicker value={prio} onChange={setPrio} />
          </div>
          <div className="muted tiny">Times use your timezone: {tzName()}. No time = due by the end of that day.</div>
        </div>

        <div className="admin-tools">
          <input className="admin-search" placeholder="Search tasks…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="admin-filters">
          {FILTERS.map((f) => (
            <button key={f.id} className={`pill ${filter === f.id ? "on" : ""}`} onClick={() => setFilter(f.id)}>
              {f.id !== "all" && f.id !== "dated" && <span className="pdot" style={{ background: PRIORITY_HEX[f.id as Priority] }} />}
              {f.label}
            </button>
          ))}
        </div>

        {error && <p className="error">{error}</p>}
        {tasks === null && [0, 1, 2, 3].map((i) => <div key={i} className="skeleton tall" />)}

        {tasks !== null && !open.length && !done.length && (
          <div className="empty">
            <div className="empty-big">{q || filter !== "all" ? "🔍" : "🌿"}</div>
            <p className="muted">{q || filter !== "all" ? "No tasks match that." : "Nothing on your plate. Add your first task above."}</p>
          </div>
        )}

        {sections.map(
          (s) =>
            s.items.length > 0 && (
              <section key={s.id} className={`task-section ${s.id}`}>
                <div className="section-label">
                  {s.title.toUpperCase()} <span className="count">{s.items.length}</span>
                </div>
                {s.items.map((t) => (
                  <TaskRow
                    key={t.id}
                    t={t}
                    ticking={justDone.has(t.id)}
                    editing={editing === t.id}
                    onEdit={() => setEditing(t.id)}
                    onCancel={() => setEditing(null)}
                    onSave={(c) => { setEditing(null); update(t, c); }}
                    onToggle={() => toggle(t)}
                    onDelete={() => del.schedule(t.id, t.text)}
                  />
                ))}
              </section>
            ),
        )}

        {done.length > 0 && (
          <section className="task-section done">
            <button className="section-label as-btn" onClick={() => setShowDone(!showDone)}>
              <span>{showDone ? "▾" : "▸"} COMPLETED</span> <span className="count">{done.length}</span>
            </button>
            {showDone &&
              done.map((t) => (
                <TaskRow
                  key={t.id}
                  t={t}
                  ticking={false}
                  editing={editing === t.id}
                  onEdit={() => setEditing(t.id)}
                  onCancel={() => setEditing(null)}
                  onSave={(c) => { setEditing(null); update(t, c); }}
                  onToggle={() => toggle(t)}
                  onDelete={() => del.schedule(t.id, t.text)}
                />
              ))}
          </section>
        )}
      </div>

      <Toasts toasts={del.toasts} onUndo={del.undo} noun="Task" />
    </>
  );
}

export function Toasts({ toasts, onUndo, noun }: { toasts: { id: string; label: string }[]; onUndo: (id: string) => void; noun: string }) {
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <span className="toast-text">{noun} deleted: <strong>{t.label}</strong></span>
          <button className="toast-undo" onClick={() => onUndo(t.id)}>Undo</button>
          <span className="toast-bar" />
        </div>
      ))}
    </div>
  );
}

function TaskRow({
  t,
  ticking,
  editing,
  onEdit,
  onCancel,
  onSave,
  onToggle,
  onDelete,
}: {
  t: Task;
  ticking: boolean;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (c: Partial<Task>) => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const due = dueLabel(t);
  const d = t.deadline ? new Date(t.deadline) : null;
  const [text, setText] = useState(t.text);
  const [date, setDate] = useState(d ? ymd(d) : "");
  const [time, setTime] = useState(d && t.has_time ? hm(d) : "");
  const [prio, setPrio] = useState<Priority>(t.priority);
  useEffect(() => {
    if (editing) {
      setText(t.text);
      setDate(d ? ymd(d) : "");
      setTime(d && t.has_time ? hm(d) : "");
      setPrio(t.priority);
    }
  }, [editing]);
  const pending = t.id.startsWith("tmp-");

  function save() {
    if (!text.trim()) return onCancel();
    onSave({ text: text.trim(), priority: prio, ...makeDeadline(date, time) });
  }

  if (editing)
    return (
      <div className="task-row editing" style={{ ["--p" as any]: PRIORITY_HEX[prio] }}>
        <div className="task-edit">
          <input
            autoFocus
            className="qa-input"
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") onCancel();
            }}
          />
          <div className="qa-row wrap">
            <input type="date" className="qa-field" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Due date" />
            <input type="time" className="qa-field" value={time} disabled={!date} onChange={(e) => setTime(e.target.value)} aria-label="Due time" />
            {date && <button className="link small" onClick={() => { setDate(""); setTime(""); }}>no deadline</button>}
            <PriorityPicker value={prio} onChange={setPrio} />
          </div>
          <div className="qa-row">
            <button className="btn primary small-btn" onClick={save}>Save</button>
            <button className="btn small-btn" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      </div>
    );

  return (
    <div className={`task-row ${t.done ? "is-done" : ""} ${ticking ? "ticking" : ""} ${pending ? "pending-row" : ""}`} style={{ ["--p" as any]: PRIORITY_HEX[t.priority] }}>
      <button className={`check ${t.done || ticking ? "on" : ""}`} aria-label={t.done ? "Mark as not done" : "Mark as done"} onClick={onToggle} disabled={pending}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
      </button>
      <button className="task-main" onClick={onEdit} disabled={pending} title="Click to edit">
        <span className="task-text">{t.text}</span>
        <span className="task-meta">
          {due.text && <span className={`due ${t.done ? "" : due.tone}`}>{due.text}</span>}
          {t.priority !== "none" && <span className="prio-tag">{PRIORITY_LABEL[t.priority]}</span>}
        </span>
      </button>
      <button className="task-del" aria-label="Delete task" onClick={onDelete} disabled={pending}>🗑</button>
    </div>
  );
}
