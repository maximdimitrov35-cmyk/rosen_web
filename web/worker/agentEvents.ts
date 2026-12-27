// ⚡ Agents Phase 2 (27 Dec 2026): "Wake me when…" — events that make a 🧠 goal agent run straight away.
//
// Where events come from (only things the OWNER or a customer did — never an agent):
//   • reservation   — a customer sends a drop-off or pick-up request on the owner's /b/ page (worker/reservations.ts)
//   • task_added    — the owner adds a task on the website or with Telegram /task (worker/index.ts, worker/tgchat.ts)
//   • task_overdue  — queued when the owner adds / re-dates a task; fires at the deadline if the task is still open
//   • event_added   — the owner adds an event to their own calendar on the website (worker/index.ts)
//   • telegram      — the owner writes "/agent <name> …" to the Rosen bot (worker/tgchat.ts)
//   • page_change   — the 👀 watched page changed (checked by the */15 cron every AGENT_LIMITS.watchEveryMinutes)
//
// Anti-loop: an agent's own actions call the planner/calendar functions directly and never come through these
// hooks, and raiseAgentEvents refuses source "agent". Each agent: at most one event run per eventCooldownSeconds,
// at most eventRunsPerAgentPerDay event runs a day, and every event run also counts toward aiRunsPerDay.
//
// How it runs: the event is added to the agent doc (pending_triggers, capped) and due_at is pulled forward, so the
// cron picks it up as a backup; for Rosen-side events we also try to run it right away in ctx.waitUntil.
import { Firestore, toFields, type Doc, type Env } from "./firestore";
import { proState } from "./pro";
import { PRO_FIELD_LIST } from "../src/pro";
import {
  AGENT_LIMITS as AL,
  activePending,
  addPending,
  eventRunsOf,
  pendingOf,
  type AgentTrigger,
  type EventSource,
  type PendingTrigger,
} from "../src/agentCore";
import { localParts } from "../src/automations";

const AUTOMATIONS = "automations"; // same collection as worker/automations.ts (kept local to avoid an import cycle at load time)

export interface RawEvent {
  type: AgentTrigger;
  id: string;
  text: string;
  at?: number; // when it becomes active (default: now)
  times?: string[]; // ISO times (reservations) — written in each agent's own time zone
  when?: string; // ISO time (task deadline / event start) — written in each agent's own time zone
}

type Ctx = { waitUntil(p: Promise<unknown>): void } | null | undefined;

const ms = (v: unknown) => {
  const n = typeof v === "string" ? Date.parse(v) : v instanceof Date ? v.getTime() : NaN;
  return Number.isFinite(n) ? n : NaN;
};

/** Is this agent listening for this kind of event right now? */
export function listensTo(d: Record<string, any>, type: AgentTrigger): boolean {
  if (d.kind !== "agent" || d.enabled === false || d.status === "paused") return false;
  const triggers = Array.isArray(d.triggers) ? d.triggers : [];
  if (!triggers.includes(type)) return false;
  const tools = Array.isArray(d.tools) ? d.tools : [];
  if (type === "page_change") return tools.includes("watch") && typeof d.watch_url === "string" && !!d.watch_url;
  return true;
}

/** Earliest time an event run may start (cooldown after the last event run). */
export function cooldownUntil(d: Record<string, any>): number {
  const last = ms(d.last_event_at);
  return Number.isFinite(last) ? last + AL.eventCooldownSeconds * 1000 : 0;
}

/** When the 👀 page should next be checked for changes (page_change agents only). */
export function watchDueAt(d: Record<string, any>, now: number): number | null {
  if (!listensTo(d, "page_change")) return null;
  const last = ms(d.watch_checked_at);
  return Number.isFinite(last) ? last + AL.watchEveryMinutes * 60_000 : now;
}

/**
 * due_at for an agent: the earliest of its next scheduled run, its next waiting event (after the cooldown) and its
 * next 👀 page check. null = nothing to do (out of the cron queue).
 */
export function agentDueAt(d: Record<string, any>, nextSched: number | null, now: number): number | null {
  if (d.enabled === false || d.status === "paused") return null;
  const c: number[] = [];
  if (nextSched) c.push(nextSched);
  const triggers: string[] = Array.isArray(d.triggers) ? d.triggers : [];
  const waiting = pendingOf(d).filter((t) => triggers.includes(t.type));
  if (waiting.length) c.push(Math.max(Math.min(...waiting.map((t) => Date.parse(t.at))), cooldownUntil(d)));
  const w = watchDueAt(d, now);
  if (w !== null) c.push(w);
  return c.length ? Math.min(...c) : null;
}

