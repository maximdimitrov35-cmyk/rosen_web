// 4.3w Rosen Pro Phase 3 — 👥 Shared Notes API. Lives under /api/notes, so (like all Notes routes) every call
// needs the CALLER's unlocked Hash Pass — the owner's to manage shares, the recipient's to read shared notes.
//
// Storage: note_shares/{ownerUid}_{noteId}  { owner_uid, owner_email, note_id, members: [uid], perms: {uid: "view"|"edit"},
//          emails: {uid: email}, updated_at }. The note itself stays ONLY in the owner's users/{uid}/notes_normal/{id}
// (one copy, so edits show up for everyone). "Shared with me" = where members array-contains uid (automatic index).
//
//   Owner:     GET    /api/notes/shares/:noteId            → { recipients, limit, pro }
//              POST   /api/notes/shares/:noteId {email, perm}  Pro only (add or change)
//              PATCH  /api/notes/shares/:noteId/:uid {perm}    Pro only
//              DELETE /api/notes/shares/:noteId/:uid           always (revoke; also after Pro ends)
//   Recipient: GET    /api/notes/shared                    → { notes }
//              PATCH  /api/notes/shared/:shareId {title, body, tags}   only with "edit"
//              DELETE /api/notes/shared/:shareId           leave the share
// Rosen's AI never reads shared-with-me notes: the Allow card only ever reads the user's OWN notes_normal.
import { Firestore, serverTime, toFields } from "./firestore";
import { findUserByEmail } from "./accounts";
import { readPro } from "./pro";
import type { Env } from "./firestore";
import { NOTE_COLLECTION, cleanNote, cleanTags } from "../src/notes";
import { SHARES_COLLECTION, SHARE_LIMITS, isEmail, isSharePerm, normEmail, shareDocId, type ShareRecipient, type SharedNote } from "../src/shares";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHARE_ID = /^[A-Za-z0-9_-]{1,200}$/;

function recipientsOf(data: Record<string, any> | undefined): ShareRecipient[] {
  const members: string[] = Array.isArray(data?.members) ? data!.members.filter((x: unknown) => typeof x === "string") : [];
  const perms = (data?.perms || {}) as Record<string, string>;
  const emails = (data?.emails || {}) as Record<string, string>;
  return members.map((uid) => ({ uid, email: String(emails[uid] || ""), perm: perms[uid] === "edit" ? "edit" : "view" }));
}

function shareFields(owner: { uid: string; email: string }, noteId: string, list: ShareRecipient[]) {
  return {
    owner_uid: owner.uid,
    owner_email: owner.email,
    note_id: noteId,
    members: list.map((r) => r.uid),
    perms: Object.fromEntries(list.map((r) => [r.uid, r.perm])),
    emails: Object.fromEntries(list.map((r) => [r.uid, r.email])),
  };
}

async function writeShare(db: Firestore, owner: { uid: string; email: string }, noteId: string, list: ShareRecipient[], prevUpdateTime?: string) {
  const name = db.docName(`${SHARES_COLLECTION}/${shareDocId(owner.uid, noteId)}`);
  if (!list.length) return db.commit([{ delete: name }]);
  return db.commit([
    {
      update: { name, fields: toFields(shareFields(owner, noteId, list) as any) },
      currentDocument: prevUpdateTime ? { updateTime: prevUpdateTime } : { exists: false },
      updateTransforms: [serverTime("updated_at")],
    },
  ]);
}

