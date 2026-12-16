// 🔗 Share chats (16 Dec 2026) — see src/sharechat.ts for what a snapshot holds and what it never holds.
//
// Public (no account):
//   GET  /api/share/:id                 → the snapshot (no quiz answers). 404 when deleted, chat deleted, owner banned/suspended.
//   POST /api/share/:id/view            → +1 view (the page calls it once per browser per link; not for the owner)
//   POST /api/share/:id/check {m,z,q,choice} → { answer, explanation } for ONE quiz question, after the viewer picked
//   GET  /api/share/:id/image/:n        → { data } a generated picture from the snapshot
// Signed in (not banned/suspended):
//   POST /api/share/:id/continue        → copies the snapshot into a new chat of the VIEWER (their chat limit applies)
//   GET  /api/shares[?chat=:chatId]     → my links (+ limit) / the link of one chat
//   POST /api/shares {chat_id, show_name} → create the chat's link, or update its snapshot (one link per chat)
//   PATCH /api/shares/:id {show_name}   → show / hide my name
//   DELETE /api/shares/:id              → delete the link (the page stops working at once)
// Admin: GET /api/admin/users/:uid/shares, DELETE /api/admin/shares/:id (in worker/index.ts, admin block).
import { Bytes, Firestore, serverTime, toFields, type Doc } from "./firestore";
import { readPro } from "./pro";
import {
  IMAGE_MAX_B64,
  SHARED_COLLECTION,
  SHARE_CHAT_LIMITS,
  SHARE_ID_RE,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MAX_IMAGES,
  SNAPSHOT_MAX_MESSAGES,
  extractQuizzes,
  newShareId,
  restoreQuizzes,
  type SharedLinkInfo,
  type SharedMessage,
  type SharedQuizKey,
} from "../src/sharechat";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });
const GONE = "This shared chat isn't available any more.";
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const sharePath = (id: string) => `${SHARED_COLLECTION}/${id}`;
const LIST_FIELDS = ["owner_uid", "chat_id", "title", "show_name", "message_count", "views", "created_at", "updated_at"];

export const shareLimit = (pro: boolean) => (pro ? SHARE_CHAT_LIMITS.pro : SHARE_CHAT_LIMITS.free);

/** Banned, or suspended and the suspension hasn't run out → the owner's links stop working. */
export async function ownerBlocked(db: Firestore, uid: string): Promise<boolean> {
  const doc = await db.get(`user_moderation/${uid}`, ["status", "expires_at"]).catch(() => null);
  const status = String(doc?.data?.status || "active").toLowerCase();
  if (status === "banned") return true;
  if (status === "suspended") {
    const exp = doc?.data?.expires_at ? new Date(doc.data.expires_at).getTime() : NaN;
    return !(Number.isFinite(exp) && exp <= Date.now());
  }
  return false;
}

/** A live share doc, or null (missing / bad id / owner blocked). */
async function liveShare(db: Firestore, id: string, fields?: string[]): Promise<Doc | null> {
  if (!SHARE_ID_RE.test(id)) return null;
  const doc = await db.get(sharePath(id), fields ? [...fields, "owner_uid"] : undefined);
  if (!doc || !doc.data.owner_uid) return null;
  if (await ownerBlocked(db, String(doc.data.owner_uid))) return null;
  return doc;
}

// ---------- building a snapshot ----------
export interface Snapshot {
  title: string;
  messages: SharedMessage[];
  quizKeys: Record<string, SharedQuizKey[]>;
  images: { index: number; data: string }[];
  trimmed: number;
}

