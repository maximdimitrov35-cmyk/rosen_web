// 📊 Admin stats for today (11 Dec 2026). Reads the daily counters written by worker/stats.ts and
// adds the few counters this feature owns (Groq usage, active users, sign-ups).
//
//   GET /api/admin/stats  (admins only — the /api/admin/ block in index.ts checks it on the server)
//     cost: 1 doc read (stats/daily_<today>) + 1 small query (users where pro == true, 2 fields only,
//     ≈1 read per Pro user, min 1). No index needed: single-field equality uses Firestore's automatic index.
//
// Counting helpers here never throw and are never awaited on the user's path: they hand their Firestore
// write to ctx.waitUntil. The request's ctx is found through AsyncLocalStorage (nodejs_compat), so deep
// helpers (translate, search, memory save…) can count Groq calls without new parameters.
import { AsyncLocalStorage } from "node:async_hooks";
import { Firestore, toFields, type Env } from "./firestore";
import { bumpStats, statsDay, statsDocPath, type StatKey } from "./stats";
import { accessToken } from "./firestore";
import { isProActive, PRO_FIELDS } from "../src/pro";

type Waiter = { waitUntil(p: Promise<any>): void };
const als = new AsyncLocalStorage<Waiter>();

/** Runs `fn` with the request's ctx available to the counting helpers below. */
export function withStatsCtx<R>(ctx: Waiter | null | undefined, fn: () => R): R {
  return ctx ? als.run(ctx, fn) : fn();
}

/** Like bump() but finds the ctx by itself. Returns the promise (background code may await it). */
export function count(env: Env, by: Partial<Record<StatKey, number>>, db?: Firestore): Promise<void> {
  const p = bumpStats(env, by, Date.now(), db);
  const ctx = als.getStore();
  if (ctx) {
    try {
      ctx.waitUntil(p);
    } catch {
      /* ctx already finished: the promise still runs */
    }
  }
  return p;
}

/** Hands a background promise to the request's ctx.waitUntil (when there is one). Never throws. */
export function keepAlive(p: Promise<unknown>): void {
  const ctx = als.getStore();
  if (!ctx) return;
  try {
    ctx.waitUntil(p);
  } catch {
    /* ctx already finished: the promise still runs */
  }
}