export async function handleShares(
  db: Firestore,
  env: Env,
  user: { uid: string; email: string },
  method: string,
  path: string,
  body: any,
): Promise<Reply> {
  const uid = user.uid;
  // ---------------- Owner side ----------------
  const om = path.match(/^\/shares\/([A-Za-z0-9_-]{1,64})(?:\/([A-Za-z0-9_-]{1,128}))?$/);
  if (om) {
    const noteId = om[1];
    const noteDoc = await db.get(`users/${uid}/${NOTE_COLLECTION.normal}/${noteId}`, ["title"]);
    if (!noteDoc) {
      const priv = await db.get(`users/${uid}/${NOTE_COLLECTION.private}/${noteId}`, ["title"]);
      return priv ? no("Private notes can never be shared.", 400) : no("That note no longer exists.", 404);
    }
    const sharePath = `${SHARES_COLLECTION}/${shareDocId(uid, noteId)}`;
    const share = await db.get(sharePath);
    const list = recipientsOf(share?.data);
    const pro = (await readPro(db, uid)).pro;
    if (!om[2] && method === "GET") return ok({ recipients: list, limit: SHARE_LIMITS.recipients, pro });
    const owner = { uid, email: normEmail(user.email) };
    const save = async (next: ShareRecipient[]) => {
      try {
        await writeShare(db, owner, noteId, next, share?.updateTime);
      } catch {
        return no("Sharing just changed. Please try again.", 409);
      }
      return ok({ recipients: next, limit: SHARE_LIMITS.recipients, pro });
    };
    if (!om[2] && method === "POST") {
      if (!pro) return no("Sharing notes is a Rosen Pro feature.", 403, { pro: true });
      const email = normEmail(body?.email);
      if (!isEmail(email)) return no("Please enter a valid email address.");
      if (!isSharePerm(body?.perm)) return no("Pick View only or Can edit.");
      if (email === owner.email) return no("That's your own email.");
      let target: any = null;
      try {
        target = await findUserByEmail(env, email);
      } catch {
        return no("Couldn't check that email right now. Please try again.", 502);
      }
      if (!target?.localId || target.disabled) return no("No Rosen account uses that email.", 404);
      if (target.localId === uid) return no("That's your own email.");
      const existing = list.find((r) => r.uid === target.localId);
      if (!existing && list.length >= SHARE_LIMITS.recipients) return no(`A note can be shared with up to ${SHARE_LIMITS.recipients} people.`, 409);
      const next = existing ? list.map((r) => (r.uid === target.localId ? { ...r, perm: body.perm, email } : r)) : [...list, { uid: target.localId, email, perm: body.perm }];
      return save(next);
    }
    if (om[2]) {
      const who = list.find((r) => r.uid === om[2]);
      if (!who) return no("That person no longer has access.", 404);
      if (method === "DELETE") return save(list.filter((r) => r.uid !== who.uid)); // revoke: always allowed
      if (method === "PATCH") {
        if (!pro) return no("Sharing notes is a Rosen Pro feature.", 403, { pro: true });
        if (!isSharePerm(body?.perm)) return no("Pick View only or Can edit.");
        return save(list.map((r) => (r.uid === who.uid ? { ...r, perm: body.perm } : r)));
      }
    }
    return no("Not found", 404);
  }

  // ---------------- Recipient side ----------------
  if (path === "/shared" && method === "GET") {
    const shares = await db.query("", SHARES_COLLECTION, { where: { field: "members", op: "ARRAY_CONTAINS", value: uid }, limit: SHARE_LIMITS.sharedList });
    const notes = await Promise.all(
      shares.map(async (s): Promise<SharedNote | null> => {
        const owner = String(s.data.owner_uid || "");
        const nid = String(s.data.note_id || "");
        if (!ID.test(nid) || !owner) return null;
        // Only the owner's NORMAL notes collection is ever read here (a note moved to Private disappears).
        const n = await db.get(`users/${owner}/${NOTE_COLLECTION.normal}/${nid}`, ["title", "body", "tags", "updated_at"]).catch(() => null);
        if (!n) return null;
        return {
          share_id: s.id,
          owner_email: String(s.data.owner_email || ""),
          perm: (s.data.perms || {})[uid] === "edit" ? "edit" : "view",
          title: String(n.data.title || ""),
          body: String(n.data.body || ""),
          tags: cleanTags(n.data.tags),
          updated_at: n.data.updated_at ? String(n.data.updated_at) : null,
        };
      }),
    );
    return ok({ notes: notes.filter(Boolean).sort((a, b) => String(b!.updated_at || "").localeCompare(String(a!.updated_at || ""))) });
  }
  const rm = path.match(/^\/shared\/([A-Za-z0-9_-]{1,200})$/);
  if (rm && SHARE_ID.test(rm[1])) {
    const share = await db.get(`${SHARES_COLLECTION}/${rm[1]}`);
    const list = recipientsOf(share?.data);
    const me = list.find((r) => r.uid === uid);
    if (!share || !me) return no("That note isn't shared with you any more.", 404);
    const owner = { uid: String(share.data.owner_uid || ""), email: String(share.data.owner_email || "") };
    const nid = String(share.data.note_id || "");
    if (method === "DELETE") {
      try {
        await writeShare(db, owner, nid, list.filter((r) => r.uid !== uid), share.updateTime);
      } catch {
        return no("Sharing just changed. Please try again.", 409);
      }
      return ok({ ok: true });
    }
    if (method === "PATCH") {
      if (me.perm !== "edit") return no("You can only view this note.", 403);
      const notePath = `users/${owner.uid}/${NOTE_COLLECTION.normal}/${nid}`;
      const old = await db.get(notePath);
      if (!old) return no("That note isn't shared with you any more.", 404);
      // The OWNER's size limit applies (60,000 with their Pro, 20,000 without). An unchanged long body is kept.
      const limit = (await readPro(db, owner.uid)).limits.noteChars;
      const keepsBody = !("body" in (body || {})) || body.body === old.data.body;
      const merged = { title: old.data.title, body: old.data.body, tags: old.data.tags, ...body, pinned: old.data.pinned === true };
      const c = cleanNote(merged, keepsBody ? Math.max(limit, String(old.data.body || "").length) : limit);
      if (!c.ok) return no(c.message);
      try {
        await db.commit([
          {
            update: { name: old.name, fields: toFields({ title: c.value.title, body: c.value.body, tags: c.value.tags } as any) },
            updateMask: { fieldPaths: ["title", "body", "tags"] },
            currentDocument: { updateTime: old.updateTime },
            updateTransforms: [serverTime("updated_at")],
          },
        ]);
      } catch {
        return no("This note just changed. Reload it and try again.", 409);
      }
      return ok({ note: { share_id: rm[1], owner_email: owner.email, perm: me.perm, title: c.value.title, body: c.value.body, tags: c.value.tags, updated_at: new Date().toISOString() } });
    }
  }
  return no("Not found", 404);
}

/** Owner deleted a note or moved it to Private → its share doc goes too (a Private note is never shared). */
export const shareCleanupWrite = (db: Firestore, ownerUid: string, noteId: string) => ({ delete: db.docName(`${SHARES_COLLECTION}/${shareDocId(ownerUid, noteId)}`) });
