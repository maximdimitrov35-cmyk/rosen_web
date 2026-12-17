// 📚 Study Hub Phase 2 (Worker): Rosen makes cards, regenerates one card, 🤔 Explain, the note picker, and the chat side
// (deck summary for Rosen, "quiz me on <deck>" from real cards, quiz answers → the deck's schedule).
//
//   POST /api/study/generate   {source, count, types, lang}        → { deck, cards, left }        Free 3 / Pro 20 a day
//   POST /api/study/regenerate {source, types, lang, avoid}        → { card, left }               Free 20 / Pro 80 a day
//   POST /api/study/explain    {q, a, lang}                        → { text, left }               Free 30 / Pro 100 a day
//   GET  /api/study/notes?q=   → { notes: [{id, title}] }  Normal notes only (titles), for the "From a note" picker
//
// Nothing here saves cards: the preview saves through the normal POST /api/study/decks/:id/cards (deck/card limits apply).
// Private notes are never read here (only the notes_normal collection is ever named).
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import { BIG_TEXT_MODEL, BusyError, DOC_MODEL, analyzeWithGoogle, type Upload } from "./media";
import { countGroq } from "./statsAdmin";
import { NOTE_COLLECTION } from "../src/notes";
import { dayKey, examCountdown, readCard, readDeck, type Card, type Deck } from "../src/study";
import {
  GEN_GROQ_TEXT_MAX,
  GEN_TEXT_MAX,
  NAMED_NOTE_CHARS,
  aiLimitsFor,
  buildDeckQuiz,
  cleanGenRequest,
  deckQuizBlock,
  explainSystemPrompt,
  isQuizMe,
  genSystemPrompt,
  genUserPrompt,
  matchNamedNotes,
  mentionsNote,
  norm,
  parseGenCards,
  quizDeckTarget,
  type AiKind,
  type GenRequest,
} from "../src/studygen";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });

export const GEN_MODEL = "openai/gpt-oss-20b";
const NY = "America/New_York";
const aiPath = (uid: string) => `users/${uid}/study_meta/ai`;
export const BUSY_TEXT = "😮‍💨 Rosen is catching its breath — too many requests right now. Try again in about a minute.";

// ------------------------------------------------------------------ daily AI counters (own doc: study_meta/main is rewritten whole)
async function reserve(db: Firestore, uid: string, kind: AiKind, pro: boolean, now: number): Promise<{ ok: true; left: number } | { ok: false; reply: Reply }> {
  const limit = aiLimitsFor(pro)[kind];
  const day = dayKey(now, NY);
  for (let attempt = 0; attempt < 2; attempt++) {
    const doc = await db.get(aiPath(uid));
    const same = doc?.data.day === day;
    const used = same ? Number(doc!.data[kind]) || 0 : 0;
    if (used >= limit) {
      const msg =
        kind === "gen"
          ? pro
            ? `You've made cards ${limit} times today. More tomorrow!`
            : `Free accounts can make cards with Rosen ${limit} times a day. Rosen Pro gets ${aiLimitsFor(true).gen}.`
          : kind === "regen"
            ? `That's all the single-card redos for today.`
            : `That's all the explanations for today. More tomorrow!`;
      return { ok: false, reply: no(msg, 429, { limit: "ai", kind, upsell: !pro }) };
    }
    const fields = same
      ? { day, gen: Number(doc!.data.gen) || 0, regen: Number(doc!.data.regen) || 0, explain: Number(doc!.data.explain) || 0 }
      : { day, gen: 0, regen: 0, explain: 0 };
    fields[kind] = used + 1;
    try {
      await db.commit([
        {
          update: { name: db.docName(aiPath(uid)), fields: toFields(fields) },
          currentDocument: doc?.updateTime ? { updateTime: doc.updateTime } : { exists: false },
          updateTransforms: [serverTime("updated_at")],
        },
      ]);
      return { ok: true, left: limit - used - 1 };
    } catch (e) {
      if (attempt === 1) throw e;
    }
  }
  return { ok: false, reply: no("Try again.", 409) };
}
/** Gives a use back when the model failed (best effort). */
async function refund(db: Firestore, uid: string, kind: AiKind, now: number) {
  try {
    const doc = await db.get(aiPath(uid));
    if (!doc || doc.data.day !== dayKey(now, NY)) return;
    const n = Math.max(0, (Number(doc.data[kind]) || 0) - 1);
    await db.commit([{ update: { name: db.docName(aiPath(uid)), fields: toFields({ [kind]: n }) }, updateMask: { fieldPaths: [kind] }, currentDocument: { updateTime: doc.updateTime } }]);
  } catch {
    /* fine */
  }
}
export async function aiLeft(db: Firestore, uid: string, pro: boolean, now = Date.now()) {
  const doc = await db.get(aiPath(uid)).catch(() => null);
  const lim = aiLimitsFor(pro);
  const same = doc?.data.day === dayKey(now, NY);
  const used = (k: AiKind) => (same ? Number(doc!.data[k]) || 0 : 0);
  return { gen: Math.max(0, lim.gen - used("gen")), regen: Math.max(0, lim.regen - used("regen")), explain: Math.max(0, lim.explain - used("explain")), limits: lim };
}

