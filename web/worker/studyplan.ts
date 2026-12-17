// 📚 Study Hub Phase 3 (Worker): 📝 Test / Exam ↔ deck links and 📅 study plans. Signed-in only (index.ts checks auth).
//
//   GET    /api/study/plans                              → { plans, usage }
//   POST   /api/study/plans/preview {deck_id, tz, options?, plan_id?} → { deck, exam, suggestion, options, slots, unplaced, usage }
//                                                          (no writes — the browser ALWAYS shows this first)
//   POST   /api/study/plans {deck_id, tz, slots, options?, plan_id?}  → { plan, events, usage }
//                                                          new plan = 1 of the Free 5 a day (New York day); plan_id = re-plan /
//                                                          reshuffle of an existing plan (doesn't count)
//   DELETE /api/study/plans/:id                          → { ok, removed }   "Remove whole plan"
//   POST   /api/study/decks/:id/link {event_id|null, tz} → { deck, event }   link / unlink a 📝 Test event
//
// Plan sessions are 🎯 Focus time events ("📚 Study: <deck>") on the user's own primary calendar with the server-only
// fields study_plan_id + study_deck_id. A 📝 Test event carries study_deck_id; the deck carries calendar_event_id +
// exam_date. Moving the event moves the exam date, deleting it clears it, deleting the deck clears the event's link
// (calendar.ts / study.ts call the sync helpers at the bottom).
import { Firestore, serverTime, toFields, type Doc } from "./firestore";
import { eventFields, eventOut } from "./planner";
import { guestsOut } from "../src/calendarExtras";
import { dayKey, isTz, readDeck, type Deck } from "../src/study";
import {
  PLAN_LIMITS,
  busyIntervals,
  clashes,
  cleanPlanOptions,
  cleanSlots,
  examStartMs,
  examYmdOf,
  planDays,
  planSessions,
  schoolDayInfo,
  isStudyPlanAsk,
  studyDay,
  studyPlanBlock,
  studyPlanLimit,
  studyPlanTarget,
  studyTitle,
  suggestPlan,
  type PlannerEvent,
  type StudyDaySummary,
} from "../src/studyplan";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });

const NY = "America/New_York";
const INVITES = "calendar_invites"; // same as calendar.ts (kept here so calendar.ts can import this file)
const plansCol = (uid: string) => `users/${uid}/study_plans`;
const planPath = (uid: string, id: string) => `${plansCol(uid)}/${id}`;
const usagePath = (uid: string) => `users/${uid}/study_meta/plans`;
const deckPath = (uid: string, id: string) => `users/${uid}/study_decks/${id}`;
const eventPath = (uid: string, id: string) => `users/${uid}/calendar_events/${id}`;
const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const MIN = 60_000;
const EXAM_BUFFER_MIN = 60; // the last session ends at least an hour before a timed exam

export interface PlanUser { uid: string; email: string; name: string }

// ------------------------------------------------------------------ daily cap (Free 5 new plans per New York day)
export async function planUsage(db: Firestore, uid: string, pro: boolean, now = Date.now()) {
  const limit = studyPlanLimit(pro);
  const doc = await db.get(usagePath(uid)).catch(() => null);
  const used = doc?.data.day === dayKey(now, NY) ? Number(doc!.data.count) || 0 : 0;
  return { used, limit, left: limit === null ? null : Math.max(0, limit - used) };
}
async function reservePlan(db: Firestore, uid: string, pro: boolean, now: number): Promise<Reply | null> {
  const limit = studyPlanLimit(pro);
  const day = dayKey(now, NY);
  for (let attempt = 0; attempt < 2; attempt++) {
    const doc = await db.get(usagePath(uid));
    const used = doc?.data.day === day ? Number(doc!.data.count) || 0 : 0;
    if (limit !== null && used >= limit)
      return no(`Free accounts can make ${limit} study plans a day. Rosen Pro has no limit.`, 429, { limit: "plans", upsell: true });
    try {
      await db.commit([
        {
          update: { name: db.docName(usagePath(uid)), fields: toFields({ day, count: used + 1 }) },
          currentDocument: doc?.updateTime ? { updateTime: doc.updateTime } : { exists: false },
          updateTransforms: [serverTime("updated_at")],
        },
      ]);
      return null;
    } catch (e) {
      if (attempt === 1) throw e;
    }
  }
  return no("Try again.", 409);
}
/** A plan that failed to save gives its use back (best effort, same New York day only). */
async function refundPlan(db: Firestore, uid: string, now: number) {
  try {
    const doc = await db.get(usagePath(uid));
    if (!doc || doc.data.day !== dayKey(now, NY)) return;
    const n = Math.max(0, (Number(doc.data.count) || 0) - 1);
    await db.commit([{ update: { name: db.docName(usagePath(uid)), fields: toFields({ count: n }) }, updateMask: { fieldPaths: ["count"] }, currentDocument: { updateTime: doc.updateTime } }]);
  } catch {
    /* fine */
  }
}

