// 4.3w Rosen Pro — server side. users/{uid}.pro is the only source of truth; every gate reads it here.
//
// Who can turn Pro on:
//   • an admin, from 🛡️ Moderation (POST /api/admin/users/:uid/pro) — source "admin"
//   • Stripe: worker/stripe.ts (Checkout + Customer Portal + signed webhook) writes the same fields with
//     source "stripe" and an expiry (paid period end + 2 days). An active admin grant always wins.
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

// Stripe payments live in worker/stripe.ts (4.3w). Nothing in Rosen states a price; it lives only in Stripe.
