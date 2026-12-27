// 💬 Talk to Rosen on Telegram (23 Dec 2026, Max's pick). Shared by the browser (📨 card) and the Worker (worker/tgchat.ts).
// Pure helpers only: the command list, the limits and the tiny /task date reader. No network, no Firestore.
import { addDays, localParts, zonedToUtc } from "./automations";

export type TgLang = "en" | "bg" | "fr" | "ru";

/** Defaults Max can change. The Worker enforces them; the card only shows them. */
export const TG_CHAT_LIMITS = {
  perDay: 40, // messages + commands (not /help, /stop) one account can send the bot per UTC day
  perMinute: 6, // burst limit per account (best effort, per Worker isolate)
  history: 10, // last messages of the 💬 Telegram chat the AI sees
  maxInChars: 2000, // longer Telegram messages are cut to this before Rosen reads them
  replyParts: 3, // a long reply is split into at most this many Telegram messages (the rest says "open Rosen")
  proOnly: true, // Free accounts get one "this is Pro" note per day instead of replies
} as const;

/** The commands, in the order Telegram shows them (setMyCommands) and the 📨 card lists them. */
export const TG_COMMANDS = ["today", "task", "quiz", "agent", "help", "stop"] as const;
export type TgCommand = (typeof TG_COMMANDS)[number];

/** Short command descriptions for Telegram's "/" menu (max 256 chars each; Telegram wants 1–256). */
export const TG_COMMAND_TEXT: Record<TgLang, Record<TgCommand, string>> = {
  en: { today: "Today's tasks and calendar", task: "Add a task, e.g. /task Buy milk tomorrow", quiz: "A quick study quiz from your due cards", agent: "Tell a 🧠 agent what to do, e.g. /agent Planner move my study block to 6pm", help: "What I can do", stop: "Disconnect this chat from Rosen" },
  bg: { today: "Задачите и календарът за днес", task: "Добави задача, напр. /task Купи мляко утре", quiz: "Бърз тест от картите за преговор", agent: "Кажи на 🧠 агент какво да направи, напр. /agent Planner премести ученето в 18:00", help: "Какво мога", stop: "Прекъсни връзката с Rosen" },
  fr: { today: "Tâches et agenda du jour", task: "Ajoute une tâche, ex. /task Acheter du lait demain", quiz: "Un petit quiz avec tes cartes à réviser", agent: "Dis à un 🧠 agent quoi faire, ex. /agent Planner déplace ma révision à 18h", help: "Ce que je sais faire", stop: "Déconnecter ce chat de Rosen" },
  ru: { today: "Задачи и календарь на сегодня", task: "Добавить задачу, напр. /task Купить молоко завтра", quiz: "Быстрый тест по карточкам к повторению", agent: "Скажи 🧠 агенту, что сделать, напр. /agent Planner перенеси учёбу на 18:00", help: "Что я умею", stop: "Отключить этот чат от Rosen" },
};

/** "/task@RosenAIBot buy milk" → { cmd: "task", arg: "buy milk" }. Anything that isn't one of ours → null. */
export function parseCommand(text: string): { cmd: TgCommand | "start"; arg: string } | null {
  const m = String(text || "").trim().match(/^\/([A-Za-z]{1,32})(?:@\w{1,64})?(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const name = cmd === "unlink" ? "stop" : cmd === "start" ? "start" : (TG_COMMANDS as readonly string[]).includes(cmd) ? (cmd as TgCommand) : null;
  return name ? { cmd: name, arg: (m[2] || "").trim() } : null;
}

// ---------------------------------------------------------------------------------------------------
// /task <text> [date] — a cheap date reader (no AI call). Understands, at the END of the text:
//   today / tomorrow (+ bg/fr/ru words), a weekday ("friday", "on fri"), "in 3 days", 2026-12-31, 31/12 or 12/31 (US: M/D),
//   and an optional time "at 5pm", "17:30", "at 9". No date found → no deadline (the whole text is the task).

const DAY_WORDS: Record<string, number> = {
  today: 0, tonight: 0, tomorrow: 1, tmrw: 1, tmr: 1,
  днес: 0, довечера: 0, утре: 1, вдругиден: 2,
  "aujourd'hui": 0, aujourdhui: 0, demain: 1, "après-demain": 2,
  сегодня: 0, завтра: 1, послезавтра: 2,
};
const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};

export interface TaskInput {
  text: string;
  deadline: string | null; // ISO instant, or null
  has_time: boolean; // false = date only (stored at 23:59 local, like the Tasks page)
}

function cleanTime(h: number, mi: number, ap: string): string | null {
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith("p") && h !== 12) h += 12;
    if (ap.startsWith("a") && h === 12) h = 0;
  }
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

