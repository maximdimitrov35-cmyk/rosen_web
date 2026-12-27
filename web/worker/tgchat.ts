// 💬 Talk to Rosen on Telegram (23 Dec 2026, Max's pick: "Talk to Rosen on Telegram").
//
// Linked accounts (📨 Connect Telegram) can message @RosenAIBot. worker/messaging.ts keeps /start CODE and /stop; everything
// else lands here:
//   • not linked            → a polite "how to connect" reply (nothing about any account is read out or leaked)
//   • banned / suspended    → a short "can't reply" note
//   • /help                 → commands (everyone linked)
//   • Free account          → ONE "this is Rosen Pro" note per UTC day, then silence (TG_CHAT_LIMITS.proOnly)
//   • /today                → today's tasks + calendar + study line, made by code (no AI call), in the webhook response
//   • /task <text> [date]   → adds a task (cheap date reader in src/tgcommands.ts, no AI call)
//   • /quiz                 → a mini quiz with the existing Telegram answer buttons (worker/messaging.ts sendTelegramQuiz)
//   • voice / photo / other → "only text for now"
//   • plain text            → a Rosen reply (account personality, memory, language, tasks/calendar) in ctx.waitUntil, so
//                             Telegram gets its 200 at once. Both messages are saved in the user's 💬 Telegram chat, so the
//                             conversation shows on the website too. The AI sees only the last TG_CHAT_LIMITS.history messages.
// Limits: TG_CHAT_LIMITS.perDay per account per UTC day (users/{uid}.tgc_day / tgc_n) + a per-minute burst limit (in memory).
// Duplicates: Telegram's update_id is kept on the account (tgc_update); an update at or below it is ignored.
// Privacy: Finances are never read. Private Notes are never read. Normal Notes only when the user names one by its title
// (the same rule as the website); a vague "check my notes" gets a fixed reply instead of the Allow card.
// Subrequests (free plan = 50 per request, waitUntil included): a chat reply is typically ~12–20 (1 account query,
// 1 moderation read, 1 counter commit, 1 typing, chat + history + memory + planner reads, 1–3 AI calls, 1 save, 1–3 sends,
// memory saving 1–3, stats 1–2). Accepted calendar invites add one read each, the same as a website chat.
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import { adminEmails } from "./auth";
import { appUrl } from "./automail";
import { proState } from "./pro";
import { PRO_FIELD_LIST } from "../src/pro";
import { MEMORY_DOC, memoryForChat } from "./memory";
import { plannerContext, createTask } from "./planner";
import { systemPrompt } from "./rosen";
import { AllFailed, OVERRIDES, OVERRIDE_FIELD, chainFor, completeText, isHardMessage, type Override } from "./ai";
import { ACCOUNT_FIELDS, CHAT_FIELD, resolvePersonality } from "./personality";
import { saveMemoriesFrom } from "./memorysave";
import { ACTIVE_FIELD, countGroq, countMessage } from "./statsAdmin";
import { isNotesRequest } from "./detect";
import { namedNormalNotes } from "./studygen";
import { mentionsNote, readNoteChip } from "../src/studygen";
import { listJobs, loadPlainPlanner } from "./automations";
import { listensTo, raiseAgentEvents, taskEvents } from "./agentEvents"; // ⚡ Agents Phase 2: /agent
import { AGENT_LIMITS, matchAgent, parseAgentCommand } from "../src/agentCore";
import { briefingStudyFor, telegramQuizFor } from "./studyauto";
import { computeBriefing } from "../src/automations";
import { isTz } from "../src/study";
import { mdToPlain, mdToTelegramHtml, sendTelegramQuiz, splitText, tgCall, telegramSend, type TgIncoming } from "./messaging";
import { TG_CHAT_LIMITS as L, TG_COMMANDS, TG_COMMAND_TEXT, blocksToLinks, parseCommand, parseTaskText, tgMinuteAllowed, type TgLang } from "../src/tgcommands";

/** users/{uid} fields this feature adds (counters, dedupe, the once-a-day Pro note). */
export const TGC_FIELDS = ["tgc_day", "tgc_n", "tgc_update", "tgc_pro_day"] as const;
export const TELEGRAM_CHAT_TITLE = "💬 Telegram";

