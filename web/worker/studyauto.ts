// 📚 Study Hub Phase 4 (16 Dec 2026) — the Worker side of the study automations (reads only; worker/automations.ts
// posts / emails / sends). Card text never goes to the AI: everything here is made by code.
import type { Doc, Firestore } from "./firestore";
import { plannerEvents, studySummaryFor } from "./studyplan";
import { buildDeckQuiz, weakness } from "../src/studygen";
import { dayKey, isTz, readCard, readDeck, readMeta, type Card, type Deck } from "../src/study";
import { studyDay } from "../src/studyplan";
import { STUDY_QUIZ_SIZE, briefingStudyLine, countdownDecks, countdownText, dailyText, quizDeck, quizIntro, weekStats, weeklyText, type QuizQ, type SLang } from "../src/studyauto";
import type { Automation } from "../src/automations";

export interface StudyQuizOut {
  deck_id: string;
  deck: string;
  questions: QuizQ[];
  items: { card_id: string; dir: 0 | 1 }[];
}
export type StudyResult = { text: string; quiz?: StudyQuizOut } | { skip: string };

const tzOf = (tz: string) => (isTz(tz) ? tz : "UTC");

async function loadDecks(db: Firestore, uid: string): Promise<Deck[]> {
  const docs = await db.query(`users/${uid}`, "study_decks", { limit: 50 });
  return docs.map((d) => readDeck(d.id, d.data));
}
async function loadCards(db: Firestore, uid: string, deck: Deck): Promise<Card[]> {
  const docs: (Doc | null)[] = await Promise.all(deck.chunk_ids.slice(0, 50).map((c) => db.get(`users/${uid}/study_decks/${deck.id}/chunks/${c}`).catch(() => null)));
  return docs.flatMap((d) => ((d?.data.cards as any[]) || []).map(readCard).filter((x): x is Card => !!x));
}

/** The text (and, for 📚, the mini quiz) of one study automation run. `skip` = nothing to send today (not counted). */
export async function studyFor(db: Firestore, uid: string, j: Automation, now: number, lang: SLang): Promise<StudyResult> {
  const tz = tzOf(j.tz);
  const all = await loadDecks(db, uid);
  if (j.kind === "study_daily") {
    const decks = j.deck_id ? all.filter((d) => d.id === j.deck_id) : all;
    if (j.deck_id && !decks.length) return { skip: "gone" };
    let text = dailyText(lang, decks, now, tz);
    const qd = quizDeck(decks, now, tz);
    if (!qd) return { text };
    const quiz = buildDeckQuiz(qd.name, await loadCards(db, uid, qd), now, STUDY_QUIZ_SIZE, Math.random, "weakest");
    if (!quiz) return { text };
    text += `\n\n${quizIntro(lang, qd.name, quiz.questions.length)}`;
    return { text, quiz: { deck_id: qd.id, deck: qd.name, questions: quiz.questions, items: quiz.items } };
  }
  if (j.kind === "study_countdown") {
    const today = dayKey(now, tz);
    if (j.deck_id && !all.some((d) => d.id === j.deck_id)) return { skip: "gone" };
    const list = countdownDecks(all, today, j.days_before, j.deck_id);
    if (!list.length) return { skip: "no_exam" }; // too early (or no linked exam): quietly nothing today
    const events = await plannerEvents(db, uid).catch(() => []);
    const day = studyDay(all, events, now, tz);
    const items = [];
    for (const x of list) {
      const cards = await loadCards(db, uid, x.deck);
      const weakest = cards
        .filter((c) => c.srs.state !== 0)
        .sort((a, b) => weakness(b) - weakness(a))
        .slice(0, 5)
        .map((c) => (c.type === "cloze" ? c.front.replace(/\{\{c\d+::(.*?)(?:::[^}]*)?\}\}/g, "[…]") : c.front));
      items.push({ deck: x.deck, examDate: x.deck.exam_date, daysLeft: x.daysLeft, weakest, sessions: day.sessions.filter((s) => s.deck === x.deck.name) });
    }
    return { text: countdownText(lang, items, now, tz) };
  }
  // study_weekly
  if (!all.length) return { skip: "no_decks" };
  const [meta, next] = await Promise.all([db.get(`users/${uid}/study_meta/main`).catch(() => null), studySummaryFor(db, uid, tz, now, 7)]);
  return { text: weeklyText(lang, weekStats(readMeta(meta?.data).days, dayKey(now, tz)), next, tz) };
}

/** 💬 Telegram /quiz: today's due summary + a mini quiz from the deck with most due cards (same pick as 📚 Daily study).
 *  null = no deck with at least 2 cards. Card text never goes to the AI. */
export async function telegramQuizFor(db: Firestore, uid: string, now: number, tzRaw: string, lang: SLang): Promise<{ text: string; quiz: StudyQuizOut | null }> {
  const tz = tzOf(tzRaw);
  const decks = await loadDecks(db, uid);
  const text = dailyText(lang, decks, now, tz);
  const qd = quizDeck(decks, now, tz);
  if (!qd) return { text, quiz: null };
  const quiz = buildDeckQuiz(qd.name, await loadCards(db, uid, qd), now, STUDY_QUIZ_SIZE, Math.random, "weakest");
  if (!quiz) return { text, quiz: null };
  return { text: `${text}\n\n${quizIntro(lang, qd.name, quiz.questions.length)}`, quiz: { deck_id: qd.id, deck: qd.name, questions: quiz.questions, items: quiz.items } };
}

/** ☀️ Morning briefing: the compact Study section ("" when there's nothing / no decks / a read fails). */
export async function briefingStudyFor(db: Firestore, uid: string, tz: string, now: number, lang: SLang): Promise<string> {
  try {
    return briefingStudyLine(lang, await studySummaryFor(db, uid, tzOf(tz), now), tzOf(tz));
  } catch {
    return "";
  }
}
