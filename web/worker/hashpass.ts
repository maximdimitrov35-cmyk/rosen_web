// 5.0w Hash Pass — the separate per-user passcode in front of 💰 Finances & Notes.
// Same "door" model and the SAME Firestore document as Streamlit 3.9w
// (users/{uid}/security/hash_pass), so a Hash Pass made on Streamlit still works:
//   salt: 16 random bytes as hex, hash: scrypt(passcode utf-8, salt, n=2^14, r=8, p=1, dklen=32) as hex,
//   scrypt: {n, r, p}, created_at, updated_at, failed_attempts, locked_until (timestamp or null).
// The passcode gates the pages; it does NOT encrypt any data. Only the salted hash is stored.
import { scryptSync } from "node:crypto";
import { Firestore, toFields, type Env } from "./firestore";
import { checkCode, issueCode, maskEmail } from "./accounts";

export const HASH_PASS_MIN_LENGTH = 8;
export const HASH_PASS_MAX_LENGTH = 256; // Streamlit had no cap; this only stops silly-sized input
export const HASH_PASS_MAX_ATTEMPTS = 5;
export const HASH_PASS_LOCKOUT_MS = 15 * 60 * 1000;
export const HASH_PASS_IDLE_MS = 15 * 60 * 1000;
export const HASH_PASS_SCRYPT = { n: 2 ** 14, r: 8, p: 1 };
export const HASH_PASS_PURPOSE = "hash_pass"; // same email-code purpose as Streamlit

const path = (uid: string) => `users/${uid}/security/hash_pass`;

function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const toHex = (u: Uint8Array) => [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
function fromHex(hex: string): Uint8Array {
  const clean = String(hex || "");
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(clean)) throw new Error("bad salt");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Only accept sane scrypt settings from the stored record (no one can make the Worker burn CPU). */
function safeParams(p: any) {
  const n = Number(p?.n),
    r = Number(p?.r),
    q = Number(p?.p);
  const ok = Number.isInteger(n) && n >= 1024 && n <= 2 ** 15 && (n & (n - 1)) === 0 && Number.isInteger(r) && r >= 1 && r <= 16 && Number.isInteger(q) && q >= 1 && q <= 2;
  return ok ? { n, r, p: q } : HASH_PASS_SCRYPT;
}

/** Same as Streamlit's _hash_pass_digest (hashlib.scrypt … dklen=32).hex(). */
export function hashPassDigest(passcode: string, saltHex: string, params?: any): string {
  const { n, r, p } = safeParams(params || HASH_PASS_SCRYPT);
  return scryptSync(String(passcode ?? ""), fromHex(saltHex), 32, { N: n, r, p, maxmem: 64 * 1024 * 1024 }).toString("hex");
}

/** Same rules and messages as Streamlit's hash_pass_requirements_error. */
export function hashPassProblem(passcode: string, confirm?: string): string {
  const pass = String(passcode ?? "");
  if ([...pass].length < HASH_PASS_MIN_LENGTH) return `Your Hash Pass must be at least ${HASH_PASS_MIN_LENGTH} characters.`;
  if (pass.length > HASH_PASS_MAX_LENGTH) return "That Hash Pass is too long.";
  if (!/\p{L}/u.test(pass)) return "Your Hash Pass must include at least one letter.";
  if (!/\p{Nd}/u.test(pass)) return "Your Hash Pass must include at least one number.";
  if (confirm !== undefined && pass !== confirm) return "The two Hash Passes don't match.";
  return "";
}

const lockRemainingS = (d: any) => {
  const until = d?.locked_until ? Date.parse(d.locked_until) : 0;
  return until ? Math.max(0, Math.floor((until - Date.now()) / 1000)) : 0;
};
// Streamlit used remaining // 60 + 1, which said "6 minutes" for exactly 5:00 left; rounding up is accurate.
const minutesLeft = (s: number) => Math.max(1, Math.ceil(s / 60));

// ---------- unlock token (stateless HMAC, 15 min idle) ----------
// "<uid>.<expiresMs>.<saltPrefix>.<sig>". Setting a new Hash Pass changes the salt, so old tokens stop working.
async function vaultKey(env: Env) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("rosen-hashpass-v1:" + sa.private_key));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sign(env: Env, payload: string) {
  return b64url(await crypto.subtle.sign("HMAC", await vaultKey(env), new TextEncoder().encode(payload)));
}

