// 5.0w Phase 2: account creation with emailed codes (same rules + same Firestore
// documents as Streamlit 3.7w), and guest sessions.
import { Firestore, accessToken, serverTime, toFields, type Env } from "./firestore";
import { sendMail } from "./mail";

const CODE_LIFETIME_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_S = 60;
const MAX_SENDS = 3;
const SEND_WINDOW_MS = 15 * 60 * 1000;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const GUEST_MESSAGE_LIMIT = 20;
export const GUEST_COOLDOWN_S = 3;
export const GUEST_IMAGE_LIMIT = 2;
export const GUEST_FILE_LIMIT = 3;
const GUEST_SESSION_MS = 24 * 60 * 60 * 1000;

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export function maskEmail(email: string) {
  const [name, domain] = email.split("@");
  return name && domain ? `${name[0]}•••@${domain}` : email;
}
const norm = (e: string) => String(e || "").trim().toLowerCase();

// Same document keys as Streamlit: sha256(email) for signup, sha256("purpose:email") otherwise.
async function verificationPath(email: string, purpose: string) {
  const raw = purpose === "signup" ? norm(email) : `${purpose}:${norm(email)}`;
  return `email_verifications/${await sha256Hex(raw)}`;
}
const codeHash = (email: string, code: string) => sha256Hex(`${norm(email)}:${code}`);

function emailText(purpose: string, code: string) {
  if (purpose === "hash_pass")
    return {
      subject: `${code} is your Rosen Hash Pass recovery code`,
      body:
        `Your Rosen Hash Pass recovery code is: ${code}\n\n` +
        "Enter this code in Rosen to set a new Hash Pass. It expires in 10 minutes and can only be used once.\n\n" +
        "If you didn't ask to reset your Hash Pass, you can ignore this email — your current Hash Pass still works.\n\n— Rosen AI",
    };
  if (purpose === "password_reset")
    return {
      subject: `${code} is your Rosen AI password code`,
      body:
        `Your Rosen AI password code is: ${code}\n\n` +
        "Enter this code in Rosen to set a new password for your account. If you signed up with Google, this adds a password so you can also log in with email and password. It expires in 10 minutes and can only be used once.\n\n" +
        "If you didn't ask for this, you can ignore this email — nothing changes.\n\n— Rosen AI",
    };
  return {
    subject: `${code} is your Rosen AI verification code`,
    body:
      "Welcome to Rosen AI!\n\n" +
      `Your verification code is: ${code}\n\n` +
      "Enter this code in Rosen to finish creating your account. It expires in 10 minutes and can only be used once.\n\n" +
      "If you didn't try to create a Rosen AI account, you can ignore this email.\n\n— Rosen AI",
  };
}

export async function issueCode(db: Firestore, env: Env, email: string, purpose: string): Promise<{ ok: boolean; message: string }> {
  const path = await verificationPath(email, purpose);
  const doc = await db.get(path);
  const d = doc?.data || {};
  const now = Date.now();
  let windowStart = d.window_start ? Date.parse(d.window_start) : 0;
  let sendCount = Number(d.send_count || 0);
  if (!windowStart || now - windowStart > SEND_WINDOW_MS) {
    windowStart = now;
    sendCount = 0;
  }
  if (d.last_sent) {
    const wait = RESEND_COOLDOWN_S - (now - Date.parse(d.last_sent)) / 1000;
    if (wait > 0) return { ok: false, message: `Please wait ${Math.floor(wait) + 1} seconds before requesting another code.` };
  }
  if (sendCount >= MAX_SENDS) return { ok: false, message: "Too many codes requested. Please wait 15 minutes and try again." };

  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  const code = String(n).padStart(6, "0");
  try {
    const { subject, body } = emailText(purpose, code);
    await sendMail(env, norm(email), subject, body);
  } catch (err) {
    console.error("Code email failed", String(err));
    return { ok: false, message: "We couldn't send the verification email. Please try again in a moment." };
  }
  await db.commit([
    {
      update: {
        name: db.docName(path),
        fields: toFields({
          code_hash: await codeHash(email, code),
          expires_at: new Date(now + CODE_LIFETIME_MS),
          attempts: 0,
          last_sent: new Date(now),
          window_start: new Date(windowStart),
          send_count: sendCount + 1,
        }),
      },
    },
  ]);
  return { ok: true, message: `We sent a 6-digit code to ${maskEmail(norm(email))}.` };
}

