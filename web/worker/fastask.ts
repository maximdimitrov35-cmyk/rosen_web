// 4.1w FastAsk API (signed-in users only; auth + moderation are checked in index.ts before this runs).
// One doc per user: users/{uid}/fastask/buttons { buttons: [{id, label, prompt}], updated_at }.
// No doc yet → the starter buttons are returned (nothing is written until the user saves a change).
// Rosen's AI never sees this list: tapping a button just sends its prompt as a normal message.
import { Firestore, serverTime, toFields } from "./firestore";
import { FASTASK_DOC, STARTER_BUTTONS, cleanButtons, readButtons } from "../src/fastask";

type Reply = { status: number; body: unknown };

export async function handleFastAsk(db: Firestore, uid: string, method: string, body: any): Promise<Reply> {
  const path = FASTASK_DOC(uid);
  if (method === "GET") {
    const doc = await db.get(path, ["buttons"]);
    if (!doc) return { status: 200, body: { buttons: STARTER_BUTTONS, custom: false } };
    return { status: 200, body: { buttons: readButtons(doc.data.buttons), custom: true } };
  }
  if (method === "PUT") {
    const c = cleanButtons(body?.buttons);
    if (!c.ok) return { status: 400, body: { error: c.message } };
    await db.commit([
      {
        update: { name: db.docName(path), fields: toFields({ buttons: c.value as any }) },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
    return { status: 200, body: { buttons: c.value, custom: true } };
  }
  return { status: 404, body: { error: "Not found" } };
}
