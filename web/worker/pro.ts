// 4.3w Rosen Pro — server side. users/{uid}.pro is the only source of truth; every gate reads it here.
//
// Who can turn Pro on:
//   • an admin, from 🛡️ Moderation (POST /api/admin/users/:uid/pro) — source "admin"
//   • later: Stripe. Not wired yet (Max's Stripe account is waiting for verification).
//     The hook is setProFlag(db, uid, { on, source: "stripe", expiresAt }) — see the Stripe notes at
//     the bottom of this file. No Stripe keys or routes exist in this build.
import { Firestore, serverTime, toFields } from "./firestore";
import { PRO_FIELDS, PRO_FIELD_LIST, isProActive, limitsFor, type Limits, type ProSource } from "../src/pro";

export interface ProState {
  pro: boolean;
  limits: Limits;
}

export const proState = (data: Record<string, any> | null | undefined): ProState => {
  const pro = isProActive(data);
  return { pro, limits: limitsFor(pro) };
};

/** Reads only the Pro fields of users/{uid}. A failed read counts as free (never grants Pro by accident). */
export async function readPro(db: Firestore, uid: string): Promise<ProState> {
  const doc = await db.get(`users/${uid}`, PRO_FIELD_LIST).catch(() => null);
  return proState(doc?.data);
}

/**
 * Turns Pro on or off for one user. updateMask touches only the Pro fields; everything else on
 * users/{uid} is kept. Turning Pro off keeps the user's data (chats, pins, buttons, memory, custom
 * personality); the gates just go back to the free limits.
 */
export async function setProFlag(
  db: Firestore,
  uid: string,
  opts: { on: boolean; source: ProSource; expiresAt?: Date | null; by?: string },
) {
  const fields: Record<string, any> = {
    [PRO_FIELDS.on]: opts.on,
    [PRO_FIELDS.source]: opts.source,
  };
  if (opts.on && opts.expiresAt) fields[PRO_FIELDS.expiresAt] = opts.expiresAt.toISOString();
  if (opts.by) fields[PRO_FIELDS.grantedBy] = opts.by;
  // In the mask but not in fields → removed (no expiry on a plain grant; off clears the expiry too).
  const paths = [PRO_FIELDS.on, PRO_FIELDS.source, PRO_FIELDS.expiresAt, ...(opts.by ? [PRO_FIELDS.grantedBy] : [])];
  await db.commit([
    {
      update: { name: db.docName(`users/${uid}`), fields: toFields(fields) },
      updateMask: { fieldPaths: paths },
      updateTransforms: opts.on ? [serverTime(PRO_FIELDS.grantedAt)] : [],
    },
  ]);
}

/*
 * ── Stripe (later) ────────────────────────────────────────────────────────────────────────────────
 * When Max's Stripe account is verified (under 18: a guardian must own it), the plan is:
 *   1. POST /api/pro/checkout (signed in) → creates a Stripe Checkout Session (mode "subscription")
 *      with client_reference_id = uid, and returns its URL. Secret: STRIPE_SECRET_KEY (wrangler secret).
 *   2. POST /api/stripe/webhook (public) → verify the Stripe-Signature header with STRIPE_WEBHOOK_SECRET,
 *      then on checkout.session.completed / customer.subscription.updated call
 *        setProFlag(db, uid, { on: true, source: "stripe", expiresAt: new Date(current_period_end * 1000) })
 *      and on customer.subscription.deleted call setProFlag(db, uid, { on: false, source: "stripe" }).
 *   3. Keep stripe_customer_id on users/{uid} so the webhook can map customer → uid.
 * Because expiresAt is stored, a missed renewal webhook ends Pro on its own at the period end.
 * Nothing here states a price; the price lives only in Stripe.
 */
