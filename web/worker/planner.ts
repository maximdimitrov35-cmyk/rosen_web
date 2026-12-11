// Rosen 5.0w Phase 4 — fully custom Tasks + Calendar (no Google Calendar sync).
// Tasks reuse Streamlit's exact schema (users/{uid}/tasks: text, done, deadline, created_at),
// so the same tasks show up in both apps. Extra fields (priority, has_time) are ignored by Streamlit.
// Events live in users/{uid}/calendar_events (the collection Streamlit already reserved but never used).
// Only single-field ordering is used, so no Firestore composite index is needed.
import { Firestore, serverTime, toFields, type Doc } from "./firestore";

export const PRIORITIES = ["none", "low", "medium", "high"] as const;
export const COLORS = ["pink", "purple", "blue", "green", "yellow", "orange", "red", "gray"] as const;
export const REPEATS = ["none", "daily", "weekly", "monthly", "yearly"] as const;
type Result = { ok: true; data: any } | { ok: false; status: number; message: string };
const bad = (message: string, status = 400): Result => ({ ok: false, status, message });

const clean = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const cleanNotes = (v: unknown) => String(v ?? "").replace(/\r/g, "").trim().slice(0, 2000);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function parseTime(v: unknown): Date | null | "bad" {
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? "bad" : d;
}

// ---------------- Tasks ----------------
export function taskOut(d: Doc) {
  const p = String(d.data.priority || "none");
  return {
    id: d.id,
    text: String(d.data.text || ""),
    done: Boolean(d.data.done),
    deadline: typeof d.data.deadline === "string" ? d.data.deadline : null,
    has_time: d.data.has_time === false ? false : true, // Streamlit tasks always have a time
    priority: (PRIORITIES as readonly string[]).includes(p) ? p : "none",
    created_at: d.data.created_at || null,
    project_id: typeof d.data.project_id === "string" && d.data.project_id ? d.data.project_id : null, // 4.3w Pro: 📁 project
  };
}

export async function listTasks(db: Firestore, uid: string) {
  const docs = await db.query(`users/${uid}`, "tasks", { orderBy: [{ field: "created_at", direction: "ASCENDING" }], limit: 500 });
  return docs.map(taskOut);
}

function taskFields(body: Record<string, any>, partial: boolean): Record<string, any> | string {
  const f: Record<string, any> = {};
  if (!partial || "text" in body) {
    const text = clean(body.text, 200); // same 200-char cap as Streamlit
    if (!text) return "Give the task a name.";
    f.text = text;
  }
  if (!partial || "deadline" in body) {
    const dl = parseTime(body.deadline);
    if (dl === "bad") return "That due date doesn't look right.";
    f.deadline = dl;
  }
  if (!partial || "has_time" in body) f.has_time = body.has_time === false ? false : true;
  if (!partial || "priority" in body) {
    const p = String(body.priority || "none");
    if (!(PRIORITIES as readonly string[]).includes(p)) return "Unknown priority.";
    f.priority = p;
  }
  if (!partial || "done" in body) {
    f.done = Boolean(body.done);
    // 4.3w Pro Phase 3: when it was ticked, for the 📊 Weekly report ("done in the last 7 days"). Streamlit ignores it.
    f.done_at = f.done ? new Date() : null;
  }
  // 4.3w Pro Phase 2: the project a task belongs to. index.ts checks Pro + that the project exists first;
  // null/"" takes it out of its project. Only written when sent, so older tasks never get the field.
  if ("project_id" in body) {
    const pid = body.project_id;
    if (pid !== null && pid !== "" && !(typeof pid === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(pid))) return "Unknown project.";
    f.project_id = pid || null;
  }
  return f;
}

