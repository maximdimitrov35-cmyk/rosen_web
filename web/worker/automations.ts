// 4.3w Rosen Pro Phase 3 — 🤖 Automations (scheduled tasks, daily briefings, weekly reports).
//
// Storage: ONE top-level collection `automations/{id}` (not under users/{uid}) so the cron can find due jobs
// with a single query:  where due_at <= now  orderBy due_at  limit 3.
// That's a range filter + order on the SAME single field, which Firestore's automatic single-field index
// covers, so Max doesn't need to create any index. A job that shouldn't run (paused by the user, finished,
// missed) simply has no `due_at` field, and documents without the field never match the query.
// Listing a user's jobs is `where uid == …` (automatic index too).
//
// Routes (signed-in, after the moderation check in index.ts; the Worker reads users/{uid}.pro itself):
//   GET    /api/automations          everyone → { automations, limit, pro, runsPerDay }
//   POST   /api/automations          Pro      → { automation }   (max 5 per user)
//   PATCH  /api/automations/:id      pausing ({enabled:false}) = everyone; resuming / editing = Pro
//   DELETE /api/automations/:id      everyone
//   POST   /api/automations/:id/run  Pro      → ▶️ Run now (runAutomationNow): counts toward the daily runs, 60 s cooldown
// 📧 "Also email me the result" (email_result, off by default) is sent after a successful run: worker/automail.ts.
// 📨 "Also send to Discord / Telegram" (send_discord / send_telegram, off by default) right after it: worker/messaging.ts.
// The cron (`scheduled()` in index.ts, every 15 minutes) calls runDueAutomations().
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import { adminEmails } from "./auth";
import { proState } from "./pro";
import { PRO_FIELD_LIST } from "../src/pro";
import { MEMORY_DOC, memoryForChat } from "./memory";
import { plannerContext } from "./planner";
import { systemPrompt, searchSystemPrompt } from "./rosen";
import { runSearch, SearchError, type Source } from "./search";
import { AllFailed, chainFor, completeText } from "./ai"; // 🔀 provider mix
import { geocodeCity, weatherContext, weatherLine } from "./live";
import { emailResult, newMeter, type MailResult, type Meter } from "./automail";
import { MSG_FIELDS, sendToApps, type AppsResult } from "./messaging"; // 📨 Discord / Telegram
import { bump, bumpStats } from "./stats";
import { briefingStudyFor, studyFor, type StudyQuizOut } from "./studyauto"; // 📚 Study Hub Phase 4
import { appUrl } from "./automail";
import { deckQuizBlock } from "../src/studygen";
import { discordQuiz, emailQuizLine } from "../src/studyauto";
// 🧠 Agents Phase 1 (26 Dec 2026): kind "agent" lives in this same collection and queue; the engine is worker/agents.ts.
import { AGENT_ACCOUNT_FIELDS, agentFieldsFrom, agentOut, checkWatchedPage, deleteAgentExtras, ensureAgentChat, pruneLog, runAgent, usageOf, type AgentRun } from "./agents";
import { agentDueAt, cooldownUntil, liveEvents, watchDueAt } from "./agentEvents"; // ⚡ Agents Phase 2
import { eventRunsOf, pendingOf, type PendingTrigger } from "../src/agentCore";
import { AGENT_LIMITS } from "../src/agentCore";
import {
  AUTOMATION_LIMITS as L,
  AUTOMATION_KINDS,
  COUNTDOWN_DAYS,
  cleanAutomation,
  isStudyKind,
  computeBriefing,
  computeWeekly,
  isAutomationId,
  localParts,
  nextRun,
  type AutoCity,
  type Automation,
  type BLang,
  type PlainEvent,
  type PlainTask,
  type Schedule,
} from "../src/automations";

export const AUTOMATIONS = "automations";
export const AUTO_MODEL = "openai/gpt-oss-20b";
// 🧠 26 Dec 2026: Automations → Agents. A chat made before keeps its old title (nothing is renamed in Firestore).
export const AUTOMATIONS_CHAT_TITLE = "🤖 Agents";
const CHAT_TITLES: Record<BLang, string> = { en: "🤖 Agents", bg: "🤖 Агенти", fr: "🤖 Agents", ru: "🤖 Агенты" };
export const PRO_ONLY = "Agents are a Rosen Pro feature.";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });
const isLang = (v: unknown): v is BLang => v === "en" || v === "bg" || v === "fr" || v === "ru";

export function jobOut(d: Doc): Automation {
  const x = d.data;
  const s = (x.schedule || {}) as Schedule;
  const city = x.city && typeof x.city === "object" && Number.isFinite(x.city.lat) ? (x.city as AutoCity) : null;
  return {
    id: d.id,
    kind: AUTOMATION_KINDS.includes(x.kind) ? x.kind : "custom",
    title: String(x.title || ""),
    prompt: String(x.prompt || ""),
    schedule: { type: s.type || "daily", times: Array.isArray(s.times) ? s.times.map(String) : [], days: Array.isArray(s.days) ? s.days.map(Number) : [], date: s.date || null },
    tz: String(x.tz || "UTC"),
    city: city ? { name: String(city.name || ""), lat: Number(city.lat), lon: Number(city.lon) } : null,
    search: x.search === true,
    chat_id: typeof x.chat_id === "string" && x.chat_id ? x.chat_id : null,
    link: x.link && typeof x.link === "object" && x.link.id ? { kind: x.link.kind === "task" ? "task" : "event", id: String(x.link.id) } : null,
    enabled: x.enabled !== false,
    status: ["active", "paused", "done", "missed"].includes(x.status) ? x.status : "active",
    next_run_at: typeof x.next_run_at === "string" ? x.next_run_at : null,
    last_run_at: typeof x.last_run_at === "string" ? x.last_run_at : null,
    last_status: typeof x.last_status === "string" ? x.last_status : null,
    email_result: x.email_result === true,
    last_email_status: typeof x.last_email_status === "string" ? x.last_email_status : null,
    send_discord: x.send_discord === true,
    send_telegram: x.send_telegram === true,
    last_discord_status: typeof x.last_discord_status === "string" ? x.last_discord_status : null,
    last_telegram_status: typeof x.last_telegram_status === "string" ? x.last_telegram_status : null,
    deck_id: typeof x.deck_id === "string" && x.deck_id ? x.deck_id : null,
    days_before: Number.isInteger(x.days_before) && x.days_before >= COUNTDOWN_DAYS.min && x.days_before <= COUNTDOWN_DAYS.max ? x.days_before : COUNTDOWN_DAYS.default,
    ...(x.kind === "agent" ? { agent: agentOut(x) } : {}),
  };
}

export async function listJobs(db: Firestore, uid: string): Promise<Doc[]> {
  return db.query("", AUTOMATIONS, { where: { field: "uid", equals: uid }, limit: 50 });
}

