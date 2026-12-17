// 📚 Study Hub Phase 4 — 👥 deck sharing API (under /api/study, signed-in, not behind the Hash Pass).
// Storage: deck_shares/{ownerUid}_{deckId} { owner_uid, owner_email, deck_id, name, emoji, color, card_count,
//          members: [uid], emails: {uid: email}, updated_at }. The deck itself stays ONLY in the owner's study_decks.
//   Owner:     GET    /api/study/deck-shares/:deckId          → DeckSharesState
//              POST   /api/study/deck-shares/:deckId {email}  add someone (Free 2 / Pro 20 shared decks, 10 people each)
//              DELETE /api/study/deck-shares/:deckId/:uid     revoke one person (always allowed)
//              DELETE /api/study/deck-shares/:deckId          stop sharing (always allowed)
//   Recipient: GET    /api/study/shared                       → { decks: SharedDeck[] }
//              GET    /api/study/shared/:shareId              → { deck, cards }   (cards only, nobody's progress)
//              POST   /api/study/shared/:shareId/copy         → { deck }          own copy, fresh progress, own limits
//              DELETE /api/study/shared/:shareId              leave
// Rosen's AI never reads shared-with-me decks. Share-chat links (/s/<id>) are a different feature and untouched.
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import { findUserByEmail } from "./accounts";
import { copyDeckInto, sharedDeckView } from "./study";
import { readDeck } from "../src/study";
import { isEmail, normEmail } from "../src/shares";
import { DECK_SHARES, DECK_SHARE_LIMITS, deckShareId, deckShareLimit, type DeckShareRecipient, type SharedDeck } from "../src/deckshares";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });
const ID = /^[A-Za-z0-9_-]{1,40}$/;

function recipientsOf(data: Record<string, any> | undefined): DeckShareRecipient[] {
  const members: string[] = Array.isArray(data?.members) ? data!.members.filter((x: unknown) => typeof x === "string") : [];
  const emails = (data?.emails || {}) as Record<string, string>;
  return members.map((uid) => ({ uid, email: String(emails[uid] || "") }));
}

