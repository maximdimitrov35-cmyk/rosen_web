// 4.3w Rosen Pro — 🧠 Memory Manager API. Signed-in users only (auth + moderation are checked in index.ts).
// Doc: users/{uid}/memory/profile { items: string[], paused?: bool } — the same doc and `items` field
// Streamlit wrote and Rosen's chat reads (index.ts sendMessage). Every write uses an updateMask, so
// any other field on the doc is kept.
//
//   GET    /api/memory                → { items, paused, limit, pro }
//   POST   /api/memory/delete {index, text}  everyone (free + Pro): delete one item
//   PUT    /api/memory {items}        Pro only: add / edit / reorder (≤ 60 items, ≤ 300 characters each)
//   PUT    /api/memory/paused {paused} everyone: pause = Rosen reads no memories at all
//
// Free users: see the list (Rosen uses the first 30) + delete + pause. Pro: add/edit, Rosen uses 60.
import { Firestore, toFields } from "./firestore";
import { MAX_LIMITS, MEMORY_ITEM_MAX, type Limits } from "../src/pro";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400): Reply => ({ status, body: { error: message } });

export const MEMORY_DOC = (uid: string) => `users/${uid}/memory/profile`;

/** Stored items, cleaned for showing (strings only, no blanks). Never more than the Pro maximum. */
export function readMemoryItems(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((s): s is string => typeof s === "string" && !!s.trim())
    .map((s) => s.trim())
    .slice(0, MAX_LIMITS.memory);
}

/** What Rosen's chat gets: nothing when paused, else the first `limit` items. */
export function memoryForChat(data: Record<string, any> | null | undefined, limit: number): string[] {
  if (!data || data.paused === true) return [];
  return readMemoryItems(data.items).slice(0, limit);
}

export async function handleMemory(
  db: Firestore,
  uid: string,
  method: string,
  sub: string,
  body: any,
  pro: { pro: boolean; limits: Limits },
): Promise<Reply> {
  const path = MEMORY_DOC(uid);
  if (sub === "" && method === "GET") {
    const doc = await db.get(path, ["items", "paused"]);
    return ok({ items: readMemoryItems(doc?.data.items), paused: doc?.data.paused === true, limit: pro.limits.memory, pro: pro.pro });
  }

  if (sub === "/paused" && method === "PUT") {
    if (typeof body?.paused !== "boolean") return no("That doesn't look right.");
    await db.commit([{ update: { name: db.docName(path), fields: toFields({ paused: body.paused }) }, updateMask: { fieldPaths: ["paused"] } }]);
    return ok({ ok: true, paused: body.paused });
  }

  if (sub === "/delete" && method === "POST") {
    const doc = await db.get(path);
    const items = readMemoryItems(doc?.data.items);
    const i = Number(body?.index);
    // The text must match too, so a stale list on another device never deletes the wrong memory.
    if (!doc || !Number.isInteger(i) || i < 0 || i >= items.length || items[i] !== String(body?.text ?? "").trim())
      return no("That memory changed. Refresh and try again.", 409);
    const next = items.filter((_, k) => k !== i);
    try {
      await db.commit([
        {
          update: { name: doc.name, fields: toFields({ items: next }) },
          updateMask: { fieldPaths: ["items"] },
          currentDocument: { updateTime: doc.updateTime },
        },
      ]);
    } catch {
      return no("That memory changed. Refresh and try again.", 409);
    }
    return ok({ items: next });
  }

  if (sub === "" && method === "PUT") {
    if (!pro.pro) return no("Editing memories is a Rosen Pro feature.", 403);
    if (!Array.isArray(body?.items)) return no("That doesn't look right.");
    if (body.items.length > pro.limits.memory) return no(`Rosen can remember up to ${pro.limits.memory} things.`);
    const items: string[] = [];
    for (const raw of body.items) {
      if (typeof raw !== "string") return no("That doesn't look right.");
      const s = raw.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
      if (!s) continue; // a blank row is just dropped
      if (Array.from(s).length > MEMORY_ITEM_MAX) return no(`Each memory can be up to ${MEMORY_ITEM_MAX} characters.`);
      items.push(s);
    }
    await db.commit([{ update: { name: db.docName(path), fields: toFields({ items }) }, updateMask: { fieldPaths: ["items"] } }]);
    return ok({ items });
  }
  return no("Not found", 404);
}