// ------------------------------------------------------------------ reads
/** Own events + invitations not declined (the same set free/busy uses). Titles stay on the server. */
export async function plannerEvents(db: Firestore, uid: string): Promise<PlannerEvent[]> {
  const own = await db.query(`users/${uid}`, "calendar_events", { limit: 1000 }).catch(() => [] as Doc[]);
  const events: PlannerEvent[] = own.map((d) => eventOut(d) as PlannerEvent);
  const invites = await db
    .query("", INVITES, { where: { field: "members", op: "ARRAY_CONTAINS", value: uid }, limit: 100 })
    .catch(() => [] as Doc[]);
  for (const inv of invites) {
    const me = guestsOut(inv.data.guests).find((g) => g.uid === uid);
    if (!me || me.removed || me.status === "declined") continue;
    const doc = await db.get(eventPath(String(inv.data.owner_uid), String(inv.data.event_id))).catch(() => null);
    if (doc) events.push({ ...(eventOut(doc) as PlannerEvent), role: "guest", my_status: me.status, study_plan_id: null });
  }
  return events;
}

interface ExamInfo {
  date: string; // YYYY-MM-DD
  startMs: number; // exam start (timed) or start of the exam day
  endMs: number; // sessions must end by this
  event: ReturnType<typeof eventOut> | null;
}
async function examFor(db: Firestore, uid: string, deck: Deck, tz: string): Promise<ExamInfo | null> {
  let event: ReturnType<typeof eventOut> | null = null;
  if (deck.calendar_event_id && isId(deck.calendar_event_id)) {
    const doc = await db.get(eventPath(uid, deck.calendar_event_id)).catch(() => null);
    if (doc && doc.data.study_deck_id === deck.id) event = eventOut(doc);
  }
  const date = event ? examYmdOf(event, event.timezone || deck.exam_tz || tz) : deck.exam_date;
  if (!date) return null;
  const startMs = examStartMs(event, date, tz);
  const endMs = event && !event.all_day ? startMs - EXAM_BUFFER_MIN * MIN : startMs;
  return { date, startMs, endMs, event };
}

function planOut(d: Doc) {
  return {
    id: d.id,
    deck_id: String(d.data.deck_id || ""),
    deck_name: String(d.data.deck_name || ""),
    exam_date: String(d.data.exam_date || ""),
    minutes: Number(d.data.minutes) || 0,
    sessions: Number(d.data.sessions) || 0,
    options: d.data.options && typeof d.data.options === "object" ? d.data.options : {},
    created_at: d.data.created_at || null,
    updated_at: d.data.updated_at || null,
  };
}
export type PlanOut = ReturnType<typeof planOut>;

const tzOf = (v: unknown) => (isTz(v) ? (v as string) : NY);

