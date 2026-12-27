// 📨 Messaging apps for 🤖 Automations (12 Dec 2026, Max's request): Discord + Telegram. Automations ONLY.
//
// Discord: the user pastes a channel webhook link (Server Settings → Integrations → Webhooks). Rosen checks it's a
//   real Discord webhook address, posts a test message, and keeps it ONLY on the server (users/{uid}.msg_discord_url).
//   The browser only ever sees a masked version. Free, no bot, no Discord account for Rosen.
// Telegram: ONE Rosen bot (Max makes it with @BotFather). Cloudflare: secret TELEGRAM_BOT_TOKEN, text variable
//   TELEGRAM_BOT_USERNAME, optional secret TELEGRAM_WEBHOOK_SECRET (if missing, one is derived from the token).
//   Linking: "Connect Telegram" → one-time code (10 min, tg_links/{code}) → t.me/<bot>?start=<code> → Telegram calls
//   POST /api/telegram/webhook (checked with X-Telegram-Bot-Api-Secret-Token) → the chat id is saved on the account.
//   /stop in Telegram unlinks. The webhook is registered once by an admin (POST /api/admin/telegram/setup).
// 💬 23 Dec 2026: linked Pro users can also CHAT with Rosen and use /today /task /quiz — see worker/tgchat.ts.
//   Everything that isn't /start or /stop is handed to that handler (index.ts passes it in).
//
// Sending happens after an automation's result is saved in the chat (worker/automations.ts → deliver()), next to the
// 📧 email. A failed send NEVER fails the run; the job just gets last_discord_status / last_telegram_status.
// Cost: no Groq tokens. 1 subrequest per message part (max 2 parts per app), +1 retry at most on a short 429 / bad HTML.
// A cron tick (3 jobs) or one ▶️ Run now makes at most MSG_LIMITS.callsPerTick (8) Discord/Telegram requests in total.
import { Firestore, serverTime, toFields, type Env } from "./firestore";
import { handleResvCallback } from "./reservations";
import { appUrl } from "./automail";
import { parseReply } from "../src/blocks";
import { MSG_LIMITS as L, cleanDiscordWebhook, maskDiscordWebhook, type MessagingState, type MsgChannel, type MsgStatus } from "../src/messaging";
import type { Source } from "./search";
import { count as countStat } from "./statsAdmin";
import { TG_QUIZ_HOURS, answerIndex, parseQuizCallback, st as studyText, tgQuizHtml, tgQuizKeyboard, type QuizQ } from "../src/studyauto";
import { proState } from "./pro";
import { PRO_FIELD_LIST } from "../src/pro";
import { handleStudy } from "./study";
import { TG_COMMANDS, TG_COMMAND_TEXT } from "../src/tgcommands";

/** 📚 Telegram mini quizzes (Phase 4): tg_quiz/{id} — uid, chat_id, deck_id, questions, items, picks, message_id, expires_at. */
export const TG_QUIZ = "tg_quiz";
export interface TgStudyQuiz {
  uid: string;
  deck_id: string;
  deck: string;
  header: string;
  summary: string;
  questions: QuizQ[];
  items: { card_id: string; dir: 0 | 1 }[];
  tz?: string;
}

type BLang = "en" | "bg" | "fr" | "ru";
const isLang = (v: unknown): v is BLang => v === "en" || v === "bg" || v === "fr" || v === "ru";

/** users/{uid} fields this feature reads (added to the automation account read, so a run costs no extra read). */
export const MSG_FIELDS = [
  "msg_discord_url",
  "msg_discord_name",
  "msg_discord_status",
  "msg_tg_chat",
  "msg_tg_name",
  "msg_tg_status",
  "msg_tg_code",
  "msg_day",
  "msg_discord_n",
  "msg_tg_n",
  "msg_tg_tz", // 💬 Telegram chat: the browser's time zone (for /today, /task and the planner), saved on Connect / sync
  "msg_tg_email", // 💬 the sign-in email at Connect / sync (admin check for the Telegram chat)
];
export const TG_LINKS = "tg_links";

export const msgDay = (now: number) => new Date(now).toISOString().slice(0, 10); // UTC day
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function telegramReady(env: Env): boolean {
  return Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim() && botUsername(env));
}
export function botUsername(env: Env): string {
  const u = String(env.TELEGRAM_BOT_USERNAME || "").trim().replace(/^@/, "");
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(u) ? u : "";
}

/** How many messages this account already sent to each app today (UTC). */
export function sentToday(account: Record<string, any> | undefined, day: string) {
  const same = account?.msg_day === day;
  return { discord: same ? Number(account?.msg_discord_n || 0) : 0, telegram: same ? Number(account?.msg_tg_n || 0) : 0 };
}
/** The counter fields after sending `d` more to Discord and `t` more to Telegram. Both are always written (new day = reset). */
export function counterFields(account: Record<string, any> | undefined, day: string, d: number, t: number) {
  const s = sentToday(account, day);
  return { msg_day: day, msg_discord_n: s.discord + d, msg_tg_n: s.telegram + t };
}

// ---------------------------------------------------------------------------------------------------
// Text: interactive blocks out, then split into parts for each app.

