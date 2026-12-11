// Rosen 5.0w Phase 3 — admin moderation (warn / suspend / ban / unban).
// Mirrors Streamlit's apply_moderation_action() exactly, so both apps read and write the same data:
//   user_moderation/{uid}            — current status (merge-written)
//   user_moderation/{uid}/actions/*  — one immutable audit entry per action
import { adminEmails, type User } from "./auth";
import { Firestore, accessToken, serverTime, toFields, type Env } from "./firestore";
import { PRO_FIELD_LIST, isProActive } from "../src/pro";
import { setProFlag } from "./pro";

export const ACTIONS = ["warning", "temporary suspension", "permanent ban", "unban"] as const;
export type ModAction = (typeof ACTIONS)[number];

export interface AdminUser {
  uid: string;
  email: string;
  name: string;
  created: string | null;
  lastLogin: string | null;
  disabled: boolean;
  isAdmin: boolean;
  status: "active" | "suspended" | "banned";
  warnings: number;
  last_warning: string | null;
  reason: string | null;
  expires_at: string | null;
  /** 4.3w: Rosen Pro is on for this account right now. */
  pro: boolean;
}

export interface LogEntry {
  id: string;
  action: string;
  reason: string;
  target_uid: string;
  target_email: string;
  admin_email: string;
  duration_days: number | null;
  created_at: string | null;
}

const IDT = "https://identitytoolkit.googleapis.com/v1/projects";
const msToIso = (v: any) => (v && !isNaN(Number(v)) ? new Date(Number(v)).toISOString() : null);

/** Effective status, treating an expired suspension as active (like the sign-in check does). */
function effective(d: Record<string, any>) {
  let status = String(d.status || "active").toLowerCase();
  if (status === "suspended" && d.expires_at && new Date(d.expires_at).getTime() <= Date.now()) status = "active";
  if (status !== "suspended" && status !== "banned") status = "active";
  return status as AdminUser["status"];
}

function shape(acct: any, mod: Record<string, any>, admins: string[], pro = false): AdminUser {
  const email = String(acct.email || "").toLowerCase();
  const status = effective(mod);
  return {
    uid: String(acct.localId),
    email: acct.email || "",
    name: acct.displayName || "",
    created: msToIso(acct.createdAt),
    lastLogin: msToIso(acct.lastLoginAt) || msToIso(acct.lastRefreshAt ? Date.parse(acct.lastRefreshAt) : null),
    disabled: Boolean(acct.disabled),
    isAdmin: Boolean(email && admins.includes(email)),
    status,
    warnings: Number(mod.warnings || 0),
    last_warning: mod.last_warning || null,
    reason: status === "active" ? null : mod.reason || null,
    expires_at: status === "suspended" ? mod.expires_at || null : null,
    pro,
  };
}