// ------------------------------------------------------------------ preview (the planner itself, no writes)
export interface PreviewResult {
  deck: { id: string; name: string; emoji: string };
  exam: { date: string; start: string | null; event_id: string | null; title: string };
  suggestion: ReturnType<typeof suggestPlan>;
  options: ReturnType<typeof cleanPlanOptions>;
  slots: ReturnType<typeof planSessions>["slots"];
  unplaced: number;
  days: number;
  tz: string;
  plan_id: string | null;
}
export async function previewPlan(
  db: Firestore,
  uid: string,
  deckId: string,
  tzRaw: unknown,
  rawOptions: unknown,
  planId: string | null,
  now = Date.now(),
): Promise<{ ok: true; data: PreviewResult } | { ok: false; reply: Reply }> {
  const tz = tzOf(tzRaw);
  const ddoc = isId(deckId) ? await db.get(deckPath(uid, deckId)) : null;
  if (!ddoc) return { ok: false, reply: no("That deck no longer exists.", 404) };
  const deck = readDeck(ddoc.id, ddoc.data);
  const exam = await examFor(db, uid, deck, tz);
  if (!exam) return { ok: false, reply: no("Give the deck an exam date first — link a 📝 Test event or set it in the deck's settings.", 400, { need: "exam" }) };
  const days = planDays(now, exam.date, tz, exam.endMs);
  if (!days.length) return { ok: false, reply: no("The exam is too close to plan sessions for it. Good luck! 🍀", 400, { need: "time" }) };
  const suggestion = suggestPlan(deck.stats, days.length, exam.startMs, now);
  const options = cleanPlanOptions(rawOptions, { minutes: suggestion.minutes, sessions: suggestion.sessions, perDay: suggestion.perDay });
  if (options.sessions > days.length && options.perDay === 1) options.perDay = 2;
  const events = await plannerEvents(db, uid);
  const busy = busyIntervals(events, now, exam.endMs + 86_400_000, tz, planId);
  const school = schoolDayInfo(events, days, tz); // "auto" school hours: only on days with classes, never in breaks
  const { slots, unplaced } = planSessions({ busy, nowMs: now, endMs: exam.endMs, days, tz, opts: options, school });
  return {
    ok: true,
    data: {
      deck: { id: deck.id, name: deck.name, emoji: deck.emoji },
      exam: { date: exam.date, start: exam.event && !exam.event.all_day ? exam.event.start : null, event_id: exam.event?.id || null, title: exam.event?.title || "" },
      suggestion,
      options,
      slots,
      unplaced,
      days: days.length,
      tz,
      plan_id: planId,
    },
  };
}