/** The reply without [[ROSEN_…]] interactive blocks (same idea as the 📋 Copy button). */
export function plainForApps(content: string): string {
  let text = "";
  try {
    text = parseReply(String(content || ""))
      .map((seg: any) => (seg.type === "text" ? seg.text : ""))
      .join("\n");
  } catch {
    text = String(content || "");
  }
  return text.replace(/\[\[\/?(?:ROSEN_)?[A-Z_]+\]\]/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Splits at paragraph, then line, then space boundaries. More than `maxParts` → the last one ends with `more`. */
export function splitText(text: string, max: number, maxParts: number, more = ""): string[] {
  const parts: string[] = [];
  let rest = String(text || "").trim();
  while (rest) {
    if (rest.length <= max) {
      parts.push(rest);
      break;
    }
    if (parts.length === maxParts - 1) {
      // Last allowed part: cut it and point to Rosen for the rest.
      const room = Math.max(10, max - more.length - 2);
      parts.push(cutAt(rest, room).trimEnd() + (more ? "\n\n" + more : ""));
      return parts;
    }
    const piece = cutAt(rest, max);
    parts.push(piece.trimEnd());
    rest = rest.slice(piece.length).trimStart();
  }
  return parts;
}
function cutAt(s: string, max: number): string {
  if (s.length <= max) return s;
  const window = s.slice(0, max);
  for (const sep of ["\n\n", "\n", ". ", " "]) {
    const i = window.lastIndexOf(sep);
    if (i > max * 0.4) return s.slice(0, i + sep.length);
  }
  return window;
}

const MORE: Record<BLang, string> = {
  en: "… the rest is in Rosen:",
  bg: "… останалото е в Rosen:",
  fr: "… la suite est dans Rosen :",
  ru: "… остальное в Rosen:",
};
const SOURCES: Record<BLang, string> = { en: "Sources", bg: "Източници", fr: "Sources", ru: "Источники" };

const oneLine = (s: string, n: number) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const safeUrl = (u: string) => (/^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "");

/** Discord: Markdown as-is (Discord understands **bold**, # headings, lists). Links in <…> don't unfurl. */
export function discordParts(o: { title: string; content: string; sources?: Source[]; lang: BLang; url: string }): string[] {
  const title = oneLine(o.title, 80).replace(/\*/g, "") || "Rosen";
  const srcs = (o.sources || []).map((x) => ({ url: safeUrl(String(x.url || "")), title: oneLine(String(x.title || x.url || ""), 90) })).filter((x) => x.url).slice(0, 6);
  // @everyone / @here / <@id> can't ping anyone (allowed_mentions is empty too), but keep them inert in the text.
  const body = plainForApps(o.content).replace(/@(everyone|here)/g, "@\u200b$1");
  const text =
    `🤖 **${title}**\n\n${body}` + (srcs.length ? `\n\n**${SOURCES[o.lang]}**\n${srcs.map((x) => `- ${x.title.replace(/[\[\]]/g, "")}: <${x.url}>`).join("\n")}` : "");
  return splitText(text, L.discordChars, L.maxParts, `${MORE[o.lang]} <${o.url}>`);
}

export const escHtml = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Markdown → the small HTML subset Telegram accepts (b, i, code, pre, a). Everything else is escaped. */
export function mdToTelegramHtml(md: string): string {
  const out: string[] = [];
  let pre: string[] | null = null;
  for (const raw of String(md || "").replace(/\r/g, "").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      if (pre) {
        out.push(`<pre>${escHtml(pre.join("\n"))}</pre>`);
        pre = null;
      } else pre = [];
      continue;
    }
    if (pre) {
      pre.push(raw);
      continue;
    }
    const h = raw.match(/^\s*#{1,6}\s+(.*)$/);
    const li = raw.match(/^(\s*)[-*+•]\s+(.*)$/);
    if (h) out.push(`<b>${inlineTg(h[1])}</b>`);
    else if (li) out.push(`${li[1].length >= 2 ? "  " : ""}• ${inlineTg(li[2])}`);
    else out.push(inlineTg(raw));
  }
  if (pre) out.push(`<pre>${escHtml(pre.join("\n"))}</pre>`); // a code block cut by the split: close it
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
function inlineTg(line: string): string {
  // Code spans first (nothing inside them is formatted), kept aside as placeholders.
  const codes: string[] = [];
  let s = line.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(`<code>${escHtml(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  const links: string[] = [];
  s = s.replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)"'<>]{1,500})\)/g, (_, t, u) => {
    links.push(`<a href="${escHtml(u).replace(/"/g, "&quot;")}">${escHtml(t)}</a>`);
    return `\u0001${links.length - 1}\u0001`;
  });
  s = escHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/__([^_\n]+)__/g, "<b>$1</b>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>")
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
  return s.replace(/\u0001(\d+)\u0001/g, (_, i) => links[Number(i)]).replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

