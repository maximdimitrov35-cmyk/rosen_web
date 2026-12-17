// 📚 Study Hub Phase 4 (16 Dec 2026) — study automations, made by code (pure; shared by the Worker and the tests).
//   📚 study_daily     due / new counts per deck + a 5-question mini quiz (due cards first, else the weakest ones)
//   ⏳ study_countdown daily from N days before a linked 📝 exam: weakest cards, mastery, today's study blocks
//   📈 study_weekly    streak, cards learned, retention, minutes, next week's exams + planned study blocks
//   ☀️ briefing        gains one compact "📚 Study" section (due cards, today's blocks, upcoming tests)
// Delivery: Rosen chat = the normal quiz block (answers recorded like "Quiz me"); Telegram = inline buttons;
// Discord = answers in ||spoilers|| + a link; email = a link back to Rosen.
import { addDaysYmd, dayKey, daysBetween, masteryPct, todayCounters, type Deck, type DayStat } from "./study";
import { retention, streak } from "./study";
import { zonedParts } from "./calendarExtras";
import type { StudyDaySummary } from "./studyplan";

export type SLang = "en" | "bg" | "fr" | "ru";
const LOCALES: Record<SLang, string> = { en: "en-GB", bg: "bg-BG", fr: "fr-FR", ru: "ru-RU" };
export const STUDY_QUIZ_SIZE = 5;
export const TG_QUIZ_HOURS = 24; // Telegram quiz buttons stop working after a day

