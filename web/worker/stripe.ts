// 4.3w Rosen Pro — Stripe payments (Checkout + Customer Portal + webhook).
// Plain fetch against Stripe's REST API (form-encoded) and Web Crypto HMAC for webhook signatures — no SDK.
// Works in TEST mode now (sk_test_… keys); going live = swapping the keys/price in Cloudflare, no code change.
// Rosen never states a price: the price lives only in Stripe and is shown by Stripe's own Checkout page.
import { Firestore, serverTime, toFields, type Env } from "./firestore";
import { PRO_FIELD_LIST, PRO_FIELDS, isProActive } from "../src/pro";

export interface StripeEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_ID?: string;
  APP_URL?: string;
}

export const DEFAULT_APP_URL = "https://rosen-ai.maximdimitrov35.workers.dev";
/** Pro stays on this long after the paid period ends (a late renewal webhook never cuts anyone off early). */
export const GRACE_MS = 2 * 24 * 60 * 60 * 1000;
/** Webhook signatures older than this are refused (replay protection). */
export const SIGNATURE_TOLERANCE_S = 5 * 60;

/** Fields on users/{uid} that only the Worker writes. */
export const STRIPE_FIELDS = {
  customer: "stripe_customer_id",
  subscription: "stripe_subscription_id",
  status: "stripe_status",
  periodEnd: "stripe_period_end", // ISO, end of the paid period (shown in ⚙️ Settings)
  cancelAtEnd: "stripe_cancel_at_period_end",
  eventAt: "stripe_event_at", // Stripe event `created` (seconds) of the last applied event — older events are ignored
} as const;
export const STRIPE_FIELD_LIST: string[] = Object.values(STRIPE_FIELDS);

export const HANDLED_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
] as const;

export const paymentsEnabled = (env: StripeEnv) => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_ID && env.STRIPE_WEBHOOK_SECRET);
const appUrl = (env: StripeEnv) => (env.APP_URL || DEFAULT_APP_URL).replace(/\/+$/, "");
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// ── Stripe REST ────────────────────────────────────────────────────────────────────────────────────

/** Flattens {a: {b: 1}, c: [{d: 2}]} into Stripe's form encoding a[b]=1&c[0][d]=2. */
export function formEncode(obj: Record<string, unknown>, prefix = "", out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === "object" && x ? formEncode(x as any, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === "object") formEncode(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export class StripeError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function stripe(env: StripeEnv, method: "GET" | "POST", path: string, body?: Record<string, unknown>) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: body ? formEncode(body).toString() : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    // Never echo Stripe's raw error to users (it can mention keys/ids); log the type only.
    console.error("stripe error", res.status, data?.error?.type, data?.error?.code);
    throw new StripeError("stripe", res.status);
  }
  return data;
}

/** Checkout's own languages that match Rosen's (others → "auto"). */
const checkoutLocale = (lang: string) => (lang === "bg" || lang === "fr" || lang === "ru" ? lang : "auto");

export async function createCheckout(env: StripeEnv, user: { uid: string; email: string }, customerId: string | null, lang: string) {
  const base = appUrl(env);
  const session = await stripe(env, "POST", "checkout/sessions", {
    mode: "subscription",
    line_items: [{ price: env.STRIPE_PRICE_ID, quantity: 1 }],
    success_url: `${base}/?pro=success`,
    cancel_url: `${base}/?pro=cancel`,
    client_reference_id: user.uid,
    metadata: { uid: user.uid },
    subscription_data: { metadata: { uid: user.uid } },
    locale: checkoutLocale(lang),
    ...(customerId ? { customer: customerId } : user.email ? { customer_email: user.email } : {}),
  });
  if (typeof session?.url !== "string") throw new StripeError("no url", 502);
  return session.url as string;
}

export async function createPortal(env: StripeEnv, customerId: string) {
  const session = await stripe(env, "POST", "billing_portal/sessions", { customer: customerId, return_url: `${appUrl(env)}/?pro=portal` });
  if (typeof session?.url !== "string") throw new StripeError("no url", 502);
  return session.url as string;
}