export async function buildSnapshot(db: Firestore, chatPath: string): Promise<Snapshot | null> {
  const chat = await db.get(chatPath, ["title"]);
  if (!chat) return null;
  const docs = await db.query(chatPath, "messages", {
    orderBy: [{ field: "sequence", direction: "ASCENDING" }],
    limit: 500,
    // Only what a snapshot may show. Never ui_state, i18n, versions, timing, attachments' data.
    select: ["role", "content", "type", "sequence", "sources", "attachment_count"],
  });
  type Row = { msg: SharedMessage; keys: SharedQuizKey[][]; docId: string; image: boolean };
  let rows: Row[] = [];
  for (const d of docs) {
    const role = d.data.role === "user" ? "user" : d.data.role === "assistant" ? "assistant" : null;
    const type = String(d.data.type || "text");
    if (!role || type === "notes_permission") continue; // the "read my notes" card is private
    const image = type === "image";
    const raw = String(d.data.content || "");
    const { text, quizzes, keys } = role === "assistant" ? extractQuizzes(raw) : { text: raw, quizzes: [], keys: [] };
    if (!text.trim() && !image && !quizzes.length && !Number(d.data.attachment_count || 0)) continue;
    const msg: SharedMessage = { r: role, c: text.slice(0, 40_000) };
    if (image) msg.t = "image";
    const sources = Array.isArray(d.data.sources)
      ? d.data.sources
          .filter((s: any) => s && typeof s.url === "string" && /^https?:\/\//i.test(s.url))
          .slice(0, 8)
          .map((s: any) => ({ url: String(s.url).slice(0, 500), title: String(s.title || "").slice(0, 200) }))
      : [];
    if (sources.length) msg.s = sources;
    const att = Number(d.data.attachment_count || 0);
    if (att > 0) msg.a = Math.min(att, 20);
    if (quizzes.length) msg.q = quizzes;
    rows.push({ msg, keys, docId: d.id, image });
  }
  let trimmed = Math.max(0, rows.length - SNAPSHOT_MAX_MESSAGES);
  rows = rows.slice(-SNAPSHOT_MAX_MESSAGES);
  const size = (r: Row) => JSON.stringify(r.msg).length;
  let total = rows.reduce((n, r) => n + size(r), 0);
  while (total > SNAPSHOT_MAX_BYTES && rows.length > 1) {
    total -= size(rows.shift()!);
    trimmed++;
  }
  // Newest pictures first, at most SNAPSHOT_MAX_IMAGES (each ≤ 1 MiB doc). Older ones show "picture not included".
  const images: { index: number; data: string }[] = [];
  for (let i = rows.length - 1; i >= 0 && images.length < SNAPSHOT_MAX_IMAGES; i--) {
    if (!rows[i].image) continue;
    const doc = await db.get(`${chatPath}/messages/${rows[i].docId}`, ["image"]).catch(() => null);
    const img = doc?.data?.image;
    if (img instanceof Bytes && img.base64.length <= IMAGE_MAX_B64) {
      rows[i].msg.img = images.length;
      images.push({ index: images.length, data: img.base64 });
    }
  }
  const quizKeys: Record<string, SharedQuizKey[]> = {};
  rows.forEach((r, mi) => r.keys.forEach((k, zi) => (quizKeys[`${mi}_${zi}`] = k)));
  return { title: String(chat.data.title || "New Chat").slice(0, 120), messages: rows.map((r) => r.msg), quizKeys, images, trimmed };
}

async function deleteImages(db: Firestore, id: string) {
  const imgs = await db.query(sharePath(id), "images", { select: ["index"], limit: 50 });
  if (imgs.length) await db.commit(imgs.map((d) => ({ delete: d.name })));
}

export async function deleteShare(db: Firestore, id: string) {
  await deleteImages(db, id);
  await db.commit([{ delete: db.docName(sharePath(id)) }]);
}

async function myShares(db: Firestore, uid: string): Promise<Doc[]> {
  return db.query("", SHARED_COLLECTION, { where: { field: "owner_uid", equals: uid }, select: LIST_FIELDS, limit: 200 });
}

function linkInfo(d: Doc): SharedLinkInfo {
  return {
    id: d.id,
    chat_id: String(d.data.chat_id || ""),
    title: String(d.data.title || ""),
    show_name: d.data.show_name === true,
    messages: Number(d.data.message_count || 0),
    views: Number(d.data.views || 0),
    created_at: d.data.created_at || null,
    updated_at: d.data.updated_at || null,
  };
}
const newestFirst = (a: SharedLinkInfo, b: SharedLinkInfo) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""));

/** Deleting a chat deletes its shared link too (the page 404s at once). */
export async function onChatDeleted(db: Firestore, uid: string, chatId: string) {
  const mine = await myShares(db, uid);
  for (const d of mine) if (d.data.chat_id === chatId) await deleteShare(db, d.id);
}