// ------------------------------------------------------------------ model calls
async function groq(env: Env, system: string, user: string, opts: { json?: boolean; maxTokens: number }): Promise<string> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: GEN_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.3,
      max_tokens: opts.maxTokens,
      reasoning_effort: "low",
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (res.status === 429 || res.status === 503) throw new BusyError();
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    // json_object mode can refuse a reply that isn't perfect JSON: Groq hands back what the model wrote.
    const failed = String(data?.error?.failed_generation || "");
    if (failed) return failed;
    throw new Error(`Groq ${res.status}`);
  }
  countGroq(env, data); // 📊
  return String(data?.choices?.[0]?.message?.content || "");
}

/** Text of the source (note / pasted / text file), Normal notes only. */
async function sourceText(db: Firestore, uid: string, req: GenRequest): Promise<{ text: string; noteTitle?: string } | { error: Reply }> {
  const s = req.source;
  if (s.kind === "topic") return { text: "" };
  if (s.kind === "text") return { text: s.text };
  if (s.kind === "file") return { text: s.mime === "application/pdf" ? "" : s.data.slice(0, GEN_TEXT_MAX) };
  const doc = await db.get(`users/${uid}/${NOTE_COLLECTION.normal}/${s.id}`, ["title", "body"]);
  if (!doc) return { error: no("That note isn't in your Normal notes (Private notes can't be used).", 404) };
  const body = String(doc.data.body || "").trim();
  if (body.length < 20) return { error: no("That note is too short to make cards from.") };
  return { text: `# ${String(doc.data.title || "")}\n${body}`.slice(0, GEN_TEXT_MAX), noteTitle: String(doc.data.title || "") };
}

async function runGen(env: Env, req: GenRequest, text: string): Promise<string> {
  const s = req.source;
  const system = genSystemPrompt(req, s.kind === "topic");
  const maxTokens = 600 + req.count * 140;
  if (s.kind === "file" && s.mime === "application/pdf") {
    const pdf: Upload = { name: s.name, mime: s.mime, kind: "doc", data: s.data };
    return analyzeWithGoogle(env, `${system}\n\nMake the cards from the attached PDF (${s.name}).`, [pdf], DOC_MODEL);
  }
  if (text.length > GEN_GROQ_TEXT_MAX) return analyzeWithGoogle(env, `${system}\n\n${genUserPrompt(s, text)}`, [], BIG_TEXT_MODEL);
  return groq(env, system, genUserPrompt(s, text), { json: true, maxTokens });
}