/** The user's 🤖 Automations chat (made on first need). Doesn't need a free chat slot; it counts like any chat afterwards. */
export async function ensureAutomationsChat(db: Firestore, uid: string): Promise<string> {
  const found = await db.query(`users/${uid}`, "chats", { where: { field: "automations", equals: true }, select: ["title"], limit: 1 });
  if (found.length) return found[0].id;
  const id = db.newId();
  await db.commit([
    {
      update: {
        name: db.docName(`users/${uid}/chats/${id}`),
        fields: toFields({ title: AUTOMATIONS_CHAT_TITLE, title_i18n: { src: AUTOMATIONS_CHAT_TITLE, ...CHAT_TITLES }, next_sequence: 0, automations: true }),
      },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
    },
  ]);
  return id;
}

async function chatExists(db: Firestore, uid: string, id: string) {
  return Boolean(await db.get(`users/${uid}/chats/${id}`, ["title"]).catch(() => null));
}
async function linkExists(db: Firestore, uid: string, link: { kind: string; id: string }) {
  const col = link.kind === "task" ? "tasks" : "calendar_events";
  return Boolean(await db.get(`users/${uid}/${col}/${link.id}`, ["__name__"]).catch(() => null));
}

async function deckExists(db: Firestore, uid: string, id: string) {
  return Boolean(await db.get(`users/${uid}/study_decks/${id}`, ["name"]).catch(() => null));
}

/** Fields to (re)write from a cleaned input. due_at/next_run_at are set by the caller. */
async function fieldsFrom(input: ReturnType<typeof cleanAutomation> & { ok: true }, oldCity: AutoCity | null, lang: BLang): Promise<Record<string, any> | string> {
  const v = input.value;
  let city: AutoCity | null = null;
  if (v.city) {
    // Same typed name as before → keep the coordinates (no extra geocoding call).
    if (oldCity && (oldCity.name === v.city || oldCity.name.split(",")[0].trim().toLowerCase() === v.city.toLowerCase())) city = oldCity;
    else {
      city = await geocodeCity(v.city, lang);
      if (!city) return "Couldn't find that city. Try another spelling.";
    }
  }
  return {
    kind: v.kind,
    title: v.title,
    prompt: v.prompt,
    schedule: v.schedule as any,
    tz: v.tz,
    city: city as any,
    search: v.search,
    chat_id: v.chat_id,
    link: v.link as any,
    email_result: v.email_result,
    send_discord: v.send_discord,
    send_telegram: v.send_telegram,
    deck_id: v.deck_id,
    days_before: v.days_before,
  };
}