/** Telegram: Markdown parts (split before formatting so tags never straddle two messages), each with HTML + plain fallback. */
export function telegramParts(o: { title: string; content: string; sources?: Source[]; lang: BLang; url: string }): { html: string; plain: string }[] {
  const title = oneLine(o.title, 80).replace(/\*/g, "") || "Rosen";
  const srcs = (o.sources || []).map((x) => ({ url: safeUrl(String(x.url || "")), title: oneLine(String(x.title || x.url || ""), 90) })).filter((x) => x.url).slice(0, 6);
  const md =
    `🤖 **${title}**\n\n${plainForApps(o.content)}` +
    (srcs.length ? `\n\n**${SOURCES[o.lang]}**\n${srcs.map((x) => `- [${x.title.replace(/[\[\]]/g, "")}](${x.url})`).join("\n")}` : "");
  return splitText(md, L.telegramChars, L.maxParts, `${MORE[o.lang]} ${o.url}`).map((p) => ({ html: mdToTelegramHtml(p), plain: mdToPlain(p) }));
}
export function mdToPlain(md: string): string {
  return md
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)")
    .replace(/`([^`\n]+)`/g, "$1")
    .slice(0, 4096);
}

// ---------------------------------------------------------------------------------------------------
// Senders. They never throw; they say what happened.

export type SendResult = { ok: true; name?: string } | { ok: false; kind: "gone" | "busy" | "failed" };

/** Reads a webhook's own name (GET needs no auth; the link is the key). 401/403/404 = it doesn't exist → "gone". */
export async function discordInfo(url: string): Promise<SendResult> {
  try {
    const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(8000) });
    if (res.ok) return { ok: true, name: oneLine(String(((await res.json().catch(() => ({}))) as any)?.name || ""), 80) || undefined };
    if (res.status === 401 || res.status === 403 || res.status === 404) return { ok: false, kind: "gone" };
    return { ok: false, kind: res.status === 429 ? "busy" : "failed" };
  } catch {
    return { ok: false, kind: "failed" };
  }
}

/** Posts one message to a Discord webhook. 401/403/404 = the webhook was deleted → "gone". Short 429 → one retry. */
export async function discordSend(url: string, content: string, wait = false, spend?: { calls: number }): Promise<SendResult> {
  const body = JSON.stringify({ content, username: "Rosen", allowed_mentions: { parse: [] } });
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    if (spend) spend.calls++;
    try {
      res = await fetch(url + (wait ? "?wait=true" : ""), { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(8000) });
    } catch {
      return { ok: false, kind: "failed" };
    }
    if (res.ok) {
      let name: string | undefined;
      if (wait) name = oneLine(String(((await res.json().catch(() => ({}))) as any)?.author?.username || ""), 80) || undefined;
      return { ok: true, name };
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) return { ok: false, kind: "gone" };
    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as any;
      const after = Number(data?.retry_after ?? res.headers.get("retry-after") ?? 99);
      if (attempt === 0 && Number.isFinite(after) && after <= 3) {
        await sleep(Math.max(250, after * 1000));
        continue;
      }
      return { ok: false, kind: "busy" };
    }
    return { ok: false, kind: "failed" };
  }
  return { ok: false, kind: "busy" };
}

/** One Telegram Bot API call. The token is only in the URL and is never logged. */
export async function tgCall(env: Env, method: string, payload: Record<string, any>): Promise<{ status: number; data: any }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${String(env.TELEGRAM_BOT_TOKEN || "").trim()}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, data: {} };
  }
}

/** Sends one message to a linked Telegram chat. 403 / "chat not found" = blocked or gone. Bad HTML → plain text once. */
export async function telegramSend(env: Env, chatId: string, part: { html: string; plain: string }, spend?: { calls: number }): Promise<SendResult> {
  let payload: Record<string, any> = { chat_id: chatId, text: part.html.slice(0, 4096), parse_mode: "HTML", link_preview_options: { is_disabled: true } };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (spend) spend.calls++;
    const r = await tgCall(env, "sendMessage", payload);
    if (r.status === 200 && r.data?.ok) return { ok: true };
    const desc = String(r.data?.description || "").toLowerCase();
    if (r.status === 403 || (r.status === 400 && /chat not found|user is deactivated|bot was blocked/.test(desc))) return { ok: false, kind: "gone" };
    if (r.status === 400 && /parse entities|can't parse|unsupported start tag/.test(desc) && attempt === 0) {
      payload = { chat_id: chatId, text: part.plain, link_preview_options: { is_disabled: true } };
      continue;
    }
    if (r.status === 429) {
      const after = Number(r.data?.parameters?.retry_after ?? 99);
      if (attempt === 0 && after <= 3) {
        await sleep(Math.max(250, after * 1000));
        continue;
      }
      return { ok: false, kind: "busy" };
    }
    return { ok: false, kind: "failed" };
  }
  return { ok: false, kind: "failed" };
}

// ---------------------------------------------------------------------------------------------------
// Automation delivery (called by worker/automations.ts after the chat post and the email).

export interface AppsResult {
  discord: MsgStatus | null; // null = "Also send to Discord" is off for this automation
  telegram: MsgStatus | null;
  jobFields: Record<string, any>;
  userFields: Record<string, any>; // counters + "disconnected" marks, ride in the run's final commit
  sent: number; // messages delivered (for 📊)
}

export async function sendToApps(
  env: Env,
  o: {
    job: { title: string; send_discord?: boolean; send_telegram?: boolean; tz?: string };
    account: Record<string, any> | undefined;
    content: string;
    sources: Source[];
    lang: BLang;
    now: number;
    discordContent?: string; // 📚 the study reminder with ||spoiler|| answers
    studyQuiz?: TgStudyQuiz; // 📚 Telegram gets ONE message with inline answer buttons instead of the normal parts
  },
  spend: { calls: number } = { calls: 0 }, // shared by every job in a cron tick; capped at L.callsPerTick
  db?: Firestore,
): Promise<AppsResult> {
  const out: AppsResult = { discord: null, telegram: null, jobFields: {}, userFields: {}, sent: 0 };
  if (!o.job.send_discord && !o.job.send_telegram) return out;
  // Each part may need 2 requests (one retry). No room left → the first part is skipped as "busy"; a later part just isn't sent.
  const room = () => L.callsPerTick - spend.calls >= 2;
  const day = msgDay(o.now);
  const today = sentToday(o.account, day);
  const url = appUrl(env);
  let d = 0;
  let t = 0;
  if (o.job.send_discord) {
    const hook = cleanDiscordWebhook(o.account?.msg_discord_url);
    if (!hook) out.discord = o.account?.msg_discord_status === "disconnected" ? "disconnected" : "not_connected";
    else if (today.discord >= L.perChannelPerDay) out.discord = "cap";
    else {
      out.discord = "sent";
      let i = 0;
      for (const part of discordParts({ title: o.job.title, content: o.discordContent || o.content, sources: o.sources, lang: o.lang, url })) {
        if (!room()) {
          if (i === 0) out.discord = "busy";
          break;
        }
        i++;
        const r = await discordSend(hook, part, false, spend);
        if (!r.ok) {
          out.discord = r.kind === "gone" ? "disconnected" : r.kind === "busy" ? "busy" : "failed";
          if (r.kind === "gone") Object.assign(out.userFields, { msg_discord_url: null, msg_discord_status: "disconnected" });
          break;
        }
      }
      if (out.discord === "sent") d = 1;
    }
  }
  if (o.job.send_telegram) {
    const chat = String(o.account?.msg_tg_chat || "");
    if (!chat || !telegramReady(env)) out.telegram = o.account?.msg_tg_status === "disconnected" ? "disconnected" : "not_connected";
    else if (today.telegram >= L.perChannelPerDay) out.telegram = "cap";
    else if (o.studyQuiz && db) {
      if (!room()) out.telegram = "busy";
      else {
        const r = await sendTelegramQuiz(env, db, chat, o.studyQuiz, o.lang, o.now, spend);
        out.telegram = r.ok ? "sent" : r.kind === "gone" ? "disconnected" : r.kind === "busy" ? "busy" : "failed";
        if (!r.ok && r.kind === "gone") Object.assign(out.userFields, { msg_tg_chat: null, msg_tg_status: "disconnected" });
        if (out.telegram === "sent") t = 1;
      }
    } else {
      out.telegram = "sent";
      let i = 0;
      for (const part of telegramParts({ title: o.job.title, content: o.content, sources: o.sources, lang: o.lang, url })) {
        if (!room()) {
          if (i === 0) out.telegram = "busy";
          break;
        }
        i++;
        const r = await telegramSend(env, chat, part, spend);
        if (!r.ok) {
          out.telegram = r.kind === "gone" ? "disconnected" : r.kind === "busy" ? "busy" : "failed";
          if (r.kind === "gone") Object.assign(out.userFields, { msg_tg_chat: null, msg_tg_status: "disconnected" });
          break;
        }
      }
      if (out.telegram === "sent") t = 1;
    }
  }
  if (out.discord) out.jobFields.last_discord_status = out.discord;
  if (out.telegram) out.jobFields.last_telegram_status = out.telegram;
  if (d || t) Object.assign(out.userFields, counterFields(o.account, day, d, t));
  out.sent = d + t;
  if (out.discord && out.discord !== "sent") console.error("Automation Discord send:", out.discord);
  if (out.telegram && out.telegram !== "sent") console.error("Automation Telegram send:", out.telegram);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Signed-in routes: /api/messaging…  (index.ts has already turned away banned/suspended users)
//   GET    /api/messaging                  everyone → MessagingState
//   PUT    /api/messaging/discord {url}    Pro → checks + test post, then saves
//   POST   /api/messaging/discord/test     Pro
//   DELETE /api/messaging/discord          everyone
//   POST   /api/messaging/telegram/link    Pro → { url, expiresInMinutes }
//   POST   /api/messaging/telegram/test    Pro
//   DELETE /api/messaging/telegram         everyone

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });

const TEST: Record<BLang, { title: string; body: string }> = {
  en: { title: "Rosen is connected", body: "✅ Your Rosen automations will be posted here when you turn this on for them." },
  bg: { title: "Rosen е свързан", body: "✅ Автоматизациите ти от Rosen ще се публикуват тук, когато го включиш за тях." },
  fr: { title: "Rosen est connecté", body: "✅ Tes automatisations Rosen seront publiées ici quand tu l'actives pour elles." },
  ru: { title: "Rosen подключён", body: "✅ Твои автоматизации Rosen будут приходить сюда, когда ты включишь это для них." },
};

export function stateFrom(env: Env, account: Record<string, any> | undefined, pro: boolean, isAdmin: boolean, now: number): MessagingState {
  const today = sentToday(account, msgDay(now));
  const hook = cleanDiscordWebhook(account?.msg_discord_url);
  const chat = String(account?.msg_tg_chat || "");
  return {
    pro,
    isAdmin,
    limits: { perChannelPerDay: L.perChannelPerDay },
    discord: {
      connected: Boolean(hook),
      name: hook ? String(account?.msg_discord_name || "") : "",
      masked: hook ? maskDiscordWebhook(hook) : "",
      broken: !hook && account?.msg_discord_status === "disconnected",
      sentToday: today.discord,
    },
    telegram: {
      available: telegramReady(env),
      bot: botUsername(env),
      connected: Boolean(chat),
      name: chat ? String(account?.msg_tg_name || "") : "",
      broken: !chat && account?.msg_tg_status === "disconnected",
      sentToday: today.telegram,
      tz: chat ? String(account?.msg_tg_tz || "") : "",
    },
  };
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); // 20 chars, [A-Za-z0-9_-]
}

export async function handleMessaging(
  db: Firestore,
  env: Env,
  user: { uid: string; isAdmin: boolean; email?: string },
  method: string,
  sub: string,
  body: any,
  pro: boolean,
  now = Date.now(),
): Promise<Reply> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const read = async () => (await db.get(userPath, [...MSG_FIELDS, "ui_language"]).catch(() => null))?.data;
  const save = (fields: Record<string, any>, transforms: any[] = []) =>
    db.commit([{ update: { name: db.docName(userPath), fields: toFields(fields) }, updateMask: { fieldPaths: Object.keys(fields) }, ...(transforms.length ? { updateTransforms: transforms } : {}) }]);

  if (sub === "" && method === "GET") return ok(stateFrom(env, await read(), pro, user.isAdmin, now));

  // Disconnect: always allowed (also without Pro).
  if (method === "DELETE" && (sub === "/discord" || sub === "/telegram")) {
    if (sub === "/discord") await save({ msg_discord_url: null, msg_discord_name: null, msg_discord_status: null });
    else await save({ msg_tg_chat: null, msg_tg_name: null, msg_tg_status: null });
    return ok(stateFrom(env, await read(), pro, user.isAdmin, now));
  }

  // 💬 The 📨 card tells the Worker the browser's time zone (and the sign-in email) for the Telegram chat. Linked users only;
  // no Pro needed (it only keeps /today and /task in the right day). Writes nothing when nothing changed.
  if (sub === "/telegram/sync" && method === "POST") {
    const account = await read();
    if (!account?.msg_tg_chat) return ok(stateFrom(env, account, pro, user.isAdmin, now));
    const fields = tgPrefs(body, user.email);
    const changed = Object.keys(fields).filter((k) => fields[k] !== (account as any)[k]);
    if (changed.length) await save(Object.fromEntries(changed.map((k) => [k, fields[k]])));
    return ok(stateFrom(env, changed.length ? await read() : account, pro, user.isAdmin, now));
  }

  if (!pro) return no("Sending automations to messaging apps is a Rosen Pro feature.", 403, { pro: true });
  const account = await read();
  const lang: BLang = isLang(account?.ui_language) ? account!.ui_language : "en";
  const day = msgDay(now);
  const today = sentToday(account, day);

  if (sub === "/discord" && method === "PUT") {
    const hook = cleanDiscordWebhook(body?.url);
    if (!hook) return no("That isn't a Discord webhook link. It starts with https://discord.com/api/webhooks/");
    if (today.discord >= L.perChannelPerDay) return no(`You've reached today's limit of ${L.perChannelPerDay} messages to Discord. Try again tomorrow.`, 429);
    // The webhook's own name first (the test post below shows up as "Rosen", so its author name is no use).
    const info = await discordInfo(hook);
    const r = info.ok ? await discordSend(hook, `🤖 **${TEST[lang].title}**\n\n${TEST[lang].body}`) : info;
    if (!r.ok) {
      if (r.kind === "gone") return no("Discord says that webhook doesn't exist. Copy the link again from Discord.", 400);
      if (r.kind === "busy") return no("Discord is busy right now. Try again in a minute.", 503);
      return no("Couldn't reach Discord. Try again in a minute.", 502);
    }
    await save({ msg_discord_url: hook, msg_discord_name: (info.ok && info.name) || "", msg_discord_status: "ok", ...counterFields(account, day, 1, 0) }, [serverTime("msg_discord_at")]);
    bumpApps(env, db, 1);
    return ok(stateFrom(env, await read(), pro, user.isAdmin, now));
  }

  if ((sub === "/discord/test" || sub === "/telegram/test") && method === "POST") {
    const channel: MsgChannel = sub === "/discord/test" ? "discord" : "telegram";
    if (today[channel] >= L.perChannelPerDay)
      return no(`You've reached today's limit of ${L.perChannelPerDay} messages to ${channel === "discord" ? "Discord" : "Telegram"}. Try again tomorrow.`, 429);
    let r: SendResult;
    if (channel === "discord") {
      const hook = cleanDiscordWebhook(account?.msg_discord_url);
      if (!hook) return no("Discord isn't connected.", 400);
      r = await discordSend(hook, `🤖 **${TEST[lang].title}**\n\n${TEST[lang].body}`);
      if (!r.ok && r.kind === "gone") await save({ msg_discord_url: null, msg_discord_status: "disconnected" });
    } else {
      const chat = String(account?.msg_tg_chat || "");
      if (!chat || !telegramReady(env)) return no("Telegram isn't connected.", 400);
      r = await telegramSend(env, chat, { html: `🤖 <b>${escHtml(TEST[lang].title)}</b>\n\n${escHtml(TEST[lang].body)}`, plain: `${TEST[lang].title}\n\n${TEST[lang].body}` });
      if (!r.ok && r.kind === "gone") await save({ msg_tg_chat: null, msg_tg_status: "disconnected" });
    }
    if (!r.ok) {
      if (r.kind === "gone")
        return no(channel === "discord" ? "Discord stopped accepting Rosen's messages. Connect it again." : "Telegram stopped accepting Rosen's messages (the bot may be blocked). Connect it again.", 410, {
          state: stateFrom(env, await read(), pro, user.isAdmin, now),
        });
      return no("Couldn't send the test message. Try again in a minute.", 502);
    }
    await save(counterFields(account, day, channel === "discord" ? 1 : 0, channel === "telegram" ? 1 : 0));
    bumpApps(env, db, 1);
    return ok(stateFrom(env, await read(), pro, user.isAdmin, now));
  }

  if (sub === "/telegram/link" && method === "POST") {
    if (!telegramReady(env)) return no("Telegram isn't set up on this Rosen yet.", 503);
    const code = randomCode();
    const writes: any[] = [
      { update: { name: db.docName(`${TG_LINKS}/${code}`), fields: toFields({ uid, expires_at: new Date(now + L.linkMinutes * 60_000) }) }, currentDocument: { exists: false } },
      { update: { name: db.docName(userPath), fields: toFields({ msg_tg_code: code, ...tgPrefs(body, user.email) }) }, updateMask: { fieldPaths: ["msg_tg_code", ...Object.keys(tgPrefs(body, user.email))] } },
    ];
    // Only the newest link works: the previous one (if any) is deleted in the same commit.
    const old = String(account?.msg_tg_code || "");
    if (/^[A-Za-z0-9_-]{8,64}$/.test(old) && old !== code) writes.push({ delete: db.docName(`${TG_LINKS}/${old}`) });
    await db.commit(writes);
    return ok({ url: `https://t.me/${botUsername(env)}?start=${code}`, expiresInMinutes: L.linkMinutes });
  }

  return no("Not found", 404);
}

