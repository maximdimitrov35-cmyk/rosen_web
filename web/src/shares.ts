// 4.3w Rosen Pro Phase 3 — 👥 Shared Notes: shared by the browser and the Worker.
// A Normal note can be shared with other signed-in Rosen users (by email): view-only or can-edit.
// Private notes can never be shared. Sharing needs Rosen Pro for the owner; recipients can be free.

export type SharePerm = "view" | "edit";
export const isSharePerm = (v: unknown): v is SharePerm => v === "view" || v === "edit";
export const SHARE_LIMITS = {
  recipients: 10, // per note
  sharedList: 30, // "Shared with me" shows up to 30 notes (each one is a separate read; keeps a request under the free plan's 50 subrequests)
} as const;
export const SHARES_COLLECTION = "note_shares";
/** One share doc per shared note: note_shares/{ownerUid}_{noteId}. */
export const shareDocId = (ownerUid: string, noteId: string) => `${ownerUid}_${noteId}`;

export interface ShareRecipient {
  uid: string;
  email: string;
  perm: SharePerm;
}
export interface SharedNote {
  share_id: string;
  owner_email: string;
  perm: SharePerm;
  title: string;
  body: string;
  tags: string[];
  updated_at: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normEmail = (v: unknown) => String(v ?? "").trim().toLowerCase().slice(0, 254);
export const isEmail = (v: string) => EMAIL_RE.test(v);