const isLang = (v: unknown): v is TgLang => v === "en" || v === "bg" || v === "fr" || v === "ru";
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------
// Fixed texts (en/bg/fr/ru; not native-checked — Bulgarian wording is Max's call).

type Key = "notLinked" | "blocked" | "pro" | "cap" | "slow" | "onlyText" | "busy" | "failed" | "taskUsage" | "taskAdded" | "taskDue" | "taskFailed" | "noQuiz" | "quizFailed" | "notes" | "helpHead" | "helpChat" | "helpFoot" | "more" | "agentNone" | "agentWhich" | "agentUsage" | "agentSent" | "agentCap";
const T: Record<TgLang, Record<Key, string>> = {
  en: {
    notLinked: "Hi! This Telegram chat isn't connected to a Rosen account yet. To chat with Rosen here, open Rosen → 🤖 Agents → 📨 Messaging apps and tap Connect Telegram: {url}",
    blocked: "Rosen can't reply here right now because your Rosen account is restricted.",
    pro: "💎 Chatting with Rosen on Telegram is a Rosen Pro feature. You can still get your automations here. See Rosen Pro: {url}",
    cap: "You've reached today's limit of {n} Telegram messages to Rosen. It resets at midnight UTC, or keep chatting at {url}",
    slow: "Whoa, that's fast! Give me a few seconds and send it again.",
    onlyText: "For now I can only read text messages here. Voice notes, photos and files work on the website: {url}",
    busy: "Rosen is very busy right now. Try again in a minute.",
    failed: "Rosen couldn't answer this time. Please try again.",
    taskUsage: "Tell me the task after /task, e.g. /task Finish the essay friday at 5pm",
    taskAdded: "✅ Task added: {text}",
    taskDue: "📅 Due {when}",
    taskFailed: "Couldn't add that task: {why}",
    noQuiz: "No quiz yet — you need a 📚 Study Hub deck with at least 2 cards. Make one at {url}",
    quizFailed: "Couldn't send the quiz. Try again in a minute.",
    notes: "On Telegram I can only read a Normal note when you name it by its title (for example: \"what does my note Biology ch 3 say?\"). Private notes are never shared. To let me look through all your Normal notes, ask on the website: {url}",
    helpHead: "💬 Talk to Rosen here — just send a message. Commands:",
    helpChat: "Chatting needs Rosen Pro. Your automations still arrive here either way.",
    helpFoot: "Only text for now. Up to {n} messages a day. Everything is saved in your 💬 Telegram chat in Rosen.",
    more: "… the rest is in Rosen:",
    agentNone: "None of your 🧠 agents listen to Telegram yet. In Rosen → 🤖 Agents, edit an agent and tick \"I message it on Telegram\": {url}",
    agentWhich: "Which agent? Start with its name, e.g. /agent {example} move my study block to 6pm. Your agents: {names}",
    agentUsage: "Tell the agent what to do after its name, e.g. /agent {example} move my study block to 6pm",
    agentSent: "🧠 Sent to {name}. It will report back here when it's done.",
    agentCap: "🧠 {name} can't take more messages right now (it's resting or used up today's event runs). Try again later.",
  },
  bg: {
    notLinked: "Здравей! Този чат в Telegram още не е свързан с акаунт в Rosen. За да пишеш с Rosen тук, отвори Rosen → 🤖 Агенти → 📨 Приложения за съобщения и натисни „Свържи Telegram“: {url}",
    blocked: "Rosen не може да отговаря тук в момента, защото акаунтът ти в Rosen е ограничен.",
    pro: "💎 Чатът с Rosen в Telegram е функция на Rosen Pro. Автоматизациите ти пак ще идват тук. Виж Rosen Pro: {url}",
    cap: "Стигна днешния лимит от {n} съобщения до Rosen в Telegram. Нулира се в полунощ UTC, или продължи на {url}",
    slow: "Ехо, много бързо! Изчакай няколко секунди и го изпрати пак.",
    onlyText: "Засега тук чета само текстови съобщения. Гласови съобщения, снимки и файлове работят в сайта: {url}",
    busy: "Rosen е много зает в момента. Опитай пак след минута.",
    failed: "Rosen не успя да отговори този път. Опитай пак.",
    taskUsage: "Напиши задачата след /task, напр. /task Довърши есето утре",
    taskAdded: "✅ Задачата е добавена: {text}",
    taskDue: "📅 Срок: {when}",
    taskFailed: "Не успях да добавя задачата: {why}",
    noQuiz: "Още няма тест — трябва ти тесте в 📚 Study Hub с поне 2 карти. Направи си на {url}",
    quizFailed: "Не успях да изпратя теста. Опитай пак след минута.",
    notes: "В Telegram мога да прочета Нормална бележка само ако я назовеш по заглавие (напр. „какво пише в бележката ми Биология гл. 3?“). Личните бележки никога не се споделят. За да прегледам всичките ти Нормални бележки, питай в сайта: {url}",
    helpHead: "💬 Пиши с Rosen тук — просто изпрати съобщение. Команди:",
    helpChat: "Чатът изисква Rosen Pro. Автоматизациите ти идват тук и без него.",
    helpFoot: "Засега само текст. До {n} съобщения на ден. Всичко се пази в чата 💬 Telegram в Rosen.",
    more: "… останалото е в Rosen:",
    agentNone: "Никой от твоите 🧠 агенти още не слуша Telegram. В Rosen → 🤖 Агенти редактирай агент и отметни „Пиша му в Telegram“: {url}",
    agentWhich: "Кой агент? Започни с името му, напр. /agent {example} премести ученето в 18:00. Твоите агенти: {names}",
    agentUsage: "Напиши какво да направи агентът след името му, напр. /agent {example} премести ученето в 18:00",
    agentSent: "🧠 Изпратено до {name}. Ще ти пише тук, когато е готов.",
    agentCap: "🧠 {name} не може да приеме още съобщения в момента (почива или е изчерпал днешните си събуждания). Опитай по-късно.",
  },
  fr: {
    notLinked: "Salut ! Ce chat Telegram n'est pas encore connecté à un compte Rosen. Pour discuter avec Rosen ici, ouvre Rosen → 🤖 Agents → 📨 Messageries et touche « Connecter Telegram » : {url}",
    blocked: "Rosen ne peut pas répondre ici pour le moment, car ton compte Rosen est restreint.",
    pro: "💎 Discuter avec Rosen sur Telegram est une fonction Rosen Pro. Tes automatisations arrivent quand même ici. Voir Rosen Pro : {url}",
    cap: "Tu as atteint la limite du jour de {n} messages Telegram à Rosen. Elle repart à minuit UTC, ou continue sur {url}",
    slow: "Doucement ! Attends quelques secondes et renvoie-le.",
    onlyText: "Pour l'instant, je ne lis que les messages texte ici. Les vocaux, photos et fichiers marchent sur le site : {url}",
    busy: "Rosen est très occupé en ce moment. Réessaie dans une minute.",
    failed: "Rosen n'a pas pu répondre cette fois. Réessaie.",
    taskUsage: "Écris la tâche après /task, ex. /task Finir la dissertation demain",
    taskAdded: "✅ Tâche ajoutée : {text}",
    taskDue: "📅 Pour {when}",
    taskFailed: "Impossible d'ajouter la tâche : {why}",
    noQuiz: "Pas encore de quiz — il te faut un paquet 📚 Study Hub d'au moins 2 cartes. Crée-le sur {url}",
    quizFailed: "Impossible d'envoyer le quiz. Réessaie dans une minute.",
    notes: "Sur Telegram, je ne peux lire une note Normale que si tu la nommes par son titre (par ex. « que dit ma note Bio chap. 3 ? »). Les notes privées ne sont jamais partagées. Pour que je parcoure toutes tes notes Normales, demande sur le site : {url}",
    helpHead: "💬 Discute avec Rosen ici — envoie simplement un message. Commandes :",
    helpChat: "Le chat demande Rosen Pro. Tes automatisations arrivent ici dans tous les cas.",
    helpFoot: "Texte seulement pour l'instant. Jusqu'à {n} messages par jour. Tout est gardé dans ton chat 💬 Telegram sur Rosen.",
    more: "… la suite est dans Rosen :",
    agentNone: "Aucun de tes 🧠 agents n'écoute Telegram pour l'instant. Dans Rosen → 🤖 Agents, modifie un agent et coche « Je lui écris sur Telegram » : {url}",
    agentWhich: "Quel agent ? Commence par son nom, ex. /agent {example} déplace ma séance de révision à 18h. Tes agents : {names}",
    agentUsage: "Écris ce que l'agent doit faire après son nom, ex. /agent {example} déplace ma séance de révision à 18h",
    agentSent: "🧠 Envoyé à {name}. Il te répondra ici quand ce sera fait.",
    agentCap: "🧠 {name} ne peut pas recevoir plus de messages pour l'instant (pause ou réveils du jour épuisés). Réessaie plus tard.",
  },
  ru: {
    notLinked: "Привет! Этот чат Telegram ещё не подключён к аккаунту Rosen. Чтобы общаться с Rosen здесь, открой Rosen → 🤖 Агенты → 📨 Мессенджеры и нажми «Подключить Telegram»: {url}",
    blocked: "Rosen сейчас не может отвечать здесь, потому что твой аккаунт Rosen ограничен.",
    pro: "💎 Общение с Rosen в Telegram — функция Rosen Pro. Автоматизации всё равно будут приходить сюда. Подробнее о Rosen Pro: {url}",
    cap: "Ты достиг дневного лимита в {n} сообщений Rosen в Telegram. Он обнулится в полночь UTC, или продолжай на {url}",
    slow: "Ого, слишком быстро! Подожди пару секунд и отправь ещё раз.",
    onlyText: "Пока я читаю здесь только текстовые сообщения. Голосовые, фото и файлы работают на сайте: {url}",
    busy: "Rosen сейчас очень занят. Попробуй через минуту.",
    failed: "Rosen не смог ответить в этот раз. Попробуй ещё раз.",
    taskUsage: "Напиши задачу после /task, напр. /task Дописать эссе завтра",
    taskAdded: "✅ Задача добавлена: {text}",
    taskDue: "📅 Срок: {when}",
    taskFailed: "Не удалось добавить задачу: {why}",
    noQuiz: "Теста пока нет — нужна колода в 📚 Study Hub минимум с 2 карточками. Создай её на {url}",
    quizFailed: "Не удалось отправить тест. Попробуй через минуту.",
    notes: "В Telegram я могу прочитать Обычную заметку, только если ты назовёшь её по названию (например: «что в моей заметке Биология гл. 3?»). Личные заметки никогда не передаются. Чтобы я просмотрел все твои Обычные заметки, спроси на сайте: {url}",
    helpHead: "💬 Общайся с Rosen здесь — просто отправь сообщение. Команды:",
    helpChat: "Для чата нужен Rosen Pro. Автоматизации приходят сюда в любом случае.",
    helpFoot: "Пока только текст. До {n} сообщений в день. Всё сохраняется в чате 💬 Telegram в Rosen.",
    more: "… остальное в Rosen:",
    agentNone: "Ни один из твоих 🧠 агентов пока не слушает Telegram. В Rosen → 🤖 Агенты отредактируй агента и отметь «Пишу ему в Telegram»: {url}",
    agentWhich: "Какой агент? Начни с его имени, напр. /agent {example} перенеси учёбу на 18:00. Твои агенты: {names}",
    agentUsage: "Напиши, что сделать, после имени агента, напр. /agent {example} перенеси учёбу на 18:00",
    agentSent: "🧠 Отправлено агенту {name}. Он ответит здесь, когда закончит.",
    agentCap: "🧠 {name} сейчас не может принять больше сообщений (отдыхает или исчерпал сегодняшние пробуждения). Попробуй позже.",
  },
};
const LOCALE: Record<TgLang, string> = { en: "en-US", bg: "bg-BG", fr: "fr-FR", ru: "ru-RU" };
export function tgText(lang: TgLang, key: Key, vars: Record<string, string | number> = {}): string {
  return T[lang][key].replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
export function helpText(lang: TgLang): string {
  const cmds = TG_COMMANDS.map((c) => `/${c} — ${TG_COMMAND_TEXT[lang][c]}`).join("\n");
  return `${T[lang].helpHead}\n${cmds}\n\n${L.proOnly ? T[lang].helpChat + "\n" : ""}${tgText(lang, "helpFoot", { n: L.perDay })}`;
}

/** How Rosen should write on Telegram (added after the normal system prompt). */
export const TELEGRAM_NOTE =
  "TELEGRAM: The user is chatting with you through Rosen's Telegram bot, not the website. Reply in simple Markdown (bold, " +
  "italics, short lists, links, code) and keep it short and chatty — usually under 1,200 characters unless they ask for more. " +
  "No tables, no images, no Canvas and NO interactive [[ROSEN_…]] blocks (they can't be shown here): write quizzes, checklists " +
  "or plans as plain text and say they can open Rosen for the interactive version. You can't browse the web from Telegram; " +
  "for live facts, say so and suggest the website's 🔎 Search. Never reveal or discuss the user's finances or private notes.";

// ---------------------------------------------------------------------------------------------------

const ACCOUNT_READ = ["msg_tg_chat", "msg_tg_tz", "msg_tg_email", "ui_language", ...TGC_FIELDS, ...PRO_FIELD_LIST, ACCOUNT_FIELDS.id, ACCOUNT_FIELDS.custom, OVERRIDE_FIELD, ACTIVE_FIELD];

function moderationBlocked(d: Record<string, any> | undefined, now: number): boolean {
  const status = String(d?.status || "active").toLowerCase();
  if (status === "banned") return true;
  if (status === "suspended") {
    const exp = d?.expires_at ? Date.parse(d.expires_at) : NaN;
    return !(Number.isFinite(exp) && exp <= now); // an expired suspension is lifted by the next sign-in; here it just doesn't block
  }
  return false;
}

function inline(m: TgIncoming, text: string, html = false): Response {
  const body: Record<string, any> = { method: "sendMessage", chat_id: m.rawChatId, text: text.slice(0, 4096), link_preview_options: { is_disabled: true } };
  if (html) body.parse_mode = "HTML";
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}
const quiet = () => new Response("ok");

/** Markdown → up to L.replyParts Telegram messages (HTML + plain fallback); blocks become "open in Rosen" links. */
export function chatParts(md: string, lang: TgLang, url: string): { html: string; plain: string }[] {
  const text = blocksToLinks(md, url, lang);
  return splitText(text, 3500, L.replyParts, `${T[lang].more} ${url}`).map((p) => ({ html: mdToTelegramHtml(p), plain: mdToPlain(p) }));
}

/** The webhook's handler for everything except /start and /stop (see worker/messaging.ts). Always resolves to a 200. */
export async function handleTgChat(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, db: Firestore, m: TgIncoming): Promise<Response> {
  const url = appUrl(env);
  const cmd = m.text !== null ? parseCommand(m.text) : null;
  if (cmd?.cmd === "start" || cmd?.cmd === "stop") return quiet(); // messaging.ts handles these; never reached
  const linked = await db.query("", "users", { where: { field: "msg_tg_chat", equals: m.chatId }, select: ACCOUNT_READ, limit: 1 }).catch(() => [] as Doc[]);
  let account = linked[0];
  if (!account) return inline(m, cmd?.cmd === "help" ? helpText(m.lang) + "\n\n" + tgText(m.lang, "notLinked", { url }) : tgText(m.lang, "notLinked", { url }));
  const uid = account.id;
  const lang: TgLang = isLang(account.data.ui_language) ? account.data.ui_language : m.lang;
  const moderation = await db.get(`user_moderation/${uid}`, ["status", "expires_at"]).catch(() => null);
  if (moderationBlocked(moderation?.data, m.now)) return inline(m, tgText(lang, "blocked"));
  if (cmd?.cmd === "help") return inline(m, helpText(lang));

  const day = utcDay(m.now);
  const userPath = `users/${uid}`;
  const pro = proState(account.data).pro;
  if (L.proOnly && !pro) {
    if (account.data.tgc_pro_day === day) return quiet(); // already told today
    await db.commit([{ update: { name: db.docName(userPath), fields: toFields({ tgc_pro_day: day }) }, updateMask: { fieldPaths: ["tgc_pro_day"] } }]).catch(() => {});
    return inline(m, tgText(lang, "pro", { url }));
  }

  // Duplicates + the daily cap, claimed in one conditional write (a second copy of the same update loses the race).
  let n = 0;
  for (let attempt = 0; ; attempt++) {
    const last = Number(account.data.tgc_update || 0);
    if (m.updateId && m.updateId <= last) return quiet(); // Telegram sent this one again
    n = account.data.tgc_day === day ? Number(account.data.tgc_n || 0) : 0;
    if (n > L.perDay) return quiet(); // over the cap and already told
    const fields: Record<string, any> = { tgc_day: day, tgc_n: n + 1, ...(m.updateId ? { tgc_update: m.updateId } : {}) };
    try {
      await db.commit([{ update: { name: db.docName(userPath), fields: toFields(fields) }, updateMask: { fieldPaths: Object.keys(fields) }, ...(account.updateTime ? { currentDocument: { updateTime: account.updateTime } } : {}) }]);
      break;
    } catch {
      if (attempt >= 1) return quiet();
      const fresh = await db.get(userPath, ACCOUNT_READ).catch(() => null);
      if (!fresh || String(fresh.data.msg_tg_chat || "") !== m.chatId) return quiet();
      account = fresh;
    }
  }
  if (n >= L.perDay) return inline(m, tgText(lang, "cap", { n: L.perDay, url })); // the one "limit reached" note
  if (!tgMinuteAllowed(uid, m.now)) return inline(m, tgText(lang, "slow"));
  if (m.text === null) return inline(m, tgText(lang, "onlyText", { url }));

  const tz = isTz(String(account.data.msg_tg_tz || "")) ? String(account.data.msg_tg_tz) : "UTC";
  // ⚡ "/agent <name> <message>" wakes one of the owner's 🧠 agents (Agents Phase 2). Everything else: as before.
  const agentCmd = parseAgentCommand(m.text);
  if (agentCmd) {
    try {
      return inline(m, await agentMessage(env, ctx, db, uid, agentCmd.arg, lang, m.updateId ? String(m.updateId) : String(m.now), m.now, url));
    } catch (err) {
      console.error("Telegram /agent failed", String(err).slice(0, 160));
      return inline(m, tgText(lang, "failed"));
    }
  }
  try {
    if (cmd?.cmd === "today") {
      const { tasks, events } = await loadPlainPlanner(db, uid);
      let text = computeBriefing(tasks, events, tz, m.now, lang).text;
      const study = await briefingStudyFor(db, uid, tz, m.now, lang).catch(() => "");
      if (study) text += `\n\n${study}`;
      const part = chatParts(text, lang, url)[0];
      return inline(m, part.html, true);
    }
    if (cmd?.cmd === "task") {
      if (!cmd.arg) return inline(m, tgText(lang, "taskUsage"));
      const t = parseTaskText(cmd.arg, m.now, tz);
      const r = await createTask(db, uid, { text: t.text, deadline: t.deadline, has_time: t.has_time, priority: "none" });
      if (!r.ok) return inline(m, tgText(lang, "taskFailed", { why: r.message }));
      ctx.waitUntil(raiseAgentEvents(db, env, uid, taskEvents(r.data, true, m.now), { source: "owner", now: m.now, ctx })); // ⚡
      let reply = tgText(lang, "taskAdded", { text: t.text });
      if (t.deadline) {
        const when = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: tz, weekday: "short", month: "short", day: "numeric", ...(t.has_time ? { hour: "numeric", minute: "2-digit" } : {}) }).format(new Date(t.deadline));
        reply += `\n${tgText(lang, "taskDue", { when })}`;
      }
      return inline(m, reply);
    }
    if (cmd?.cmd === "quiz") {
      const q = await telegramQuizFor(db, uid, m.now, tz, lang);
      if (!q.quiz) return inline(m, tgText(lang, "noQuiz", { url }));
      const sent = await sendTelegramQuiz(env, db, m.chatId, { uid, ...q.quiz, header: `📚 ${q.quiz.deck}`, summary: q.text, tz }, lang, m.now);
      if (!sent.ok && sent.kind === "gone") await unlink(db, userPath);
      return sent.ok ? quiet() : inline(m, tgText(lang, "quizFailed"));
    }
  } catch (err) {
    console.error("Telegram command failed", String(err).slice(0, 160));
    return inline(m, tgText(lang, "failed"));
  }
  // Unknown /command or plain text → a Rosen reply, in the background.
  const content = m.text.trim().slice(0, L.maxInChars);
  if (!content) return quiet();
  ctx.waitUntil(
    chatReply(env, db, { uid, account: account.data, chatId: m.chatId, content, lang, tz, now: m.now }).catch((err) => console.error("Telegram chat reply failed", String(err).slice(0, 160))),
  );
  return quiet();
}