/** 💬 msg_tg_tz (only a real IANA zone) + msg_tg_email (lower-cased), from the browser's body / the signed-in user. */
function tgPrefs(body: any, email?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const tz = String(body?.tz || "").slice(0, 64);
  if (tz && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      out.msg_tg_tz = tz;
    } catch {
      /* not a time zone */
    }
  }
  if (email) out.msg_tg_email = String(email).toLowerCase().slice(0, 200);
  return out;
}

function bumpApps(env: Env, db: Firestore, n: number) {
  countStat(env, { app_messages: n }, db); // 📊 best-effort, in the background (ctx.waitUntil via withStatsCtx)
}

// ---------------------------------------------------------------------------------------------------
// Telegram webhook (public; the secret header is the gate) and the admin's one-time setup.

/** The secret Telegram sends back in X-Telegram-Bot-Api-Secret-Token. Derived from the bot token if not set. */
export async function webhookSecret(env: Env): Promise<string> {
  const own = String(env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (/^[A-Za-z0-9_-]{16,256}$/.test(own)) return own;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(env.TELEGRAM_BOT_TOKEN || "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("rosen-telegram-webhook-v1")));
  return Array.from(sig.slice(0, 24), (b) => b.toString(16).padStart(2, "0")).join("");
}
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const BOT: Record<BLang, { linked: string; expired: string; noCode: string; stopped: string; notLinked: string; help: string }> = {
  en: {
    linked: "✅ Connected to Rosen. Automations you turn on for Telegram will arrive here, and you can chat with Rosen right here (Rosen Pro). Send /help for commands, /stop to disconnect.",
    expired: "That link has expired or was already used. In Rosen, open 🤖 Agents → 📨 Messaging apps and tap Connect Telegram again.",
    noCode: "Hi! To connect, open Rosen → 🤖 Agents → 📨 Messaging apps and tap Connect Telegram.",
    stopped: "Disconnected. Rosen won't send anything here any more.",
    notLinked: "This chat isn't connected to Rosen.",
    help: "I only deliver your Rosen automations. To chat with Rosen, open {url}",
  },
  bg: {
    linked: "✅ Свързан с Rosen. Автоматизациите, за които включиш Telegram, ще идват тук, а можеш и да пишеш с Rosen направо тук (Rosen Pro). Изпрати /help за командите, /stop, за да прекъснеш връзката.",
    expired: "Тази връзка е изтекла или вече е използвана. В Rosen отвори 🤖 Агенти → 📨 Приложения за съобщения и пак натисни „Свържи Telegram“.",
    noCode: "Здравей! За да се свържеш, отвори Rosen → 🤖 Агенти → 📨 Приложения за съобщения и натисни „Свържи Telegram“.",
    stopped: "Връзката е прекъсната. Rosen няма да изпраща нищо тук.",
    notLinked: "Този чат не е свързан с Rosen.",
    help: "Аз само доставям автоматизациите ти от Rosen. За да пишеш с Rosen, отвори {url}",
  },
  fr: {
    linked: "✅ Connecté à Rosen. Les automatisations pour lesquelles tu actives Telegram arriveront ici, et tu peux discuter avec Rosen ici même (Rosen Pro). Envoie /help pour les commandes, /stop pour te déconnecter.",
    expired: "Ce lien a expiré ou a déjà servi. Dans Rosen, ouvre 🤖 Agents → 📨 Messageries et touche « Connecter Telegram ».",
    noCode: "Salut ! Pour te connecter, ouvre Rosen → 🤖 Agents → 📨 Messageries et touche « Connecter Telegram ».",
    stopped: "Déconnecté. Rosen n'enverra plus rien ici.",
    notLinked: "Ce chat n'est pas connecté à Rosen.",
    help: "Je livre seulement tes automatisations Rosen. Pour discuter avec Rosen, ouvre {url}",
  },
  ru: {
    linked: "✅ Подключено к Rosen. Сюда будут приходить автоматизации, для которых ты включишь Telegram, а ещё можно общаться с Rosen прямо здесь (Rosen Pro). Отправь /help для списка команд, /stop, чтобы отключить.",
    expired: "Эта ссылка устарела или уже использована. В Rosen открой 🤖 Агенты → 📨 Мессенджеры и снова нажми «Подключить Telegram».",
    noCode: "Привет! Чтобы подключиться, открой Rosen → 🤖 Агенты → 📨 Мессенджеры и нажми «Подключить Telegram».",
    stopped: "Отключено. Rosen больше ничего сюда не пришлёт.",
    notLinked: "Этот чат не подключён к Rosen.",
    help: "Я только доставляю твои автоматизации Rosen. Чтобы пообщаться с Rosen, открой {url}",
  },
};
const tgLang = (code: unknown): BLang => {
  const c = String(code || "").slice(0, 2).toLowerCase();
  return isLang(c) ? c : "en";
};

/** 💬 What the webhook hands to the Telegram chat handler (worker/tgchat.ts) for everything except /start and /stop. */
export interface TgIncoming {
  updateId: number;
  chatId: string;
  rawChatId: number;
  text: string | null; // null = not a text message (voice, photo, sticker…)
  name: string;
  lang: BLang; // from Telegram's language_code (the account's language wins later)
  now: number;
}
export type TgChatHandler = (db: Firestore, m: TgIncoming) => Promise<Response>;

/** POST /api/telegram/webhook. Always answers 200 (Telegram retries anything else); the reply rides in the response. */
export async function handleTelegramWebhook(request: Request, env: Env, now = Date.now(), chat?: TgChatHandler): Promise<Response> {
  if (!String(env.TELEGRAM_BOT_TOKEN || "").trim()) return new Response("Not found", { status: 404 });
  const got = request.headers.get("x-telegram-bot-api-secret-token") || "";
  if (!sameText(got, await webhookSecret(env))) return new Response("Forbidden", { status: 401 });
  const text = await request.text().catch(() => "");
  if (text.length > 100_000) return new Response("ok");
  let update: any;
  try {
    update = JSON.parse(text);
  } catch {
    return new Response("ok");
  }
  if (update?.callback_query) {
    // 📚 a tap on a study-quiz button
    try {
      // 🧠 Agents: ✅ Send / ❌ Skip under a parked action, ↩️ Undo under a run report
      if (String(update.callback_query?.data || "").startsWith("ag:")) {
        const { handleAgentCallback } = await import("./agents");
        const ag = await handleAgentCallback(env, new Firestore(env), update.callback_query, now);
        return ag ? new Response(JSON.stringify(ag), { headers: { "content-type": "application/json" } }) : new Response("ok");
      }
      // 🗓️ Reservations: ✅ Approve / ❌ Decline under a booking request
      if (String(update.callback_query?.data || "").startsWith("rv:")) {
        const rv = await handleResvCallback(env, new Firestore(env), update.callback_query, now);
        return rv ? new Response(JSON.stringify(rv), { headers: { "content-type": "application/json" } }) : new Response("ok");
      }
      const call = await handleQuizCallback(env, new Firestore(env), update.callback_query, now);
      return call ? new Response(JSON.stringify(call), { headers: { "content-type": "application/json" } }) : new Response("ok");
    } catch (err) {
      console.error("Telegram quiz callback failed", String(err).slice(0, 160));
      return new Response("ok");
    }
  }
  const msg = update?.message;
  if (!msg || msg.chat?.type !== "private") return new Response("ok"); // groups / channels: ignored
  if (typeof msg.text !== "string" && !chat) return new Response("ok");
  const chatId = String(msg.chat.id);
  if (!/^-?\d{1,20}$/.test(chatId)) return new Response("ok");
  const from = msg.from || {};
  const name = from.username ? `@${oneLine(from.username, 40)}` : oneLine(from.first_name || "", 40);
  let lang = tgLang(from.language_code);
  const reply = (t: string) =>
    new Response(JSON.stringify({ method: "sendMessage", chat_id: msg.chat.id, text: t.replace("{url}", appUrl(env)), link_preview_options: { is_disabled: true } }), {
      headers: { "content-type": "application/json" },
    });
  const db = new Firestore(env);
  const input = typeof msg.text === "string" ? msg.text.trim() : "";
  try {
    const start = input.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
    if (start) {
      const code = start[1] || "";
      if (!code) return reply(BOT[lang].noCode);
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(code)) return reply(BOT[lang].expired);
      const link = await db.get(`${TG_LINKS}/${code}`);
      const uid = String(link?.data?.uid || "");
      const exp = Date.parse(String(link?.data?.expires_at || ""));
      if (!link || !uid || !Number.isFinite(exp) || exp < now) {
        if (link) await db.commit([{ delete: link.name }]).catch(() => {});
        return reply(BOT[lang].expired);
      }
      const [account, others] = await Promise.all([
        db.get(`users/${uid}`, ["ui_language"]).catch(() => null),
        db.query("", "users", { where: { field: "msg_tg_chat", equals: chatId }, select: ["msg_tg_chat"], limit: 5 }).catch(() => []),
      ]);
      if (isLang(account?.data?.ui_language)) lang = account!.data.ui_language;
      await db.commit([
        { delete: link.name },
        {
          update: { name: db.docName(`users/${uid}`), fields: toFields({ msg_tg_chat: chatId, msg_tg_name: name, msg_tg_status: "ok", msg_tg_code: null }) },
          updateMask: { fieldPaths: ["msg_tg_chat", "msg_tg_name", "msg_tg_status", "msg_tg_code"] },
          updateTransforms: [serverTime("msg_tg_at")],
        },
        // One Telegram chat belongs to one Rosen account: anyone else who had it linked is unlinked.
        ...others
          .filter((d) => d.id !== uid)
          .map((d) => ({ update: { name: d.name, fields: toFields({ msg_tg_chat: null, msg_tg_status: null }) }, updateMask: { fieldPaths: ["msg_tg_chat", "msg_tg_status"] } })),
      ]);
      return reply(BOT[lang].linked);
    }
    if (/^\/stop(?:@\w+)?$/i.test(input)) {
      const linked = await db.query("", "users", { where: { field: "msg_tg_chat", equals: chatId }, select: ["ui_language"], limit: 5 });
      if (!linked.length) return reply(BOT[lang].notLinked);
      if (isLang(linked[0].data.ui_language)) lang = linked[0].data.ui_language;
      await db.commit(linked.map((d) => ({ update: { name: d.name, fields: toFields({ msg_tg_chat: null, msg_tg_name: null, msg_tg_status: null }) }, updateMask: { fieldPaths: ["msg_tg_chat", "msg_tg_name", "msg_tg_status"] } })));
      return reply(BOT[lang].stopped);
    }
    // 💬 Everything else: the Telegram chat (linked check, Pro, limits, commands, AI) — worker/tgchat.ts.
    if (chat) {
      const updateId = Number(update?.update_id);
      return await chat(db, { updateId: Number.isSafeInteger(updateId) ? updateId : 0, chatId, rawChatId: msg.chat.id, text: typeof msg.text === "string" ? msg.text : null, name, lang, now });
    }
    return reply(BOT[lang].help);
  } catch (err) {
    console.error("Telegram webhook failed", String(err).slice(0, 160));
    return new Response("ok");
  }
}

// ---------------------------------------------------------------------------------------------------
// 📚 Telegram mini quiz (Study Hub Phase 4): one message, inline buttons "1A 1B …". A tap → callback_query →
// handleQuizCallback: checks the chat is still linked to the quiz's Rosen account, records each question ONCE
// (conditional write on the quiz doc), edits the message to ✅/❌ + the right answer, and puts it into the deck schedule.

/** Sends the quiz message and saves tg_quiz/{id}. Never throws. */
export async function sendTelegramQuiz(env: Env, db: Firestore, chatId: string, q: TgStudyQuiz, lang: BLang, now: number, spend?: { calls: number }): Promise<SendResult> {
  const id = db.newId();
  const picks = q.questions.map(() => null);
  let summary = plainForApps(q.summary).replace(/^#{1,6}\s+/gm, "").replace(/\*\*([^*\n]+)\*\*/g, "$1");
  // The text usually starts with the same title as the bold header — don't show it twice.
  const first = summary.split("\n")[0] || "";
  if (q.header && first.includes(q.header)) summary = summary.slice(first.length).replace(/^\n+/, "");
  summary = summary.slice(0, 1200);
  const html = tgQuizHtml(lang, q.header.startsWith("📚") ? q.header : `📚 ${q.header}`, q.questions, picks).replace(/^(<b>[^\n]*<\/b>)/, `$1\n\n${escHtml(summary)}`).slice(0, 4096);
  if (spend) spend.calls++;
  const r = await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: tgQuizKeyboard(id, q.questions, picks) });
  if (r.status !== 200 || !r.data?.ok) {
    const desc = String(r.data?.description || "").toLowerCase();
    if (r.status === 403 || (r.status === 400 && /chat not found|user is deactivated|bot was blocked/.test(desc))) return { ok: false, kind: "gone" };
    return { ok: false, kind: r.status === 429 ? "busy" : "failed" };
  }
  try {
    await db.commit([
      {
        update: {
          name: db.docName(`${TG_QUIZ}/${id}`),
          fields: toFields({
            uid: q.uid,
            chat_id: String(chatId),
            message_id: Number(r.data.result?.message_id) || 0,
            deck_id: q.deck_id,
            header: (q.header.startsWith("📚") ? q.header : `📚 ${q.header}`).slice(0, 120),
            summary,
            questions: q.questions as any,
            items: q.items as any,
            picks: picks as any,
            lang,
            tz: String(q.tz || "UTC").slice(0, 64),
            expires_at: new Date(now + TG_QUIZ_HOURS * 3600_000).toISOString(),
          }),
        },
        currentDocument: { exists: false },
      },
    ]);
  } catch (err) {
    console.error("Telegram quiz save failed", String(err).slice(0, 120)); // the message went out; its buttons will say "expired"
  }
  return { ok: true };
}

