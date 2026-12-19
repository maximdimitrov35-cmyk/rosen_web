// 🖼️ Rosen Canvas (Phase 1) — API. Signed-in only (auth + moderation are checked in index.ts first). Not behind the
// Hash Pass (like Study Hub). No AI calls here: Rosen edits a Canvas through normal chat (a [[ROSEN_CANVAS]] block that
// the user accepts in the browser), and the browser saves the result with PUT.
//
//   GET    /api/canvas                      → { canvases:[meta], count, limits, pro }
//   POST   /api/canvas                      {title, kind, lang, content}           → { canvas }   (plan cap: 5 free / 50 Pro)
//   GET    /api/canvas/:id                  → { canvas }
//   PUT    /api/canvas/:id                  {title?, lang?, content?}              → { canvas }   (autosave; auto-version ≤ every 10 min)
//   DELETE /api/canvas/:id                  → { ok }
//   GET    /api/canvas/:id/versions         → { versions:[meta] }
//   POST   /api/canvas/:id/versions         {content?, reason}                     → { versions }  (before a Rosen edit / 📌)
//   GET    /api/canvas/:id/versions/:v      → { version }
//   POST   /api/canvas/:id/note             {content?}                             → { note }      (💾 a NORMAL note, only on tap)
//
// Downgrading never deletes anything: over-cap users can still open, edit and delete; only "new" is blocked, and a
// Canvas written on Pro keeps its size as long as it doesn't grow past it.
import { Firestore, serverTime, toFields, type Doc } from "./firestore";
import {
  AUTO_VERSION_EVERY_MS,
  CANVAS_COLLECTION,
  CANVAS_ID_RE,
  CANVAS_MAX_BYTES,
  CANVAS_PRO,
  canvasLimitsFor,
  cleanCanvasInput,
  cleanContent,
  cleanLang,
  cleanTitle,
  utf8Bytes,
  type CanvasContext,
  type CanvasLimits,
} from "../src/canvas";
import { NOTE_COLLECTION, cleanNote } from "../src/notes";
import { cleanSketchContent } from "../src/sketch"; // 🎨 Phase 4
import { limitsFor } from "../src/pro";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });
const META = ["title", "kind", "lang", "chars", "updated_at", "created_at"];
const REASONS = new Set(["rosen", "manual", "auto", "restore"]);

export interface CanvasMeta {
  id: string;
  title: string;
  kind: "doc" | "code" | "sketch";
  lang: string;
  chars: number;
  updated_at: string | null;
}
const toMeta = (d: Doc): CanvasMeta => ({
  id: d.id,
  title: String(d.data.title || ""),
  kind: d.data.kind === "code" ? "code" : d.data.kind === "sketch" ? "sketch" : "doc",
  lang: String(d.data.lang || ""),
  chars: Number(d.data.chars || String(d.data.content || "").length || 0),
  updated_at: d.data.updated_at ? String(d.data.updated_at) : null,
});
const toCanvas = (d: Doc) => ({ ...toMeta(d), content: String(d.data.content || "") });