// ------------------------------------------------------------------ routes
export async function handleStudyAi(db: Firestore, env: Env, uid: string, method: string, path: string, body: any, url: URL, pro: boolean, now = Date.now()): Promise<Reply | null> {
  if (path === "/ai" && method === "GET") return ok(await aiLeft(db, uid, pro, now));

  if (path === "/notes" && method === "GET") {
    // Titles only, Normal notes only. Bodies are read later, only for the note the user picks.
    const q = norm(url.searchParams.get("q") || "");
    const docs = await db.query(`users/${uid}`, NOTE_COLLECTION.normal, { select: ["title"], orderBy: [{ field: "updated_at", direction: "DESCENDING" }], limit: 300 });
    const list = docs.map((d) => ({ id: d.id, title: String(d.data.title || "") || "Untitled" }));
    const hits = q ? list.filter((n) => norm(n.title).includes(q)) : list;
    return ok({ notes: hits.slice(0, 12) });
  }

  if ((path === "/generate" || path === "/regenerate") && method === "POST") {
    const regen = path === "/regenerate";
    const c = cleanGenRequest(body, regen);
    if (!c.ok) return no(c.message);
    const req = c.value;
    const src = await sourceText(db, uid, req);
    if ("error" in src) return src.error;
    const kind: AiKind = regen ? "regen" : "gen";
    const r = await reserve(db, uid, kind, pro, now);
    if (!r.ok) return r.reply;
    let reply = "";
    try {
      reply = await runGen(env, req, src.text);
    } catch (e) {
      await refund(db, uid, kind, now);
      if (e instanceof BusyError) return no(BUSY_TEXT, 429, { busy: true });
      console.error("study generate failed", String(e).slice(0, 200));
      return no("Rosen couldn't make cards this time. Please try again.", 502);
    }
    const parsed = parseGenCards(reply, req.count, req.types);
    if (!parsed.cards.length) {
      await refund(db, uid, kind, now);
      return no("Rosen couldn't make cards from that. Try a bit more text or a clearer topic.", 422);
    }
    if (regen) return ok({ card: parsed.cards[0], left: r.left });
    const deck = parsed.deck || src.noteTitle || (req.source.kind === "topic" ? req.source.topic : req.source.kind === "file" ? req.source.name.replace(/\.[a-z0-9]+$/i, "") : "");
    return ok({ deck: deck.slice(0, 40), cards: parsed.cards, left: r.left });
  }

  if (path === "/explain" && method === "POST") {
    const q = String(body?.q || "").slice(0, 1500).trim();
    const a = String(body?.a || "").slice(0, 1500).trim();
    const lang = ["en", "bg", "fr", "ru"].includes(body?.lang) ? body.lang : "en";
    if (!q || !a) return no("That card doesn't look right.");
    const r = await reserve(db, uid, "explain", pro, now);
    if (!r.ok) return r.reply;
    try {
      const text = (await groq(env, explainSystemPrompt(lang), `Front: ${q}\nAnswer: ${a}`, { maxTokens: 700 })).trim();
      if (!text) throw new Error("empty");
      return ok({ text: text.slice(0, 1500), left: r.left });
    } catch (e) {
      await refund(db, uid, "explain", now);
      if (e instanceof BusyError) return no(BUSY_TEXT, 429, { busy: true });
      return no("Rosen couldn't explain this one right now. Try again.", 502);
    }
  }
  return null;
}

// ------------------------------------------------------------------ chat: deck summary for Rosen
const STUDY_WORD_RE =
  /(?<![\p{L}])(?:stud(?:y|ying|ied)|revis(?:e|ing|ion)|flash ?cards?|decks?|exams?|tests?|quiz|cards?|learn(?:ing)?|homework|учебн\p{L}*|уча|учи|изпит\p{L}*|тест\p{L}*|карти|карт\p{L}*|тесте|révis\p{L}*|examen|cartes?|fiches?|учёб\p{L}*|учеб\p{L}*|экзамен\p{L}*|карточк\p{L}*|колод\p{L}*)(?![\p{L}])/iu;
export const isStudyTalk = (m: string) => !!m && m.length <= 4000 && STUDY_WORD_RE.test(m);

async function loadDecks(db: Firestore, uid: string): Promise<Deck[]> {
  const docs = await db.query(`users/${uid}`, "study_decks", { limit: 50 });
  return docs.map((d) => readDeck(d.id, d.data));
}

