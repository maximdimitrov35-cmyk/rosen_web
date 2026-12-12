// Admin stats (11 Dec 2026): cheap daily counters, one doc per America/New_York day: stats/daily_YYYY-MM-DD.
// Every bump is ONE Firestore commit with increment transforms (no reads, no scans). Callers should not await
// it on the user's critical path — pass it to ctx.waitUntil() when a ctx is available. Failures are swallowed:
// stats must never break a real feature.
import { Firestore, type Env } from "./firestore";

export type StatKey =
  | "messages"
  | "groq_tokens"
  | "groq_calls"
  | "active_users"
  | "signups"
  | "guest_sessions"
  | "searches"
  | "images"
  | "automation_runs"
  | "emails"
  | "router_calls"
  | "router_searches"
  | "router_tokens"
  | "app_messages"; // 📨 automation results (and test messages) sent to Discord / Telegram

export const STATS_TZ = "America/New_York";

/** YYYY-MM-DD for the America/New_York day of `now`. */
export function statsDay(now: number = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: STATS_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

export const statsDocPath = (day: string) => `stats/daily_${day}`;

/** Increment one or more counters for today. Never throws. */
export async function bumpStats(env: Env, by: Partial<Record<StatKey, number>>, now: number = Date.now(), db?: Firestore): Promise<void> {
  try {
    const entries = Object.entries(by).filter(([, n]) => Number.isFinite(n) && (n as number) > 0) as [StatKey, number][];
    if (!entries.length) return;
    const fs = db || new Firestore(env);
    const day = statsDay(now);
    await fs.commit([
      {
        update: { name: fs.docName(statsDocPath(day)), fields: { day: { stringValue: day } } },
        updateMask: { fieldPaths: ["day"] },
        updateTransforms: entries.map(([k, n]) => ({ fieldPath: k, increment: { integerValue: String(Math.round(n)) } })),
      },
    ]);
  } catch {
    /* stats are best-effort */
  }
}

/** Fire-and-forget helper: uses ctx.waitUntil when given, else just starts the promise. */
export function bump(env: Env, by: Partial<Record<StatKey, number>>, ctx?: { waitUntil(p: Promise<any>): void } | null, db?: Firestore): void {
  const p = bumpStats(env, by, Date.now(), db);
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
}