// ── Webhook signature (Stripe-Signature: t=…,v1=…) ──────────────────────────────────────────────────

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signPayload(secret: string, timestamp: number, payload: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${payload}`)));
}

/** true only for a correctly signed, fresh payload. */
export async function verifySignature(payload: string, header: string | null, secret: string, nowS = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  let t = 0;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s?.trim());
    if (k === "t") t = Number(v);
    else if (k === "v1" && v) sigs.push(v);
  }
  if (!Number.isFinite(t) || t <= 0 || !sigs.length) return false;
  if (Math.abs(nowS - t) > SIGNATURE_TOLERANCE_S) return false;
  const expected = await signPayload(secret, t, payload);
  return sigs.some((s) => safeEqual(s, expected));
}

// ── Webhook events → users/{uid} ─────────────────────────────────────────────────────────────────────

/** current_period_end moved onto subscription items in newer Stripe API versions; read both. */
export function periodEnd(sub: any): number | null {
  const top = Number(sub?.current_period_end);
  if (Number.isFinite(top) && top > 0) return top;
  const items: any[] = sub?.items?.data || [];
  const ends = items.map((i) => Number(i?.current_period_end)).filter((n) => Number.isFinite(n) && n > 0);
  return ends.length ? Math.max(...ends) : null;
}

const ACTIVE = new Set(["active", "trialing", "past_due"]);
const ENDED = new Set(["canceled", "unpaid", "incomplete_expired"]);

async function uidForCustomer(db: Firestore, customer: string): Promise<string | null> {
  if (!customer) return null;
  const rows = await db.query("", "users", { where: { field: STRIPE_FIELDS.customer, equals: customer }, select: [STRIPE_FIELDS.customer], limit: 1 });
  const name = rows[0]?.name || "";
  return name.split("/").pop() || null;
}

type Plan = { uid: string; customer?: string; subId?: string; sub?: any; off?: boolean; status?: string; failed?: boolean };

/** Works out who and what an event is about. Returns null when the event isn't for Rosen (skip, still 200). */
async function planFor(db: Firestore, env: StripeEnv, event: any): Promise<Plan | null> {
  const obj = event?.data?.object || {};
  const customer = typeof obj.customer === "string" ? obj.customer : obj.customer?.id;
  switch (event.type) {
    case "checkout.session.completed": {
      if (obj.mode !== "subscription") return null;
      const uid = String(obj.client_reference_id || obj.metadata?.uid || "");
      if (!UID_RE.test(uid)) return null;
      const subId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id;
      // The session has no period end, so read the subscription once (1 subrequest) to turn Pro on straight away.
      const sub = subId ? await stripe(env, "GET", `subscriptions/${encodeURIComponent(subId)}`) : null;
      return { uid, customer, subId, sub };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      let uid = String(obj.metadata?.uid || "");
      if (!UID_RE.test(uid)) uid = (await uidForCustomer(db, customer)) || "";
      if (!UID_RE.test(uid)) return null;
      return { uid, customer, subId: obj.id, sub: obj, off: event.type === "customer.subscription.deleted" };
    }
    case "invoice.payment_failed": {
      const uid = (await uidForCustomer(db, customer)) || String(obj.subscription_details?.metadata?.uid || obj.parent?.subscription_details?.metadata?.uid || "");
      if (!UID_RE.test(uid)) return null;
      return { uid, customer, failed: true };
    }
  }
  return null;
}

/**
 * Applies one verified event. Idempotent: the event id is written to stripe_events/{id} with an
 * "must not exist" precondition in the SAME commit as the user update, so a retried event changes nothing.
 */
export async function applyEvent(db: Firestore, env: StripeEnv, event: any): Promise<{ applied: boolean; reason?: string }> {
  if (!event?.id || !(HANDLED_EVENTS as readonly string[]).includes(event.type)) return { applied: false, reason: "ignored" };
  const done = await db.get(`stripe_events/${event.id}`, ["type"]).catch(() => null);
  if (done) return { applied: false, reason: "duplicate" };
  const plan = await planFor(db, env, event);
  if (!plan) return { applied: false, reason: "not for rosen" };

  const cur = (await db.get(`users/${plan.uid}`, [...PRO_FIELD_LIST, ...STRIPE_FIELD_LIST]).catch(() => null))?.data || {};
  const created = Number(event.created) || 0;
  const stale = created && Number(cur[STRIPE_FIELDS.eventAt] || 0) > created; // an older event arriving late
  const adminActive = cur[PRO_FIELDS.source] === "admin" && isProActive(cur);

  const fields: Record<string, any> = {};
  if (plan.customer) fields[STRIPE_FIELDS.customer] = plan.customer;
  let pro: { on: boolean; expiresAt?: Date } | null = null;

  if (plan.failed) {
    // Stripe retries the card; Pro keeps running until the stored expiry (period end + grace) unless a renewal lands.
    if (!stale) fields[STRIPE_FIELDS.status] = "payment_failed";
  } else if (plan.sub && !stale) {
    const sub = plan.sub;
    const status = plan.off ? "canceled" : String(sub.status || "");
    const end = periodEnd(sub);
    fields[STRIPE_FIELDS.subscription] = plan.subId || sub.id || "";
    fields[STRIPE_FIELDS.status] = status;
    fields[STRIPE_FIELDS.cancelAtEnd] = Boolean(sub.cancel_at_period_end);
    if (end) fields[STRIPE_FIELDS.periodEnd] = new Date(end * 1000).toISOString();
    fields[STRIPE_FIELDS.eventAt] = created;
    if (plan.off || ENDED.has(status)) pro = { on: false };
    else if (ACTIVE.has(status) && end) pro = { on: true, expiresAt: new Date(end * 1000 + GRACE_MS) };
    // "incomplete" (first payment not done yet) changes nothing.
  }

  // An active admin grant always wins: Stripe never turns it off or swaps its source.
  // Turning off only happens if the Pro currently on the account came from Stripe.
  if (pro && adminActive) pro = null;
  if (pro && !pro.on && cur[PRO_FIELDS.source] !== "stripe") pro = null;

  // The Pro switch goes into the same atomic commit (same fields setProFlag writes), so an event is never
  // marked done without its effect. "since" (pro_granted_at) is only set when Pro actually starts.
  const transforms: any[] = [];
  if (pro) {
    fields[PRO_FIELDS.on] = pro.on;
    fields[PRO_FIELDS.source] = "stripe";
    if (pro.on && pro.expiresAt) fields[PRO_FIELDS.expiresAt] = pro.expiresAt.toISOString();
    if (pro.on && !isProActive(cur)) transforms.push(serverTime(PRO_FIELDS.grantedAt));
  }
  const paths = [...Object.keys(fields), ...(pro && !(PRO_FIELDS.expiresAt in fields) ? [PRO_FIELDS.expiresAt] : [])];
  const writes: any[] = [
    {
      update: { name: db.docName(`stripe_events/${event.id}`), fields: toFields({ type: event.type, uid: plan.uid }) },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("at")],
    },
  ];
  if (paths.length)
    writes.push({ update: { name: db.docName(`users/${plan.uid}`), fields: toFields(fields) }, updateMask: { fieldPaths: paths }, updateTransforms: transforms });
  try {
    await db.commit(writes);
  } catch (e) {
    if (/\(409\)/.test(String(e))) return { applied: false, reason: "duplicate" };
    throw e;
  }
  return { applied: true };
}

/** POST /api/stripe/webhook — public; the signature is the only gate. */
export async function handleWebhook(request: Request, env: Env & StripeEnv): Promise<Response> {
  const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  if (!paymentsEnabled(env)) return reply(503, { error: "Payments aren't set up yet." });
  const payload = await request.text();
  if (payload.length > 256_000) return reply(413, { error: "Too big." });
  if (!(await verifySignature(payload, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET || ""))) return reply(400, { error: "Bad signature." });
  let event: any;
  try {
    event = JSON.parse(payload);
  } catch {
    return reply(400, { error: "Bad payload." });
  }
  try {
    const r = await applyEvent(new Firestore(env), env, event);
    return reply(200, { received: true, ...r });
  } catch (e) {
    // 500 → Stripe retries the event later (idempotency makes that safe).
    console.error("stripe webhook failed", event?.type, String(e).slice(0, 200));
    return reply(500, { error: "Try again." });
  }
}

/** What /api/me tells the browser about billing (no ids, no prices). */
export function billingInfo(env: StripeEnv, data: Record<string, any> | null | undefined) {
  const d = data || {};
  return {
    enabled: paymentsEnabled(env),
    testMode: /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY || ""), // a yes/no only — the key itself never leaves the Worker
    hasCustomer: Boolean(d[STRIPE_FIELDS.customer]),
    status: d[STRIPE_FIELDS.status] ? String(d[STRIPE_FIELDS.status]) : null,
    cancelAtPeriodEnd: d[STRIPE_FIELDS.cancelAtEnd] === true,
    periodEnd: d[STRIPE_FIELDS.periodEnd] ? String(d[STRIPE_FIELDS.periodEnd]) : null,
  };
}
