// 4.1w FastAsk API (signed-in users only; auth + moderation are checked in index.ts before this runs).
// One doc per user: users/{uid}/fastask/buttons { buttons: [{id, label, prompt}], updated_at }.
// No doc yet → the starter buttons are returned (nothing is written until the user saves a change).
// Rosen's AI never sees this list: tapping a button just sends its prompt as a normal message.
//
// 4.3w Rosen Pro: Pro users get 16 buttons, free users 8 (the limit comes from index.ts → readPro()).
// Losing Pro never deletes buttons: GET shows only the first 8, and a free save keeps the stored
// buttons after the 8th (the "hidden" ones) at the end of the list, untouched.
import { Firestore, serverTime, toFields } from "./firestore";
import { FASTASK_DOC, MAX_BUTTONS, MAX_BUTTONS_PRO, STARTER_BUTTONS, cleanButtons, readButtons } from "../src/fastask";

type Reply = { status: number; body: unknown };

export async function handleFastAsk(db: Firestore, uid: string, method: string, body: any, limit = MAX_BUTTONS): Promise<Reply> {
  const path = FASTASK_DOC(uid);
  if (method === "GET") {
    const doc = await db.get(path, ["buttons"]);
    if (!doc) return { status: 200, body: { buttons: STARTER_BUTTONS, custom: false, limit, hidden: 0 } };
    const all = readButtons(doc.data.buttons, MAX_BUTTONS_PRO);
    return { status: 200, body: { buttons: all.slice(0, limit), custom: true, limit, hidden: Math.max(0, all.length - limit) } };
  }
  if (method === "PUT") {
    const c = cleanButtons(body?.buttons, limit);
    if (!c.ok) return { status: 400, body: { error: c.message } };
    let stored = c.value;
    if (limit < MAX_BUTTONS_PRO) {
      // Keep buttons saved while on Pro that the free limit doesn't show (never deleted on downgrade).
      const old = await db.get(path, ["buttons"]);
      const ids = new Set(stored.map((b) => b.id));
      const tail = readButtons(old?.data.buttons, MAX_BUTTONS_PRO).slice(limit).filter((b) => !ids.has(b.id));
      stored = [...stored, ...tail].slice(0, MAX_BUTTONS_PRO);
    }
    await db.commit([
      {
        update: { name: db.docName(path), fields: toFields({ buttons: stored as any }) },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
    return { status: 200, body: { buttons: c.value, custom: true, limit, hidden: stored.length - c.value.length } };
  }
  return { status: 404, body: { error: "Not found" } };
}