function fmtWhen(iso: string | undefined, tz: string): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const p = localParts(t, tz);
  return ` · ${p.ymd} ${p.hm}`;
}

function fmtTimes(times: string[] | undefined, tz: string): string {
  if (!times?.length) return "";
  const f = (iso: string) => {
    const p = localParts(Date.parse(iso), tz);
    return `${p.ymd} ${p.hm}`;
  };
  return ` · suggested times (${tz}): ${times.filter((t) => Number.isFinite(Date.parse(t))).slice(0, 3).map(f).join(", ")}`;
}

/**
 * Adds events to every listening agent of this owner (Pro only; free users and guests: nothing happens).
 * Returns the ids of the agents that got the event. Never throws (an event must never break what the owner did).
 */
export async function raiseAgentEvents(db: Firestore, env: Env, uid: string, events: RawEvent[], o: { source: EventSource; now: number; ctx?: Ctx; only?: string }): Promise<string[]> {
  if (o.source === "agent") return []; // 🔁 an agent's own actions never wake agents
  if (!uid || !events.length) return [];
  try {
    const jobs = await db.query("", AUTOMATIONS, { where: { field: "uid", equals: uid }, limit: 50 });
    const targets = jobs.filter((j) => (!o.only || j.id === o.only) && events.some((e) => listensTo(j.data, e.type)));
    if (!targets.length) return [];
    const account = await db.get(`users/${uid}`, [...PRO_FIELD_LIST]).catch(() => null);
    if (!proState(account?.data).pro) return []; // 🔒 Pro-only, like everything agents do
    const woke: string[] = [];
    const runNow: string[] = [];
    for (const job of targets) {
      const r = await enqueue(db, job, events, o.now);
      if (r.ok) woke.push(job.id);
      if (r.ok && r.due !== null && r.due <= o.now) runNow.push(job.id);
    }
    if (o.ctx && runNow.length) {
      // One prompt run per request (an agent run can use most of a request's budget); the rest wait for the cron.
      o.ctx.waitUntil(runAgentEventNow(env, runNow[0], o.now).catch((e) => console.error("agent event run failed", String(e).slice(0, 160))));
    }
    return woke;
  } catch (err) {
    console.error("agent events failed", String(err).slice(0, 160));
    return [];
  }
}

async function enqueue(db: Firestore, job: Doc, events: RawEvent[], now: number): Promise<{ ok: boolean; due: number | null }> {
  let doc: Doc | null = job;
  for (let attempt = 0; attempt < 2 && doc; attempt++) {
    const d = doc.data;
    const tz = typeof d.tz === "string" && d.tz ? d.tz : "UTC";
    const day = localParts(now, tz).ymd;
    if (eventRunsOf(d, day) >= AL.eventRunsPerAgentPerDay) return { ok: false, due: null }; // today's event runs are used up
    let list = pendingOf(d);
    let added = 0;
    for (const e of events) {
      if (!listensTo(d, e.type)) continue;
      const at = new Date(e.at ?? now).toISOString();
      list = addPending(list, { type: e.type, id: e.id, text: e.text + fmtWhen(e.when, tz) + fmtTimes(e.times, tz), at } as PendingTrigger);
      added++;
    }
    if (!added) return { ok: false, due: null };
    const next = { ...d, pending_triggers: list };
    const nextSched = d.events_only === true || !d.next_run_at ? null : ms(d.next_run_at);
    let due = agentDueAt(next, Number.isFinite(nextSched as number) ? (nextSched as number) : null, now);
    const oldDue = ms(d.due_at);
    // attempts > 0 = a run holds it right now (the cron's lease): leave due_at alone, that run re-reads the events.
    if (Number(d.attempts || 0) > 0) due = Number.isFinite(oldDue) ? oldDue : due;
    else if (Number.isFinite(oldDue)) due = due === null ? oldDue : Math.min(oldDue, due);
    const fields: Record<string, any> = { pending_triggers: list as any };
    if (due !== null) fields.due_at = new Date(due);
    try {
      await db.commit([{ update: { name: doc.name, fields: toFields(fields) }, updateMask: { fieldPaths: Object.keys(fields) }, currentDocument: { updateTime: doc.updateTime } }]);
      return { ok: true, due };
    } catch {
      doc = await db.get(`${AUTOMATIONS}/${job.id}`).catch(() => null);
    }
  }
  return { ok: false, due: null };
}