/** Reads "/task …" text into a task. `now` + `tz` decide what "today" means. */
export function parseTaskText(raw: string, now: number, tz: string): TaskInput {
  let s = String(raw || "").replace(/\s+/g, " ").trim().slice(0, 300);
  let time: string | null = null;
  // Time at the end: "at 5pm", "5:30pm", "17:30", "at 9", "в 17:00", "à 17h".
  const tm = s.match(/(?:^|\s)(?:at|@|в|à|a)?\s*(\d{1,2})(?:[:h.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i);
  if (tm && (tm[2] || tm[3] || /(?:at|@|в|à)\s*\d/i.test(tm[0]))) {
    const t = cleanTime(Number(tm[1]), Number(tm[2] || 0), String(tm[3] || "").toLowerCase());
    if (t) {
      time = t;
      s = s.slice(0, s.length - tm[0].length).trim();
    }
  }
  const today = localParts(now, tz).ymd;
  let ymd: string | null = null;
  const words = s.split(" ");
  const last = (words[words.length - 1] || "").toLowerCase().replace(/[.,!]$/, "");
  const last2 = words.length >= 2 ? `${words[words.length - 2]} ${words[words.length - 1]}`.toLowerCase() : "";
  const take = (n: number) => (s = words.slice(0, words.length - n).join(" ").trim());
  let m: RegExpMatchArray | null;
  if (last2 === "ce soir") {
    ymd = today;
    take(2);
  } else if (last in DAY_WORDS) {
    ymd = addDays(today, DAY_WORDS[last]);
    take(1);
    if (/^(?:on|for|by|до|за|pour|на)$/i.test(words[words.length - 2] || "")) take(2);
  } else if (last in WEEKDAYS) {
    const dow = localParts(now, tz).dow;
    let diff = (WEEKDAYS[last] - dow + 7) % 7;
    if (diff === 0) diff = 7; // "friday" on a Friday = next Friday
    ymd = addDays(today, diff);
    take(/^(?:on|by|next|this)$/i.test(words[words.length - 2] || "") ? 2 : 1);
  } else if ((m = s.match(/(?:^|\s)(?:in|dans|через|след)\s+(\d{1,3})\s+(?:days?|jours?|дн(?:я|ей|и)|день)$/i))) {
    ymd = addDays(today, Math.min(365, Number(m[1])));
    s = s.slice(0, s.length - m[0].length).trim();
  } else if ((m = s.match(/(?:^|\s)(?:on|by|for)?\s*(\d{4})-(\d{2})-(\d{2})$/i))) {
    const cand = `${m[1]}-${m[2]}-${m[3]}`;
    if (validYmd(cand)) {
      ymd = cand;
      s = s.slice(0, s.length - m[0].length).trim();
    }
  } else if ((m = s.match(/(?:^|\s)(?:on|by|for)?\s*(\d{1,2})\/(\d{1,2})$/i))) {
    // US style M/D (Rosen's main users are in the US); D/M when the first number can't be a month.
    let mo = Number(m[1]);
    let d = Number(m[2]);
    if (mo > 12 && d <= 12) [mo, d] = [d, mo];
    const year = Number(today.slice(0, 4));
    let cand = `${year}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (validYmd(cand) && cand < today) cand = `${year + 1}${cand.slice(4)}`;
    if (validYmd(cand)) {
      ymd = cand;
      s = s.slice(0, s.length - m[0].length).trim();
    }
  }
  if (!ymd && time) ymd = today; // "call mum at 6pm" = today
  s = s.replace(/[\s,;:–-]+$/, "").trim();
  if (!s) return { text: String(raw || "").trim().slice(0, 200), deadline: null, has_time: true };
  if (!ymd) return { text: s.slice(0, 200), deadline: null, has_time: true };
  const at = zonedToUtc(ymd, time || "23:59", tz);
  return { text: s.slice(0, 200), deadline: new Date(at).toISOString(), has_time: Boolean(time) };
}

function validYmd(ymd: string): boolean {
  const d = new Date(ymd + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

// ---------------------------------------------------------------------------------------------------
// Replies: interactive blocks never go out raw.

/** Replaces every [[ROSEN_…]]…[[/ROSEN_…]] block (and stray markers) with a short "open in Rosen" line. */
export function blocksToLinks(text: string, url: string, lang: TgLang): string {
  const line = OPEN_IN_ROSEN[lang].replace("{url}", url);
  let out = String(text || "").replace(/\[\[(ROSEN_[A-Z_]+)\]\][\s\S]*?\[\[\/\1\]\]/g, `\n${line}\n`);
  out = out.replace(/\[\[\/?(?:ROSEN_)?[A-Z_]+\]\][\s\S]*$/g, (m) => (/\[\[ROSEN_[A-Z_]+\]\]/.test(m) ? `\n${line}\n` : "")); // a cut-off block
  out = out.replace(/\[\[\/?(?:ROSEN_)?[A-Z_]+\]\]/g, "");
  // The same line twice in a row (several blocks) → once.
  const esc = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  out = out.replace(new RegExp(`(${esc}\\s*){2,}`, "g"), `${line}\n`);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}
export const OPEN_IN_ROSEN: Record<TgLang, string> = {
  en: "🔗 This part is interactive — open it in Rosen: {url}",
  bg: "🔗 Тази част е интерактивна — отвори я в Rosen: {url}",
  fr: "🔗 Cette partie est interactive — ouvre-la dans Rosen : {url}",
  ru: "🔗 Эта часть интерактивная — открой её в Rosen: {url}",
};

/** Per-minute limit, kept in memory (best effort: one map per Worker isolate). */
const minuteHits = new Map<string, number[]>();
export function tgMinuteAllowed(uid: string, now: number, perMinute: number = TG_CHAT_LIMITS.perMinute): boolean {
  const recent = (minuteHits.get(uid) || []).filter((t) => now - t < 60_000);
  if (recent.length >= perMinute) {
    minuteHits.set(uid, recent);
    return false;
  }
  recent.push(now);
  minuteHits.set(uid, recent);
  if (minuteHits.size > 5000) minuteHits.clear();
  return true;
}
export function resetTgMinute() {
  minuteHits.clear();
}