/** callback_query from an inline button. Returns the Bot API call to make in the webhook response (answerCallbackQuery). */
export async function handleQuizCallback(env: Env, db: Firestore, cb: any, now: number): Promise<Record<string, any> | null> {
  const parsed = parseQuizCallback(cb?.data);
  const answer = (text: string) => ({ method: "answerCallbackQuery", callback_query_id: String(cb?.id || ""), text: text.slice(0, 190) });
  const chatId = String(cb?.message?.chat?.id ?? "");
  let lang: BLang = tgLang(cb?.from?.language_code);
  if (!parsed || !cb?.id || cb?.message?.chat?.type !== "private" || !/^-?\d{1,20}$/.test(chatId)) return cb?.id ? answer(studyText(lang, "tgExpired")) : null;
  const doc = await db.get(`${TG_QUIZ}/${parsed.id}`).catch(() => null);
  const d = doc?.data;
  if (!doc || !d) return answer(studyText(lang, "tgExpired"));
  if (isLang(d.lang)) lang = d.lang;
  const exp = Date.parse(String(d.expires_at || ""));
  // Bound to the user: the tapping chat must be the quiz's chat AND still linked to the same Rosen account.
  if (String(d.chat_id) !== chatId || String(cb?.from?.id ?? "") !== chatId) return answer(studyText(lang, "tgExpired"));
  if (!Number.isFinite(exp) || exp < now) return answer(studyText(lang, "tgExpired"));
  const account = await db.get(`users/${d.uid}`, ["msg_tg_chat", ...PRO_FIELD_LIST]).catch(() => null);
  if (!account || String(account.data.msg_tg_chat || "") !== chatId) return answer(studyText(lang, "tgExpired"));
  const questions: QuizQ[] = Array.isArray(d.questions) ? d.questions : [];
  const items: { card_id: string; dir: 0 | 1 }[] = Array.isArray(d.items) ? d.items : [];
  const picks: (number | null)[] = questions.map((_, i) => (Array.isArray(d.picks) && Number.isInteger(d.picks[i]) ? d.picks[i] : null));
  const q = questions[parsed.q];
  if (!q || !items[parsed.q] || parsed.o >= q.options.length) return answer(studyText(lang, "tgExpired"));
  if (picks[parsed.q] !== null) return answer(studyText(lang, "tgAlready"));
  picks[parsed.q] = parsed.o;
  // Answer once: the write only succeeds if nobody changed the doc since we read it (a double tap loses here).
  try {
    await db.commit([{ update: { name: doc.name, fields: toFields({ picks: picks as any }) }, updateMask: { fieldPaths: ["picks"] }, currentDocument: { updateTime: doc.updateTime } }]);
  } catch {
    return answer(studyText(lang, "tgAlready"));
  }
  const right = parsed.o === answerIndex(q);
  const it = items[parsed.q];
  try {
    const r = await handleStudy(db, String(d.uid), "POST", `/decks/${d.deck_id}/session`, { mode: "review", results: [{ card_id: String(it.card_id), dir: it.dir === 1 ? 1 : 0, rating: right ? 3 : 1, at: now }], seconds: 0, tz: typeof d.tz === "string" ? d.tz : undefined }, proState(account.data).pro);
    if (r.status !== 200) console.error("Telegram quiz record:", r.status);
  } catch (err) {
    console.error("Telegram quiz record failed", String(err).slice(0, 120));
  }
  const html = tgQuizHtml(lang, String(d.header || ""), questions, picks).replace(/^(<b>[^\n]*<\/b>)/, `$1\n\n${escHtml(String(d.summary || ""))}`).slice(0, 4096);
  await tgCall(env, "editMessageText", { chat_id: chatId, message_id: Number(d.message_id) || Number(cb.message.message_id), text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: tgQuizKeyboard(parsed.id, questions, picks) });
  return answer(right ? studyText(lang, "tgRight") : studyText(lang, "tgWrong", { a: q.answer.slice(0, 120) }));
}