/** Runs one agent right after an event (inside ctx.waitUntil). Same path as the cron (lease, Pro, moderation, caps). */
export async function runAgentEventNow(env: Env, id: string, now: number): Promise<string> {
  const db = new Firestore(env);
  const job = await db.get(`${AUTOMATIONS}/${id}`).catch(() => null);
  if (!job) return "gone";
  const due = ms(job.data.due_at);
  if (!Number.isFinite(due) || due > now) return "not_due"; // cooldown, or the cron holds it right now
  const { runOne } = await import("./automations");
  return runOne(db, env, job, now);
}

/** Keeps only events that still matter: ticked triggers, and task_overdue only if that task is still open and late. */
export async function liveEvents(db: Firestore, uid: string, d: Record<string, any>, now: number): Promise<PendingTrigger[]> {
  const triggers: string[] = Array.isArray(d.triggers) ? d.triggers : [];
  const active = activePending(pendingOf(d), now).filter((t) => triggers.includes(t.type));
  const out: PendingTrigger[] = [];
  for (const t of active) {
    if (t.type !== "task_overdue") {
      out.push(t);
      continue;
    }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(t.id)) continue;
    const task = await db.get(`users/${uid}/tasks/${t.id}`, ["done", "deadline"]).catch(() => null);
    const dl = ms(task?.data.deadline);
    if (task && task.data.done !== true && Number.isFinite(dl) && dl <= now) out.push(t);
  }
  return out;
}

/** What's left after a run used `used` (re-read from the doc, so events that arrived during the run stay). */
export function leftover(fresh: Record<string, any> | undefined, used: PendingTrigger[], now: number): PendingTrigger[] {
  const gone = new Set(used.map((t) => `${t.type}|${t.id}|${t.at}`));
  // also drop events that are already active but weren't used (stale overdue, unticked trigger)
  return pendingOf(fresh).filter((t) => !gone.has(`${t.type}|${t.id}|${t.at}`) && Date.parse(t.at) > now - 1);
}

const oneLine = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** task_added (new tasks) and task_overdue (at the deadline, if it's in the next 7 days) for a task the owner saved. */
export function taskEvents(t: Record<string, any> | null | undefined, added: boolean, now: number): RawEvent[] {
  if (!t || !t.id || t.done === true) return [];
  const dl = ms(t.deadline);
  const text = `"${oneLine(t.text, 160)}"${Number.isFinite(dl) ? " · due" : ""}`;
  const when = Number.isFinite(dl) ? new Date(dl).toISOString() : undefined;
  const out: RawEvent[] = [];
  if (added) out.push({ type: "task_added", id: String(t.id), text, when });
  if (Number.isFinite(dl) && dl > now && dl - now <= 7 * 86400_000) out.push({ type: "task_overdue", id: String(t.id), text, when, at: dl });
  return out;
}

/** event_added for an event the owner put on their own calendar. */
export function calendarEvent(e: Record<string, any>): RawEvent {
  const day = e?.all_day ? ` · ${oneLine(e.start_date, 10)} (all day)` : "";
  const start = !e?.all_day && Number.isFinite(ms(e?.start)) ? new Date(ms(e.start)).toISOString() : undefined;
  return { type: "event_added", id: String(e?.id || ""), when: start, text: `"${oneLine(e?.title, 120)}"${day}${e?.repeat && e.repeat !== "none" ? ` · repeats ${oneLine(e.repeat, 20)}` : ""}` };
}

/** reservation: what an agent may see about a new request — first name, device, service, how it gets there, the
 * customer's suggested times and spot. Never the email, phone, specs or issue text, and never anything to approve with. */
export function reservationEvent(req: Doc, kind: "dropoff" | "pickup"): RawEvent {
  const d = req.data;
  const first = oneLine(String(d.name || "").split(" ")[0], 30);
  const times = kind === "pickup" ? (Array.isArray(d.pickup?.times) ? d.pickup.times : []) : Array.isArray(d.times) ? d.times : [];
  const spot = oneLine(d.spot, 120);
  const text = `${kind === "pickup" ? "Pick-up" : "Drop-off"} request from ${first || "a customer"} · ${oneLine(d.device, 30)} · ${oneLine(d.service_name, 60)} · ${d.transport === "shipping" ? "shipping" : "meetup"}${spot ? ` · customer's suggested spot: ${spot}` : ""} · waiting for the owner's Approve`;
  return { type: "reservation", id: req.id, text, times: times.map(String).slice(0, 3) };
}