/** All Firebase Auth accounts (Identity Toolkit admin batchGet, up to 3,000) + their moderation docs. */
export async function listUsers(db: Firestore, env: Env): Promise<AdminUser[]> {
  const token = await accessToken(env);
  const accounts: any[] = [];
  let pageToken = "";
  for (let page = 0; page < 3; page++) {
    const qs = new URLSearchParams({ maxResults: "1000" });
    if (pageToken) qs.set("nextPageToken", pageToken);
    const res = await fetch(`${IDT}/${env.FIREBASE_PROJECT_ID}/accounts:batchGet?${qs}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Could not load accounts (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as any;
    accounts.push(...(data.users || []));
    pageToken = data.nextPageToken || "";
    if (!pageToken) break;
  }
  // One query for every moderation doc (only moderated users have one).
  const mods = await db.query("", "user_moderation", {
    limit: 3000,
    select: ["status", "warnings", "last_warning", "reason", "expires_at"],
  });
  const byUid = new Map(mods.map((d) => [d.id, d.data]));
  // 4.3w: who has Rosen Pro (one query, only the Pro fields of users/{uid}).
  const profiles = await db.query("", "users", { limit: 3000, select: PRO_FIELD_LIST }).catch(() => []);
  const proUids = new Set(profiles.filter((d) => isProActive(d.data)).map((d) => d.id));
  const admins = adminEmails(env);
  return accounts
    .map((a) => shape(a, byUid.get(String(a.localId)) || {}, admins, proUids.has(String(a.localId))))
    .sort((a, b) => (b.lastLogin || "").localeCompare(a.lastLogin || ""));
}

async function lookup(env: Env, uid: string): Promise<any | null> {
  const token = await accessToken(env);
  const res = await fetch(`${IDT}/${env.FIREBASE_PROJECT_ID}/accounts:lookup`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ localId: [uid] }),
  });
  if (!res.ok) throw new Error(`Account lookup failed (${res.status})`);
  const data = (await res.json()) as any;
  return data.users?.[0] || null;
}

function parseLog(d: { id: string; data: Record<string, any> }): LogEntry {
  return {
    id: d.id,
    action: String(d.data.action || "action"),
    reason: String(d.data.reason || ""),
    target_uid: String(d.data.target_uid || ""),
    target_email: String(d.data.target_email || ""),
    admin_email: String(d.data.admin_email || ""),
    duration_days: d.data.duration_days == null ? null : Number(d.data.duration_days),
    created_at: d.data.created_at || null,
  };
}
const newestFirst = (a: LogEntry, b: LogEntry) => (b.created_at || "").localeCompare(a.created_at || "");

/** One user's last 10 actions (same as Streamlit's "Moderation history"). */
export async function userHistory(db: Firestore, uid: string): Promise<LogEntry[]> {
  const docs = await db.query(`user_moderation/${uid}`, "actions", { limit: 100 });
  return docs.map(parseLog).sort(newestFirst).slice(0, 10);
}

/**
 * Recent actions across everyone: reads the actions of the 25 most recently moderated users in parallel.
 * (A collection-group query sorted by date would need a Firestore index Max would have to create.)
 */
export async function recentLog(db: Firestore): Promise<LogEntry[]> {
  const mods = await db.query("", "user_moderation", {
    orderBy: [{ field: "updated_at", direction: "DESCENDING" }],
    limit: 25,
    select: ["updated_at"],
  });
  const lists = await Promise.all(mods.map((m) => db.query(`user_moderation/${m.id}`, "actions", { limit: 30 }).catch(() => [])));
  return lists.flat().map(parseLog).sort(newestFirst).slice(0, 40);
}

export async function applyAction(
  db: Firestore,
  env: Env,
  admin: User,
  targetUid: string,
  body: { action?: string; reason?: string; days?: number },
): Promise<{ ok: true; user: AdminUser } | { ok: false; status: number; message: string }> {
  const action = String(body.action || "").trim().toLowerCase() as ModAction;
  const reason = String(body.reason || "").trim().slice(0, 500);
  if (!ACTIONS.includes(action)) return { ok: false, status: 400, message: "Choose a valid moderation action." };
  if (action !== "unban" && !reason) return { ok: false, status: 400, message: "A reason is required for moderation actions." };
  let days: number | null = null;
  if (action === "temporary suspension") {
    days = Math.floor(Number(body.days ?? 1));
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      return { ok: false, status: 400, message: "Suspension duration must be between 1 and 365 days." };
    }
  }
  if (targetUid === admin.uid) return { ok: false, status: 403, message: "You can't moderate your own account." };

  const acct = await lookup(env, targetUid);
  if (!acct) return { ok: false, status: 404, message: "That account no longer exists." };
  const targetEmail = String(acct.email || "");
  if (targetEmail && adminEmails(env).includes(targetEmail.toLowerCase())) {
    return { ok: false, status: 403, message: "Admins can't be moderated from here." };
  }

  const path = `user_moderation/${targetUid}`;
  const current = (await db.get(path))?.data || {};
  const fields: Record<string, any> = { uid: targetUid, email: targetEmail };
  const transforms: any[] = [serverTime("updated_at")];

  if (action === "warning") {
    fields.status = current.status || "active";
    fields.last_warning = reason;
    transforms.push({ fieldPath: "warnings", increment: { integerValue: "1" } }, serverTime("last_warning_at"));
  } else if (action === "temporary suspension") {
    fields.status = "suspended";
    fields.reason = reason;
    fields.expires_at = new Date(Date.now() + days! * 86_400_000);
    transforms.push(serverTime("suspended_at"));
  } else if (action === "permanent ban") {
    fields.status = "banned";
    fields.reason = reason;
    fields.expires_at = null;
    transforms.push(serverTime("banned_at"));
  } else {
    fields.status = "active";
    fields.reason = null;
    fields.expires_at = null;
    transforms.push(serverTime("unbanned_at"));
  }

  const logId = db.newId();
  await db.commit([
    {
      update: { name: db.docName(path), fields: toFields(fields) },
      updateMask: { fieldPaths: Object.keys(fields) }, // merge, like Streamlit's set(..., merge=True)
      updateTransforms: transforms,
    },
    {
      update: {
        name: db.docName(`${path}/actions/${logId}`),
        fields: toFields({
          action,
          reason: reason || "Administrator restored account access.",
          target_uid: targetUid,
          target_email: targetEmail,
          admin_uid: admin.uid,
          admin_email: admin.email,
          duration_days: days,
        }),
      },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at")],
    },
  ]);

  const [after, prof] = await Promise.all([db.get(path), db.get(`users/${targetUid}`, PRO_FIELD_LIST).catch(() => null)]);
  return { ok: true, user: shape(acct, after?.data || {}, adminEmails(env), isProActive(prof?.data)) };
}

/**
 * 4.3w Rosen Pro: an admin turns Pro on or off for an account (POST /api/admin/users/:uid/pro {pro, reason?}).
 * Admins may give themselves Pro (Max testing his own account) — unlike moderation, this can't lock anyone out.
 * Logged like a moderation action ("pro granted" / "pro removed") so it shows in the actions log, and
 * user_moderation/{uid}.updated_at is bumped so the recent log picks it up. It never touches status.
 */
export async function setUserPro(
  db: Firestore,
  env: Env,
  admin: User,
  targetUid: string,
  body: { pro?: unknown; reason?: unknown },
): Promise<{ ok: true; user: AdminUser } | { ok: false; status: number; message: string }> {
  if (typeof body.pro !== "boolean") return { ok: false, status: 400, message: "Choose Pro on or off." };
  const reason = String(body.reason || "").trim().slice(0, 500);
  const acct = await lookup(env, targetUid);
  if (!acct) return { ok: false, status: 404, message: "That account no longer exists." };
  const targetEmail = String(acct.email || "");
  await setProFlag(db, targetUid, { on: body.pro, source: "admin", by: admin.email });
  const path = `user_moderation/${targetUid}`;
  await db.commit([
    {
      update: { name: db.docName(path), fields: toFields({ uid: targetUid, email: targetEmail }) },
      updateMask: { fieldPaths: ["uid", "email"] },
      updateTransforms: [serverTime("updated_at")],
    },
    {
      update: {
        name: db.docName(`${path}/actions/${db.newId()}`),
        fields: toFields({
          action: body.pro ? "pro granted" : "pro removed",
          reason: reason || (body.pro ? "Rosen Pro turned on by an admin." : "Rosen Pro turned off by an admin."),
          target_uid: targetUid,
          target_email: targetEmail,
          admin_uid: admin.uid,
          admin_email: admin.email,
          duration_days: null,
        }),
      },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at")],
    },
  ]);
  const [mod, prof] = await Promise.all([db.get(path), db.get(`users/${targetUid}`, PRO_FIELD_LIST)]);
  return { ok: true, user: shape(acct, mod?.data || {}, adminEmails(env), isProActive(prof?.data)) };
}