export async function createTask(db: Firestore, uid: string, body: Record<string, any>): Promise<Result> {
  const count = await db.count(`users/${uid}`, "tasks");
  if (count >= 500) return bad("You have 500 tasks — delete some finished ones first.", 409);
  const f = taskFields({ ...body, done: false }, false);
  if (typeof f === "string") return bad(f);
  const id = db.newId();
  const path = `users/${uid}/tasks/${id}`;
  await db.commit([{ update: { name: db.docName(path), fields: toFields(f) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at")] }]);
  const doc = await db.get(path);
  return { ok: true, data: doc ? taskOut(doc) : { id, ...f, created_at: new Date().toISOString() } };
}

export async function updateTask(db: Firestore, uid: string, id: string, body: Record<string, any>): Promise<Result> {
  const f = taskFields(body, true);
  if (typeof f === "string") return bad(f);
  const keys = Object.keys(f);
  if (!keys.length) return bad("Nothing to change.");
  const path = `users/${uid}/tasks/${id}`;
  try {
    await db.commit([{ update: { name: db.docName(path), fields: toFields(f) }, updateMask: { fieldPaths: keys }, currentDocument: { exists: true } }]);
  } catch {
    return bad("That task no longer exists.", 404);
  }
  const doc = await db.get(path);
  return doc ? { ok: true, data: taskOut(doc) } : bad("That task no longer exists.", 404);
}

export async function deleteTask(db: Firestore, uid: string, id: string) {
  await db.commit([{ delete: db.docName(`users/${uid}/tasks/${id}`) }]);
}

// ---------------- Events ----------------
export function eventOut(d: Doc) {
  const color = String(d.data.color || "pink");
  const repeat = String(d.data.repeat || "none");
  return {
    id: d.id,
    title: String(d.data.title || "(no title)"),
    all_day: Boolean(d.data.all_day),
    start: typeof d.data.start === "string" ? d.data.start : null, // timed events (UTC timestamps)
    end: typeof d.data.end === "string" ? d.data.end : null,
    start_date: typeof d.data.start_date === "string" ? d.data.start_date : null, // all-day (YYYY-MM-DD, inclusive)
    end_date: typeof d.data.end_date === "string" ? d.data.end_date : null,
    color: (COLORS as readonly string[]).includes(color) ? color : "pink",
    location: String(d.data.location || ""),
    notes: String(d.data.notes || ""),
    repeat: (REPEATS as readonly string[]).includes(repeat) ? repeat : "none",
  };
}

export async function listEvents(db: Firestore, uid: string) {
  const docs = await db.query(`users/${uid}`, "calendar_events", { limit: 1000 });
  return docs.map(eventOut);
}

function eventFields(body: Record<string, any>): Record<string, any> | string {
  const title = clean(body.title, 120);
  if (!title) return "Give the event a title.";
  const color = String(body.color || "pink");
  const repeat = String(body.repeat || "none");
  if (!(COLORS as readonly string[]).includes(color)) return "Unknown colour.";
  if (!(REPEATS as readonly string[]).includes(repeat)) return "Unknown repeat option.";
  const f: Record<string, any> = {
    title,
    color,
    repeat,
    location: clean(body.location, 200),
    notes: cleanNotes(body.notes),
    all_day: Boolean(body.all_day),
  };
  if (f.all_day) {
    const s = String(body.start_date || "");
    const e = String(body.end_date || s);
    if (!DATE_RE.test(s) || !DATE_RE.test(e)) return "Pick a date for the event.";
    if (e < s) return "The event can't end before it starts.";
    Object.assign(f, { start_date: s, end_date: e, start: null, end: null });
  } else {
    const s = parseTime(body.start);
    const e = parseTime(body.end);
    if (!(s instanceof Date) || !(e instanceof Date)) return "Pick a start and end time.";
    if (e.getTime() <= s.getTime()) return "The event has to end after it starts.";
    if (e.getTime() - s.getTime() > 31 * 86400_000) return "Events can be at most 31 days long.";
    Object.assign(f, { start: s, end: e, start_date: null, end_date: null });
  }
  return f;
}

export async function createEvent(db: Firestore, uid: string, body: Record<string, any>): Promise<Result> {
  const count = await db.count(`users/${uid}`, "calendar_events");
  if (count >= 1000) return bad("Your calendar is full (1,000 events). Delete some old ones first.", 409);
  const f = eventFields(body);
  if (typeof f === "string") return bad(f);
  const id = db.newId();
  const path = `users/${uid}/calendar_events/${id}`;
  await db.commit([
    { update: { name: db.docName(path), fields: toFields(f) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at"), serverTime("updated_at")] },
  ]);
  const doc = await db.get(path);
  return doc ? { ok: true, data: eventOut(doc) } : bad("Couldn't save the event.", 500);
}

export async function updateEvent(db: Firestore, uid: string, id: string, body: Record<string, any>): Promise<Result> {
  const f = eventFields(body);
  if (typeof f === "string") return bad(f);
  const path = `users/${uid}/calendar_events/${id}`;
  try {
    await db.commit([
      { update: { name: db.docName(path), fields: toFields(f) }, updateMask: { fieldPaths: Object.keys(f) }, currentDocument: { exists: true }, updateTransforms: [serverTime("updated_at")] },
    ]);
  } catch {
    return bad("That event no longer exists.", 404);
  }
  const doc = await db.get(path);
  return doc ? { ok: true, data: eventOut(doc) } : bad("That event no longer exists.", 404);
}

/** Danger Zone: deletes every calendar event of this user (only theirs). Returns how many. */
export async function deleteAllEvents(db: Firestore, uid: string): Promise<number> {
  let total = 0;
  for (let round = 0; round < 5; round++) {
    const docs = await db.query(`users/${uid}`, "calendar_events", { limit: 400, select: ["__name__"] });
    if (!docs.length) break;
    await db.commit(docs.map((d: any) => ({ delete: d.name })));
    total += docs.length;
    if (docs.length < 400) break;
  }
  return total;
}

export async function deleteEvent(db: Firestore, uid: string, id: string) {
  await db.commit([{ delete: db.docName(`users/${uid}/calendar_events/${id}`) }]);
}

// ---------------- Small read-only summary for Rosen's chat prompt ----------------
function validTz(tz: unknown): string {
  const t = String(tz || "");
  try {
    if (t) new Intl.DateTimeFormat("en-US", { timeZone: t });
    return t || "UTC";
  } catch {
    return "UTC";
  }
}
function ymdIn(d: Date, tz: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function addDaysYmd(ymd: string, n: number) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Up to 8 open tasks (soonest deadline first) + events in the next 7 days (max 8).
 * Capped at ~1,200 characters so it barely touches Groq's free-plan token budget.
 */
export async function plannerContext(db: Firestore, uid: string, tzRaw: unknown): Promise<string> {
  const tz = validTz(tzRaw);
  const [taskDocs, eventDocs] = await Promise.all([
    db.query(`users/${uid}`, "tasks", { limit: 300, select: ["text", "done", "deadline", "has_time"] }).catch(() => [] as Doc[]),
    db.query(`users/${uid}`, "calendar_events", { limit: 400, select: ["title", "all_day", "start", "end", "start_date", "end_date", "repeat"] }).catch(() => [] as Doc[]),
  ]);
  const now = new Date();
  const today = ymdIn(now, tz);
  const fmtDT = (iso: string, withTime: boolean) =>
    new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}) }).format(new Date(iso));
  const fmtD = (ymd: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(ymd + "T12:00:00Z"));

  const open = taskDocs
    .map((d) => d.data)
    .filter((t) => !t.done && String(t.text || "").trim())
    .sort((a, b) => (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity));
  const taskLines = open.slice(0, 8).map((t) => {
    const name = clean(t.text, 80).replace(/\[\[/g, "[ [");
    if (!t.deadline) return `- ${name}`;
    const overdue = Date.parse(t.deadline) < now.getTime() ? " (OVERDUE)" : "";
    return `- ${name} · due ${fmtDT(t.deadline, t.has_time !== false)}${overdue}`;
  });

  // Events in [today, today+7): expand simple repeats day by day (cheap: 7 days x a few hundred events at most).
  const items: { key: string; line: string }[] = [];
  for (const d of eventDocs) {
    const e = d.data;
    const title = clean(e.title, 80).replace(/\[\[/g, "[ [");
    const repeat = String(e.repeat || "none");
    const firstDay = e.all_day ? String(e.start_date || "") : e.start ? ymdIn(new Date(e.start), tz) : "";
    if (!DATE_RE.test(firstDay)) continue;
    for (let i = 0; i < 7; i++) {
      const day = addDaysYmd(today, i);
      if (day < firstDay) continue;
      const a = new Date(firstDay + "T12:00:00Z");
      const b = new Date(day + "T12:00:00Z");
      const hits =
        day === firstDay ||
        (repeat === "daily") ||
        (repeat === "weekly" && a.getUTCDay() === b.getUTCDay()) ||
        (repeat === "monthly" && a.getUTCDate() === b.getUTCDate()) ||
        (repeat === "yearly" && a.getUTCDate() === b.getUTCDate() && a.getUTCMonth() === b.getUTCMonth()) ||
        (repeat === "none" && e.all_day && e.end_date && day <= e.end_date);
      if (!hits) continue;
      let when = fmtD(day) + (e.all_day ? " (all day)" : "");
      if (!e.all_day && e.start) {
        const t = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(e.start));
        when = `${fmtD(day)} ${t}`;
      }
      const sortTime = e.all_day ? "00:00" : new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(e.start));
      items.push({ key: day + sortTime, line: `- ${title} · ${when}` });
      if (repeat === "none" && !e.all_day) break;
    }
  }
  const eventLines = items.sort((x, y) => x.key.localeCompare(y.key)).slice(0, 8).map((x) => x.line);

  if (!taskLines.length && !eventLines.length) return "";
  let p = `TASKS & CALENDAR (read-only, from Rosen's Tasks and Calendar pages; today is ${fmtD(today)}, timezone ${tz}):\n`;
  p += taskLines.length ? `Open tasks:\n${taskLines.join("\n")}\n` : "Open tasks: none\n";
  p += eventLines.length ? `Next 7 days:\n${eventLines.join("\n")}\n` : "Next 7 days: no events\n";
  p +=
    "Use this only when it's relevant. You can't change or tick off existing tasks or events from chat — " +
    "point the user to the ✅ Tasks or 📅 Calendar page. To suggest a NEW one, use a TASK or EVENT block (the user taps to add it).";
  return p.slice(0, 1400);
}