// ------------------------------------------------------------------ accept (writes the plan + its blocks in one commit)
async function acceptPlan(db: Firestore, user: PlanUser, body: any, pro: boolean, now: number): Promise<Reply> {
  const tz = tzOf(body?.tz);
  const deckId = String(body?.deck_id || "");
  const planId: string | null = isId(body?.plan_id) ? body.plan_id : null;
  const ddoc = isId(deckId) ? await db.get(deckPath(user.uid, deckId)) : null;
  if (!ddoc) return no("That deck no longer exists.", 404);
  const deck = readDeck(ddoc.id, ddoc.data);
  const exam = await examFor(db, user.uid, deck, tz);
  if (!exam) return no("Give the deck an exam date first — link a 📝 Test event or set it in the deck's settings.", 400, { need: "exam" });
  const slots = cleanSlots(body?.slots, now, exam.endMs, tz);
  if (typeof slots === "string") return no(slots);
  let prevPlan: Doc | null = null;
  let oldEvents: Doc[] = [];
  if (planId) {
    prevPlan = await db.get(planPath(user.uid, planId));
    if (!prevPlan || prevPlan.data.deck_id !== deck.id) return no("That study plan no longer exists.", 404);
    oldEvents = await db.query(`users/${user.uid}`, "calendar_events", { where: { field: "study_plan_id", equals: planId }, limit: 200 }).catch(() => []);
  }
  // The calendar may have changed since the preview: refuse sessions that now clash (never double-book).
  const busy = busyIntervals(await plannerEvents(db, user.uid), now, exam.endMs + 86_400_000, tz, planId);
  if (clashes(slots, busy).length) return no("Your calendar changed since the preview — some sessions now clash. Re-plan to get fresh times.", 409, { clash: true });
  // Re-plan / reshuffle: past sessions stay (they're history); upcoming ones are replaced.
  const dropping = oldEvents.filter((d) => Date.parse(String(d.data.end || d.data.start || "")) > now);
  const count = await db.count(`users/${user.uid}`, "calendar_events");
  if (count - dropping.length + slots.length > 1000) return no("Your calendar is full (1,000 events). Delete some old ones first.", 409);
  const options = cleanPlanOptions(body?.options, { minutes: Math.round((Date.parse(slots[0].end) - Date.parse(slots[0].start)) / MIN), sessions: slots.length });
  if (!planId) {
    const capped = await reservePlan(db, user.uid, pro, now);
    if (capped) return capped;
  }
  const id = planId || db.newId();
  try {
    const writes: any[] = [];
    const eventIds: string[] = [];
    for (const s of slots) {
      const f = eventFields({
        title: studyTitle(deck.name),
        all_day: false,
        start: s.start,
        end: s.end,
        color: "purple",
        event_type: "focus",
        show_as: "busy",
        timezone: tz,
        notes: `📚 Study Hub plan for ${deck.name} (exam ${exam.date}). Open the event and tap ▶️ Study now.`,
        reminders: [],
        organizer_email: user.email,
        organizer_name: user.name,
      });
      if (typeof f === "string") throw new Error(f);
      const evId = db.newId();
      eventIds.push(evId);
      writes.push({
        update: { name: db.docName(eventPath(user.uid, evId)), fields: toFields({ ...f, study_plan_id: id, study_deck_id: deck.id }) },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      });
    }
    for (const d of dropping) writes.push({ delete: d.name });
    const minutes = Math.round((Date.parse(slots[0].end) - Date.parse(slots[0].start)) / MIN);
    const planFields = {
      deck_id: deck.id,
      deck_name: deck.name,
      exam_date: exam.date,
      exam_event_id: exam.event?.id || null,
      minutes,
      sessions: slots.length + (oldEvents.length - dropping.length),
      options: { ...options } as any,
      tz,
    };
    writes.push(
      prevPlan
        ? { update: { name: db.docName(planPath(user.uid, id)), fields: toFields(planFields) }, updateMask: { fieldPaths: Object.keys(planFields) }, currentDocument: { updateTime: prevPlan.updateTime }, updateTransforms: [serverTime("updated_at")] }
        : { update: { name: db.docName(planPath(user.uid, id)), fields: toFields(planFields) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at"), serverTime("updated_at")] },
    );
    await db.commit(writes);
    const [planDoc, evDocs] = await Promise.all([db.get(planPath(user.uid, id)), Promise.all(eventIds.map((e) => db.get(eventPath(user.uid, e))))]);
    return ok({
      plan: planDoc ? planOut(planDoc) : { id, ...planFields },
      events: evDocs.filter((d): d is Doc => !!d).map((d) => ({ ...eventOut(d), role: "organizer" })),
      removed: dropping.map((d) => d.id),
      usage: await planUsage(db, user.uid, pro, now),
    });
  } catch (e) {
    if (!planId) await refundPlan(db, user.uid, now);
    console.error("study plan save failed", String(e).slice(0, 200));
    return no("Couldn't save the study plan. Try again.", 500);
  }
}

async function removePlan(db: Firestore, uid: string, id: string): Promise<Reply> {
  const evs = await db.query(`users/${uid}`, "calendar_events", { where: { field: "study_plan_id", equals: id }, limit: 200, select: ["__name__"] }).catch(() => [] as Doc[]);
  const writes: any[] = evs.map((d) => ({ delete: d.name }));
  writes.push({ delete: db.docName(planPath(uid, id)) });
  await db.commit(writes);
  return ok({ ok: true, removed: evs.map((d) => d.id) });
}

// ------------------------------------------------------------------ 📝 link / unlink
async function linkDeck(db: Firestore, uid: string, deckId: string, body: any): Promise<Reply> {
  const tz = tzOf(body?.tz);
  const ddoc = await db.get(deckPath(uid, deckId));
  if (!ddoc) return no("That deck no longer exists.", 404);
  const deck = readDeck(ddoc.id, ddoc.data);
  const eventId = body?.event_id === null || body?.event_id === "" ? null : String(body?.event_id || "");
  const writes: any[] = [];
  const clearEvent = (id: string) => writes.push({ update: { name: db.docName(eventPath(uid, id)), fields: toFields({ study_deck_id: null }) }, updateMask: { fieldPaths: ["study_deck_id"] }, currentDocument: { exists: true } });
  // Old link on this deck goes first (if that event still exists).
  if (deck.calendar_event_id && deck.calendar_event_id !== eventId && isId(deck.calendar_event_id)) {
    const old = await db.get(eventPath(uid, deck.calendar_event_id)).catch(() => null);
    if (old && old.data.study_deck_id === deck.id) clearEvent(old.id);
  }
  if (!eventId) {
    writes.push({ update: { name: db.docName(deckPath(uid, deckId)), fields: toFields({ calendar_event_id: null }) }, updateMask: { fieldPaths: ["calendar_event_id"] }, currentDocument: { updateTime: ddoc.updateTime } });
    await db.commit(writes);
    const after = await db.get(deckPath(uid, deckId));
    return ok({ deck: after ? readDeck(after.id, after.data) : { ...deck, calendar_event_id: null }, event: null });
  }
  if (!isId(eventId)) return no("That event no longer exists.", 404);
  const edoc = await db.get(eventPath(uid, eventId));
  if (!edoc) return no("That event no longer exists.", 404);
  if (edoc.data.study_plan_id) return no("A study session can't be an exam.");
  // An event belongs to one deck: a deck it was linked to before loses the link (and that exam date).
  const prevDeckId = typeof edoc.data.study_deck_id === "string" ? edoc.data.study_deck_id : "";
  if (prevDeckId && prevDeckId !== deck.id) {
    const pd = await db.get(deckPath(uid, prevDeckId)).catch(() => null);
    if (pd && pd.data.calendar_event_id === eventId)
      writes.push({ update: { name: db.docName(pd.name), fields: toFields({ calendar_event_id: null, exam_date: "" }) }, updateMask: { fieldPaths: ["calendar_event_id", "exam_date"] }, currentDocument: { updateTime: pd.updateTime } });
  }
  const ev = eventOut(edoc);
  const examTz = ev.timezone || tz;
  const date = examYmdOf(ev, examTz);
  writes.push({
    update: { name: db.docName(eventPath(uid, eventId)), fields: toFields({ study_deck_id: deck.id, event_type: "exam" }) },
    updateMask: { fieldPaths: ["study_deck_id", "event_type"] },
    currentDocument: { updateTime: edoc.updateTime },
    updateTransforms: [serverTime("updated_at")],
  });
  writes.push({
    update: { name: db.docName(deckPath(uid, deckId)), fields: toFields({ calendar_event_id: eventId, exam_date: date, exam_tz: examTz }) },
    updateMask: { fieldPaths: ["calendar_event_id", "exam_date", "exam_tz"] },
    currentDocument: { updateTime: ddoc.updateTime },
    updateTransforms: [serverTime("updated_at")],
  });
  try {
    await db.commit(writes);
  } catch {
    return no("Something changed at the same time — try again.", 409);
  }
  const [d2, e2] = await Promise.all([db.get(deckPath(uid, deckId)), db.get(eventPath(uid, eventId))]);
  return ok({ deck: d2 ? readDeck(d2.id, d2.data) : deck, event: e2 ? { ...eventOut(e2), role: "organizer" } : null });
}

// ------------------------------------------------------------------ router (called before handleStudy)
export async function handleStudyPlans(db: Firestore, user: PlanUser, method: string, path: string, body: any, pro: boolean, now = Date.now()): Promise<Reply | null> {
  if (path === "/plans" && method === "GET") {
    const docs = await db.query(`users/${user.uid}`, "study_plans", { limit: 200 }).catch(() => [] as Doc[]);
    return ok({ plans: docs.map(planOut), usage: await planUsage(db, user.uid, pro, now) });
  }
  if (path === "/plans/preview" && method === "POST") {
    const r = await previewPlan(db, user.uid, String(body?.deck_id || ""), body?.tz, body?.options, isId(body?.plan_id) ? body.plan_id : null, now);
    if (!r.ok) return r.reply;
    return ok({ ...r.data, usage: await planUsage(db, user.uid, pro, now) });
  }
  if (path === "/plans" && method === "POST") return acceptPlan(db, user, body, pro, now);
  const pm = path.match(/^\/plans\/([^/]+)$/);
  if (pm && method === "DELETE") {
    if (!isId(pm[1])) return no("Not found", 404);
    return removePlan(db, user.uid, pm[1]);
  }
  const lm = path.match(/^\/decks\/([^/]+)\/link$/);
  if (lm && method === "POST") {
    if (!isId(lm[1])) return no("Not found", 404);
    return linkDeck(db, user.uid, lm[1], body);
  }
  return null;
}

// ------------------------------------------------------------------ sync hooks (calendar.ts / study.ts)
/** After a 📝 event was edited: moving it moves the deck's exam date; changing its type away from 📝 unlinks it. */
export async function syncExamAfterUpdate(db: Firestore, uid: string, ev: { id: string; event_type?: string; all_day: boolean; start: string | null; start_date: string | null; timezone?: string; study_deck_id?: string | null }) {
  const deckId = ev.study_deck_id;
  if (!deckId || !isId(deckId)) return;
  const ddoc = await db.get(deckPath(uid, deckId)).catch(() => null);
  if (!ddoc || ddoc.data.calendar_event_id !== ev.id) {
    // The deck is gone or linked elsewhere: drop the stale link on the event.
    await db.commit([{ update: { name: db.docName(eventPath(uid, ev.id)), fields: toFields({ study_deck_id: null }) }, updateMask: { fieldPaths: ["study_deck_id"] }, currentDocument: { exists: true } }]).catch(() => {});
    return;
  }
  const deck = readDeck(ddoc.id, ddoc.data);
  if (ev.event_type !== "exam") {
    await db.commit([
      { update: { name: db.docName(eventPath(uid, ev.id)), fields: toFields({ study_deck_id: null }) }, updateMask: { fieldPaths: ["study_deck_id"] }, currentDocument: { exists: true } },
      { update: { name: ddoc.name, fields: toFields({ calendar_event_id: null, exam_date: "" }) }, updateMask: { fieldPaths: ["calendar_event_id", "exam_date"] }, currentDocument: { updateTime: ddoc.updateTime } },
    ]);
    return;
  }
  const examTz = ev.timezone || deck.exam_tz || NY;
  const date = examYmdOf(ev, examTz);
  if (date && date !== deck.exam_date)
    await db.commit([{ update: { name: ddoc.name, fields: toFields({ exam_date: date, exam_tz: examTz }) }, updateMask: { fieldPaths: ["exam_date", "exam_tz"] }, currentDocument: { updateTime: ddoc.updateTime } }]);
}
/** After a 📝 event was deleted: its deck loses the link and the exam date. */
export async function syncExamAfterDelete(db: Firestore, uid: string, eventId: string, studyDeckId: unknown) {
  if (!isId(studyDeckId)) return;
  const ddoc = await db.get(deckPath(uid, studyDeckId)).catch(() => null);
  if (!ddoc || ddoc.data.calendar_event_id !== eventId) return;
  await db.commit([{ update: { name: ddoc.name, fields: toFields({ calendar_event_id: null, exam_date: "" }) }, updateMask: { fieldPaths: ["calendar_event_id", "exam_date"] }, currentDocument: { updateTime: ddoc.updateTime } }]);
}
/** After a deck was deleted: its 📝 event stays a 📝 event but forgets the deck. Study blocks stay (Remove whole plan clears them). */
export async function clearEventLinkForDeck(db: Firestore, uid: string, eventId: string | null, deckId: string) {
  if (!eventId || !isId(eventId)) return;
  const edoc = await db.get(eventPath(uid, eventId)).catch(() => null);
  if (!edoc || edoc.data.study_deck_id !== deckId) return;
  await db.commit([{ update: { name: edoc.name, fields: toFields({ study_deck_id: null }) }, updateMask: { fieldPaths: ["study_deck_id"] }, currentDocument: { updateTime: edoc.updateTime } }]).catch(() => {});
}

// ------------------------------------------------------------------ Rosen chat: "make a study plan for my Bio test"
const PLAN_INTRO: Record<string, (deck: string, n: number, min: number, exam: string) => string> = {
  en: (deck, n, min, exam) => `Here's a study plan for **${deck}**: ${n} session${n === 1 ? "" : "s"} of about ${min} min in your free time before the exam (${exam}). Nothing is added until you tap Accept — or tweak it first.`,
  bg: (deck, n, min, exam) => `Ето учебен план за **${deck}**: ${n} ${n === 1 ? "сесия" : "сесии"} по около ${min} мин в свободното ти време преди изпита (${exam}). Нищо не се добавя, докато не натиснеш „Приеми“ — или първо го промени.`,
  fr: (deck, n, min, exam) => `Voici un plan de révision pour **${deck}** : ${n} séance${n === 1 ? "" : "s"} d'environ ${min} min sur ton temps libre avant l'examen (${exam}). Rien n'est ajouté tant que tu n'as pas appuyé sur Accepter — ou ajuste-le d'abord.`,
  ru: (deck, n, min, exam) => `Вот план подготовки по **${deck}**: ${n} ${n === 1 ? "занятие" : "занятий"} примерно по ${min} мин в свободное время до экзамена (${exam}). Ничего не добавится, пока ты не нажмёшь «Принять» — или сначала измени его.`,
};
const PLAN_NO_EXAM: Record<string, (deck: string) => string> = {
  en: (deck) => `Your **${deck}** deck doesn't have an exam date yet. Add a 📝 Test / Exam event in 📅 Calendar and link the deck (or set the date in the deck's settings), then ask me again.`,
  bg: (deck) => `Тестето **${deck}** още няма дата на изпит. Добави събитие 📝 Тест / Изпит в 📅 Календар и свържи тестето (или задай датата в настройките му), после ме попитай пак.`,
  fr: (deck) => `Ton paquet **${deck}** n'a pas encore de date d'examen. Ajoute un événement 📝 Contrôle / Examen dans 📅 Calendrier et relie le paquet (ou mets la date dans ses réglages), puis redemande-moi.`,
  ru: (deck) => `У колоды **${deck}** ещё нет даты экзамена. Добавь событие 📝 Тест / Экзамен в 📅 Календаре и привяжи колоду (или укажи дату в её настройках), потом спроси снова.`,
};
const PLAN_TOO_CLOSE: Record<string, (deck: string) => string> = {
  en: (deck) => `The **${deck}** exam is too close to plan sessions for it. Open the deck and do a quick Review — good luck! 🍀`,
  bg: (deck) => `Изпитът по **${deck}** е твърде близо, за да планирам сесии. Отвори тестето и направи бърз преговор — успех! 🍀`,
  fr: (deck) => `L'examen de **${deck}** est trop proche pour planifier des séances. Ouvre le paquet et fais une révision rapide — bonne chance ! 🍀`,
  ru: (deck) => `Экзамен по **${deck}** слишком близко, чтобы планировать занятия. Открой колоду и быстро повтори — удачи! 🍀`,
};
export interface StudyPlanChat {
  text: string; // the whole reply (intro + STUDYPLAN block), or a short "add an exam date first" reply
  block: boolean;
  hint: string; // for Rosen's prompt when a named note means Rosen also writes tips under the card
}
/** A study-plan ask about one of the user's decks → the same planner as the calendar, as a preview card. Never writes. */
export async function studyPlanChatFor(db: Firestore, uid: string, message: string, lang = "en", tzRaw?: unknown, now = Date.now()): Promise<StudyPlanChat | null> {
  if (!isStudyPlanAsk(message)) return null;
  const tz = tzOf(tzRaw);
  const docs = await db.query(`users/${uid}`, "study_decks", { limit: 50 }).catch(() => [] as Doc[]);
  if (!docs.length) return null;
  const decks = docs.map((d) => readDeck(d.id, d.data));
  // Linked 📝 event titles, so "my Bio test" finds the deck linked to the "Bio Test" event (≤ 50 small reads, plan asks only).
  const titles: Record<string, string> = {};
  await Promise.all(
    decks
      .filter((d) => d.calendar_event_id && isId(d.calendar_event_id))
      .map(async (d) => {
        const e = await db.get(eventPath(uid, d.calendar_event_id!), ["title", "study_deck_id"]).catch(() => null);
        if (e && e.data.study_deck_id === d.id) titles[d.id] = String(e.data.title || "");
      }),
  );
  const target = studyPlanTarget(message, decks, titles, dayKey(now, tz));
  if (!target) return null;
  const deck = decks.find((d) => d.id === target.id)!;
  const L = (m: Record<string, any>) => m[lang] || m.en;
  const r = await previewPlan(db, uid, deck.id, tz, undefined, null, now);
  if (!r.ok) {
    const need = (r.reply.body as any)?.need;
    if (need === "exam") return { text: L(PLAN_NO_EXAM)(deck.name), block: false, hint: "" };
    if (need === "time") return { text: L(PLAN_TOO_CLOSE)(deck.name), block: false, hint: "" };
    return null;
  }
  const p = r.data;
  const text =
    L(PLAN_INTRO)(deck.name, p.slots.length, p.options.minutes, p.exam.date) +
    "\n\n" +
    studyPlanBlock({
      deck_id: deck.id,
      deck: deck.name,
      emoji: deck.emoji,
      exam_date: p.exam.date,
      exam_title: p.exam.title,
      tz,
      minutes: p.options.minutes,
      per_day: p.options.perDay,
      sessions: p.slots.map((s) => ({ start: s.start, end: s.end })),
      unplaced: p.unplaced,
    });
  const hint =
    `STUDY PLAN: the app is already showing a study-plan preview card above your reply (${p.slots.length} sessions of ${p.options.minutes} min for the "${deck.name}" deck, exam ${p.exam.date}) with an Accept button. ` +
    "Don't write your own plan, schedule or STUDYPLAN block. Give 3–5 short tips on what to focus on in these sessions, based on the note(s).";
  return { text, block: true, hint };
}

// ------------------------------------------------------------------ Phase 4 helper
/** Today's study picture for the morning briefing / automations (Phase 4 — nothing calls this yet). */
export async function studySummaryFor(db: Firestore, uid: string, tz?: string, now = Date.now(), spanDays = 1): Promise<StudyDaySummary & { decks: number }> {
  const zone = tzOf(tz);
  const [deckDocs, events] = await Promise.all([db.query(`users/${uid}`, "study_decks", { limit: 50 }).catch(() => [] as Doc[]), plannerEvents(db, uid)]);
  return { ...studyDay(deckDocs.map((d) => readDeck(d.id, d.data)), events, now, zone, spanDays), decks: deckDocs.length };
}

export const _test = { reservePlan, refundPlan, examFor, PLAN_LIMITS };