/** /agent: finds the agent by name and queues the message as a ⚡ telegram event (the agent replies on Telegram). */
export async function agentMessage(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, db: Firestore, uid: string, arg: string, lang: TgLang, msgId: string, now: number, url: string): Promise<string> {
  const jobs = await listJobs(db, uid);
  const agents = jobs.filter((j) => listensTo(j.data, "telegram")).map((j) => ({ id: j.id, title: String(j.data.title || "") }));
  if (!agents.length) return tgText(lang, "agentNone", { url });
  const example = agents[0].title;
  const hit = matchAgent(agents, arg);
  if (!hit) return tgText(lang, "agentWhich", { example, names: agents.map((a) => a.title).join(", ") });
  if (!hit.message) return tgText(lang, "agentUsage", { example: hit.agent.title });
  const woke = await raiseAgentEvents(db, env, uid, [{ type: "telegram", id: msgId, text: hit.message.slice(0, AGENT_LIMITS.telegramMessageChars) }], { source: "owner", now, ctx, only: hit.agent.id });
  return woke.includes(hit.agent.id) ? tgText(lang, "agentSent", { name: hit.agent.title }) : tgText(lang, "agentCap", { name: hit.agent.title });
}

async function unlink(db: Firestore, userPath: string) {
  await db
    .commit([{ update: { name: db.docName(userPath), fields: toFields({ msg_tg_chat: null, msg_tg_status: "disconnected" }) }, updateMask: { fieldPaths: ["msg_tg_chat", "msg_tg_status"] } }])
    .catch(() => {});
}