// ---------- public ----------
export async function handlePublicShare(db: Firestore, id: string, method: string, sub: string, body: any, viewerUid: string | null): Promise<Reply> {
  if (sub === "" && method === "GET") {
    const doc = await liveShare(db, id, ["chat_id", "title", "show_name", "owner_name", "messages", "trimmed", "created_at", "updated_at"]);
    if (!doc) return no(GONE, 404);
    const d = doc.data;
    return ok({
      id,
      title: String(d.title || ""),
      owner: d.show_name === true && d.owner_name ? String(d.owner_name) : null,
      created_at: d.created_at || null,
      updated_at: d.updated_at || null,
      messages: Array.isArray(d.messages) ? d.messages : [],
      trimmed: Number(d.trimmed || 0),
      ...(viewerUid && viewerUid === d.owner_uid ? { mine: true } : {}),
    });
  }
  if (sub === "/view" && method === "POST") {
    if (!SHARE_ID_RE.test(id)) return no(GONE, 404);
    try {
      await db.commit([
        {
          update: { name: db.docName(sharePath(id)), fields: toFields({}) },
          updateMask: { fieldPaths: [] },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: "views", increment: { integerValue: "1" } }],
        },
      ]);
    } catch {
      return no(GONE, 404);
    }
    return ok({ ok: true });
  }
  if (sub === "/check" && method === "POST") {
    const m = Number(body?.m), z = Number(body?.z), q = Number(body?.q), choice = Number(body?.choice);
    if (![m, z, q, choice].every((n) => Number.isInteger(n) && n >= 0 && n < 1000)) return no("That doesn't look right.");
    const doc = await liveShare(db, id, ["quiz_keys"]);
    if (!doc) return no(GONE, 404);
    const key = (doc.data.quiz_keys || {})[`${m}_${z}`];
    const k = Array.isArray(key) ? key[q] : null;
    if (!k || !Number.isInteger(k.a)) return no("That question isn't in this chat.", 404);
    return ok({ answer: k.a, explanation: String(k.e || ""), correct: k.a === choice });
  }
  const im = sub.match(/^\/image\/(\d{1,2})$/);
  if (im && method === "GET") {
    if (!(await liveShare(db, id, ["title"]))) return no(GONE, 404);
    const img = await db.get(`${sharePath(id)}/images/${Number(im[1])}`).catch(() => null);
    const data = img?.data?.data;
    if (!(data instanceof Bytes)) return no("No image", 404);
    return ok({ data: data.base64 });
  }
  return no("Not found", 404);
}

/** "Continue this chat" → a new chat in the viewer's own account. */
export async function continueShare(db: Firestore, viewerUid: string, id: string): Promise<Reply> {
  const doc = await liveShare(db, id);
  if (!doc) return no(GONE, 404);
  const chatsPath = `users/${viewerUid}`;
  const [count, pro] = await Promise.all([db.count(chatsPath, "chats"), readPro(db, viewerUid)]);
  const maxChats = pro.limits.chats;
  if (count >= maxChats) {
    return no(
      `⚠️ Uncle Росен says: You have reached the maximum limit of ${maxChats} active chats! Please delete an old or unused conversation before starting a new one.`,
      409,
      { limit: maxChats, pro: pro.pro },
    );
  }
  const d = doc.data;
  const messages: SharedMessage[] = Array.isArray(d.messages) ? d.messages : [];
  const keys = (d.quiz_keys || {}) as Record<string, SharedQuizKey[]>;
  const images = new Map<number, string>();
  for (const msg of messages) {
    if (typeof msg.img !== "number" || images.has(msg.img)) continue;
    const img = await db.get(`${sharePath(id)}/images/${msg.img}`).catch(() => null);
    if (img?.data?.data instanceof Bytes) images.set(msg.img, img.data.data.base64);
  }
  const chatId = db.newId();
  const chatPath = `${chatsPath}/chats/${chatId}`;
  const title = (`🔗 ${String(d.title || "Shared chat")}`).slice(0, 80);
  const writes: any[] = [
    {
      update: { name: db.docName(chatPath), fields: toFields({ title, next_sequence: messages.length, from_share: true }) },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
    },
  ];
  messages.forEach((msg, i) => {
    const qk = (msg.q || []).map((_, z) => keys[`${i}_${z}`] || []);
    let content = msg.r === "assistant" ? restoreQuizzes(msg.c, msg.q, qk) : String(msg.c || "");
    if (msg.a) content = `${content}${content ? "\n\n" : ""}📎 ×${msg.a}`;
    const img = typeof msg.img === "number" ? images.get(msg.img) : undefined;
    writes.push({
      update: {
        name: db.docName(`${chatPath}/messages/${db.newId()}`),
        fields: toFields({
          role: msg.r === "user" ? "user" : "assistant",
          content,
          sequence: i,
          type: msg.t === "image" && img ? "image" : "text",
          image: img ? new Bytes(img) : null,
          timing: null,
          sources: (msg.s || []).map((s) => ({ url: s.url, title: s.title })),
          attachment_count: 0,
        }),
      },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at")],
    });
  });
  // Chat doc first (with its messages in the same batch when small); big copies go in batches of 100.
  const first = writes.slice(0, 101);
  await db.commit(first);
  for (let i = 101; i < writes.length; i += 100) await db.commit(writes.slice(i, i + 100));
  return ok({ id: chatId, title });
}