export async function checkCode(db: Firestore, email: string, code: string, purpose: string): Promise<{ ok: boolean; message: string }> {
  const path = await verificationPath(email, purpose);
  const doc = await db.get(path);
  const invalid = { ok: false, message: "This code is no longer valid. Please request a new one." };
  if (!doc || !doc.data.code_hash) return invalid;
  const d = doc.data;
  const clearCode = (extra: Record<string, any> = {}) =>
    db.commit([
      {
        update: { name: doc.name, fields: toFields(extra) },
        updateMask: { fieldPaths: ["code_hash", ...Object.keys(extra)] },
      },
    ]);
  if (Date.now() > Date.parse(d.expires_at || "0")) {
    await clearCode();
    return { ok: false, message: "This code has expired. Please request a new one." };
  }
  let attempts = Number(d.attempts || 0);
  if (attempts >= MAX_ATTEMPTS) {
    await clearCode();
    return { ok: false, message: "Too many incorrect attempts. Please request a new code." };
  }
  if (sameString(d.code_hash, await codeHash(email, String(code).trim()))) {
    await db.commit([{ delete: doc.name }]);
    return { ok: true, message: "" };
  }
  attempts += 1;
  const remaining = MAX_ATTEMPTS - attempts;
  if (remaining <= 0) {
    await clearCode({ attempts });
    return { ok: false, message: "Too many incorrect attempts. Please request a new code." };
  }
  await db.commit([
    { update: { name: doc.name, fields: toFields({ attempts }) }, updateMask: { fieldPaths: ["attempts"] } },
  ]);
  return { ok: false, message: `Incorrect code. ${remaining} attempt${remaining !== 1 ? "s" : ""} left.` };
}

// ---------- Firebase Auth admin (Identity Toolkit, via the service account) ----------
async function identity(env: Env, method: string, body: unknown) {
  const token = await accessToken(env);
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/accounts${method ? ":" + method : ""}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(String(data?.error?.message || `identity ${method} ${res.status}`));
  return data;
}

export async function findUserByEmail(env: Env, email: string): Promise<any | null> {
  const data = await identity(env, "lookup", { email: [norm(email)] });
  return data.users?.[0] || null;
}

export function passwordProblem(password: string) {
  if (!password) return "Please enter a password.";
  if (password.length < 6) return "Password must be at least 6 characters.";
  if (password.length > 128) return "That password is too long.";
  return "";
}

export async function signupStart(db: Firestore, env: Env, email: string, password: string) {
  email = norm(email);
  if (!EMAIL_PATTERN.test(email)) return { ok: false, message: "Please enter a valid email address." };
  const problem = passwordProblem(password);
  if (problem) return { ok: false, message: problem };
  if (await findUserByEmail(env, email)) return { ok: false, message: "An account with this email already exists. Try logging in instead." };
  return issueCode(db, env, email, "signup");
}

export async function signupFinish(db: Firestore, env: Env, email: string, password: string, code: string) {
  email = norm(email);
  const problem = passwordProblem(password);
  if (problem) return { ok: false, message: problem };
  if (await findUserByEmail(env, email)) return { ok: false, message: "An account with this email already exists. Try logging in instead." };
  const check = await checkCode(db, email, code, "signup");
  if (!check.ok) return check;
  // The account is only created once the code is correct, then marked verified.
  const created = await identity(env, "", { email, password, emailVerified: true });
  if (created.localId) await identity(env, "update", { localId: created.localId, emailVerified: true }).catch(() => {});
  return { ok: true, message: "Account created." };
}

// Forgot password / add a password to a Google-only account (same 'password_reset' purpose).
export async function resetStart(db: Firestore, env: Env, email: string) {
  email = norm(email);
  if (!EMAIL_PATTERN.test(email)) return { ok: false, message: "Please enter a valid email address." };
  const user = await findUserByEmail(env, email);
  // Same answer either way so nobody can probe which emails have accounts.
  if (!user) return { ok: true, message: `If ${maskEmail(email)} has a Rosen account, a code is on its way.` };
  const r = await issueCode(db, env, email, "password_reset");
  return r.ok ? { ok: true, message: `If ${maskEmail(email)} has a Rosen account, a code is on its way.` } : r;
}

export async function resetFinish(db: Firestore, env: Env, email: string, password: string, code: string) {
  email = norm(email);
  const problem = passwordProblem(password);
  if (problem) return { ok: false, message: problem };
  const check = await checkCode(db, email, code, "password_reset");
  if (!check.ok) return check;
  const user = await findUserByEmail(env, email);
  if (!user) return { ok: false, message: "This code is no longer valid. Please request a new one." };
  // Sets the password on the SAME Firebase account (also works for Google-only accounts).
  await identity(env, "update", { localId: user.localId, password, emailVerified: true });
  return { ok: true, message: "Password saved." };
}

