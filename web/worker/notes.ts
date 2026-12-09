// 4.0w Notes API (behind the Hash Pass, checked in index.ts) + the one door Rosen's chat has to notes.
import { Firestore, serverTime, toFields, type Doc } from "./firestore";
import { MAX_NOTES, NOTE_COLLECTION, cleanNote, cleanTags, isSection, notesForPrompt, type Note, type NoteSection } from "../src/notes";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400): Reply => ({ status, body: { error: message } });
const FIELDS = ["title", "body", "tags", "pinned", "updated_at"];

const toNote = (d: Doc, section: NoteSection): Note => ({
  id: d.id,
  section,
  title: String(d.data.title || ""),
  body: String(d.data.body || ""),
  tags: cleanTags(d.data.tags),
  pinned: d.data.pinned === true,
  updated_at: d.data.updated_at ? String(d.data.updated_at) : null,
});

async function countAll(db: Firestore, uid: string) {
  const [a, b] = await Promise.all([db.count(`users/${uid}`, NOTE_COLLECTION.normal), db.count(`users/${uid}`, NOTE_COLLECTION.private)]);
  return a + b;
}

export async function handleNotes(db: Firestore, uid: string, method: string, path: string, url: URL, body: any): Promise<Reply> {
  const base = `users/${uid}`;
  // GET /api/notes?section=normal|private
  if (path === "" && method === "GET") {
    const section = url.searchParams.get("section");
    if (!isSection(section)) return no("Pick Normal or Private.");
    const docs = await db.query(base, NOTE_COLLECTION[section], { select: FIELDS, orderBy: [{ field: "updated_at", direction: "DESCENDING" }], limit: MAX_NOTES });
    return ok({ notes: docs.map((d) => toNote(d, section)) });
  }
  // POST /api/notes {section, title, body, tags, pinned}
  if (path === "" && method === "POST") {
    if (!isSection(body?.section)) return no("Pick Normal or Private.");
    const c = cleanNote(body);
    if (!c.ok) return no(c.message);
    if ((await countAll(db, uid)) >= MAX_NOTES) return no(`You've reached ${MAX_NOTES.toLocaleString("en-US")} notes. Delete some first.`, 409);
    const id = db.newId();
    await db.commit([
      {
        update: { name: db.docName(`${base}/${NOTE_COLLECTION[body.section as NoteSection]}/${id}`), fields: toFields(c.value as any) },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    return ok({ note: { id, section: body.section, ...c.value, updated_at: new Date().toISOString() } });
  }
  // PATCH /api/notes/:section/:id {title, body, tags, pinned, move_to?} · DELETE /api/notes/:section/:id
  const m = path.match(/^\/(normal|private)\/([A-Za-z0-9_-]{1,64})$/);
  if (m) {
    const section = m[1] as NoteSection;
    const docPath = `${base}/${NOTE_COLLECTION[section]}/${m[2]}`;
    if (method === "DELETE") {
      await db.commit([{ delete: db.docName(docPath) }]);
      return ok({ ok: true });
    }
    if (method === "PATCH") {
      const old = await db.get(docPath);
      if (!old) return no("That note no longer exists.", 404);
      const merged = { ...toNote(old, section), ...body };
      const c = cleanNote(merged);
      if (!c.ok) return no(c.message);
      const target: NoteSection = isSection(body?.move_to) ? body.move_to : section;
      if (target !== section) {
        // Moving between Normal and Private: one atomic write creates it there and deletes it here.
        await db.commit([
          {
            update: { name: db.docName(`${base}/${NOTE_COLLECTION[target]}/${m[2]}`), fields: toFields({ ...c.value, created_at: old.data.created_at ? new Date(old.data.created_at) : new Date() } as any) },
            currentDocument: { exists: false },
            updateTransforms: [serverTime("updated_at")],
          },
          { delete: old.name, currentDocument: { exists: true } },
        ]);
      } else {
        await db.commit([
          {
            update: { name: old.name, fields: toFields(c.value as any) },
            updateMask: { fieldPaths: ["title", "body", "tags", "pinned"] },
            currentDocument: { exists: true },
            updateTransforms: [serverTime("updated_at")],
          },
        ]);
      }
      return ok({ note: { id: m[2], section: target, ...c.value, updated_at: new Date().toISOString() } });
    }
  }
  return no("Not found", 404);
}

/**
 * The ONLY way chat reaches notes. Reads Normal notes only (the private collection is never queried here),
 * picks the most relevant ones for the question, ~6,000 characters max. Called only after the user
 * tapped "Allow this once" / "Allow for the whole chat".
 */
export async function normalNotesForChat(db: Firestore, uid: string, question: string) {
  const docs = await db.query(`users/${uid}`, NOTE_COLLECTION.normal, {
    select: FIELDS,
    orderBy: [{ field: "updated_at", direction: "DESCENDING" }],
    limit: 300,
  });
  return notesForPrompt(docs.map((d) => toNote(d, "normal")), question);
}