/** One compact block about the user's decks (names, due/new counts, exam dates). Never card contents, never notes/finances. */
export function studySummary(decks: Deck[], now: number, tz?: string): string {
  if (!decks.length) return "";
  const today = dayKey(now, tz);
  const lines = decks
    .map((d) => {
      const due = d.stats.due_at.filter((x) => x <= now).length;
      const exam = examCountdown(d.exam_date, today);
      return { d, due, line: `- ${d.emoji} ${d.name.slice(0, 40)}: ${d.card_count} cards, ${due} due now, ${d.stats.new} new${d.exam_date ? `, exam ${d.exam_date}${exam !== null ? ` (in ${exam} days)` : ""}` : ""}` };
    })
    .sort((a, b) => b.due - a.due)
    .slice(0, 15)
    .map((x) => x.line);
  let text = lines.join("\n");
  if (text.length > 1200) text = text.slice(0, 1200) + "…";
  return (
    "STUDY HUB (the user's flashcard decks in Rosen's 📚 Study Hub; counts only, you can't see the cards):\n" +
    text +
    '\nIf they want to practise a deck, tell them to say "quiz me on <deck name>" or open 📚 Study Hub. You can make new cards with a FLASHCARDS block.' +
    ' For a study plan before an exam, tell them to say "make a study plan for <deck name>" (the app plans it in their free calendar time).'
  );
}
export async function studyContextFor(db: Firestore, uid: string, message: string, tz?: string, now = Date.now()): Promise<string> {
  if (!isStudyTalk(message)) return "";
  try {
    return studySummary(await loadDecks(db, uid), now, tz);
  } catch {
    return "";
  }
}

// ------------------------------------------------------------------ chat: "quiz me on <deck>"
const QUIZ_INTRO: Record<string, (name: string, n: number) => string> = {
  en: (name, n) => `Here's a quick ${n}-question quiz from your **${name}** deck. Your answers count towards the deck's schedule.`,
  bg: (name, n) => `Ето кратък тест с ${n} въпроса от тестето ти **${name}**. Отговорите ти се отчитат в графика на тестето.`,
  fr: (name, n) => `Voici un petit quiz de ${n} questions tiré de ton paquet **${name}**. Tes réponses comptent pour le planning du paquet.`,
  ru: (name, n) => `Вот короткий тест из ${n} вопросов по твоей колоде **${name}**. Ответы учитываются в расписании колоды.`,
};
export interface DeckQuizReply {
  text: string;
  study_quiz: { deck_id: string; items: { card_id: string; dir: 0 | 1 }[]; recorded: number[] };
}
/** If the message asks for a quiz on one of the user's decks (by name), builds it from the real cards (no AI). */
export async function deckQuizFor(db: Firestore, uid: string, message: string, lang = "en", now = Date.now()): Promise<DeckQuizReply | null> {
  if (!isQuizMe(message)) return null; // only "quiz me on …" style asks read the deck list
  let decks: Deck[];
  try {
    decks = await loadDecks(db, uid);
  } catch {
    return null;
  }
  const target = quizDeckTarget(message, decks);
  if (!target) return null;
  const deck = decks.find((d) => d.id === target.id)!;
  const docs = await Promise.all(deck.chunk_ids.map((c) => db.get(`users/${uid}/study_decks/${deck.id}/chunks/${c}`)));
  const cards: Card[] = docs.flatMap((d) => ((d?.data.cards as any[]) || []).map(readCard).filter((x): x is Card => !!x));
  const quiz = buildDeckQuiz(deck.name, cards, now);
  if (!quiz) return null;
  const intro = (QUIZ_INTRO[lang] || QUIZ_INTRO.en)(deck.name, quiz.questions.length);
  return { text: `${intro}\n\n${deckQuizBlock(quiz)}`, study_quiz: { deck_id: deck.id, items: quiz.items, recorded: [] } };
}