export async function makeUnlockToken(env: Env, uid: string, saltHex: string, now = Date.now()) {
  const expires = now + HASH_PASS_IDLE_MS;
  const payload = `${uid}.${expires}.${String(saltHex).slice(0, 12)}`;
  return { token: `${payload}.${await sign(env, payload)}`, expires_at: new Date(expires).toISOString() };
}

/**
 * Checks an unlock token for this user. 4.0w's Finances / Notes APIs should call this
 * before touching anything. Returns a fresh token (idle timer restarted) when valid.
 */
export async function requireUnlocked(db: Firestore, env: Env, uid: string, token: string) {
  const parts = String(token || "").split(".");
  if (parts.length !== 4) return null;
  const [tUid, exp, saltPrefix, sig] = parts;
  if (tUid !== uid || !/^\d{10,16}$/.test(exp) || Date.now() > Number(exp)) return null;
  if (!sameString(await sign(env, `${tUid}.${exp}.${saltPrefix}`), sig)) return null;
  const doc = await db.get(path(uid), ["salt"]);
  if (!doc?.data.salt || String(doc.data.salt).slice(0, 12) !== saltPrefix) return null;
  return makeUnlockToken(env, uid, doc.data.salt);
}

// ---------- routes ----------
type Result = { status: number; body: Record<string, any> };
const ok = (body: Record<string, any> = {}): Result => ({ status: 200, body: { ok: true, ...body } });
const no = (message: string, status = 400, extra: Record<string, any> = {}): Result => ({
  status,
  body: { ok: false, error: message, message, ...extra },
});

async function load(db: Firestore, uid: string) {
  return db.get(path(uid));
}

async function save(db: Firestore, uid: string, passcode: string, existing: Record<string, any> | null) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const now = new Date();
  const created = existing?.created_at ? new Date(existing.created_at) : now;
  // Full replace, like Streamlit's .set(...)
  await db.commit([
    {
      update: {
        name: db.docName(path(uid)),
        fields: toFields({
          salt,
          hash: hashPassDigest(passcode, salt),
          scrypt: { ...HASH_PASS_SCRYPT },
          created_at: isNaN(created.getTime()) ? now : created,
          updated_at: now,
          failed_attempts: 0,
          locked_until: null,
        }),
      },
    },
  ]);
  return salt;
}

export async function hashPassStatus(db: Firestore, uid: string, email: string): Promise<Result> {
  const doc = await load(db, uid);
  const has = Boolean(doc?.data.hash && doc?.data.salt);
  return ok({ exists: has, locked_seconds: has ? lockRemainingS(doc!.data) : 0, email: email ? maskEmail(email) : "" });
}

/** First-time setup. Refuses to overwrite an existing Hash Pass (that needs the email code). */
export async function hashPassCreate(db: Firestore, env: Env, uid: string, passcode: string, confirm: string): Promise<Result> {
  const doc = await load(db, uid);
  if (doc?.data.hash && doc?.data.salt) return no("You already have a Hash Pass. Enter it, or reset it with an email code.", 409);
  const problem = hashPassProblem(passcode, confirm);
  if (problem) return no(problem);
  const salt = await save(db, uid, passcode, doc?.data || null);
  return ok({ message: "Your Hash Pass is set.", ...(await makeUnlockToken(env, uid, salt)) });
}