const S = {
  dailyTitle: { en: "📚 Daily study reminder", bg: "📚 Напомняне за учене", fr: "📚 Rappel de révision", ru: "📚 Напоминание об учёбе" },
  countdownTitle: { en: "⏳ Exam countdown", bg: "⏳ Обратно броене до изпита", fr: "⏳ Compte à rebours de l'examen", ru: "⏳ Обратный отсчёт до экзамена" },
  weeklyTitle: { en: "📈 Weekly study report", bg: "📈 Седмичен отчет за ученето", fr: "📈 Bilan de révision de la semaine", ru: "📈 Недельный отчёт об учёбе" },
  dueLine: { en: "{due} due · {new} new", bg: "{due} за преговор · {new} нови", fr: "{due} à revoir · {new} nouvelles", ru: "{due} к повторению · {new} новых" },
  total: { en: "**Today:** {due} cards due, {new} new", bg: "**Днес:** {due} карти за преговор, {new} нови", fr: "**Aujourd'hui :** {due} cartes à revoir, {new} nouvelles", ru: "**Сегодня:** {due} карточек к повторению, {new} новых" },
  allDone: { en: "Nothing due today — nice work! 🎉", bg: "Днес няма нищо за преговор — браво! 🎉", fr: "Rien à revoir aujourd'hui — bravo ! 🎉", ru: "Сегодня повторять нечего — отлично! 🎉" },
  quizIntro: {
    en: "Here's a {n}-question mini quiz from **{deck}**. Your answers count towards the deck's schedule.",
    bg: "Ето мини тест с {n} въпроса от **{deck}**. Отговорите ти се отчитат в графика на тестето.",
    fr: "Voici un mini quiz de {n} questions tiré de **{deck}**. Tes réponses comptent pour le planning du paquet.",
    ru: "Вот мини-тест из {n} вопросов по **{deck}**. Ответы учитываются в расписании колоды.",
  },
  noDecks: { en: "You don't have any decks yet. Make one in 📚 Study Hub.", bg: "Още нямаш тестета. Направи си в 📚 Учебен център.", fr: "Tu n'as pas encore de paquet. Crée-en un dans 📚 Révisions.", ru: "У тебя пока нет колод. Создай колоду в 📚 Учебном центре." },
  examIn: { en: "📝 **{deck}** exam in **{n}** days ({date})", bg: "📝 Изпит по **{deck}** след **{n}** дни ({date})", fr: "📝 Examen **{deck}** dans **{n}** jours ({date})", ru: "📝 Экзамен **{deck}** через **{n}** дн. ({date})" },
  examToday: { en: "📝 **{deck}** exam is **today** — good luck! 🍀", bg: "📝 Изпитът по **{deck}** е **днес** — успех! 🍀", fr: "📝 L'examen **{deck}** c'est **aujourd'hui** — bonne chance ! 🍀", ru: "📝 Экзамен **{deck}** **сегодня** — удачи! 🍀" },
  examTomorrow: { en: "📝 **{deck}** exam is **tomorrow** ({date})", bg: "📝 Изпитът по **{deck}** е **утре** ({date})", fr: "📝 L'examen **{deck}** c'est **demain** ({date})", ru: "📝 Экзамен **{deck}** **завтра** ({date})" },
  mastery: { en: "Mastered: {pct}% · {due} due today", bg: "Усвоени: {pct}% · {due} за днес", fr: "Maîtrisé : {pct} % · {due} à revoir aujourd'hui", ru: "Освоено: {pct}% · {due} на сегодня" },
  focus: { en: "🎯 Focus on these (your weakest cards)", bg: "🎯 Наблегни на тези (най-слабите ти карти)", fr: "🎯 Concentre-toi sur celles-ci (tes cartes les plus faibles)", ru: "🎯 Сосредоточься на этих (самые слабые карточки)" },
  blocksToday: { en: "📅 Today's study blocks", bg: "📅 Учебни блокове днес", fr: "📅 Séances de révision aujourd'hui", ru: "📅 Учебные блоки сегодня" },
  noBlocks: { en: "none planned — say \"make a study plan for {deck}\" to plan some", bg: "няма планирани — кажи „направи учебен план за {deck}“", fr: "aucune — dis « fais un plan de révision pour {deck} »", ru: "не запланировано — скажи «составь план подготовки по {deck}»" },
  streak: { en: "🔥 Streak: **{n}** days (best {best})", bg: "🔥 Поредица: **{n}** дни (рекорд {best})", fr: "🔥 Série : **{n}** jours (record {best})", ru: "🔥 Серия: **{n}** дн. (рекорд {best})" },
  learned: { en: "🆕 Cards learned: **{n}**", bg: "🆕 Научени карти: **{n}**", fr: "🆕 Cartes apprises : **{n}**", ru: "🆕 Выучено карточек: **{n}**" },
  reviews: { en: "🔁 Reviews: **{n}**", bg: "🔁 Преговори: **{n}**", fr: "🔁 Révisions : **{n}**", ru: "🔁 Повторений: **{n}**" },
  retention: { en: "🎯 Retention: **{pct}**", bg: "🎯 Запомняне: **{pct}**", fr: "🎯 Rétention : **{pct}**", ru: "🎯 Запоминание: **{pct}**" },
  minutes: { en: "⏱️ Time studied: **{n}** min", bg: "⏱️ Време за учене: **{n}** мин", fr: "⏱️ Temps de révision : **{n}** min", ru: "⏱️ Время учёбы: **{n}** мин" },
  lastWeek: { en: "Last 7 days", bg: "Последните 7 дни", fr: "7 derniers jours", ru: "Последние 7 дней" },
  nextExams: { en: "📝 Exams in the next 7 days", bg: "📝 Изпити през следващите 7 дни", fr: "📝 Examens des 7 prochains jours", ru: "📝 Экзамены на 7 дней" },
  nextBlocks: { en: "📅 Planned study blocks (next 7 days)", bg: "📅 Планирани учебни блокове (7 дни)", fr: "📅 Séances prévues (7 prochains jours)", ru: "📅 Запланированные блоки (7 дней)" },
  none: { en: "none", bg: "няма", fr: "aucun", ru: "нет" },
  studyHead: { en: "📚 Study", bg: "📚 Учене", fr: "📚 Révisions", ru: "📚 Учёба" },
  cardsDue: { en: "{n} cards due", bg: "{n} карти за преговор", fr: "{n} cartes à revoir", ru: "{n} карточек к повторению" },
  testIn: { en: "📝 {deck} in {n} d", bg: "📝 {deck} след {n} д", fr: "📝 {deck} dans {n} j", ru: "📝 {deck} через {n} дн." },
  testToday: { en: "📝 {deck} today", bg: "📝 {deck} днес", fr: "📝 {deck} aujourd'hui", ru: "📝 {deck} сегодня" },
  openQuiz: { en: "📝 Take today's {n}-question quiz in Rosen: {url}", bg: "📝 Реши днешния тест с {n} въпроса в Rosen: {url}", fr: "📝 Fais le quiz du jour ({n} questions) dans Rosen : {url}", ru: "📝 Пройди сегодняшний тест из {n} вопросов в Rosen: {url}" },
  answer: { en: "Answer", bg: "Отговор", fr: "Réponse", ru: "Ответ" },
  discordNote: { en: "Answers are hidden — tap to reveal. To count them in your schedule, take the quiz in Rosen: {url}", bg: "Отговорите са скрити — докосни, за да ги видиш. За да се отчетат в графика, реши теста в Rosen: {url}", fr: "Les réponses sont cachées — touche pour les voir. Pour qu'elles comptent, fais le quiz dans Rosen : {url}", ru: "Ответы скрыты — нажми, чтобы увидеть. Чтобы они учитывались в расписании, пройди тест в Rosen: {url}" },
  tgNote: { en: "Tap a letter to answer (counts towards your schedule; buttons work for 24 h).", bg: "Докосни буква, за да отговориш (отчита се в графика; бутоните работят 24 ч).", fr: "Touche une lettre pour répondre (compte pour ton planning ; boutons valables 24 h).", ru: "Нажми букву, чтобы ответить (учитывается в расписании; кнопки работают 24 ч)." },
  tgRight: { en: "✅ Right!", bg: "✅ Вярно!", fr: "✅ Correct !", ru: "✅ Верно!" },
  tgWrong: { en: "❌ Not quite — answer: {a}", bg: "❌ Не съвсем — отговор: {a}", fr: "❌ Pas tout à fait — réponse : {a}", ru: "❌ Не совсем — ответ: {a}" },
  tgAlready: { en: "You already answered this one.", bg: "Вече отговори на този въпрос.", fr: "Tu as déjà répondu à celle-ci.", ru: "Ты уже ответил на этот вопрос." },
  tgExpired: { en: "This quiz has expired. Open Rosen for a fresh one.", bg: "Този тест е изтекъл. Отвори Rosen за нов.", fr: "Ce quiz a expiré. Ouvre Rosen pour en avoir un nouveau.", ru: "Этот тест устарел. Открой Rosen, чтобы получить новый." },
  tgScore: { en: "Score: {ok}/{n}", bg: "Резултат: {ok}/{n}", fr: "Score : {ok}/{n}", ru: "Счёт: {ok}/{n}" },
} as const;
export type SKey = keyof typeof S;
export function st(lang: SLang, key: SKey, vars: Record<string, string | number> = {}): string {
  let out: string = (S[key] as any)[lang] || S[key].en;
  for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
}