export async function handleDeckShares(
  db: Firestore,
  env: Env,
  user: { uid: string; email: string },
  method: string,
  path: string,
  body: any,
  pro: boolean,
  now = Date.now(),
): Promise<Reply | null> {
  const uid = user.uid;
  const om = path.match(/^\/deck-shares\/([^/]+)(?:\/([A-Za-z0-9_-]{1,128}))?$/);
  if (om) {
    const deckId = om[1];
    if (!ID.test(deckId)) return no("Not found", 404);
    const deckDoc = await db.get(`users/${uid}/study_decks/${deckId}`);
    if (!deckDoc) return no("That deck no longer exists.", 404);
    const sharePath = `${DECK_SHARES}/${deckShareId(uid, deckId)}`;
    const [share, mine] = await Promise.all([db.get(sharePath), db.query("", DECK_SHARES, { where: { field: "owner_uid", equals: uid }, select: ["deck_id"], limit: 60 }).catch(() => [] as Doc[])]);
    const list = recipientsOf(share?.data);
    const limit = deckShareLimit(pro);
    const state = (recipients: DeckShareRecipient[], used: number) => ok({ recipients, used, limit, pro });
    if (!om[2] && method === "GET") return state(list, mine.length);
    const save = async (next: DeckShareRecipient[]) => {
      const name = db.docName(sharePath);
      const deck = readDeck(deckId, deckDoc.data);
      try {
        if (!next.length) await db.commit([{ delete: name }]);
        else
          await db.commit([
            {
              update: {
                name,
                fields: toFields({
                  owner_uid: uid,
                  owner_email: normEmail(user.email),
                  deck_id: deckId,
                  name: deck.name,
                  emoji: deck.emoji,
                  color: deck.color,
                  card_count: deck.card_count,
                  members: next.map((r) => r.uid),
                  emails: Object.fromEntries(next.map((r) => [r.uid, r.email])),
                } as any),
              },
              currentDocument: share ? { updateTime: share.updateTime } : { exists: false },
              updateTransforms: [serverTime("updated_at")],
            },
          ]);
      } catch {
        return no("Sharing just changed. Please try again.", 409);
      }
      const used = mine.length + (share ? 0 : next.length ? 1 : 0) - (share && !next.length ? 1 : 0);
      return state(next, Math.max(0, used));
    };
    if (!om[2] && method === "DELETE") return save([]);
    if (!om[2] && method === "POST") {
      const email = normEmail(body?.email);
      if (!isEmail(email)) return no("Please enter a valid email address.");
      if (email === normEmail(user.email)) return no("That's your own email.");
      if (!share && mine.length >= limit)
        return no(pro ? `You can share up to ${limit} decks.` : `Free accounts can share up to ${limit} decks. Rosen Pro shares up to ${DECK_SHARE_LIMITS.proDecks}.`, 403, { limit: "shares", pro: !pro });
      let target: any = null;
      try {
        target = await findUserByEmail(env, email);
      } catch {
        return no("Couldn't check that email right now. Please try again.", 502);
      }
      if (!target?.localId || target.disabled) return no("No Rosen account uses that email.", 404);
      if (target.localId === uid) return no("That's your own email.");
      if (list.some((r) => r.uid === target.localId)) return save(list.map((r) => (r.uid === target.localId ? { ...r, email } : r)));
      if (list.length >= DECK_SHARE_LIMITS.recipients) return no(`A deck can be shared with up to ${DECK_SHARE_LIMITS.recipients} people.`, 409);
      return save([...list, { uid: target.localId, email }]);
    }
    if (om[2] && method === "DELETE") {
      if (!list.some((r) => r.uid === om[2])) return no("That person no longer has access.", 404);
      return save(list.filter((r) => r.uid !== om[2])); // revoke: always allowed (also after Pro ends)
    }
    return no("Not found", 404);
  }

  if (path === "/shared" && method === "GET") {
    const shares = await db.query("", DECK_SHARES, { where: { field: "members", op: "ARRAY_CONTAINS", value: uid }, limit: DECK_SHARE_LIMITS.sharedList });
    const decks: SharedDeck[] = shares.map((s) => ({
      share_id: s.id,
      owner_email: String(s.data.owner_email || ""),
      name: String(s.data.name || ""),
      emoji: String(s.data.emoji || "📚"),
      color: String(s.data.color || ""),
      card_count: Number(s.data.card_count || 0),
    }));
    return ok({ decks: decks.sort((a, b) => a.name.localeCompare(b.name)) });
  }
  const rm = path.match(/^\/shared\/([A-Za-z0-9_-]{1,200})(\/copy)?$/);
  if (rm) {
    const share = await db.get(`${DECK_SHARES}/${rm[1]}`);
    const list = recipientsOf(share?.data);
    if (!share || !list.some((r) => r.uid === uid)) return no("That deck isn't shared with you any more.", 404);
    const owner = String(share.data.owner_uid || "");
    const deckId = String(share.data.deck_id || "");
    if (!owner || !ID.test(deckId)) return no("That deck isn't shared with you any more.", 404);
    if (!rm[2] && method === "GET") return sharedDeckView(db, owner, deckId);
    if (rm[2] && method === "POST") return copyDeckInto(db, uid, pro, owner, deckId, now);
    if (!rm[2] && method === "DELETE") {
      const next = list.filter((r) => r.uid !== uid);
      try {
        if (!next.length) await db.commit([{ delete: share.name, currentDocument: { updateTime: share.updateTime } }]);
        else
          await db.commit([
            {
              update: { name: share.name, fields: toFields({ members: next.map((r) => r.uid), emails: Object.fromEntries(next.map((r) => [r.uid, r.email])) } as any) },
              updateMask: { fieldPaths: ["members", "emails"] },
              currentDocument: { updateTime: share.updateTime },
            },
          ]);
      } catch {
        return no("Sharing just changed. Please try again.", 409);
      }
      return ok({ ok: true });
    }
    return no("Not found", 404);
  }
  return null;
}