// ---------- the owner ----------
export async function handleShares(
  db: Firestore,
  user: { uid: string; name?: string },
  method: string,
  path: string,
  body: any,
  query: URLSearchParams,
  pro: boolean,
): Promise<Reply> {
  const limit = shareLimit(pro);
  if (path === "" && method === "GET") {
    const links = (await myShares(db, user.uid)).map(linkInfo).sort(newestFirst);
    const chat = query.get("chat");
    if (chat) return ok({ link: links.find((l) => l.chat_id === chat) || null, count: links.length, limit, pro });
    return ok({ links, count: links.length, limit, pro });
  }
  if (path === "" && method === "POST") {
    const chatId = String(body?.chat_id || "");
    if (!CHAT_ID.test(chatId)) return no("That chat no longer exists.", 404);
    const showName = body?.show_name === true;
    const mine = await myShares(db, user.uid);
    const existing = mine.find((d) => d.data.chat_id === chatId);
    if (!existing && mine.length >= limit) {
      return no(pro ? `You can have up to ${limit} shared links.` : `You can have up to ${limit} shared links. Rosen Pro allows ${SHARE_CHAT_LIMITS.pro}.`, 409, { limit, pro });
    }
    const snap = await buildSnapshot(db, `users/${user.uid}/chats/${chatId}`);
    if (!snap) return no("That chat no longer exists.", 404);
    if (!snap.messages.length) return no("There's nothing in this chat to share yet.");
    const id = existing ? existing.id : newShareId();
    const name = String(user.name || "").trim().slice(0, 60);
    if (existing) await deleteImages(db, id);
    await db.commit([
      {
        update: {
          name: db.docName(sharePath(id)),
          fields: toFields({
            owner_uid: user.uid,
            chat_id: chatId,
            title: snap.title,
            show_name: showName,
            ...(showName && name ? { owner_name: name } : {}),
            messages: snap.messages as any,
            quiz_keys: snap.quizKeys as any,
            trimmed: snap.trimmed,
            message_count: snap.messages.length,
            views: existing ? Number(existing.data.views || 0) : 0,
            ...(existing && existing.data.created_at ? { created_at: new Date(existing.data.created_at) } : {}),
          }),
        },
        ...(existing ? {} : { currentDocument: { exists: false } }),
        updateTransforms: existing && existing.data.created_at ? [serverTime("updated_at")] : [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    // Pictures one per commit (each can be ~0.9 MB; a commit request has a 10 MiB cap).
    for (const img of snap.images) {
      await db.commit([{ update: { name: db.docName(`${sharePath(id)}/images/${img.index}`), fields: toFields({ index: img.index, data: new Bytes(img.data) }) } }]);
    }
    const doc = await db.get(sharePath(id), LIST_FIELDS);
    return ok({ link: doc ? linkInfo(doc) : null, trimmed: snap.trimmed, updated: Boolean(existing), count: mine.length + (existing ? 0 : 1), limit });
  }
  const one = path.match(/^\/([A-Za-z0-9_-]{22,64})$/);
  if (!one) return no("Not found", 404);
  const doc = await db.get(sharePath(one[1]), LIST_FIELDS);
  if (!doc || doc.data.owner_uid !== user.uid) return no("That link no longer exists.", 404);
  if (method === "DELETE") {
    await deleteShare(db, one[1]);
    return ok({ ok: true });
  }
  if (method === "PATCH") {
    if (typeof body?.show_name !== "boolean") return no("That doesn't look right.");
    const name = String(user.name || "").trim().slice(0, 60);
    await db.commit([
      {
        update: { name: db.docName(sharePath(one[1])), fields: toFields(body.show_name && name ? { show_name: true, owner_name: name } : { show_name: body.show_name }) },
        updateMask: { fieldPaths: ["show_name", "owner_name"] },
        currentDocument: { exists: true },
      },
    ]);
    return ok({ ok: true, show_name: body.show_name });
  }
  return no("Not found", 404);
}

// ---------- admin ----------
export async function adminListShares(db: Firestore, uid: string) {
  return (await myShares(db, uid)).map(linkInfo).sort(newestFirst);
}