export async function handleAutomations(
  db: Firestore,
  user: { uid: string; email: string },
  method: string,
  sub: string,
  body: any,
  pro: boolean,
  lang: BLang = "en",
  now = Date.now(),
  rosenHost = "", // 🧠 agents may not call / watch Rosen itself
): Promise<Reply> {
  const uid = user.uid;
  if (sub === "" && method === "GET") {
    const docs = await listJobs(db, uid);
    return ok({ automations: docs.map(jobOut).sort((a, b) => a.title.localeCompare(b.title)), limit: L.jobs, pro, runsPerDay: L.runsPerDay, agentLimit: AGENT_LIMITS.agentsPerUser, agentRunsPerDay: AGENT_LIMITS.aiRunsPerDay });
  }
  if (sub === "" && method === "POST") {
    if (!pro) return no(PRO_ONLY, 403, { pro: true });
    const c = cleanAutomation(body);
    if (!c.ok) return no(c.message);
    const existing = await listJobs(db, uid);
    if (existing.length >= L.jobs) return no(`You can have up to ${L.jobs} agents.`, 409);
    let agentF: Record<string, any> | null = null;
    if (c.value.kind === "agent") {
      if (existing.filter((d) => d.data.kind === "agent").length >= AGENT_LIMITS.agentsPerUser) return no(`You can have up to ${AGENT_LIMITS.agentsPerUser} goal agents (🧠).`, 409);
      const a = agentFieldsFrom(body, null, rosenHost);
      if (typeof a === "string") return no(a);
      agentF = a;
    }
    if (c.value.chat_id && !(await chatExists(db, uid, c.value.chat_id))) return no("That chat no longer exists.", 404);
    if (c.value.link && !(await linkExists(db, uid, c.value.link))) return no("That calendar item no longer exists.", 404);
    if (c.value.deck_id && !(await deckExists(db, uid, c.value.deck_id))) return no("That deck no longer exists.", 404);
    const next = agentF?.events_only ? null : nextRun(c.value.schedule, c.value.tz, now); // ⚡ "only on events" = no schedule
    if (next === null && !agentF?.events_only) return no("That time has already passed.");
    const f = await fieldsFrom(c, null, lang);
    if (typeof f === "string") return no(f);
    if (agentF) {
      // An agent reports in its own chat ("🧠 <name>"), made now so it shows up straight away.
      f.chat_id = await ensureAgentChat(db, uid, c.value.title, lang);
      Object.assign(f, agentF, { agent_memory: "", search: false, email_result: false });
    } else if (!c.value.chat_id) await ensureAutomationsChat(db, uid);
    const id = db.newId();
    const fields: Record<string, any> = { ...f, uid, email: String(user.email || "").toLowerCase(), enabled: true, status: "active", attempts: 0, next_run_at: next ? new Date(next).toISOString() : null, last_status: null, last_run_at: null };
    const due = agentF ? agentDueAt({ ...fields, kind: "agent" }, next, now) : next;
    if (due !== null) fields.due_at = new Date(due);
    await db.commit([
      { update: { name: db.docName(`${AUTOMATIONS}/${id}`), fields: toFields(fields as any) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at"), serverTime("updated_at")] },
    ]);
    const doc = await db.get(`${AUTOMATIONS}/${id}`);
    return ok({ automation: doc ? jobOut(doc) : null });
  }
  const m = sub.match(/^\/([A-Za-z0-9_-]{1,64})$/);
  if (!m || !isAutomationId(m[1])) return no("Not found", 404);
  const path = `${AUTOMATIONS}/${m[1]}`;
  const doc = await db.get(path);
  if (!doc || doc.data.uid !== uid) return no("That automation no longer exists.", 404);
  if (method === "DELETE") {
    await db.commit([{ delete: doc.name }]);
    if (doc.data.kind === "agent") await deleteAgentExtras(db, uid, doc.id);
    return ok({ ok: true });
  }
  if (method !== "PATCH") return no("Not found", 404);
  const keys = Object.keys(body || {});
  // Pause: always allowed (also without Pro). It just leaves the queue; nothing is deleted.
  if (keys.length === 1 && body.enabled === false) {
    await db.commit([
      {
        update: { name: doc.name, fields: toFields({ enabled: false, status: "paused" }) },
        updateMask: { fieldPaths: ["enabled", "status", "due_at"] }, // due_at in the mask but not in fields → removed
        currentDocument: { exists: true },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
    return ok({ automation: jobOut((await db.get(path))!) });
  }
  if (!pro) return no(PRO_ONLY, 403, { pro: true });
  const old = jobOut(doc);
  let fields: Record<string, any> = {};
  let schedule = old.schedule;
  let tz = old.tz;
  if (keys.length === 1 && body.enabled === true) {
    // Resume as it was.
  } else {
    const c = cleanAutomation({ ...old, city: old.city?.name || "", ...body });
    if (!c.ok) return no(c.message);
    if ((old.kind === "agent") !== (c.value.kind === "agent")) return no("Make a new agent instead.");
    if (c.value.chat_id && c.value.chat_id !== old.chat_id && !(await chatExists(db, uid, c.value.chat_id))) return no("That chat no longer exists.", 404);
    if (c.value.link && c.value.link.id !== old.link?.id && !(await linkExists(db, uid, c.value.link))) return no("That calendar item no longer exists.", 404);
    if (c.value.deck_id && c.value.deck_id !== old.deck_id && !(await deckExists(db, uid, c.value.deck_id))) return no("That deck no longer exists.", 404);
    const f = await fieldsFrom(c, old.city, lang);
    if (typeof f === "string") return no(f);
    fields = f;
    schedule = c.value.schedule;
    tz = c.value.tz;
    if (old.kind === "agent") {
      const a = agentFieldsFrom(body, doc.data, rosenHost);
      if (typeof a === "string") return no(a);
      Object.assign(fields, a, { chat_id: old.chat_id, search: false, email_result: false, agent_sig: null }); // edited → next run decides again
    } else if (!c.value.chat_id) await ensureAutomationsChat(db, uid);
  }
  if (old.kind === "agent") {
    // ⚡ agents: schedule optional ("only on events"); due_at = next run, next waiting event or next 👀 check
    const merged: Record<string, any> = { ...doc.data, ...fields, enabled: true, status: "active" };
    const next = merged.events_only === true ? null : nextRun(schedule, tz, now);
    if (next === null && merged.events_only !== true) return no("That time has already passed.");
    fields = { ...fields, enabled: true, status: "active", attempts: 0, next_run_at: next ? new Date(next).toISOString() : null };
    const due = agentDueAt({ ...merged, ...fields }, next, now);
    if (user.email) fields.email = String(user.email).toLowerCase();
    const mask = [...Object.keys(fields), "due_at"]; // due_at in the mask but not in fields → removed
    if (due !== null) fields.due_at = new Date(due);
    await db.commit([{ update: { name: doc.name, fields: toFields(fields as any) }, updateMask: { fieldPaths: [...new Set(mask)] }, currentDocument: { exists: true }, updateTransforms: [serverTime("updated_at")] }]);
    return ok({ automation: jobOut((await db.get(path))!) });
  }
  const next = nextRun(schedule, tz, now);
  if (next === null) return no("That time has already passed.");
  fields = { ...fields, enabled: true, status: "active", attempts: 0, due_at: new Date(next), next_run_at: new Date(next).toISOString() };
  if (user.email) fields.email = String(user.email).toLowerCase(); // 📧 result emails go to the current sign-in email
  await db.commit([
    { update: { name: doc.name, fields: toFields(fields as any) }, updateMask: { fieldPaths: Object.keys(fields) }, currentDocument: { exists: true }, updateTransforms: [serverTime("updated_at")] },
  ]);
  return ok({ automation: jobOut((await db.get(path))!) });
}

// ---------------------------------------------------------------------------------------------------
// The cron side.

export interface TickResult {
  picked: number;
  results: { id: string; outcome: string }[];
  busy: boolean;
}

type Groq = { text: string } | { busy: true } | { error: string };

async function groqText(env: Env, messages: { role: string; content: string }[], maxTokens: number, meter?: Meter): Promise<Groq> {
  // 🔀 Background chain: Gemma 4 → Flash-Lite → Groq gpt-oss-20b (worker/ai.ts). Name kept so callers don't change.
  try {
    const r = await completeText(env, chainFor("background"), messages, { maxTokens, temperature: 0.7 });
    if (meter && r.model.provider === "groq") meter.tokens += Number(r.data?.usage?.total_tokens) || 0; // admin stats (groq_tokens)
    return { text: r.text };
  } catch (err) {
    if (err instanceof AllFailed) return err.status === 429 ? { busy: true } : { error: `AI ${err.status}` };
    return { error: String(err).slice(0, 120) };
  }
}

/** Saves Rosen's result as an assistant message and marks the chat unread (same shape as index.ts saveMessage). */
async function postMessage(db: Firestore, chatPath: string, content: string, jobId: string, sources: Source[] = [], studyQuiz?: StudyQuizOut) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const chat = await db.get(chatPath);
    if (!chat) throw new Error("Chat not found");
    const sequence = Number(chat.data.next_sequence || 0);
    try {
      await db.commit([
        {
          update: {
            name: db.docName(`${chatPath}/messages/${db.newId()}`),
            fields: toFields({ role: "assistant", content, sequence, type: "text", image: null, timing: null, sources: sources.map((s) => ({ url: s.url, title: s.title })), attachment_count: 0, automation_id: jobId, ...(studyQuiz ? { study_quiz: { deck_id: studyQuiz.deck_id, items: studyQuiz.items, recorded: [] } } : {}) } as any),
          },
          currentDocument: { exists: false },
          updateTransforms: [serverTime("created_at")],
        },
        {
          update: { name: chat.name, fields: toFields({ next_sequence: sequence + 1, unread: true }) },
          updateMask: { fieldPaths: ["next_sequence", "unread"] },
          currentDocument: { updateTime: chat.updateTime },
          updateTransforms: [serverTime("updated_at")],
        },
      ]);
      return;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
}

function moderationBlocked(d: Record<string, any> | undefined, now: number): boolean {
  const status = String(d?.status || "active").toLowerCase();
  if (status === "banned") return true;
  if (status === "suspended") {
    const exp = d?.expires_at ? Date.parse(d.expires_at) : NaN;
    return !(Number.isFinite(exp) && exp <= now); // an expired suspension is lifted by the next sign-in; here it just doesn't block
  }
  return false;
}

const AUTOMATION_NOTE =
  "AUTOMATION: This reply was requested by a scheduled automation the user set up earlier; nobody is waiting live. " +
  "Do exactly what the automation asks, write the result directly (no greeting, no questions back), keep it short and useful. " +
  "Don't use interactive blocks.";

/** Writes the end state of one run: next occurrence back in the queue, or out of the queue when finished. */
type More = { jobFields?: Record<string, any>; userFields?: Record<string, any>; writes?: any[] };
async function finish(db: Firestore, job: Doc, j: Automation, occurrence: number, now: number, lastStatus: string, ran: boolean, usage?: { uid: string; day: string; runs: number }, more: More = {}) {
  if (job.data.kind === "agent") return finishAgent(db, job, j, occurrence, now, lastStatus, ran, more);
  const next = j.schedule.type === "once" ? null : nextRun(j.schedule, j.tz, Math.max(now, occurrence));
  const fields: Record<string, any> = {
    last_status: lastStatus,
    attempts: 0,
    next_run_at: next ? new Date(next).toISOString() : null,
    status: next ? "active" : ["ok", "nothing", "unchanged"].includes(lastStatus) ? "done" : "missed",
  };
  if (next) fields.due_at = new Date(next);
  if (ran) fields.last_run_at = new Date(now).toISOString();
  Object.assign(fields, more.jobFields || {});
  const userFields = usage ? { auto_day: usage.day, auto_runs: usage.runs, ...(more.userFields || {}) } : { ...(more.userFields || {}) }; // 🧠 agents: their own counters only
  await db.commit([
    {
      update: { name: job.name, fields: toFields(fields as any) },
      updateMask: { fieldPaths: [...Object.keys(fields), ...(next ? [] : ["due_at"])] },
      currentDocument: { exists: true },
      updateTransforms: [serverTime("updated_at")],
    },
    // The per-user daily run counter rides in the same commit (one request instead of two).
    ...(Object.keys(userFields).length ? [{ update: { name: db.docName(`users/${String(job.data.uid)}`), fields: toFields(userFields) }, updateMask: { fieldPaths: Object.keys(userFields) } }] : []),
    ...(more.writes || []), // 📧 app-wide email counter
  ]);
}

/** One due job. Returns the outcome (ok | busy | missed | paused_pro | paused_moderation | daily_cap | gone | taken | error). */
export async function runOne(db: Firestore, env: Env, job: Doc, now: number, meter: Meter = newMeter()): Promise<string> {
  const j = jobOut(job);
  const uid = String(job.data.uid || "");
  const occurrence = Date.parse(j.next_run_at || job.data.due_at || "") || now;
  const attempts = Number(job.data.attempts || 0);
  // Claim it first (another cron run can't pick it up for 10 minutes). The try counter goes up now, so a run
  // that crashes halfway is also given up after 3 tries.
  try {
    await db.commit([
      {
        update: { name: job.name, fields: toFields({ due_at: new Date(now + L.leaseMinutes * 60_000), attempts: attempts + 1 }) },
        updateMask: { fieldPaths: ["due_at", "attempts"] },
        currentDocument: { updateTime: job.updateTime },
      },
    ]);
  } catch {
    return "taken";
  }
  const claimed = job;
  if (!uid || j.enabled === false || attempts >= L.maxAttempts) {
    await finish(db, claimed, j, occurrence, now, "missed", false);
    return "missed";
  }
  if (now - occurrence > L.staleHours * 3600_000) {
    await finish(db, claimed, j, occurrence, now, "missed", false);
    return "missed";
  }
  const [account, moderation] = await Promise.all([
    db.get(`users/${uid}`, [...PRO_FIELD_LIST, ...ACCOUNT_FIELDS]).catch(() => null),
    db.get(`user_moderation/${uid}`).catch(() => null),
  ]);
  if (moderationBlocked(moderation?.data, now)) {
    await finish(db, claimed, j, occurrence, now, "paused_moderation", false);
    return "paused_moderation";
  }
  if (!proState(account?.data).pro) {
    await finish(db, claimed, j, occurrence, now, "paused_pro", false);
    return "paused_pro";
  }
  const day = localParts(now, j.tz).ymd;
  if (j.kind === "agent") return runAgentJob(db, env, claimed, j, uid, occurrence, now, account?.data, attempts + 1 >= L.maxAttempts, meter);
  const runsToday = account?.data?.auto_day === day ? Number(account?.data?.auto_runs || 0) : 0;
  if (runsToday >= L.runsPerDay) {
    await finish(db, claimed, j, occurrence, now, "daily_cap", false);
    return "daily_cap";
  }
  if (j.link && !(await linkExists(db, uid, j.link))) {
    await finish(db, claimed, j, occurrence, now, "gone", false);
    return "gone";
  }
  const lang: BLang = isLang(account?.data?.ui_language) ? account!.data.ui_language : "en";
  const lastTry = attempts + 1 >= L.maxAttempts;

  const r = await produce(db, env, job, j, uid, now, lang, lastTry, meter);
  if ("skip" in r) {
    // 📚 Nothing to send today (⏳ exam still far away, deck deleted…): not counted as a run, no message.
    await finish(db, claimed, j, occurrence, now, r.skip === "gone" ? "gone" : "skipped", false);
    return "skipped";
  }
  if ("busy" in r) {
    // Groq's shared allowance is used up right now: try again next tick, give up after 3 ticks.
    if (lastTry) {
      await finish(db, claimed, j, occurrence, now, "busy", false);
      return "missed";
    }
    await db.commit([
      { update: { name: claimed.name, fields: toFields({ due_at: new Date(now), last_status: "busy" }) }, updateMask: { fieldPaths: ["due_at", "last_status"] } },
    ]);
    return "busy";
  }
  if ("error" in r) {
    console.error("Automation failed", job.id, r.error);
    await finish(db, claimed, j, occurrence, now, "error", false);
    return "error";
  }
  const { mail, apps } = await deliver(db, env, job, j, uid, String(job.data.email || ""), r.text, r.sources, lang, day, account?.data, now, meter, r.quiz);
  await finish(db, claimed, j, occurrence, now, "ok", true, { uid, day, runs: runsToday + 1 }, mailMore(mail, apps));
  return "ok";
}

const ACCOUNT_FIELDS = [...new Set(["ui_language", "auto_day", "auto_runs", "auto_mail_day", "auto_mails", ...MSG_FIELDS, ...AGENT_ACCOUNT_FIELDS])];

/** 🧠 One due agent (cron, or ⚡ right after an event). Its runs have their own daily cap; a scheduled run where nothing
 * changed is skipped and not counted. ⚡ Phase 2: the agent may be due because of a waiting event or a 👀 page check
 * instead of its schedule — then the schedule (next_run_at) stays as it is. */
async function runAgentJob(db: Firestore, env: Env, job: Doc, j: Automation, uid: string, occurrence: number, now: number, account: Record<string, any> | undefined, lastTry: boolean, meter: Meter): Promise<string> {
  const lang: BLang = isLang(account?.ui_language) ? account!.ui_language : "en";
  const day = localParts(now, j.tz).ymd;
  const d = job.data;
  const nr = Date.parse(j.next_run_at || "");
  const schedDue = d.events_only !== true && Number.isFinite(nr) && nr <= now;
  const usage = usageOf(account, day);
  const spend = { n: 4, max: AGENT_LIMITS.subrequests };
  const extra: Record<string, any> = {};
  let events = await liveEvents(db, uid, d, now);
  // 👀 between runs: a cheap page check (no AI). A change becomes a ⚡ page_change event.
  const w = watchDueAt(d, now);
  if (!schedDue && !events.length && w !== null && w <= now) {
    const r = await checkWatchedPage(env, { url: String(d.watch_url || ""), before: typeof d.watch_hash === "string" ? d.watch_hash : null, usage, spend });
    extra.watch_checked_at = new Date(now).toISOString();
    if (r.hash && typeof d.watch_hash !== "string") extra.watch_hash = r.hash; // first look: nothing to compare with yet
    if (r.changed) events = [{ type: "page_change", id: "page", text: `${String(d.watch_url).slice(0, 200)} changed since the last check`, at: new Date(now).toISOString() }];
    if (!r.changed) {
      await finishAgent(db, job, j, occurrence, now, "", false, { jobFields: extra, userFields: r.checked ? { agent_usage: { ...usage } } : {} });
      return "idle";
    }
  }
  if (!schedDue && !events.length) {
    await finishAgent(db, job, j, occurrence, now, "", false, { jobFields: extra });
    return "idle";
  }
  const eventRun = events.length > 0 && !schedDue;
  if (eventRun) {
    const until = cooldownUntil(d);
    if (now < until) {
      // ⏳ cooldown: wait (events stay queued and are handled together)
      await db.commit([{ update: { name: job.name, fields: toFields({ due_at: new Date(until), attempts: 0, ...extra }) }, updateMask: { fieldPaths: ["due_at", "attempts", ...Object.keys(extra)] } }]);
      return "cooldown";
    }
    if (eventRunsOf(d, day) >= AGENT_LIMITS.eventRunsPerAgentPerDay) {
      await finishAgent(db, job, j, occurrence, now, "", false, { jobFields: extra }); // today's event runs are used up: events dropped
      return "event_cap";
    }
  }
  let r: AgentRun;
  try {
    r = await runAgent({ db, env, uid, email: String(d.email || ""), job: j, raw: d, account, lang, now, usage, msgCount: { d: 0, t: 0 }, globalMail: { sent: meter.globalSent ?? null, add: 0 }, spend, manual: false, events });
  } catch (err) {
    console.error("Agent run failed", job.id, String(err).slice(0, 200));
    await finish(db, job, j, occurrence, now, "error", false, undefined, { jobFields: { ...extra, ...(eventRun ? { last_event_at: new Date(now).toISOString() } : {}) } });
    return "error";
  }
  if (r.status === "busy" && !lastTry) {
    await db.commit([{ update: { name: job.name, fields: toFields({ due_at: new Date(now), last_status: "busy", ...r.userFields }) }, updateMask: { fieldPaths: ["due_at", "last_status"] } }]);
    return "busy";
  }
  const ran = r.status === "ok" || r.status === "nothing";
  const evFields = eventRun && r.status !== "agent_cap" ? { last_event_at: new Date(now).toISOString(), event_runs: { day, n: eventRunsOf(d, day) + 1 } } : {};
  await finish(db, job, j, occurrence, now, r.status === "busy" ? "busy" : r.status, ran, undefined, { jobFields: { ...extra, ...r.jobFields, ...evFields }, userFields: r.userFields, writes: r.writes });
  if (r.logId) await pruneLog(db, job.id);
  if (r.status === "ok") meter.runs++;
  return r.status === "busy" ? "missed" : r.status;
}

/**
 * ⚡ The end state of an agent run (or a check that didn't run). The schedule moves on only when its time had come;
 * events that were waiting at `now` are used up (new ones that arrived during the run stay); due_at = the earliest of
 * the next scheduled run, the next waiting event and the next 👀 check. lastStatus "" = keep the shown last status.
 */
export function agentQueueFields(data: Record<string, any>, j: Automation, freshPending: PendingTrigger[], occurrence: number, now: number, lastStatus: string, jobFields: Record<string, any> = {}): { fields: Record<string, any>; remove: string[] } {
  const nr = Date.parse(j.next_run_at || "");
  const evOnly = data.events_only === true;
  const schedDue = !evOnly && Number.isFinite(nr) && nr <= now;
  const next = evOnly ? null : schedDue ? (j.schedule.type === "once" ? null : nextRun(j.schedule, j.tz, Math.max(now, occurrence))) : Number.isFinite(nr) ? nr : null;
  const listening = Array.isArray(data.triggers) && data.triggers.length > 0;
  const pending = freshPending.filter((t) => Date.parse(t.at) > now);
  const fields: Record<string, any> = {
    attempts: 0,
    next_run_at: next ? new Date(next).toISOString() : null,
    status: next || listening ? "active" : ["ok", "nothing", "unchanged", ""].includes(lastStatus) ? "done" : "missed",
    pending_triggers: pending as any,
    ...jobFields,
  };
  if (lastStatus) fields.last_status = lastStatus;
  // a page_change agent that couldn't run still waits a full check interval (no tight retry loop)
  if (listening && data.triggers.includes("page_change") && !fields.watch_checked_at && !["ok", "nothing", "unchanged"].includes(lastStatus)) fields.watch_checked_at = new Date(now).toISOString();
  const due = agentDueAt({ ...data, ...fields }, next, now);
  if (due !== null) fields.due_at = new Date(due);
  return { fields, remove: due === null ? ["due_at"] : [] };
}

async function finishAgent(db: Firestore, job: Doc, j: Automation, occurrence: number, now: number, lastStatus: string, ran: boolean, more: More = {}) {
  const fresh = await db.get(job.name.split("/documents/")[1], ["pending_triggers"]).catch(() => null); // events that came in during the run stay
  const { fields, remove } = agentQueueFields(job.data, j, pendingOf(fresh?.data || job.data), occurrence, now, lastStatus, more.jobFields || {});
  if (ran) fields.last_run_at = new Date(now).toISOString();
  const userFields = { ...(more.userFields || {}) };
  await db.commit([
    { update: { name: job.name, fields: toFields(fields as any) }, updateMask: { fieldPaths: [...Object.keys(fields), ...remove] }, currentDocument: { exists: true }, updateTransforms: [serverTime("updated_at")] },
    ...(Object.keys(userFields).length ? [{ update: { name: db.docName(`users/${String(job.data.uid)}`), fields: toFields(userFields) }, updateMask: { fieldPaths: Object.keys(userFields) } }] : []),
    ...(more.writes || []),
  ]);
}

const mailMore = (mail: MailResult, apps?: AppsResult): More => ({
  jobFields: { ...(mail.status ? { last_email_status: mail.status } : {}), ...(apps?.jobFields || {}) },
  userFields: { ...mail.userFields, ...(apps?.userFields || {}) },
  writes: mail.writes,
});

/** Makes the result text (no writes). Shared by the cron and ▶️ Run now. */
type Produced = { text: string; sources: Source[]; quiz?: StudyQuizOut } | { busy: true } | { error: string } | { skip: string };
async function produce(db: Firestore, env: Env, job: Doc, j: Automation, uid: string, now: number, lang: BLang, lastTry: boolean, meter: Meter): Promise<Produced> {
  if (isStudyKind(j.kind)) {
    // 📚 Phase 4: made by code from the decks (no AI call, so Groq being busy never delays these).
    try {
      const r = await studyFor(db, uid, j, now, lang);
      if ("skip" in r) return r;
      const extra = j.prompt ? `\n\n_${j.prompt.replace(/[_*\[\]]/g, "").slice(0, 300)}_` : "";
      return { text: r.text + extra, sources: [], quiz: r.quiz };
    } catch (err) {
      return { error: String(err).slice(0, 120) };
    }
  }
  if (j.kind === "briefing" || j.kind === "weekly") {
    const r = await briefingFor(db, env, uid, j, now, lang, lastTry, meter);
    return "busy" in r ? r : { text: r.text, sources: [] };
  }
  const isAdmin = adminEmails(env).includes(String(job.data.email || "").toLowerCase());
  return customFor(db, env, uid, j, isAdmin, meter);
}

/** Posts the result in the chosen chat (or the 🤖 Automations chat), then emails it when that's on. Shared by the cron and ▶️ Run now. */
async function deliver(
  db: Firestore,
  env: Env,
  job: Doc,
  j: Automation,
  uid: string,
  to: string,
  content: string,
  sources: Source[],
  lang: BLang,
  day: string,
  account: Record<string, any> | undefined,
  now: number,
  meter: Meter,
  quiz?: StudyQuizOut,
): Promise<{ target: string; mail: MailResult; apps: AppsResult }> {
  const heading = j.kind === "custom" ? `🤖 **${j.title.replace(/\*/g, "")}**\n\n` : "";
  // 📚 Daily study reminder: in Rosen chat the mini quiz is the normal quiz block (the reply's ONLY block, so "b0" —
  // answers are recorded into the deck exactly like "Quiz me on <deck>").
  const chatText = quiz ? `${content}\n\n${deckQuizBlock({ title: `📚 ${quiz.deck.slice(0, 100)}`, questions: quiz.questions, items: quiz.items })}` : content;
  // The chosen chat, or the 🤖 Automations chat (also when the chosen chat was deleted meanwhile).
  let target = j.chat_id || (await ensureAutomationsChat(db, uid));
  try {
    await postMessage(db, `users/${uid}/chats/${target}`, heading + chatText, job.id, sources, quiz);
  } catch (err) {
    if (!j.chat_id || !String(err).includes("Chat not found")) throw err;
    target = await ensureAutomationsChat(db, uid);
    await postMessage(db, `users/${uid}/chats/${target}`, heading + chatText, job.id, sources, quiz);
  }
  meter.runs++;
  // The result is in the chat now; the email is extra and can't fail the run. 📚 Email gets a link back to the quiz.
  const mailContent = quiz ? `${content}\n\n${emailQuizLine(lang, quiz.questions.length, appUrl(env))}` : content;
  const mail = await emailResult(db, env, { job: j, to, content: mailContent, sources, lang, day, account, now, meter });
  // 📨 Discord / Telegram: also extra, also can't fail the run.
  let apps: AppsResult = { discord: null, telegram: null, jobFields: {}, userFields: {}, sent: 0 };
  try {
    const spend = { calls: meter.appCalls || 0 }; // one budget for the whole tick
    try {
      apps = await sendToApps(
        env,
        {
          job: j,
          account,
          content,
          sources,
          lang,
          now,
          // 📚 Discord can't take button input → answers in ||spoilers|| + a link; Telegram → inline buttons (one message).
          ...(quiz ? { discordContent: `${content}\n\n${discordQuiz(lang, quiz.deck, quiz.questions, appUrl(env))}`, studyQuiz: { ...quiz, uid, header: j.title, summary: content, tz: j.tz } } : {}),
        },
        spend,
        db,
      );
    } finally {
      meter.appCalls = spend.calls;
    }
  } catch (err) {
    console.error("Automation messaging failed", job.id, String(err).slice(0, 120));
  }
  meter.apps = (meter.apps || 0) + apps.sent;
  return { target, mail, apps };
}

async function customFor(db: Firestore, env: Env, uid: string, j: Automation, isAdmin: boolean, meter: Meter): Promise<{ text: string; sources: Source[] } | { busy: true } | { error: string }> {
  if (j.search) {
    try {
      const system = searchSystemPrompt({ isAdmin, alreadyChatting: true, tz: j.tz }) + "\n\n" + AUTOMATION_NOTE;
      const r = await runSearch(env, [{ role: "system", content: system }, { role: "user", content: j.prompt }]);
      return { text: r.text, sources: r.sources };
    } catch (err) {
      if (err instanceof SearchError && err.rateLimited) return { busy: true };
      return { error: err instanceof SearchError ? err.detail : String(err).slice(0, 120) };
    }
  }
  const [memoryDoc, planner, live] = await Promise.all([
    db.get(MEMORY_DOC(uid), ["items", "paused"]).catch(() => null),
    plannerContext(db, uid, j.tz).catch(() => ""),
    j.city ? weatherContext({ lat: j.city.lat, lon: j.city.lon }, j.prompt).then((w) => w.replace("the user's approximate location (from their browser)", j.city!.name)) : Promise.resolve(undefined),
  ]);
  const system = systemPrompt({ isAdmin, alreadyChatting: true, memory: memoryForChat(memoryDoc?.data, 30), planner, live }) + "\n\n" + AUTOMATION_NOTE;
  const r = await groqText(env, [{ role: "system", content: system }, { role: "user", content: j.prompt }], 1200, meter);
  return "text" in r ? { text: r.text, sources: [] } : r;
}

const SUMMARY_LANG: Record<BLang, string> = { en: "English", bg: "Bulgarian", fr: "French", ru: "Russian" };

/** Briefing / weekly report: lists made by code, plus 1–2 sentences from gpt-oss-20b. If Groq is busy on the last try, it's sent without the summary. */
/** 💬 Shared by the ☀️ briefing and Telegram's /today: the user's tasks + calendar events (incl. accepted invites), as plain data. */
export async function loadPlainPlanner(db: Firestore, uid: string): Promise<{ tasks: PlainTask[]; events: PlainEvent[] }> {
  const [taskDocs, eventDocs] = await Promise.all([
    db.query(`users/${uid}`, "tasks", { limit: 300, select: ["text", "done", "deadline", "has_time", "done_at"] }).catch(() => [] as Doc[]),
    db.query(`users/${uid}`, "calendar_events", { limit: 400, select: ["title", "all_day", "start", "end", "start_date", "end_date", "repeat", "repeat_interval", "repeat_days", "repeat_monthly", "repeat_end", "repeat_until", "repeat_count", "exdates"] }).catch(() => [] as Doc[]),
  ]);
  const tasks: PlainTask[] = taskDocs.map((d) => ({ text: String(d.data.text || ""), done: Boolean(d.data.done), deadline: typeof d.data.deadline === "string" ? d.data.deadline : null, has_time: d.data.has_time !== false, done_at: typeof d.data.done_at === "string" ? d.data.done_at : null }));
  const events: PlainEvent[] = eventDocs.map((d) => ({ title: String(d.data.title || ""), all_day: Boolean(d.data.all_day), start: typeof d.data.start === "string" ? d.data.start : null, start_date: d.data.start_date || null, end_date: d.data.end_date || null, repeat: String(d.data.repeat || "none"), repeat_interval: d.data.repeat_interval, repeat_days: d.data.repeat_days ?? null, repeat_monthly: d.data.repeat_monthly ?? null, repeat_end: d.data.repeat_end, repeat_until: d.data.repeat_until ?? null, repeat_count: d.data.repeat_count ?? null, exdates: Array.isArray(d.data.exdates) ? d.data.exdates : [] }));
  // Events other people invited this user to belong in the briefing too (not declined ones).
  try {
    const invites = await db.query("", "calendar_invites", { where: { field: "members", op: "ARRAY_CONTAINS", value: uid }, limit: 100 });
    for (const inv of invites) {
      const me = (Array.isArray(inv.data.guests) ? inv.data.guests : []).find((g: any) => g?.uid === uid);
      if (!me || me.removed || me.status === "declined") continue;
      const doc = await db.get(`users/${inv.data.owner_uid}/calendar_events/${inv.data.event_id}`).catch(() => null);
      if (doc) events.push({ title: String(doc.data.title || ""), all_day: Boolean(doc.data.all_day), start: typeof doc.data.start === "string" ? doc.data.start : null, start_date: doc.data.start_date || null, end_date: doc.data.end_date || null, repeat: String(doc.data.repeat || "none"), repeat_interval: doc.data.repeat_interval, repeat_days: doc.data.repeat_days ?? null, repeat_monthly: doc.data.repeat_monthly ?? null, repeat_end: doc.data.repeat_end, repeat_until: doc.data.repeat_until ?? null, repeat_count: doc.data.repeat_count ?? null, exdates: Array.isArray(doc.data.exdates) ? doc.data.exdates : [] });
    }
  } catch { /* briefing still works without invites */ }
  return { tasks, events };
}

async function briefingFor(db: Firestore, env: Env, uid: string, j: Automation, now: number, lang: BLang, lastTry: boolean, meter: Meter): Promise<{ text: string } | { busy: true }> {
  const [{ tasks, events }, weather] = await Promise.all([
    loadPlainPlanner(db, uid),
    j.kind === "briefing" && j.city ? weatherLine(j.city) : Promise.resolve(undefined),
  ]);
  const facts = j.kind === "briefing" ? computeBriefing(tasks, events, j.tz, now, lang, j.city ? weather ?? null : undefined) : computeWeekly(tasks, events, j.tz, now, lang);
  // 📚 Phase 4: a compact Study section (due cards, today's study blocks, upcoming tests). Nothing when there are no decks.
  if (j.kind === "briefing") {
    const study = await briefingStudyFor(db, uid, j.tz, now, lang);
    if (study) facts.text += `\n\n${study}`;
  }
  const extra = j.prompt ? `\nThe user also asked: ${j.prompt}` : "";
  const r = await groqText(
    env,
    [
      {
        role: "system",
        content:
          `You are Росен AI, a friendly, practical assistant. Write ONE or TWO short sentences in ${SUMMARY_LANG[lang]} that sum up the user's ` +
          `${j.kind === "briefing" ? "day ahead" : "past week and the week ahead"} from the facts below: encouraging, specific, no greeting, no list, no Markdown headings. ` +
          "Never invent tasks or events.",
      },
      { role: "user", content: facts.text.slice(0, 3000) + extra },
    ],
    350,
    meter,
  );
  if ("busy" in r && !lastTry) return { busy: true };
  const summary = "text" in r ? r.text.replace(/\[\[/g, "[ [").slice(0, 600) : "";
  return { text: (summary ? summary + "\n\n" : "") + facts.text };
}

/** Called by the cron every 15 minutes. At most 3 jobs per run (stays well under the free plan's 50 subrequests). */
export async function runDueAutomations(env: Env, now = Date.now()): Promise<TickResult> {
  const db = new Firestore(env);
  const due = await db.query("", AUTOMATIONS, {
    where: { field: "due_at", op: "LESS_THAN_OR_EQUAL", value: new Date(now) },
    orderBy: [{ field: "due_at", direction: "ASCENDING" }],
    limit: L.perTick,
  });
  const out: TickResult = { picked: due.length, results: [], busy: false };
  const meter = newMeter(); // one stats bump per tick (not per job) keeps the subrequest count low
  for (const job of due) {
    // 🧠 An agent run can use most of the 50-subrequest budget, so it always runs alone in a tick (the rest wait 15 min).
    const isAgent = job.data.kind === "agent";
    if (isAgent && out.results.length) break;
    let outcome = "error";
    try {
      outcome = await runOne(db, env, job, now, meter);
    } catch (err) {
      console.error("Automation run failed", job.id, String(err));
    }
    out.results.push({ id: job.id, outcome });
    if (outcome === "busy") {
      out.busy = true; // Groq is out of breath: leave the rest for the next tick
      break;
    }
    if (isAgent) break;
  }
  if (meter.runs || meter.tokens) await bumpStats(env, { automation_runs: meter.runs, emails: meter.emails, groq_tokens: meter.tokens, app_messages: meter.apps || 0 }, now, db);
  return out;
}


// ---------------------------------------------------------------------------------------------------
// ▶️ Run now (POST /api/automations/:id/run). Pro only; index.ts has already turned away banned/suspended users.
//  • counts toward the same runsPerDay as scheduled runs, and posts to the same chat (unread dot) + email if on;
//  • 60 s cooldown per automation (manual_at), and refused while the cron holds its 10-minute lease;
//  • the regular schedule (next_run_at / due_at) is NOT changed — except:
//      – a one-time automation that's still waiting: running it now completes it (status "done"), so it doesn't
//        run (and count) a second time at its time;
//      – a job that's already due or waiting for a Groq retry: running it now IS that run, so it moves on to its
//        next time exactly as the cron would have.
//  • briefings / weekly reports never fail on Groq 429 here: they're sent without the short AI summary (made by code).
export const RUNNING_NOW = "This automation is running right now. Try again in a minute.";

export async function runAutomationNow(
  db: Firestore,
  env: Env,
  user: { uid: string; email: string },
  id: string,
  pro: boolean,
  ctx?: { waitUntil(p: Promise<any>): void } | null,
  now = Date.now(),
): Promise<Reply> {
  if (!pro) return no(PRO_ONLY, 403, { pro: true });
  if (!isAutomationId(id)) return no("Not found", 404);
  const uid = user.uid;
  const job = await db.get(`${AUTOMATIONS}/${id}`);
  if (!job || job.data.uid !== uid) return no("That automation no longer exists.", 404);
  const j = jobOut(job);
  const dueMs = job.data.due_at ? Date.parse(job.data.due_at) : NaN;
  const nextMs = j.next_run_at ? Date.parse(j.next_run_at) : NaN;
  // The cron's claim moves due_at 10 minutes ahead (away from next_run_at) while it runs the job.
  if (Number.isFinite(dueMs) && dueMs > now && dueMs !== nextMs) return no(RUNNING_NOW, 409, { running: true });
  const lastManual = job.data.manual_at ? Date.parse(job.data.manual_at) : NaN;
  if (Number.isFinite(lastManual) && now - lastManual < L.runNowCooldownSeconds * 1000) {
    return no("You just ran this one. Wait a minute and try again.", 429, { cooldown: true, retryAfter: Math.ceil((L.runNowCooldownSeconds * 1000 - (now - lastManual)) / 1000) });
  }
  const account = await db.get(`users/${uid}`, ACCOUNT_FIELDS).catch(() => null);
  const day = localParts(now, j.tz).ymd;
  const runsToday = account?.data?.auto_day === day ? Number(account?.data?.auto_runs || 0) : 0;
  const isAgent = j.kind === "agent"; // 🧠 agents have their own daily cap (checked below)
  if (isAgent && usageOf(account?.data, day).runs >= AGENT_LIMITS.aiRunsPerDay) return no(`You've used all ${AGENT_LIMITS.aiRunsPerDay} agent runs for today. Try again tomorrow.`, 429, { cap: true });
  if (!isAgent && runsToday >= L.runsPerDay) return no(`You've used all ${L.runsPerDay} automation runs for today. Try again tomorrow.`, 429, { cap: true });
  if (j.link && !(await linkExists(db, uid, j.link))) return no("That calendar item no longer exists.", 404);

  const dueNow = j.enabled && Number.isFinite(dueMs) && dueMs <= now; // due (or waiting for a retry) → this is that run
  // Claim: the cooldown stamp (and, for a due job, the same 10-minute lease the cron uses) in one conditional write.
  const claim: Record<string, any> = { manual_at: new Date(now).toISOString() };
  if (dueNow) claim.due_at = new Date(now + L.leaseMinutes * 60_000);
  try {
    await db.commit([{ update: { name: job.name, fields: toFields(claim as any) }, updateMask: { fieldPaths: Object.keys(claim) }, currentDocument: { updateTime: job.updateTime } }]);
  } catch {
    return no(RUNNING_NOW, 409, { running: true });
  }
  const unclaim = async () => {
    if (!dueNow) return; // a failed run leaves the schedule as it was (the cooldown stays)
    await db.commit([{ update: { name: job.name, fields: toFields({ due_at: new Date(dueMs) }) }, updateMask: { fieldPaths: ["due_at"] } }]).catch(() => {});
  };

  const lang: BLang = isLang(account?.data?.ui_language) ? account!.data.ui_language : "en";
  if (isAgent) {
    // 🧠 ▶️ Run now on an agent: always decides (no nothing-changed skip), same caps, approvals and report as the cron.
    let r: AgentRun;
    try {
      r = await runAgent({ db, env, uid, email: user.email || String(job.data.email || ""), job: j, raw: job.data, account: account?.data, lang, now, usage: usageOf(account?.data, day), msgCount: { d: 0, t: 0 }, globalMail: { sent: null, add: 0 }, spend: { n: 3, max: AGENT_LIMITS.subrequests }, manual: true, events: dueNow ? await liveEvents(db, uid, job.data, now) : [] });
    } catch (err) {
      console.error("Agent run now failed", id, String(err).slice(0, 200));
      await unclaim();
      return no("Something went wrong running this agent. Try again later.", 502);
    }
    if (r.status === "busy") {
      await unclaim();
      return no("Rosen is busy right now — try again in a minute.", 503, { busy: true });
    }
    if (r.status === "error" || r.status === "agent_cap") {
      await unclaim();
      return no("Something went wrong running this agent. Try again later.", 502);
    }
    let af: Record<string, any> = { ...r.jobFields, last_status: r.status, last_run_at: new Date(now).toISOString() };
    let remove: string[] = [];
    if (dueNow) {
      // ⚡ this run also handled what was due (schedule and/or waiting events) — same end state as the cron
      const q = agentQueueFields(job.data, j, pendingOf(job.data), Date.parse(j.next_run_at || "") || now, now, r.status, af);
      af = q.fields;
      remove = q.remove;
    } else if (j.schedule.type === "once" && j.enabled && j.status === "active" && job.data.events_only !== true) {
      Object.assign(af, { status: "done", next_run_at: null, attempts: 0 });
      const listening = Array.isArray(job.data.triggers) && job.data.triggers.length > 0;
      const due = listening ? agentDueAt({ ...job.data, ...af }, null, now) : null; // ⚡ still listens for events
      if (listening) af.status = "active";
      if (due !== null) af.due_at = new Date(due);
      else remove.push("due_at");
    }
    await db.commit([
      { update: { name: job.name, fields: toFields(af as any) }, updateMask: { fieldPaths: [...Object.keys(af), ...remove] }, currentDocument: { exists: true }, updateTransforms: [serverTime("updated_at")] },
      ...(Object.keys(r.userFields).length ? [{ update: { name: db.docName(`users/${uid}`), fields: toFields(r.userFields) }, updateMask: { fieldPaths: Object.keys(r.userFields) } }] : []),
      ...r.writes,
    ]);
    if (r.logId) await pruneLog(db, id);
    if (r.status === "ok") bump(env, { automation_runs: 1 }, ctx, db);
    const fresh = await db.get(`${AUTOMATIONS}/${id}`);
    return ok({ automation: fresh ? jobOut(fresh) : { ...j, ...af }, chat_id: r.chatId || j.chat_id || "", automations_chat: false, agent: { status: r.status, summary: r.summary, done: r.done } });
  }
  const meter = newMeter();
  let target = "";
  let mail: MailResult;
  let apps: AppsResult | undefined;
  try {
    const r = await produce(db, env, job, j, uid, now, lang, true, meter);
    if ("skip" in r) {
      await unclaim();
      return no(r.skip === "gone" ? "That deck no longer exists." : r.skip === "no_decks" ? "Make a deck in 📚 Study Hub first." : "No linked exam is close enough yet — nothing to send today.", 409, { skipped: r.skip });
    }
    if ("busy" in r) {
      await unclaim();
      return no("Rosen is busy right now — try again in a minute.", 503, { busy: true });
    }
    if ("error" in r) {
      console.error("Run now failed", id, r.error);
      await unclaim();
      return no("Something went wrong running this automation. Try again later.", 502);
    }
    ({ target, mail, apps } = await deliver(db, env, job, j, uid, user.email || String(job.data.email || ""), r.text, r.sources, lang, day, account?.data, now, meter, r.quiz));
  } catch (err) {
    console.error("Run now failed", id, String(err).slice(0, 200));
    await unclaim();
    bump(env, { automation_runs: meter.runs, groq_tokens: meter.tokens }, ctx, db);
    return no("Something went wrong running this automation. Try again later.", 502);
  }

  const fields: Record<string, any> = { last_status: "ok", last_run_at: new Date(now).toISOString() };
  if (mail.status) fields.last_email_status = mail.status;
  Object.assign(fields, apps?.jobFields || {});
  const remove: string[] = [];
  if (j.schedule.type === "once" && j.enabled && j.status === "active") {
    Object.assign(fields, { status: "done", next_run_at: null, attempts: 0 });
    remove.push("due_at"); // out of the queue
  } else if (dueNow) {
    const next = nextRun(j.schedule, j.tz, now);
    Object.assign(fields, { attempts: 0, next_run_at: next ? new Date(next).toISOString() : null, status: next ? "active" : "done" });
    if (next) fields.due_at = new Date(next);
    else remove.push("due_at");
  }
  const userFields = { auto_day: day, auto_runs: runsToday + 1, ...mail.userFields, ...(apps?.userFields || {}) };
  await db.commit([
    { update: { name: job.name, fields: toFields(fields as any) }, updateMask: { fieldPaths: [...Object.keys(fields), ...remove] }, currentDocument: { exists: true }, updateTransforms: [serverTime("updated_at")] },
    { update: { name: db.docName(`users/${uid}`), fields: toFields(userFields) }, updateMask: { fieldPaths: Object.keys(userFields) } },
    ...mail.writes,
  ]);
  bump(env, { automation_runs: meter.runs, emails: meter.emails, groq_tokens: meter.tokens, app_messages: meter.apps || 0 }, ctx, db);
  const fresh = await db.get(`${AUTOMATIONS}/${id}`);
  return ok({ automation: fresh ? jobOut(fresh) : { ...j, ...fields }, chat_id: target, automations_chat: target !== j.chat_id, email: mail.status, discord: apps?.discord ?? null, telegram: apps?.telegram ?? null });
}