/** POST /api/admin/telegram/setup (admins only): checks the bot with getMe and registers Rosen's webhook with setWebhook. */
export async function setupTelegram(env: Env): Promise<Reply> {
  if (!String(env.TELEGRAM_BOT_TOKEN || "").trim()) return no("Add the TELEGRAM_BOT_TOKEN secret in Cloudflare first.", 400);
  const me = await tgCall(env, "getMe", {});
  if (me.status !== 200 || !me.data?.ok) return no("Telegram didn't accept the bot token. Check TELEGRAM_BOT_TOKEN in Cloudflare.", 400);
  const actual = String(me.data.result?.username || "");
  const hook = `${appUrl(env)}/api/telegram/webhook`;
  const set = await tgCall(env, "setWebhook", { url: hook, secret_token: await webhookSecret(env), allowed_updates: ["message", "callback_query"], drop_pending_updates: true, max_connections: 5 });
  if (set.status !== 200 || !set.data?.ok) return no("Telegram refused the webhook. Check that APP_URL is Rosen's https address.", 502);
  // 💬 The "/" command menu: English for everyone, plus Bulgarian / French / Russian Telegram apps. A failure here
  // doesn't fail the setup (the commands still work when typed); it's reported as commands: false.
  let commands = true;
  for (const lang of ["en", "bg", "fr", "ru"] as const) {
    const r = await tgCall(env, "setMyCommands", { commands: TG_COMMANDS.map((c) => ({ command: c, description: TG_COMMAND_TEXT[lang][c] })), ...(lang === "en" ? {} : { language_code: lang }) });
    if (r.status !== 200 || !r.data?.ok) commands = false;
  }
  const configured = botUsername(env);
  return ok({ ok: true, bot: actual, webhook: hook, usernameMatches: configured.toLowerCase() === actual.toLowerCase(), usernameSet: Boolean(configured), commands });
}