const short = (s: string, n = 60) => String(s || "").replace(/\s+/g, " ").replace(/\[\[/g, "[ [").replace(/\*/g, "").trim().slice(0, n);
const dayLabel = (ymd: string, lang: SLang) => new Intl.DateTimeFormat(LOCALES[lang], { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(ymd + "T12:00:00Z"));
const hm = (iso: string, tz: string) => zonedParts(new Date(iso), tz).time;

/** Cards due by the end of the user's day (overdue included) and new cards still allowed today, per deck. */
export function deckToday(d: Deck, now: number, tz: string): { due: number; fresh: number } {
  const today = dayKey(now, tz);
  const due = d.stats.due_at.filter((t) => t <= now || dayKey(t, tz) === today).length;
  const tc = todayCounters(d, today);
  return { due, fresh: Math.max(0, Math.min(d.stats.new, d.new_per_day - tc.new)) };
}

/** Which deck the daily mini quiz comes from: the chosen one, else the one with most due, else the least mastered. */
export function quizDeck(decks: Deck[], now: number, tz: string): Deck | null {
  const usable = decks.filter((d) => d.card_count >= 2);
  if (!usable.length) return null;
  return [...usable].sort((a, b) => deckToday(b, now, tz).due - deckToday(a, now, tz).due || masteryPct(a.stats) - masteryPct(b.stats))[0];
}

export function dailyText(lang: SLang, decks: Deck[], now: number, tz: string): string {
  const head = `### ${st(lang, "dailyTitle")}`;
  if (!decks.length) return `${head}\n\n${st(lang, "noDecks")}`;
  let due = 0;
  let fresh = 0;
  const rows = decks
    .map((d) => ({ d, ...deckToday(d, now, tz) }))
    .sort((a, b) => b.due - a.due || b.fresh - a.fresh)
    .map((x) => {
      due += x.due;
      fresh += x.fresh;
      return { line: `- ${x.d.emoji} ${short(x.d.name)} — ${st(lang, "dueLine", { due: x.due, new: x.fresh })}`, any: x.due + x.fresh > 0 };
    });
  const shown = rows.filter((r) => r.any).slice(0, 10).map((r) => r.line);
  return [head, st(lang, "total", { due, new: fresh }), shown.length ? shown.join("\n") : st(lang, "allDone")].join("\n\n");
}

export function quizIntro(lang: SLang, deck: string, n: number) {
  return st(lang, "quizIntro", { n, deck: short(deck, 60) });
}

export interface CountdownInput {
  deck: Deck;
  examDate: string;
  daysLeft: number;
  weakest: string[]; // fronts of the weakest cards (the user's own cards)
  sessions: { start: string; end: string }[]; // today's study blocks for this deck
}
export function countdownText(lang: SLang, list: CountdownInput[], now: number, tz: string): string {
  const parts = [`### ${st(lang, "countdownTitle")}`];
  for (const c of list) {
    const name = short(c.deck.name);
    const head =
      c.daysLeft === 0 ? st(lang, "examToday", { deck: name }) : c.daysLeft === 1 ? st(lang, "examTomorrow", { deck: name, date: dayLabel(c.examDate, lang) }) : st(lang, "examIn", { deck: name, n: c.daysLeft, date: dayLabel(c.examDate, lang) });
    const lines = [head, st(lang, "mastery", { pct: masteryPct(c.deck.stats), due: deckToday(c.deck, now, tz).due })];
    if (c.weakest.length) lines.push(`**${st(lang, "focus")}**\n${c.weakest.slice(0, 5).map((w) => `- ${short(w, 90)}`).join("\n")}`);
    if (c.daysLeft > 0)
      lines.push(`**${st(lang, "blocksToday")}**\n- ${c.sessions.length ? c.sessions.map((s) => `${hm(s.start, tz)}–${hm(s.end, tz)}`).join(", ") : st(lang, "noBlocks", { deck: name })}`);
    parts.push(lines.join("\n\n"));
  }
  return parts.join("\n\n");
}

/** Decks whose exam is today … daysBefore days away (the chosen deck only, when one is set). */
export function countdownDecks(decks: Deck[], today: string, daysBefore: number, deckId: string | null): { deck: Deck; daysLeft: number }[] {
  return decks
    .filter((d) => (!deckId || d.id === deckId) && d.exam_date && d.exam_date >= today)
    .map((d) => ({ deck: d, daysLeft: daysBetween(today, d.exam_date) }))
    .filter((x) => x.daysLeft >= 0 && x.daysLeft <= daysBefore)
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .slice(0, 3);
}

export interface WeekStats {
  streak: number;
  best: number;
  learned: number;
  reviews: number;
  retention: number | null;
  minutes: number;
}
export function weekStats(days: Record<string, DayStat>, today: string): WeekStats {
  let learned = 0, reviews = 0, seconds = 0;
  for (let i = 0; i < 7; i++) {
    const s = days[addDaysYmd(today, -i)];
    if (!s) continue;
    learned += s.new || 0;
    reviews += s.reviews || 0;
    seconds += s.seconds || 0;
  }
  const sk = streak(days, today);
  return { streak: sk.current, best: sk.best, learned, reviews, retention: retention(days, today, 7), minutes: Math.round(seconds / 60) };
}
export function weeklyText(lang: SLang, w: WeekStats, next: StudyDaySummary, tz: string): string {
  const exams = next.exams.filter((e) => e.days <= 7).map((e) => `- ${short(e.deck)} · ${dayLabel(e.date, lang)}`);
  const blocks = next.sessions.slice(0, 10).map((s) => `- ${short(s.deck)} · ${dayLabel(zonedParts(new Date(s.start), tz).date, lang)} ${hm(s.start, tz)}–${hm(s.end, tz)}`);
  if (next.sessions.length > 10) blocks.push(`- … +${next.sessions.length - 10}`);
  return [
    `### ${st(lang, "weeklyTitle")}`,
    `**${st(lang, "lastWeek")}**\n- ${st(lang, "streak", { n: w.streak, best: w.best })}\n- ${st(lang, "learned", { n: w.learned })}\n- ${st(lang, "reviews", { n: w.reviews })}\n- ${st(lang, "retention", { pct: w.retention === null ? "—" : `${w.retention}%` })}\n- ${st(lang, "minutes", { n: w.minutes })}`,
    `**${st(lang, "nextExams")}**\n${exams.length ? exams.join("\n") : `- ${st(lang, "none")}`}`,
    `**${st(lang, "nextBlocks")}**\n${blocks.length ? blocks.join("\n") : `- ${st(lang, "none")}`}`,
  ].join("\n\n");
}

/** ☀️ Morning briefing: one compact study section, or "" when the user has no decks / nothing to say. */
export function briefingStudyLine(lang: SLang, s: StudyDaySummary & { decks?: number }, tz: string): string {
  if (s.decks === 0) return "";
  const bits: string[] = [];
  if (s.due) bits.push(st(lang, "cardsDue", { n: s.due }));
  for (const x of s.sessions.slice(0, 3)) bits.push(`📚 ${short(x.deck, 40)} ${hm(x.start, tz)}–${hm(x.end, tz)}`);
  for (const e of s.exams.filter((e) => e.days <= 7).slice(0, 3)) bits.push(e.days === 0 ? st(lang, "testToday", { deck: short(e.deck, 40) }) : st(lang, "testIn", { deck: short(e.deck, 40), n: e.days }));
  return bits.length ? `**${st(lang, "studyHead")}**\n- ${bits.join(" · ")}` : "";
}

// ---------------------------------------------------------------- quiz for each delivery channel
export interface QuizQ {
  question: string;
  options: string[];
  answer: string;
}
const LETTERS = ["A", "B", "C", "D", "E", "F"];
export const answerIndex = (q: QuizQ) => q.options.findIndex((o) => o === q.answer);

/** Discord: questions in the text, answers hidden in ||spoilers||, and a link to Rosen. */
export function discordQuiz(lang: SLang, deck: string, qs: QuizQ[], url: string): string {
  const spoil = (s: string) => `||${String(s).replace(/\|/g, "¦").replace(/@(everyone|here)/g, "@\u200b$1")}||`;
  const clean = (s: string, n: number) => short(s, n).replace(/\|/g, "¦").replace(/@(everyone|here)/g, "@\u200b$1");
  const body = qs
    .map((q, i) => `**${i + 1}.** ${clean(q.question, 300)}\n${q.options.map((o, j) => `${LETTERS[j]}) ${clean(o, 120)}`).join("  ")}\n${st(lang, "answer")}: ${spoil(`${LETTERS[answerIndex(q)] || "?"}) ${short(q.answer, 120)}`)}`)
    .join("\n\n");
  return `${quizIntro(lang, deck, qs.length).replace(/\*\*/g, "**")}\n\n${body}\n\n${st(lang, "discordNote", { url: `<${url}>` })}`;
}

/** Email: the quiz block is replaced by a link back to Rosen. */
export function emailQuizLine(lang: SLang, n: number, url: string) {
  return st(lang, "openQuiz", { n, url });
}

const escHtml = (x: string) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Telegram: one message (HTML subset) with every question; answered ones show ✅/❌ and the right answer. */
export function tgQuizHtml(lang: SLang, header: string, qs: QuizQ[], picks: (number | null)[]): string {
  const lines = [header ? `<b>${escHtml(short(header, 200))}</b>` : "", escHtml(st(lang, "tgNote"))].filter(Boolean);
  let ok = 0;
  qs.forEach((q, i) => {
    const p = picks[i];
    const opts = q.options.map((o, j) => `${LETTERS[j]}) ${escHtml(short(o, 100))}`).join("\n");
    let tail = "";
    if (p !== null && p !== undefined) {
      const right = p === answerIndex(q);
      if (right) ok++;
      tail = "\n" + escHtml(right ? st(lang, "tgRight") : st(lang, "tgWrong", { a: `${LETTERS[answerIndex(q)] || "?"}) ${short(q.answer, 100)}` }));
    }
    lines.push(`<b>${i + 1}.</b> ${escHtml(short(q.question, 300))}\n${opts}${tail}`);
  });
  const answered = picks.filter((p) => p !== null && p !== undefined).length;
  if (answered === qs.length && qs.length) lines.push(`<b>${escHtml(st(lang, "tgScore", { ok, n: qs.length }))}</b>`);
  return lines.join("\n\n").slice(0, 4000);
}
/** callback_data = "sq:<quizId>:<question>:<option>" (≤ 64 bytes). Answered questions lose their row. */
export function tgQuizKeyboard(quizId: string, qs: QuizQ[], picks: (number | null)[]) {
  const rows = qs
    .map((q, i) => (picks[i] !== null && picks[i] !== undefined ? null : q.options.map((_, j) => ({ text: `${i + 1}${LETTERS[j]}`, callback_data: `sq:${quizId}:${i}:${j}` }))))
    .filter((r): r is { text: string; callback_data: string }[] => !!r);
  return { inline_keyboard: rows };
}
export function parseQuizCallback(data: unknown): { id: string; q: number; o: number } | null {
  const m = String(data || "").match(/^sq:([A-Za-z0-9_-]{8,40}):([0-9]):([0-5])$/);
  return m ? { id: m[1], q: Number(m[2]), o: Number(m[3]) } : null;
}