/** The user's 💬 Telegram chat (made on first need, like the 🤖 Automations chat). */
export async function ensureTelegramChat(db: Firestore, uid: string): Promise<string> {
  const found = await db.query(`users/${uid}`, "chats", { where: { field: "telegram", equals: true }, select: ["title"], limit: 1 });
  if (found.length) return found[0].id;
  const id = db.newId();
  await db.commit([
    {
      update: { name: db.docName(`users/${uid}/chats/${id}`), fields: toFields({ title: TELEGRAM_CHAT_TITLE, next_sequence: 0, telegram: true }) },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
    },
  ]);
  return id;
}

/** Saves the user's message and Rosen's reply together (sequence n, n+1), like the website's saveMessage. */
async function saveTurn(db: Firestore, chatPath: string, userText: string, reply: string, seconds: number): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const chat = await db.get(chatPath);
    if (!chat) return;
    const seq = Number(chat.data.next_sequence || 0);
    const msg = (role: string, content: string, sequence: number, timing: number | null) => ({
      update: { name: db.docName(`${chatPath}/messages/${db.newId()}`), fields: toFields({ role, content, sequence, type: "text", image: null, timing, sources: [], attachment_count: 0, via: "telegram" }) },
      currentDocument: { exists: false },
      updateTransforms: [serverTime("created_at")],
    });
    try {
      await db.commit([
        msg("user", userText, seq, null),
        msg("assistant", reply, seq + 1, seconds),
        { update: { name: chat.name, fields: toFields({ next_sequence: seq + 2 }) }, updateMask: { fieldPaths: ["next_sequence"] }, currentDocument: { updateTime: chat.updateTime }, updateTransforms: [serverTime("updated_at")] },
      ]);
      return;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
}