/**
 * Called after a quiz answer is saved on a message (PATCH …/ui). If that message is a deck quiz, newly answered questions
 * go into the deck's schedule: right = Good, wrong = Again. Each question counts once (recorded list, update-time guarded).
 */
export async function recordDeckQuiz(
  db: Firestore,
  uid: string,
  msgPath: string,
  key: string,
  picks: number[],
  applySession: (deckId: string, results: { card_id: string; dir: 0 | 1; rating: 1 | 3; at: number }[]) => Promise<unknown>,
  parseAnswers: (content: string) => number[] | null,
  now = Date.now(),
): Promise<number> {
  if (key !== "b0") return 0; // deck quizzes are always the reply's first (only) block
  const msg: Doc | null = await db.get(msgPath, ["content", "study_quiz"]);
  const sq = msg?.data.study_quiz;
  if (!msg || !sq || typeof sq !== "object" || typeof sq.deck_id !== "string" || !Array.isArray(sq.items)) return 0;
  const answers = parseAnswers(String(msg.data.content || ""));
  if (!answers || answers.length !== sq.items.length) return 0; // the block and the card list must line up exactly
  const done = new Set<number>((Array.isArray(sq.recorded) ? sq.recorded : []).map(Number));
  const fresh: number[] = [];
  picks.forEach((p, i) => {
    if (Number.isInteger(p) && p >= 0 && i < answers.length && i < sq.items.length && !done.has(i)) fresh.push(i);
  });
  if (!fresh.length) return 0;
  // Mark first (guarded), then apply: a double tap can never count twice.
  try {
    await db.commit([
      {
        update: { name: db.docName(msgPath), fields: toFields({ study_quiz: { ...sq, recorded: [...done, ...fresh].sort((a, b) => a - b) } }) },
        updateMask: { fieldPaths: ["study_quiz"] },
        currentDocument: { updateTime: msg.updateTime },
      },
    ]);
  } catch {
    return 0;
  }
  const results = fresh.map((i) => ({ card_id: String(sq.items[i].card_id), dir: (sq.items[i].dir === 1 ? 1 : 0) as 0 | 1, rating: (picks[i] === answers[i] ? 3 : 1) as 1 | 3, at: now }));
  await applySession(sq.deck_id, results).catch((e) => console.error("deck quiz record failed", String(e).slice(0, 200)));
  return results.length;
}

// ------------------------------------------------------------------ named Normal notes (Max, 16 Dec 2026)
export interface NamedNotes {
  titles: string[];
  text: string;
  total: number;
}
/**
 * Max: "make Rosen access your specified Normal Notes … Automatically gives permission". When the message names one of the
 * user's Normal notes by its title, Rosen reads exactly those notes — no Allow card. Notes Rosen merely guesses are relevant
 * still go through the card. Private notes: never (this only ever queries notes_normal).
 */
export async function namedNormalNotes(db: Firestore, uid: string, message: string): Promise<NamedNotes | null> {
  if (!mentionsNote(message)) return null;
  const docs = await db.query(`users/${uid}`, NOTE_COLLECTION.normal, { select: ["title"], orderBy: [{ field: "updated_at", direction: "DESCENDING" }], limit: 300 });
  const picked = matchNamedNotes(message, docs.map((d) => ({ id: d.id, title: String(d.data.title || "") })));
  if (!picked.length) return null;
  const full = await Promise.all(picked.map((p) => db.get(`users/${uid}/${NOTE_COLLECTION.normal}/${p.id}`, ["title", "body", "tags"])));
  let text = "";
  const titles: string[] = [];
  for (const d of full) {
    if (!d) continue;
    const title = String(d.data.title || "Untitled");
    const room = NAMED_NOTE_CHARS - text.length - title.length - 8;
    if (room < 80) break;
    const body = String(d.data.body || "");
    text += `### ${title}\n${body.length > room ? body.slice(0, room - 1) + "…" : body}\n\n`;
    titles.push(title);
  }
  return titles.length ? { titles, text: text.trim(), total: docs.length } : null;
}