/** Total tokens from a Groq chat-completion body or final stream chunk (usage or x_groq.usage). 0 if absent. */
export function groqTokens(data: any): number {
  const u = data?.usage || data?.x_groq?.usage;
  const n = Number(u?.total_tokens ?? (Number(u?.prompt_tokens || 0) + Number(u?.completion_tokens || 0)));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** One successful Groq call (+ its tokens when the response says). Never throws. */
export function countGroq(env: Env, data?: any): Promise<void> {
  try {
    return count(env, { groq_calls: 1, groq_tokens: groqTokens(data) });
  } catch {
    return Promise.resolve();
  }
}

// ---------- active users + sign-ups (piggyback on reads the Worker already does) ----------

/** users/{uid} field: the America/New_York day this user last sent a message. */
export const ACTIVE_FIELD = "last_active_day";
/** users/{uid} field: set once the account was checked for "new sign-up today" (true either way). */
export const SIGNUP_FIELD = "stats_signup_checked";

/**
 * Called after sendMessage read users/{uid} (with ACTIVE_FIELD in its mask). Counts the message, and on the
 * user's first message of the day also writes last_active_day and counts one active user. At most one
 * extra users/{uid} write per user per day, plus the one stats commit every message makes.
 */
export function countMessage(env: Env, db: Firestore, uid: string | null, userData?: Record<string, any> | null): void {
  try {
    const today = statsDay();
    const firstToday = !!uid && userData !== undefined && String(userData?.[ACTIVE_FIELD] || "") !== today;
    count(env, { messages: 1, ...(firstToday ? { active_users: 1 } : {}) }, db);
    if (firstToday) {
      const p = db
        .commit([{ update: { name: db.docName(`users/${uid}`), fields: toFields({ [ACTIVE_FIELD]: today }) }, updateMask: { fieldPaths: [ACTIVE_FIELD] } }])
        .catch(() => {});
      als.getStore()?.waitUntil(p);
    }
  } catch {
    /* stats are best-effort */
  }
}

/**
 * Called from /api/me when users/{uid} has no SIGNUP_FIELD yet (read in the same masked get). Looks the account
 * up once in Firebase Auth: created today (America/New_York) → one sign-up. Then marks the user as checked, so
 * every account costs this one lookup + one write only once, ever. Covers email sign-ups and first Google sign-ins.
 */
export function checkSignup(env: Env, db: Firestore, uid: string): void {
  const run = async () => {
    try {
      const token = await accessToken(env);
      const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/accounts:lookup`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ localId: [uid] }),
      });
      if (!res.ok) return; // try again next time
      const data = (await res.json().catch(() => ({}))) as any;
      const created = Number(data?.users?.[0]?.createdAt);
      if (Number.isFinite(created) && created > 0 && statsDay(created) === statsDay()) await bumpStats(env, { signups: 1 }, Date.now(), db);
      await db.commit([
        { update: { name: db.docName(`users/${uid}`), fields: toFields({ [SIGNUP_FIELD]: true }) }, updateMask: { fieldPaths: [SIGNUP_FIELD] } },
      ]);
    } catch {
      /* best-effort */
    }
  };
  const p = run();
  als.getStore()?.waitUntil(p);
}

// ---------- GET /api/admin/stats ----------

export const STAT_KEYS: StatKey[] = [
  "messages",
  "groq_tokens",
  "groq_calls",
  "active_users",
  "signups",
  "guest_sessions",
  "searches",
  "images",
  "automation_runs",
  "emails",
  "router_calls",
  "router_searches",
  "router_tokens",
  "app_messages",
];
/** Groq's free daily token allowance the panel compares against (approximate, shared by every model). */
export const GROQ_DAILY_ALLOWANCE = 200_000;
/** Most Pro users read for the Stripe / admin split (more than this → `capped`). */
export const PRO_SCAN_LIMIT = 500;

export interface AdminStats {
  day: string;
  counters: Record<StatKey, number | null>;
  groqAllowance: number;
  pro: { total: number; stripe: number; admin: number; expired: number; capped: boolean } | null;
}

export async function adminStats(db: Firestore): Promise<AdminStats> {
  const day = statsDay();
  const [doc, pros] = await Promise.all([
    db.get(statsDocPath(day), STAT_KEYS).catch(() => null),
    db
      .query("", "users", { where: { field: PRO_FIELDS.on, equals: true }, select: [PRO_FIELDS.source, PRO_FIELDS.expiresAt], limit: PRO_SCAN_LIMIT })
      .catch(() => null),
  ]);
  const counters = {} as Record<StatKey, number | null>;
  for (const k of STAT_KEYS) {
    const v = doc?.data?.[k];
    counters[k] = typeof v === "number" && Number.isFinite(v) ? v : null;
  }
  let pro: AdminStats["pro"] = null;
  if (pros) {
    pro = { total: 0, stripe: 0, admin: 0, expired: 0, capped: pros.length >= PRO_SCAN_LIMIT };
    for (const d of pros) {
      // Same rule as every Pro gate: pro === true and not expired. Expired-but-flagged users are counted apart.
      if (!isProActive({ ...d.data, [PRO_FIELDS.on]: true })) {
        pro.expired++;
        continue;
      }
      pro.total++;
      if (d.data[PRO_FIELDS.source] === "stripe") pro.stripe++;
      else pro.admin++; // "admin" (and any old grant without a source)
    }
  }
  return { day, counters, groqAllowance: GROQ_DAILY_ALLOWANCE, pro };
}