/** Unlock. 5 wrong tries lock it for 15 minutes (counted on the server, same messages as Streamlit). */
export async function hashPassUnlock(db: Firestore, env: Env, uid: string, passcode: string): Promise<Result> {
  let doc = await load(db, uid);
  if (!doc || !doc.data.hash || !doc.data.salt) return no("You haven't set a Hash Pass yet.", 400, { exists: false });
  const remaining = lockRemainingS(doc.data);
  if (remaining)
    return no(`Too many wrong tries. Hash Pass is locked for ${minutesLeft(remaining)} more minute(s).`, 423, { locked_seconds: remaining });
  if (!String(passcode ?? "")) return no("Enter your Hash Pass.");
  // The scrypt check is the expensive part, so it runs once; only the counter write is retried.
  const salt = String(doc.data.salt);
  let actual = "";
  try {
    actual = hashPassDigest(String(passcode), salt, doc.data.scrypt);
  } catch {
    return no("Your Hash Pass record looks damaged. Reset it with an email code.", 500);
  }
  if (sameString(String(doc.data.hash), actual)) {
    if (Number(doc.data.failed_attempts || 0) || doc.data.locked_until) {
      await db.commit([
        {
          update: { name: doc.name, fields: toFields({ failed_attempts: 0, locked_until: null }) },
          updateMask: { fieldPaths: ["failed_attempts", "locked_until"] },
        },
      ]);
    }
    return ok(await makeUnlockToken(env, uid, salt));
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      doc = await load(db, uid);
      // Reset to a new Hash Pass in the meantime, or already locked by another wrong try.
      if (!doc || String(doc.data.salt) !== salt) return no("Your Hash Pass just changed. Please try again.", 409);
      const r = lockRemainingS(doc.data);
      if (r) return no(`Too many wrong tries. Hash Pass is locked for ${minutesLeft(r)} more minute(s).`, 423, { locked_seconds: r });
    }
    const attempts = Number(doc!.data.failed_attempts || 0) + 1;
    const locking = attempts >= HASH_PASS_MAX_ATTEMPTS;
    const fields: Record<string, number | Date> = locking
      ? { failed_attempts: 0, locked_until: new Date(Date.now() + HASH_PASS_LOCKOUT_MS) }
      : { failed_attempts: attempts };
    try {
      await db.commit([
        {
          update: { name: doc!.name, fields: toFields(fields) },
          updateMask: { fieldPaths: Object.keys(fields) },
          // Two wrong tries at once must both count: only write over the version we read.
          ...(doc!.updateTime ? { currentDocument: { updateTime: doc!.updateTime } } : {}),
        },
      ]);
    } catch {
      continue; // changed in between: re-read and count again
    }
    if (locking)
      return no("Too many wrong tries. Hash Pass is locked for 15 minutes.", 423, { locked_seconds: HASH_PASS_LOCKOUT_MS / 1000 });
    const left = HASH_PASS_MAX_ATTEMPTS - attempts;
    return no(`Wrong Hash Pass. ${left} attempt${left !== 1 ? "s" : ""} left.`, 401, { attempts_left: left });
  }
  return no("Please wait a moment and try again.", 429);
}

export async function hashPassRecoverStart(db: Firestore, env: Env, email: string): Promise<Result> {
  if (!email) return no("Your account has no email address, so a recovery code can't be sent.");
  const r = await issueCode(db, env, email, HASH_PASS_PURPOSE);
  return r.ok ? ok({ message: r.message }) : no(r.message, 429);
}

/** Email code + new Hash Pass. Same order as Streamlit: check the new Hash Pass first, then the code. */
export async function hashPassRecoverFinish(
  db: Firestore,
  env: Env,
  uid: string,
  email: string,
  code: string,
  passcode: string,
  confirm: string,
): Promise<Result> {
  if (!email) return no("Your account has no email address, so a recovery code can't be sent.");
  const problem = hashPassProblem(passcode, confirm);
  if (problem) return no(problem);
  const check = await checkCode(db, email, String(code || "").trim(), HASH_PASS_PURPOSE);
  if (!check.ok) return no(check.message);
  const doc = await load(db, uid);
  const salt = await save(db, uid, passcode, doc?.data || null);
  return ok({ message: "Your new Hash Pass is set.", ...(await makeUnlockToken(env, uid, salt)) });
}