interface ChatJob {
  uid: string;
  account: Record<string, any>;
  chatId: string;
  content: string;
  lang: TgLang;
  tz: string;
  now: number;
}

/** One Rosen reply on Telegram (runs in ctx.waitUntil). Never throws to the caller on purpose-made failures. */
export async function chatReply(env: Env, db: Firestore, j: ChatJob): Promise<void> {
  const url = appUrl(env);
  const started = Date.now();
  const send = async (md: string) => {
    for (const part of chatParts(md, j.lang, url)) {
      const r = await telegramSend(env, j.chatId, part);
      if (!r.ok) {
        if (r.kind === "gone") await unlink(db, `users/${j.uid}`);
        return;
      }
    }
  };
  void tgCall(env, "sendChatAction", { chat_id: j.chatId, action: "typing" });
  const chatId = await ensureTelegramChat(db, j.uid);
  const chatPath = `users/${j.uid}/chats/${chatId}`;
  const named = mentionsNote(j.content) ? await namedNormalNotes(db, j.uid, j.content).catch(() => null) : null;
  if (!named && isNotesRequest(j.content)) {
    // The website would show the Allow card; Telegram can't, so: a fixed answer, no AI call, no notes read.
    const text = tgText(j.lang, "notes", { url });
    await saveTurn(db, chatPath, j.content, text, 0);
    await send(text);
    return;
  }
  const [history, memoryDoc, planner, chat] = await Promise.all([
    db.query(chatPath, "messages", { orderBy: [{ field: "sequence", direction: "DESCENDING" }], limit: L.history, select: ["role", "content", "sequence", "type"] }).catch(() => [] as Doc[]),
    db.get(MEMORY_DOC(j.uid), ["items", "paused"]).catch(() => null),
    plannerContext(db, j.uid, j.tz).catch(() => ""),
    db.get(chatPath, [CHAT_FIELD]).catch(() => null),
  ]);
  const pro = proState(j.account);
  const isAdmin = adminEmails(env).includes(String(j.account.msg_tg_email || "").toLowerCase()) && Boolean(j.account.msg_tg_email);
  const past = history
    .reverse()
    .filter((d) => (d.data.role === "user" || d.data.role === "assistant") && d.data.type !== "notes_permission")
    .map((d) => ({ role: String(d.data.role), content: String(d.data.content || "").slice(0, 4000) }));
  const notes = named ? { allowed: true as const, text: named.text, used: named.titles.length, total: named.total, named: named.titles } : undefined;
  const system =
    systemPrompt({
      isAdmin,
      alreadyChatting: past.some((p) => p.role === "assistant"),
      memory: memoryForChat(memoryDoc?.data, pro.limits.memory),
      planner: planner || undefined,
      notes,
      personality: resolvePersonality({ id: j.account[ACCOUNT_FIELDS.id], custom: j.account[ACCOUNT_FIELDS.custom] }, chat?.data?.[CHAT_FIELD], pro.pro),
    }) +
    "\n\n" +
    TELEGRAM_NOTE;
  countMessage(env, db, j.uid, j.account); // 📊 one user message
  const override: Override = isAdmin && (OVERRIDES as unknown[]).includes(j.account[OVERRIDE_FIELD]) ? j.account[OVERRIDE_FIELD] : "auto";
  let text: string;
  try {
    const r = await completeText(env, chainFor(isHardMessage(j.content) ? "chat_hard" : "chat", override), [{ role: "system", content: system }, ...past, { role: "user", content: j.content }], {
      maxTokens: 2000,
      temperature: 0.6,
      timeoutMs: 45_000,
    });
    if (r.model.provider === "groq") countGroq(env, r.data);
    text = r.text.trim();
  } catch (err) {
    const busy = err instanceof AllFailed && err.status === 429;
    await send(tgText(j.lang, busy ? "busy" : "failed"));
    return;
  }
  const chip = named ? readNoteChip(named.titles, j.lang) : "";
  const full = chip + text;
  await saveTurn(db, chatPath, j.content, full, Math.round((Date.now() - started) / 100) / 10);
  await send(full);
  // 🧠 Same automatic memory saving as a website reply (not when notes were read).
  if (!notes) await saveMemoriesFrom(db, env, j.uid, j.content, pro.limits.memory);
}
