// Rosen AI 5.0w — Cloudflare Worker: serves the React app and the /api routes.
import { verifyUser, type User } from "./auth";
import { Firestore, serverTime, toFields, type Env } from "./firestore";
import { GUEST_MESSAGE_LIMIT, guestStart, guestUse, resetFinish, resetStart, signupFinish, signupStart } from "./accounts";
import {
  MAIN_MODEL,
  MAX_CHATS,
  RATE_LIMIT_MESSAGE,
  TITLE_MODEL,
  systemPrompt,
  trimHistory,
  type HistoryMessage,
} from "./rosen";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const fail = (message: string, status = 400, extra: Record<string, unknown> = {}) => json({ error: message, ...extra }, status);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, ctx, url);
    } catch (err) {
      console.error("API error", err);
      return fail("Something went wrong on Rosen's side. Please try again.", 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method;

  // Public: Firebase web config (these values are public by design).
  if (pathname === "/api/config" && method === "GET") {
    return json({
      apiKey: env.FIREBASE_API_KEY,
      authDomain: env.FIREBASE_AUTH_DOMAIN || (env.FIREBASE_PROJECT_ID ? `${env.FIREBASE_PROJECT_ID}.firebaseapp.com` : ""),
      projectId: env.FIREBASE_PROJECT_ID,
      configured: Boolean(env.FIREBASE_API_KEY && env.FIREBASE_PROJECT_ID && env.FIREBASE_SERVICE_ACCOUNT && env.GROQ_API_KEY),
    });
  }

  // Public: account creation, password codes and guest mode (no sign-in needed).
  if (method === "POST" && /^\/api\/(signup|reset|guest)\//.test(pathname)) {
    const db = new Firestore(env);
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const email = String(body.email || "");
    const password = String(body.password || "");
    const code = String(body.code || "").replace(/\D/g, "");
    const reply = (r: { ok: boolean; message: string }) => json(r, r.ok ? 200 : 400);
    if (pathname === "/api/signup/start") return reply(await signupStart(db, env, email, password));
    if (pathname === "/api/signup/finish") return reply(await signupFinish(db, env, email, password, code));
    if (pathname === "/api/reset/start") return reply(await resetStart(db, env, email));
    if (pathname === "/api/reset/finish") return reply(await resetFinish(db, env, email, password, code));
    if (pathname === "/api/guest/start") return json(await guestStart(db, env));
    if (pathname === "/api/guest/send") return guestSend(db, env, ctx, body);
    return fail("Not found", 404);
  }

  const user = await verifyUser(request, env);
  if (!user) return fail("Please sign in again.", 401);
  const db = new Firestore(env);

  // Moderation is enforced here, on the server, for every signed-in request.
  const moderation = await checkModeration(db, user);
  if (pathname === "/api/me" && method === "GET") {
    return json({ uid: user.uid, email: user.email, name: user.name, isAdmin: user.isAdmin, moderation });
  }
  if (moderation.blocked) return fail(moderation.message, 403, { moderation });

  const chatsPath = `users/${user.uid}`;
  const m = pathname.match(/^\/api\/chats(?:\/([A-Za-z0-9_-]+))?(?:\/(messages|send))?$/);
  if (!m) return fail("Not found", 404);
  const chatId = m[1];
  const sub = m[2];

  // GET /api/chats — saved chats, newest first
  if (!chatId && method === "GET") {
    const docs = await db.query(chatsPath, "chats", { orderBy: [{ field: "updated_at", direction: "DESCENDING" }], limit: 50 });
    return json({
      chats: docs.map((d) => ({ id: d.id, title: d.data.title || "New Chat", updated_at: d.data.updated_at || null })),
    });
  }

  // POST /api/chats — new chat (8-chat limit, same as Streamlit)
  if (!chatId && method === "POST") {
    const count = await db.count(chatsPath, "chats");
    if (count >= MAX_CHATS) {
      return fail(
        "⚠️ Uncle Росен says: You have reached the maximum limit of 8 active chats! Please delete an old or unused conversation before starting a new one.",
        409,
      );
    }
    const id = db.newId();
    await db.commit([
      {
        update: { name: db.docName(`${chatsPath}/chats/${id}`), fields: toFields({ title: "New Chat", next_sequence: 0 }) },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    return json({ id, title: "New Chat" });
  }

  if (!chatId) return fail("Not found", 404);
  const chatPath = `${chatsPath}/chats/${chatId}`;

  // PATCH /api/chats/:id — rename
  if (!sub && method === "PATCH") {
    const body = (await request.json().catch(() => ({}))) as { title?: string };
    const title = String(body.title || "").trim().slice(0, 80);
    if (!title) return fail("Give the chat a name.");
    await db.commit([
      {
        update: { name: db.docName(chatPath), fields: toFields({ title }) },
        updateMask: { fieldPaths: ["title"] },
        currentDocument: { exists: true },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
    return json({ ok: true });
  }

  // DELETE /api/chats/:id — delete chat, its messages and their attachments
  if (!sub && method === "DELETE") {
    const messages = await db.query(chatPath, "messages", { limit: 300 });
    for (const msg of messages) {
      if (Number(msg.data.attachment_count || 0) > 0) {
        const atts = await db.query(`${chatPath}/messages/${msg.id}`, "attachments", { limit: 50 });
        if (atts.length) await db.commit(atts.map((a) => ({ delete: a.name })));
      }
    }
    await db.deleteRecursive(chatPath, ["messages"]);
    return json({ ok: true });
  }

  // GET /api/chats/:id/messages
  if (sub === "messages" && method === "GET") {
    const docs = await db.query(chatPath, "messages", { orderBy: [{ field: "sequence", direction: "ASCENDING" }], limit: 500 });
    return json({
      messages: docs.map((d) => ({
        id: d.id,
        role: d.data.role,
        content: d.data.content || "",
        type: d.data.type || "text",
        hasImage: Boolean(d.data.image),
        attachments: Number(d.data.attachment_count || 0),
        sources: Array.isArray(d.data.sources) ? d.data.sources : [],
      })),
    });
  }

  // POST /api/chats/:id/send — save the user message, stream Rosen's reply, save it
  if (sub === "send" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { content?: string };
    const content = String(body.content || "").trim();
    if (!content) return fail("Type a message first.");
    if (content.length > 20000) return fail("That message is too long.");
    return sendMessage(db, env, ctx, user, chatPath, content);
  }

  return fail("Not found", 404);
}

// ---------------------------------------------------------------------------

async function checkModeration(db: Firestore, user: User) {
  const doc = await db.get(`user_moderation/${user.uid}`);
  const d = doc?.data || {};
  const status = String(d.status || "active");
  const warnings = Number(d.warnings || 0);
  if (status === "banned") {
    return { blocked: true, status, reason: d.reason || "", message: "Your Rosen account has been banned.", warnings };
  }
  if (status === "suspended") {
    const expires = d.expires_at ? new Date(d.expires_at) : null;
    if (!expires || expires.getTime() > Date.now()) {
      return {
        blocked: true,
        status,
        reason: d.reason || "",
        expires_at: d.expires_at || null,
        message: "Your Rosen account is suspended.",
        warnings,
      };
    }
  }
  return { blocked: false, status: "active", warnings, last_warning: d.last_warning || null, message: "" };
}

async function saveMessage(db: Firestore, chatPath: string, role: string, content: string, extra: Record<string, any> = {}) {
  // Same shape as Streamlit's save_message(): sequence from the chat's next_sequence.
  for (let attempt = 0; attempt < 3; attempt++) {
    const chat = await db.get(chatPath);
    if (!chat) throw new Error("Chat not found");
    const sequence = Number(chat.data.next_sequence || 0);
    const msgId = db.newId();
    try {
      await db.commit([
        {
          update: {
            name: db.docName(`${chatPath}/messages/${msgId}`),
            fields: toFields({
              role,
              content,
              sequence,
              type: "text",
              image: null,
              timing: extra.timing ?? null,
              sources: [],
              attachment_count: 0,
            }),
          },
          currentDocument: { exists: false },
          updateTransforms: [serverTime("created_at")],
        },
        {
          update: { name: chat.name, fields: toFields({ next_sequence: sequence + 1 }) },
          updateMask: { fieldPaths: ["next_sequence"] },
          currentDocument: { updateTime: chat.updateTime },
          updateTransforms: [serverTime("updated_at")],
        },
      ]);
      return sequence;
    } catch (err) {
      if (attempt === 2) throw err; // someone else wrote at the same moment; retry
    }
  }
  return 0;
}

async function sendMessage(db: Firestore, env: Env, ctx: ExecutionContext, user: User, chatPath: string, content: string) {
  const [chat, history, memoryDoc] = await Promise.all([
    db.get(chatPath),
    db.query(chatPath, "messages", { orderBy: [{ field: "sequence", direction: "DESCENDING" }], limit: 15 }),
    db.get(`users/${user.uid}/memory/profile`),
  ]);
  if (!chat) return fail("That chat no longer exists.", 404);

  const past: HistoryMessage[] = history
    .reverse()
    .filter((d) => d.data.role === "user" || d.data.role === "assistant")
    .map((d) => ({ role: d.data.role, content: String(d.data.content || "") }));
  const memory = (Array.isArray(memoryDoc?.data.items) ? memoryDoc!.data.items : [])
    .filter((s: unknown) => typeof s === "string" && s.trim())
    .slice(0, 30);

  await saveMessage(db, chatPath, "user", content);
  const isFirstMessage = past.length === 0;

  const messages = [
    { role: "system", content: systemPrompt({ isAdmin: user.isAdmin, alreadyChatting: past.some((p) => p.role === "assistant"), memory }) },
    ...trimHistory([...past, { role: "user", content }]),
  ];

  return streamReply(
    env,
    ctx,
    messages,
    async (full, seconds) => {
      if (full.trim()) await saveMessage(db, chatPath, "assistant", full, seconds === null ? {} : { timing: seconds });
    },
    isFirstMessage ? () => generateTitle(db, env, chatPath, content) : undefined,
  );
}

/** Streams a Groq reply as NDJSON text deltas, then calls onDone with the full text. */
async function streamReply(
  env: Env,
  ctx: ExecutionContext,
  messages: { role: string; content: string }[],
  onDone: (full: string, seconds: number | null) => Promise<void>,
  after?: () => Promise<void>,
  extraDone: Record<string, unknown> = {},
): Promise<Response> {
  const started = Date.now();
  const groq = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: MAIN_MODEL, messages, stream: true }),
  });

  if (!groq.ok || !groq.body) {
    const reply = groq.status === 429 ? RATE_LIMIT_MESSAGE : "Rosen couldn't answer this time. Please try again.";
    console.error("Groq error", groq.status, (await groq.text().catch(() => "")).slice(0, 300));
    return fail(reply, groq.status === 429 ? 429 : 502);
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const pump = async () => {
    let full = "";
    let buffer = "";
    const reader = groq.body!.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const delta = JSON.parse(data).choices?.[0]?.delta?.content;
            if (delta) {
              full += delta;
              await writer.write(encoder.encode(JSON.stringify({ t: delta }) + "\n"));
            }
          } catch {
            /* ignore partial lines */
          }
        }
      }
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      await onDone(full, seconds);
      await writer.write(encoder.encode(JSON.stringify({ done: true, seconds, ...extraDone }) + "\n"));
    } catch (err) {
      console.error("Stream error", err);
      await onDone(full, null).catch(() => {});
      await writer.write(encoder.encode(JSON.stringify({ error: "The reply was cut off. Please try again." }) + "\n")).catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  };

  ctx.waitUntil(pump());
  if (after) ctx.waitUntil(after());
  return new Response(readable, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Guest chat: nothing is saved; the browser sends the recent turns. 20 messages per session. */
async function guestSend(db: Firestore, env: Env, ctx: ExecutionContext, body: Record<string, any>) {
  const content = String(body.content || "").trim();
  if (!content) return fail("Type a message first.");
  if (content.length > 8000) return fail("That message is too long.");
  const use = await guestUse(db, env, String(body.token || ""));
  if (use.error) return fail(use.error, use.status || 400, { used: use.used, limit: GUEST_MESSAGE_LIMIT });
  const past: HistoryMessage[] = (Array.isArray(body.history) ? body.history : [])
    .slice(-15)
    .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 8000) }));
  const messages = [
    { role: "system", content: systemPrompt({ isAdmin: false, alreadyChatting: past.some((p) => p.role === "assistant"), memory: [] }) },
    ...trimHistory([...past, { role: "user", content }]),
  ];
  return streamReply(env, ctx, messages, async () => {}, undefined, { used: use.used, limit: GUEST_MESSAGE_LIMIT });
}

async function generateTitle(db: Firestore, env: Env, chatPath: string, firstMessage: string) {
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: TITLE_MODEL,
        messages: [
          {
            role: "system",
            content: "Generate a concise title of 2-6 words based only on the user's first message. Return only the title, without quotes.",
          },
          { role: "user", content: firstMessage.slice(0, 2000) },
        ],
        temperature: 0.3,
        max_tokens: 100,
        reasoning_effort: "low",
      }),
    });
    if (!res.ok) return;
    const data = (await res.json()) as any;
    const title = String(data.choices?.[0]?.message?.content || "").trim().replace(/^["']|["']$/g, "").slice(0, 80);
    if (!title) return;
    await db.commit([
      {
        update: { name: db.docName(chatPath), fields: toFields({ title }) },
        updateMask: { fieldPaths: ["title"] },
        currentDocument: { exists: true },
      },
    ]);
  } catch (err) {
    console.error("Title error", err);
  }
}