export async function handleCanvas(db: Firestore, uid: string, method: string, path: string, body: any, pro: boolean): Promise<Reply> {
  const lim = canvasLimitsFor(pro);
  const base = `users/${uid}`;
  const col = `${base}/${CANVAS_COLLECTION}`;

  if (path === "" && method === "GET") {
    const docs = await db.query(base, CANVAS_COLLECTION, { select: META, orderBy: [{ field: "updated_at", direction: "DESCENDING" }], limit: CANVAS_PRO.canvases });
    return ok({ canvases: docs.map(toMeta), count: docs.length, limits: lim, pro });
  }

  if (path === "" && method === "POST") {
    const c = cleanCanvasInput(body, lim.chars, lim.sketchBytes);
    if (!c.ok) return no(c.message, c.code === "too_long" ? 413 : 400, { limit: body?.kind === "sketch" ? lim.sketchBytes : lim.chars, pro });
    const count = await db.count(base, CANVAS_COLLECTION);
    if (count >= lim.canvases) return no(`You can have up to ${lim.canvases} canvases${pro ? "" : " on the free plan"}. Delete one first.`, 403, { limit: lim.canvases, pro, kind: "canvases" });
    const id = db.newId();
    await db.commit([
      {
        update: { name: db.docName(`${col}/${id}`), fields: toFields({ ...c.value, chars: c.value.content.length } as any) },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    return ok({ canvas: { id, ...c.value, chars: c.value.content.length, updated_at: new Date().toISOString() } });
  }

  const m = path.match(/^\/([A-Za-z0-9_-]{1,64})(\/versions(?:\/([A-Za-z0-9_-]{1,64}))?|\/note)?$/);
  if (!m || !CANVAS_ID_RE.test(m[1])) return no("Not found", 404);
  const id = m[1];
  const docPath = `${col}/${id}`;

  if (!m[2]) {
    if (method === "GET") {
      const d = await db.get(docPath);
      return d ? ok({ canvas: toCanvas(d) }) : no("That Canvas no longer exists.", 404);
    }
    if (method === "DELETE") {
      await db.deleteRecursive(docPath, ["versions"]);
      return ok({ ok: true });
    }
    if (method === "PUT" || method === "PATCH") {
      const old = await db.get(docPath);
      if (!old) return no("That Canvas no longer exists.", 404);
      const fields: Record<string, any> = {};
      const mask: string[] = [];
      if (typeof body?.title === "string") {
        const t = cleanTitle(body.title);
        if (!t) return no("Give your Canvas a name.");
        fields.title = t;
        mask.push("title");
      }
      if (typeof body?.lang === "string" && old.data.kind === "code") {
        fields.lang = cleanLang(body.lang) || "text";
        mask.push("lang");
      }
      const writes: any[] = [];
      if (typeof body?.content === "string") {
        const oldContent = String(old.data.content || "");
        let content: string;
        if (old.data.kind === "sketch") {
          // 🎨 sketches are capped by size (bytes of their stroke JSON), not characters
          const sk = sketchCheck(body.content, oldContent, lim);
          if (!sk.ok) return no(sk.message, sk.status, { limit: lim.sketchBytes, pro, kind: "sketch" });
          content = sk.json;
        } else content = cleanContent(body.content);
        // Written on Pro and now free: may stay as long as it is, but can't grow past the plan's size.
        const cap = old.data.kind === "sketch" ? Infinity : Math.max(lim.chars, content.length <= oldContent.length ? oldContent.length : 0);
        if (content.length > cap) return no(`A Canvas can hold up to ${lim.chars.toLocaleString("en-US")} characters${pro ? "" : " on the free plan"}.`, 413, { limit: lim.chars, pro, kind: "chars" });
        if (utf8Bytes(content) > CANVAS_MAX_BYTES) return no("That Canvas is too big to save.", 413);
        if (content !== oldContent) {
          fields.content = content;
          fields.chars = content.length;
          mask.push("content", "chars");
          // 🕘 an automatic version of the text before this save, at most every 10 minutes
          const lastV = old.data.last_version_at ? Date.parse(String(old.data.last_version_at)) : 0;
          if (oldContent.trim() && Date.now() - (Number.isFinite(lastV) ? lastV : 0) >= AUTO_VERSION_EVERY_MS) {
            writes.push(versionWrite(db, docPath, oldContent, String(old.data.title || ""), "auto"));
            mask.push("last_version_at");
            fields.last_version_at = new Date();
          }
        }
      }
      if (!mask.length) return ok({ canvas: toCanvas(old) });
      writes.unshift({
        update: { name: old.name, fields: toFields(fields) },
        updateMask: { fieldPaths: mask },
        currentDocument: { exists: true },
        updateTransforms: [serverTime("updated_at")],
      });
      await db.commit(writes);
      if (writes.length > 1) await pruneVersions(db, docPath, lim).catch(() => {});
      return ok({ canvas: { ...toCanvas(old), ...fields, last_version_at: undefined, updated_at: new Date().toISOString() } });
    }
    return no("Not found", 404);
  }

  if (m[2] === "/note") {
    // 💾 Save to Notes: always a NORMAL note (never Private), only when the user taps it. Reads no notes.
    if (method !== "POST") return no("Not found", 404);
    const d = await db.get(docPath, ["title", "content", "kind"]);
    if (!d) return no("That Canvas no longer exists.", 404);
    if (d.data.kind === "sketch") return no("Sketches can't go into Notes. Download a PNG instead.", 400, { kind: "sketch" });
    const noteLim = limitsFor(pro);
    const content = typeof body?.content === "string" ? cleanContent(body.content) : String(d.data.content || "");
    if (!content.trim()) return no("This Canvas is empty.");
    if (content.length > noteLim.noteChars) return no(`Notes can hold up to ${noteLim.noteChars.toLocaleString("en-US")} characters, and this Canvas is longer.`, 413, { limit: noteLim.noteChars });
    const c = cleanNote({ title: String(d.data.title || "Canvas"), body: content, tags: ["canvas"], pinned: false }, noteLim.noteChars);
    if (!c.ok) return no(c.message);
    const [a, b] = await Promise.all([db.count(base, NOTE_COLLECTION.normal), db.count(base, NOTE_COLLECTION.private)]);
    if (a + b >= noteLim.notes) return no(`You've reached ${noteLim.notes.toLocaleString("en-US")} notes. Delete some first.`, 409);
    const nid = db.newId();
    await db.commit([
      {
        update: { name: db.docName(`${base}/${NOTE_COLLECTION.normal}/${nid}`), fields: toFields(c.value as any) },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    return ok({ note: { id: nid, section: "normal", title: c.value.title } });
  }

  // versions
  const vid = m[3];
  if (!vid && method === "GET") {
    const docs = await db.query(docPath, "versions", { select: ["title", "reason", "chars", "created_at"], orderBy: [{ field: "created_at", direction: "DESCENDING" }], limit: CANVAS_PRO.versions });
    return ok({ versions: docs.slice(0, Math.max(lim.versions, 0) || 0).map((v) => ({ id: v.id, title: String(v.data.title || ""), reason: String(v.data.reason || "auto"), chars: Number(v.data.chars || 0), created_at: v.data.created_at ? String(v.data.created_at) : null })) });
  }
  if (!vid && method === "POST") {
    const d = await db.get(docPath, ["title", "content", "kind"]);
    if (!d) return no("That Canvas no longer exists.", 404);
    let content = typeof body?.content === "string" ? cleanContent(body.content) : String(d.data.content || "");
    if (d.data.kind === "sketch") {
      const sk = sketchCheck(content, String(d.data.content || ""), lim);
      if (!sk.ok) return no("That's too big to keep as a version.", 413);
      if (!JSON.parse(sk.json).strokes.length) return ok({ versions: [] });
      content = sk.json;
    } else {
      if (!content.trim()) return ok({ versions: [] });
      const cap = Math.max(lim.chars, String(d.data.content || "").length);
      if (content.length > cap || utf8Bytes(content) > CANVAS_MAX_BYTES) return no("That's too big to keep as a version.", 413);
    }
    const reason = REASONS.has(body?.reason) ? body.reason : "manual";
    await db.commit([
      versionWrite(db, docPath, content, String(d.data.title || ""), reason),
      { update: { name: d.name, fields: toFields({ last_version_at: new Date() } as any) }, updateMask: { fieldPaths: ["last_version_at"] }, currentDocument: { exists: true } },
    ]);
    await pruneVersions(db, docPath, lim).catch(() => {});
    return handleCanvas(db, uid, "GET", `/${id}/versions`, {}, pro);
  }
  if (vid && method === "GET") {
    const v = await db.get(`${docPath}/versions/${vid}`);
    if (!v) return no("That version no longer exists.", 404);
    return ok({ version: { id: v.id, title: String(v.data.title || ""), reason: String(v.data.reason || ""), content: String(v.data.content || ""), created_at: v.data.created_at ? String(v.data.created_at) : null } });
  }
  return no("Not found", 404);
}

/** 🎨 A sketch may stay as big as it already is (written on Pro, now free) but can't grow past the plan's size. */
function sketchCheck(content: unknown, oldContent: string, lim: CanvasLimits): { ok: true; json: string } | { ok: false; message: string; status: number } {
  const limit = Math.min(CANVAS_MAX_BYTES, Math.max(lim.sketchBytes, utf8Bytes(oldContent)));
  const sk = cleanSketchContent(content, limit);
  if (!sk.ok) return { ok: false, message: sk.message, status: sk.code === "too_big" ? 413 : 400 };
  if (utf8Bytes(sk.json) > lim.sketchBytes && utf8Bytes(sk.json) > utf8Bytes(oldContent))
    return { ok: false, message: "This sketch is too big to save on your plan. Clear some of it or start a new sketch.", status: 413 };
  return { ok: true, json: sk.json };
}

function versionWrite(db: Firestore, docPath: string, content: string, title: string, reason: string) {
  return {
    update: { name: db.docName(`${docPath}/versions/${db.newId()}`), fields: toFields({ content, title, reason, chars: content.length } as any) },
    currentDocument: { exists: false },
    updateTransforms: [serverTime("created_at")],
  };
}

/** Keeps the newest N versions (N by plan); older ones are deleted. */
async function pruneVersions(db: Firestore, docPath: string, lim: CanvasLimits) {
  const docs = await db.query(docPath, "versions", { select: ["created_at"], orderBy: [{ field: "created_at", direction: "DESCENDING" }], limit: lim.versions + 20 });
  const extra = docs.slice(lim.versions);
  if (extra.length) await db.commit(extra.map((d) => ({ delete: d.name })));
}

// ---------------------------------------------------------------- what the chat prompt says about Canvas


const CREATE_FORMAT =
  "[[ROSEN_CANVAS]]\n" +
  '{"action":"create","kind":"doc","title":"Short title"}\n' +
  "<<<<<<< CONTENT\n" +
  "the whole Markdown document (or code)\n" +
  ">>>>>>> END\n" +
  "[[/ROSEN_CANVAS]]";

/** Added to the system prompt when a Canvas is open (ctx) or the user asked for one ("… in Canvas"). */
export function canvasPrompt(ctx: CanvasContext | null, wantsNew: boolean, voice = false): string {
  let p =
    "CANVAS: Rosen has a Canvas: a document (Markdown) or code file the user edits next to the chat. " +
    "Canvas blocks are raw text sections, NOT JSON-escaped: write the Markdown/code exactly as it should appear. " +
    (voice
      ? "HANDS-FREE VOICE: the user is talking, not typing. Your Canvas edits apply straight away (they can say \"undo that\"), and your line before the block is read out loud, " +
        "so make it ONE short spoken sentence about what you changed (no Markdown, no quoting the text).\n"
      : "Nothing changes until the user taps Accept / Open in Canvas, so never say you already changed or saved it.\n");
  if (ctx) {
    const label = ctx.kind === "code" ? `code${ctx.lang ? ` (${ctx.lang})` : ""}` : "a Markdown document";
    p +=
      `The user has the Canvas "${ctx.title}" open (${label}, id ${ctx.id}, ${ctx.chars} characters). ` +
      (ctx.trimmed ? "It is long, so you only see an outline and parts of it below; edit only text you can see. " : "Its full current text is below. ") +
      "\n<canvas>\n" + ctx.text + "\n</canvas>\n" +
      (ctx.selection ? `The user selected this part, so change only it unless they clearly ask for more:\n<selection>\n${ctx.selection}\n</selection>\n` : "") +
      "When the user asks to change, add to, fix, shorten, translate or rewrite the Canvas, reply with ONE short line saying what you changed, then an edit block, " +
      "and don't paste the whole Canvas in chat:\n" +
      "[[ROSEN_CANVAS]]\n" +
      `{"action":"edit","canvas":"${ctx.id}","summary":"what changed, a few words"}\n` +
      "<<<<<<< FIND\nexact text copied from the canvas\n=======\nthe new text\n>>>>>>> REPLACE\n" +
      "[[/ROSEN_CANVAS]]\n" +
      "Edit rules: FIND must be copied character for character from the canvas text above and appear there only once (use a whole line or sentence). " +
      "Keep each FIND as small as possible: only what changes. Use several FIND/REPLACE pairs for separate changes (max 20). " +
      "To delete, leave the replacement empty. To add new text, FIND the line just before where it goes and REPLACE it with that line plus the new text; " +
      "an empty FIND adds to the end. Never rewrite parts the user didn't ask about. " +
      (ctx.trimmed ? "" : 'Only for a full rewrite of the whole Canvas (e.g. "translate all of it"), use {"action":"rewrite"} with a CONTENT section instead. ') +
      "If they ask a question about the Canvas instead of a change, just answer normally without a block. " +
      "For a brand-new, separate Canvas use the create format below.\n";
  }
  if (wantsNew || ctx) {
    p +=
      "To make a NEW Canvas (only when the user asks for something \"in Canvas\" or a new canvas), reply with one short line, then:\n" + CREATE_FORMAT + "\n" +
      'For code use "kind":"code" and add "lang" (python, javascript, html…). One Canvas block per reply.';
    if (wantsNew && !ctx) p += "\nFORCED CANVAS MODE (this message): the user asked for this in Canvas, so put the content in the create block, not in the chat.";
  }
  return p;
}