// ---------- Guest sessions ----------
async function guestKey(env: Env) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("rosen-guest-v1:" + sa.private_key));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function guestStart(db: Firestore, env: Env) {
  const id = db.newId();
  const now = Date.now();
  await db.commit([
    {
      update: {
        name: db.docName(`guest_sessions/${id}`),
        fields: toFields({ messages: 0, images: 0, files: 0, last_message_at: null, expires_at: new Date(now + GUEST_SESSION_MS) }),
      },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at")],
    },
  ]);
  const sig = await crypto.subtle.sign("HMAC", await guestKey(env), new TextEncoder().encode(id));
  return { token: `${id}.${b64url(sig)}`, usage: emptyUsage() };
}

export interface GuestUsage {
  messages: number;
  images: number;
  files: number;
  limits: { messages: number; images: number; files: number };
}
const emptyUsage = (): GuestUsage => ({
  messages: 0,
  images: 0,
  files: 0,
  limits: { messages: GUEST_MESSAGE_LIMIT, images: GUEST_IMAGE_LIMIT, files: GUEST_FILE_LIMIT },
});

/** Checks the guest token and counts this message atomically (20 messages, 2 images, 3 files). */
export async function guestUse(
  db: Firestore,
  env: Env,
  token: string,
  want: { files: number; images: number; weatherWait?: boolean; resume?: boolean },
): Promise<{ error?: string; status?: number; usage?: GuestUsage }> {
  const ended = { error: "Your guest session ended. Start a new one.", status: 401 };
  const [id, sig] = String(token || "").split(".");
  if (!id || !sig || !/^[A-Za-z0-9]{20}$/.test(id)) return ended;
  const expected = b64url(await crypto.subtle.sign("HMAC", await guestKey(env), new TextEncoder().encode(id)));
  if (!sameString(expected, sig)) return ended;
  for (let attempt = 0; attempt < 3; attempt++) {
    const doc = await db.get(`guest_sessions/${id}`);
    if (!doc || Date.now() > Date.parse(doc.data.expires_at || "0")) return ended;
    const usage: GuestUsage = {
      ...emptyUsage(),
      messages: Number(doc.data.messages || 0),
      images: Number(doc.data.images || 0),
      files: Number(doc.data.files || 0),
    };
    if (want.resume) {
      // Answering the weather question the guest already asked (and paid for) once their
      // location arrives. Only allowed once, right after the "allow location" reply.
      if (doc.data.weather_wait !== true) return { error: "Ask Росен about the weather again.", status: 400, usage };
      try {
        await db.commit([
          {
            update: { name: doc.name, fields: toFields({ weather_wait: false }) },
            updateMask: { fieldPaths: ["weather_wait"] },
            currentDocument: { updateTime: doc.updateTime },
          },
        ]);
        return { usage };
      } catch {
        continue;
      }
    }
    if (usage.messages >= GUEST_MESSAGE_LIMIT)
      return { error: `You've used all ${GUEST_MESSAGE_LIMIT} guest messages for this session. Create a free account to keep chatting with Росен.`, status: 429, usage };
    if (doc.data.last_message_at) {
      const wait = GUEST_COOLDOWN_S - (Date.now() - Date.parse(doc.data.last_message_at)) / 1000;
      if (wait > 0) return { error: `Please wait ${Math.floor(wait) + 1} second(s) before sending another message.`, status: 429, usage };
    }
    if (want.files && usage.files + want.files > GUEST_FILE_LIMIT)
      return { error: `Guests can upload ${GUEST_FILE_LIMIT} files per session (${Math.max(GUEST_FILE_LIMIT - usage.files, 0)} left). Create a free account for unlimited uploads.`, status: 429, usage };
    if (want.images && usage.images >= GUEST_IMAGE_LIMIT)
      return { error: `Guests can create ${GUEST_IMAGE_LIMIT} images per session. Create a free account to make more.`, status: 429, usage };
    const next = { ...usage, messages: usage.messages + 1, images: usage.images + want.images, files: usage.files + want.files };
    try {
      await db.commit([
        {
          update: {
            name: doc.name,
            fields: toFields({
              messages: next.messages,
              images: next.images,
              files: next.files,
              last_message_at: new Date(),
              weather_wait: Boolean(want.weatherWait),
            }),
          },
          updateMask: { fieldPaths: ["messages", "images", "files", "last_message_at", "weather_wait"] },
          currentDocument: { updateTime: doc.updateTime },
        },
      ]);
      return { usage: next };
    } catch {
      /* two messages at once; re-read and try again */
    }
  }
  return { error: "Please wait a moment and try again.", status: 429 };
}
