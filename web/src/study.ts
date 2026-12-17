// 📚 Study Hub (Phase 1) — shared by the browser and the Worker.
// Decks, cards, FSRS spaced repetition, limits, chunked storage, CSV/TSV import + CSV export, queues and stats.
// Nothing here is ever sent to Rosen's AI in Phase 1 (no prompts, no memory). Finances are never involved.
//
// Storage (Firestore):
//   users/{uid}/study_meta/main                 { deck_count, total_cards, days: {YYYY-MM-DD: DayStat}, updated_at }
//   users/{uid}/study_decks/{deckId}             deck fields (no cards) + chunk_ids + today counters + tests
//   users/{uid}/study_decks/{deckId}/chunks/{c}  { cards: Card[] }   ≤ CHUNK_MAX cards and ≤ CHUNK_BYTES per doc
// Opening the hub reads meta + decks (no cards). Opening a deck reads deck + its chunks (1 + ~N/200 reads).
// A study session writes once at the end (deck + touched chunks + meta in one atomic commit).

// ---------------------------------------------------------------- limits
export interface StudyLimits {
  decks: number;
  cards: number;
}
export const STUDY_FREE: StudyLimits = { decks: 10, cards: 1000 };
export const STUDY_PRO: StudyLimits = { decks: 50, cards: 10_000 };
export const studyLimitsFor = (pro: boolean): StudyLimits => (pro ? STUDY_PRO : STUDY_FREE);

export const CHUNK_MAX = 200; // cards per chunk doc
export const CHUNK_BYTES = 600_000; // keep well under Firestore's 1 MiB per document
export const FIELD_MAX = 2000; // characters on one side of a card
export const OPTION_MAX = 300;
export const OPTIONS_MAX = 6;
export const NAME_MAX = 60;
export const SUBJECT_MAX = 40;
export const ADD_BATCH_MAX = 200; // cards in one add/import call (the app sends big imports in batches)
export const REVIEW_BATCH_MAX = 500; // results in one session save
export const DAYS_KEPT = 400; // per-day stats kept in study_meta
export const TESTS_KEPT = 10;
export const STUDIED_DAYS_KEPT = 60; // 📚 Phase 3: per-deck study days (calendar ✓ on study blocks)
export const DEFAULT_NEW_PER_DAY = 20;
export const DEFAULT_REVIEWS_PER_DAY = 200;

export const CARD_TYPES = ["basic", "reversible", "cloze", "mc", "typed"] as const;
export type CardType = (typeof CARD_TYPES)[number];
export const isCardType = (v: unknown): v is CardType => typeof v === "string" && (CARD_TYPES as readonly string[]).includes(v);

export const DECK_COLORS = ["#f472b6", "#a78bfa", "#60a5fa", "#34d399", "#fbbf24", "#fb923c", "#f87171", "#22d3ee"];
export const SUBJECT_IDEAS = ["Biology", "Maths", "French", "English", "History", "Chemistry", "Physics", "CIS"];

// ---------------------------------------------------------------- types
export type CardState = 0 | 1 | 2 | 3; // New, Learning, Review, Relearning
export const NEW = 0, LEARNING = 1, REVIEW = 2, RELEARNING = 3;
export type Rating = 1 | 2 | 3 | 4; // Again, Hard, Good, Easy

export interface Srs {
  state: CardState;
  due: number; // ms epoch
  s: number; // stability (days)
  d: number; // difficulty 1..10
  reps: number;
  lapses: number;
  last: number; // ms epoch of last review (0 = never)
}
export interface Card {
  id: string;
  type: CardType;
  front: string;
  back: string;
  options?: string[]; // mc: choices (the answer is `back`)
  srs: Srs; // forward direction (or the only one)
  srs2?: Srs; // reversible: back → front direction
  created: number;
}
export interface Deck {
  id: string;
  name: string;
  emoji: string;
  color: string;
  subject: string;
  exam_date: string; // YYYY-MM-DD or ""
  new_per_day: number;
  reviews_per_day: number;
  card_count: number;
  chunk_ids: string[];
  today: { day: string; new: number; reviews: number };
  tests: { at: number; score: number; total: number; seconds: number }[];
  match_best: number; // seconds, 0 = none
  // Later phases (kept now so the data model doesn't change): calendar 📝 Test event + automations.
  calendar_event_id: string | null;
  automation_ids: string[];
  // 📚 Phase 3: the time zone the linked 📝 event's date was read in, and the days (YYYY-MM-DD, user's zone) this deck
  // was studied on — the last STUDIED_DAYS_KEPT — so a calendar study block can show ✓ without reading anything else.
  exam_tz?: string;
  studied_days?: string[];
  stats: DeckStats; // cached counts, refreshed whenever cards change or a session is saved
}
export interface DeckStats {
  new: number;
  learning: number;
  review: number; // in review state
  mastered: number; // stability ≥ MASTERED_DAYS
  due_at: number[]; // due times (ms) of the next ~200 non-new items, for the hub forecast without loading cards
}
export interface DayStat {
  reviews: number; // graded answers in Review / Learn
  correct: number; // not "Again"
  new: number; // new cards seen
  seconds: number;
  studied: number; // any session (incl. cram/test/match) — counts for the streak
  mature_reviews?: number; // reviews of cards that were in review state (for retention)
  mature_correct?: number;
}
export interface StudyMeta {
  deck_count: number;
  total_cards: number;
  days: Record<string, DayStat>;
}

/** One study item = one direction of one card. */
export interface Item {
  card: Card;
  dir: 0 | 1; // 1 = reversed direction of a reversible card
  srs: Srs;
}

// ---------------------------------------------------------------- FSRS-5
// Free Spaced Repetition Scheduler (open-spaced-repetition), default parameters. Desired retention 0.9.
export const FSRS_W = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];
export const DECAY = -0.5;
export const FACTOR = 19 / 81; // so that R(S, S) = 0.9
export const RETENTION = 0.9;
export const MAX_INTERVAL = 36500;
export const MASTERED_DAYS = 21;
const MIN = 60_000;
const DAY = 86_400_000;
// Learning steps (minutes), like Anki: new/learning cards come back the same session before graduating.
export const STEPS = { again: 1, hard: 5, good: 10, relearn: 10 };

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export const newSrs = (now = 0): Srs => ({ state: NEW, due: now, s: 0, d: 0, reps: 0, lapses: 0, last: 0 });

/** Probability of recalling a card `t` days after its last review, with stability S. */
export function retrievability(tDays: number, s: number): number {
  if (s <= 0) return 0;
  return Math.pow(1 + (FACTOR * Math.max(0, tDays)) / s, DECAY);
}
/** Days until recall probability drops to the desired retention. */
export function nextIntervalDays(s: number, retention = RETENTION): number {
  const raw = (s / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, MAX_INTERVAL);
}
export const initStability = (g: Rating) => Math.max(FSRS_W[g - 1], 0.1);
export const initDifficulty = (g: Rating) => clamp(FSRS_W[4] - Math.exp(FSRS_W[5] * (g - 1)) + 1, 1, 10);
export function nextDifficulty(d: number, g: Rating): number {
  const delta = -FSRS_W[6] * (g - 3);
  const damped = d + (delta * (10 - d)) / 9; // linear damping (FSRS-5)
  const target = FSRS_W[4] - Math.exp(FSRS_W[5] * 3) + 1; // D0(Easy)
  return clamp(FSRS_W[7] * target + (1 - FSRS_W[7]) * damped, 1, 10);
}
export function recallStability(d: number, s: number, r: number, g: Rating): number {
  const hard = g === 2 ? FSRS_W[15] : 1;
  const easy = g === 4 ? FSRS_W[16] : 1;
  return s * (1 + Math.exp(FSRS_W[8]) * (11 - d) * Math.pow(s, -FSRS_W[9]) * (Math.exp(FSRS_W[10] * (1 - r)) - 1) * hard * easy);
}
export function forgetStability(d: number, s: number, r: number): number {
  const f = FSRS_W[11] * Math.pow(d, -FSRS_W[12]) * (Math.pow(s + 1, FSRS_W[13]) - 1) * Math.exp(FSRS_W[14] * (1 - r));
  return Math.min(f, s);
}
export const shortTermStability = (s: number, g: Rating) => s * Math.exp(FSRS_W[17] * (g - 3 + FSRS_W[18]));

/** Schedules one answer. Pure: returns the new state; `now` in ms. */
export function review(prev: Srs, g: Rating, now: number): Srs {
  const out: Srs = { ...prev, reps: prev.reps + 1, last: now };
  const elapsed = prev.last ? (now - prev.last) / DAY : 0;
  if (prev.state === NEW) {
    out.s = initStability(g);
    out.d = initDifficulty(g);
    if (g === 4) {
      out.state = REVIEW;
      out.due = now + nextIntervalDays(out.s) * DAY;
    } else {
      out.state = LEARNING;
      out.due = now + (g === 1 ? STEPS.again : g === 2 ? STEPS.hard : STEPS.good) * MIN;
    }
  } else if (prev.state === LEARNING || prev.state === RELEARNING) {
    out.d = nextDifficulty(prev.d || initDifficulty(3), g);
    out.s = shortTermStability(prev.s || initStability(3), g);
    if (g === 1) {
      out.due = now + (prev.state === RELEARNING ? STEPS.relearn : STEPS.hard) * MIN;
    } else if (g === 2) {
      out.due = now + STEPS.good * MIN;
    } else {
      out.state = REVIEW;
      const good = nextIntervalDays(out.s);
      out.due = now + Math.min(MAX_INTERVAL, g === 4 ? Math.max(good + 1, nextIntervalDays(recallStability(out.d, out.s, 1, 4))) : good) * DAY;
    }
  } else {
    // REVIEW
    const r = retrievability(elapsed, prev.s);
    out.d = nextDifficulty(prev.d, g);
    if (g === 1) {
      out.s = forgetStability(prev.d, prev.s, r);
      out.state = RELEARNING;
      out.lapses = prev.lapses + 1;
      out.due = now + STEPS.relearn * MIN;
    } else {
      // Keep Hard ≤ Good < Easy (like the reference implementation).
      const sHard = recallStability(prev.d, prev.s, r, 2);
      const sGood = recallStability(prev.d, prev.s, r, 3);
      const sEasy = recallStability(prev.d, prev.s, r, 4);
      let iHard = nextIntervalDays(sHard);
      let iGood = nextIntervalDays(sGood);
      let iEasy = nextIntervalDays(sEasy);
      iHard = Math.min(iHard, iGood);
      iGood = Math.max(iGood, iHard + 1);
      iEasy = Math.max(iEasy, iGood + 1);
      // At the 100-year cap the order collapses; never schedule past it.
      iGood = Math.min(iGood, MAX_INTERVAL);
      iEasy = Math.min(iEasy, MAX_INTERVAL);
      out.s = g === 2 ? sHard : g === 3 ? sGood : sEasy;
      out.due = now + (g === 2 ? iHard : g === 3 ? iGood : iEasy) * DAY;
    }
  }
  out.s = r4(Math.max(0.01, out.s));
  out.d = r4(out.d);
  return out;
}

/** What each button would do right now (for "<10m · 1d · 4d" labels). */
export function previewIntervals(srs: Srs, now: number): Record<Rating, number> {
  return { 1: review(srs, 1, now).due - now, 2: review(srs, 2, now).due - now, 3: review(srs, 3, now).due - now, 4: review(srs, 4, now).due - now };
}
/** Short interval label: 1m, 10m, 3h, 4d, 2mo, 1.5y. Units are language-neutral on purpose (i18n adds none). */
export function fmtInterval(ms: number, u: { m: string; h: string; d: string; mo: string; y: string } = { m: "m", h: "h", d: "d", mo: "mo", y: "y" }): string {
  const mins = Math.max(1, Math.round(ms / MIN));
  if (mins < 60) return `${mins}${u.m}`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}${u.h}`;
  const days = Math.round(ms / DAY);
  if (days < 31) return `${days}${u.d}`;
  if (days < 365) return `${Math.round((days / 30.4) * 10) / 10}${u.mo}`.replace(".0", "");
  return `${Math.round((days / 365) * 10) / 10}${u.y}`.replace(".0", "");
}

// ---------------------------------------------------------------- cleaning (server is the source of truth)
type Clean<T> = { ok: true; value: T } | { ok: false; message: string };
const str = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .trim()
    .slice(0, max);
const oneLine = (v: unknown, max: number) => str(v, max * 2).replace(/\s+/g, " ").trim().slice(0, max);
export const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));
const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);
const firstGrapheme = (v: string) => {
  try {
    const seg = new (Intl as any).Segmenter(undefined, { granularity: "grapheme" });
    const it = seg.segment(v)[Symbol.iterator]().next();
    return it.done ? "" : String(it.value.segment);
  } catch {
    return Array.from(v)[0] || "";
  }
};

export interface DeckInput {
  name: string;
  emoji: string;
  color: string;
  subject: string;
  exam_date: string;
  new_per_day: number;
  reviews_per_day: number;
}
export function cleanDeck(raw: any, partial = false): Clean<Partial<DeckInput>> {
  if (!raw || typeof raw !== "object") return { ok: false, message: "That doesn't look right." };
  const out: Partial<DeckInput> = {};
  if (!partial || "name" in raw) {
    const name = oneLine(raw.name, NAME_MAX);
    if (!name) return { ok: false, message: "Give the deck a name." };
    out.name = name;
  }
  if (!partial || "emoji" in raw) out.emoji = firstGrapheme(oneLine(raw.emoji, 16)) || "📚";
  if (!partial || "color" in raw) out.color = isColor(raw.color) ? raw.color.toLowerCase() : DECK_COLORS[0];
  if (!partial || "subject" in raw) out.subject = oneLine(raw.subject, SUBJECT_MAX);
  if (!partial || "exam_date" in raw) {
    if (raw.exam_date && !isYmd(raw.exam_date)) return { ok: false, message: "That exam date doesn't look right." };
    out.exam_date = raw.exam_date || "";
  }
  const num = (v: any, def: number, max: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? clamp(n, 0, max) : def;
  };
  if (!partial || "new_per_day" in raw) out.new_per_day = num(raw.new_per_day, DEFAULT_NEW_PER_DAY, 500);
  if (!partial || "reviews_per_day" in raw) out.reviews_per_day = num(raw.reviews_per_day, DEFAULT_REVIEWS_PER_DAY, 9999);
  return { ok: true, value: out };
}

export interface CardInput {
  type: CardType;
  front: string;
  back: string;
  options?: string[];
}
export function cleanCard(raw: any): Clean<CardInput> {
  if (!raw || typeof raw !== "object") return { ok: false, message: "That card doesn't look right." };
  const type: CardType = isCardType(raw.type) ? raw.type : "basic";
  const front = str(raw.front, FIELD_MAX);
  let back = str(raw.back, FIELD_MAX);
  if (!front) return { ok: false, message: "Every card needs a front." };
  if (type === "cloze") {
    if (!clozeIds(front).length) return { ok: false, message: "A cloze card needs at least one {{c1::blank}}." };
  } else if (!back) return { ok: false, message: "Every card needs a back." };
  const out: CardInput = { type, front, back };
  if (type === "mc") {
    const opts = (Array.isArray(raw.options) ? raw.options : [])
      .map((o: unknown) => oneLine(o, OPTION_MAX))
      .filter(Boolean)
      .filter((o: string, i: number, a: string[]) => a.indexOf(o) === i)
      .slice(0, OPTIONS_MAX);
    back = oneLine(back, OPTION_MAX);
    out.back = back;
    if (!opts.includes(back)) opts.unshift(back);
    if (opts.length < 2) return { ok: false, message: "A multiple choice card needs at least 2 choices." };
    out.options = opts.slice(0, OPTIONS_MAX);
  }
  if (type === "typed") out.back = oneLine(back, OPTION_MAX);
  return { ok: true, value: out };
}

export function makeCard(input: CardInput, id: string, now: number): Card {
  const c: Card = { id, type: input.type, front: input.front, back: input.back, srs: newSrs(now), created: now };
  if (input.options) c.options = input.options;
  if (input.type === "reversible") c.srs2 = newSrs(now);
  return c;
}

/** Reads a stored card defensively (old/bad data never crashes the page). */
export function readCard(x: any): Card | null {
  if (!x || typeof x !== "object" || typeof x.id !== "string") return null;
  const srs = (v: any): Srs => ({
    state: [0, 1, 2, 3].includes(Number(v?.state)) ? (Number(v.state) as CardState) : NEW,
    due: Number(v?.due) || 0,
    s: Number(v?.s) || 0,
    d: Number(v?.d) || 0,
    reps: Number(v?.reps) || 0,
    lapses: Number(v?.lapses) || 0,
    last: Number(v?.last) || 0,
  });
  const c: Card = { id: x.id, type: isCardType(x.type) ? x.type : "basic", front: String(x.front || ""), back: String(x.back || ""), srs: srs(x.srs), created: Number(x.created) || 0 };
  if (Array.isArray(x.options)) c.options = x.options.map(String);
  if (c.type === "reversible") c.srs2 = srs(x.srs2);
  return c;
}

/** How many study items (directions) a card makes. */
export const itemsOf = (c: Card): Item[] => (c.type === "reversible" && c.srs2 ? [{ card: c, dir: 0, srs: c.srs }, { card: c, dir: 1, srs: c.srs2 }] : [{ card: c, dir: 0, srs: c.srs }]);

// ---------------------------------------------------------------- chunking
export const cardBytes = (c: Card) => JSON.stringify(c).length * 2; // UTF-16 upper bound, generous
/** Packs cards into chunks of ≤ CHUNK_MAX cards and ≤ CHUNK_BYTES, keeping order. */
export function chunkCards(cards: Card[]): Card[][] {
  const out: Card[][] = [];
  let cur: Card[] = [];
  let bytes = 0;
  for (const c of cards) {
    const b = cardBytes(c);
    if (cur.length && (cur.length >= CHUNK_MAX || bytes + b > CHUNK_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(c);
    bytes += b;
  }
  if (cur.length) out.push(cur);
  return out;
}
/** Fills existing chunks (with room) first, then new ones. Returns the placement. */
export function placeCards(chunks: { id: string; cards: Card[] }[], added: Card[], newId: () => string): { id: string; cards: Card[]; changed: boolean }[] {
  const out = chunks.map((c) => ({ id: c.id, cards: c.cards.slice(), changed: false }));
  const room = (c: { cards: Card[] }) => c.cards.length < CHUNK_MAX && c.cards.reduce((a, x) => a + cardBytes(x), 0) < CHUNK_BYTES;
  let i = 0;
  for (const card of added) {
    while (i < out.length && !(room(out[i]) && out[i].cards.reduce((a, x) => a + cardBytes(x), 0) + cardBytes(card) <= CHUNK_BYTES)) i++;
    if (i >= out.length) out.push({ id: newId(), cards: [], changed: true });
    out[i].cards.push(card);
    out[i].changed = true;
  }
  return out;
}

// ---------------------------------------------------------------- deck stats
export function deckStats(cards: Card[], now = Date.now()): DeckStats {
  const st: DeckStats = { new: 0, learning: 0, review: 0, mastered: 0, due_at: [] };
  const due: number[] = [];
  for (const c of cards)
    for (const it of itemsOf(c)) {
      if (it.srs.state === NEW) st.new++;
      else {
        if (it.srs.state === REVIEW) st.review++;
        else st.learning++;
        if (it.srs.state === REVIEW && it.srs.s >= MASTERED_DAYS) st.mastered++;
        due.push(it.srs.due);
      }
    }
  void now;
  st.due_at = due.sort((a, b) => a - b).slice(0, 200);
  return st;
}
export const totalItems = (s: DeckStats) => s.new + s.learning + s.review;
export const masteryPct = (s: DeckStats) => {
  const n = totalItems(s);
  return n ? Math.round((s.mastered / n) * 100) : 0;
};

// ---------------------------------------------------------------- days + time zones
export function dayKey(ms: number, tz?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}
export const isTz = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
export function addDaysYmd(ymd: string, n: number): string {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY);
}

// ---------------------------------------------------------------- queues
export interface QueueInfo {
  learning: Item[]; // due learning/relearning (no daily limit, like Anki)
  review: Item[]; // due reviews, capped by reviews/day left
  fresh: Item[]; // new, capped by new/day left
}
export function todayCounters(deck: Pick<Deck, "today">, day: string) {
  return deck.today && deck.today.day === day ? deck.today : { day, new: 0, reviews: 0 };
}
/** Builds today's queue. Learning cards due within `aheadMs` count (so a 1-minute step doesn't end the session). */
export function buildQueue(deck: Pick<Deck, "today" | "new_per_day" | "reviews_per_day">, cards: Card[], now: number, day: string, aheadMs = 20 * MIN): QueueInfo {
  const tc = todayCounters(deck, day);
  const items = cards.flatMap(itemsOf);
  const learning = items.filter((i) => (i.srs.state === LEARNING || i.srs.state === RELEARNING) && i.srs.due <= now + aheadMs).sort((a, b) => a.srs.due - b.srs.due);
  const endOfDay = now; // reviews due by now
  const review = items
    .filter((i) => i.srs.state === REVIEW && i.srs.due <= endOfDay)
    .sort((a, b) => a.srs.due - b.srs.due)
    .slice(0, Math.max(0, deck.reviews_per_day - tc.reviews));
  // New: keep both directions of a reversible card apart (forward first, reverse after the other new cards).
  const newItems = items.filter((i) => i.srs.state === NEW).sort((a, b) => a.dir - b.dir || a.card.created - b.card.created);
  const fresh = newItems.slice(0, Math.max(0, deck.new_per_day - tc.new));
  return { learning, review, fresh };
}
export const queueCount = (q: QueueInfo) => q.learning.length + q.review.length + q.fresh.length;

/** After a shuffle (Cram), make sure a reversible card's forward side (front → back) always comes before its reverse side. */
export function forwardFirst(items: Item[]): Item[] {
  const out = items.slice();
  const fwdAt = new Map<string, number>();
  out.forEach((it, i) => {
    if (it.dir === 0) fwdAt.set(it.card.id, i);
  });
  for (let i = 0; i < out.length; i++) {
    const it = out[i];
    if (it.dir !== 1) continue;
    const j = fwdAt.get(it.card.id);
    if (j !== undefined && j > i) {
      out[i] = out[j];
      out[j] = it;
      fwdAt.set(it.card.id, i);
    }
  }
  return out;
}

/** When the next card becomes due (ms), from a deck's cached stats only (no card reads). null = nothing scheduled after now. */
export function nextDueAt(stats: Pick<DeckStats, "due_at">, now: number): number | null {
  let best: number | null = null;
  for (const x of stats.due_at || []) if (x > now && (best === null || x < best)) best = x;
  return best;
}

/** How a card's due time should be described: new, due now, in N minutes (< 1 hour), a time later today, or a date. */
export type DueLabel = { kind: "new" } | { kind: "now" } | { kind: "mins"; n: number } | { kind: "time"; at: number } | { kind: "date"; at: number };
export function dueLabel(due: number | null, now: number, isNew = false, sameDay?: (a: number, b: number) => boolean): DueLabel {
  if (isNew || due === null) return { kind: "new" };
  if (due <= now) return { kind: "now" };
  if (due - now < 60 * MIN) return { kind: "mins", n: Math.max(1, Math.ceil((due - now) / MIN)) };
  const same = sameDay ? sameDay(due, now) : new Date(due).toDateString() === new Date(now).toDateString();
  return same ? { kind: "time", at: due } : { kind: "date", at: due };
}
/** A card's earliest due time over its directions (ignoring new ones); null if every direction is new. */
export function cardDue(c: Card): number | null {
  const dues = itemsOf(c).filter((i) => i.srs.state !== NEW).map((i) => i.srs.due);
  return dues.length ? Math.min(...dues) : null;
}

// ---------------------------------------------------------------- answers + cloze
/** Cloze numbers used in a text: "{{c1::a}} {{c2::b::hint}}" → [1, 2]. */
export function clozeIds(text: string): number[] {
  const ids = new Set<number>();
  for (const m of text.matchAll(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g)) ids.add(Number(m[1]));
  return [...ids].sort((a, b) => a - b);
}
/** Front of a cloze card: every blank hidden as [...] (or [hint]); back: blanks shown. Phase 1: one card per note. */
export function clozeFront(text: string): string {
  return text.replace(/\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (_m, _a, hint) => `[${hint ? hint : "…"}]`);
}
export function clozeBack(text: string): string {
  return text.replace(/\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (_m, a) => `**${a}**`);
}
export function clozeAnswers(text: string): string[] {
  return [...text.matchAll(/\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g)].map((m) => m[1]);
}
/** Question/answer of a study item as shown to the student. */
export function sides(it: Item): { q: string; a: string } {
  const c = it.card;
  if (c.type === "cloze") return { q: clozeFront(c.front), a: clozeBack(c.front) + (c.back ? `\n\n${c.back}` : "") };
  if (it.dir === 1) return { q: c.back, a: c.front };
  return { q: c.front, a: c.back };
}
/** Forgiving comparison for typed answers: case, accents, spaces and end punctuation don't matter. */
export function normalizeAnswer(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\s.,;:!?'"`«»„“”()\-]+/g, " ")
    .trim();
}
export function checkTyped(given: string, expected: string): "right" | "close" | "wrong" {
  const g = normalizeAnswer(given);
  const e = normalizeAnswer(expected);
  if (!g) return "wrong";
  if (g === e) return "right";
  // Accept any of several answers written "a / b" or "a; b".
  if (expected.split(/\s*[\/;|]\s*/).some((x) => normalizeAnswer(x) === g)) return "right";
  if (e.length >= 4 && levenshtein(g, e) <= Math.max(1, Math.floor(e.length / 8))) return "close";
  return "wrong";
}
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** Multiple choice for Test mode: the card's own choices, or 3 other cards' answers as distractors. */
export function testChoices(it: Item, pool: Item[], rnd: () => number = Math.random): string[] {
  const { a } = sides(it);
  if (it.card.type === "mc" && it.card.options?.length) return shuffle(it.card.options.slice(), rnd);
  const others = [...new Set(pool.filter((p) => p.card.id !== it.card.id || p.dir !== it.dir).map((p) => sides(p).a).filter((x) => x && x !== a))];
  return shuffle([a, ...shuffle(others, rnd).slice(0, 3)], rnd);
}
export function shuffle<T>(arr: T[], rnd: () => number = Math.random): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------------------------------------------------------- session results (sent once at the end)
export type Mode = "review" | "learn" | "cram" | "test" | "match";
export const MODES: Mode[] = ["review", "learn", "cram", "test", "match"];
export const SCHEDULED_MODES: Mode[] = ["review", "learn"];
export interface Result {
  card_id: string;
  dir: 0 | 1;
  rating: Rating;
  at: number; // ms when answered
}
export interface SessionInput {
  mode: Mode;
  results: Result[]; // only for review/learn (cram/test/match never change the schedule)
  seconds: number;
  score?: number; // test
  total?: number; // test
  match_seconds?: number; // match: time to clear the board
  tz: string;
}
export function cleanSession(raw: any, now: number): Clean<SessionInput> {
  if (!raw || typeof raw !== "object" || !MODES.includes(raw.mode)) return { ok: false, message: "That doesn't look right." };
  const mode = raw.mode as Mode;
  const results: Result[] = [];
  if (SCHEDULED_MODES.includes(mode)) {
    if (!Array.isArray(raw.results)) return { ok: false, message: "That doesn't look right." };
    if (raw.results.length > REVIEW_BATCH_MAX) return { ok: false, message: "That's too many answers at once." };
    for (const r of raw.results) {
      const rating = Number(r?.rating);
      if (typeof r?.card_id !== "string" || ![1, 2, 3, 4].includes(rating)) return { ok: false, message: "That doesn't look right." };
      let at = Number(r.at) || now;
      at = clamp(at, now - 2 * DAY, now); // never in the future, never far in the past
      results.push({ card_id: r.card_id, dir: r.dir === 1 ? 1 : 0, rating: rating as Rating, at });
    }
    results.sort((a, b) => a.at - b.at);
  }
  const seconds = clamp(Math.round(Number(raw.seconds) || 0), 0, 6 * 3600);
  const out: SessionInput = { mode, results, seconds, tz: isTz(raw.tz) ? raw.tz : "UTC" };
  if (mode === "test") {
    const total = clamp(Math.round(Number(raw.total) || 0), 0, 1000);
    out.total = total;
    out.score = clamp(Math.round(Number(raw.score) || 0), 0, total);
  }
  if (mode === "match") out.match_seconds = clamp(Math.round(Number(raw.match_seconds) || 0), 0, 3600);
  return { ok: true, value: out };
}

/** Applies a session's answers to cards (in place copies). Unknown cards are skipped. */
export function applyResults(cards: Map<string, Card>, results: Result[]): { touched: Set<string>; mature: number; matureCorrect: number; correct: number; fresh: number; reviews: number; freshIds: string[] } {
  const touched = new Set<string>();
  let mature = 0, matureCorrect = 0, correct = 0, fresh = 0, reviews = 0;
  const freshIds: string[] = [];
  for (const r of results) {
    const c = cards.get(r.card_id);
    if (!c) continue;
    const useRev = r.dir === 1 && c.type === "reversible" && c.srs2;
    const prev = useRev ? c.srs2! : c.srs;
    if (prev.state === NEW) {
      fresh++;
      freshIds.push(`${c.id}:${r.dir}`);
    } else if (prev.state === REVIEW) {
      reviews++;
      mature++;
      if (r.rating > 1) matureCorrect++;
    }
    if (r.rating > 1) correct++;
    const next = review(prev, r.rating, r.at);
    const copy: Card = { ...c, ...(useRev ? { srs2: next } : { srs: next }) };
    cards.set(c.id, copy);
    touched.add(c.id);
  }
  return { touched, mature, matureCorrect, correct, fresh, reviews, freshIds };
}

// ---------------------------------------------------------------- stats
export function streak(days: Record<string, DayStat>, today: string): { current: number; best: number } {
  const active = (d: string) => (days[d]?.studied || 0) + (days[d]?.reviews || 0) > 0;
  let current = 0;
  // Today not studied yet doesn't break the streak (it counts from yesterday).
  let d = active(today) ? today : addDaysYmd(today, -1);
  while (active(d)) {
    current++;
    d = addDaysYmd(d, -1);
  }
  let best = 0, run = 0, prev = "";
  for (const k of Object.keys(days).filter(active).sort()) {
    run = prev && addDaysYmd(prev, 1) === k ? run + 1 : 1;
    best = Math.max(best, run);
    prev = k;
  }
  return { current, best: Math.max(best, current) };
}
/** Retention over the last `n` days: share of review-state answers that weren't "Again". null = not enough data. */
export function retention(days: Record<string, DayStat>, today: string, n = 30): number | null {
  let tot = 0, ok = 0;
  for (let i = 0; i < n; i++) {
    const s = days[addDaysYmd(today, -i)];
    if (!s) continue;
    tot += s.mature_reviews || 0;
    ok += s.mature_correct || 0;
  }
  return tot ? Math.round((ok / tot) * 100) : null;
}
/** Items due on each of the next 7 days (index 0 = today, includes overdue). */
export function forecast(dueTimes: number[], now: number, tz: string, n = 7): number[] {
  const today = dayKey(now, tz);
  const out = new Array(n).fill(0);
  for (const t of dueTimes) {
    const k = t <= now ? today : dayKey(t, tz);
    const i = daysBetween(today, k);
    if (i >= 0 && i < n) out[i]++;
  }
  return out;
}
/** Heatmap cells for the last `weeks` weeks, oldest first, aligned so each column is one week (Mon→Sun). */
export function heatmap(days: Record<string, DayStat>, today: string, weeks = 26): { day: string; n: number; level: 0 | 1 | 2 | 3 | 4 }[] {
  const dow = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7; // 0 = Monday
  const start = addDaysYmd(today, -(weeks - 1) * 7 - dow);
  const total = (weeks - 1) * 7 + dow + 1;
  const cells: { day: string; n: number; level: 0 | 1 | 2 | 3 | 4 }[] = [];
  for (let i = 0; i < total; i++) {
    const k = addDaysYmd(start, i);
    const s = days[k];
    const n = s ? (s.reviews || 0) + (s.studied && !s.reviews ? 1 : 0) : 0;
    const level = n === 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : n < 80 ? 3 : 4;
    cells.push({ day: k, n, level });
  }
  return cells;
}
export function emptyDay(): DayStat {
  return { reviews: 0, correct: 0, new: 0, seconds: 0, studied: 0, mature_reviews: 0, mature_correct: 0 };
}
/** Drops the oldest days beyond DAYS_KEPT. */
export function trimDays(days: Record<string, DayStat>): Record<string, DayStat> {
  const keys = Object.keys(days).filter(isYmd).sort();
  const keep = keys.slice(-DAYS_KEPT);
  const out: Record<string, DayStat> = {};
  for (const k of keep) out[k] = days[k];
  return out;
}
/** 📚 Phase 3: adds today to a deck's studied days (sorted, last STUDIED_DAYS_KEPT). */
export function addStudiedDay(list: string[] | undefined, day: string): string[] {
  return [...new Set([...(list || []), day])].filter(isYmd).sort().slice(-STUDIED_DAYS_KEPT);
}
export function examCountdown(exam: string, today: string): number | null {
  if (!isYmd(exam)) return null;
  const n = daysBetween(today, exam);
  return n < 0 ? null : n;
}

// ---------------------------------------------------------------- CSV / TSV
/** RFC 4180-ish parser. Delimiter auto-detected (tab, semicolon or comma) from the first line. */
export function parseDelimited(text: string, delim?: string): string[][] {
  const src = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const first = src.split("\n", 1)[0] || "";
  const d = delim || (first.includes("\t") ? "\t" : (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += ch;
    } else if (ch === '"' && field === "") q = true;
    else if (ch === d) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export interface ImportResult {
  cards: CardInput[];
  skipped: number;
  header: boolean;
}
const HEADER_WORDS = /^(front|question|term|word|прав|въпрос|recto|question|вопрос|лицевая)/i;
/**
 * Columns: front, back, [type], [choices separated by |]. A header row ("front,back…") is skipped.
 * Type column accepts basic / reversible / cloze / mc / typed. Rows with {{c1::…}} become cloze automatically.
 */
export function importCards(text: string): ImportResult {
  const rows = parseDelimited(text);
  let header = false;
  if (rows.length && HEADER_WORDS.test((rows[0][0] || "").trim()) && /^(back|answer|definition|meaning|отговор|обратна|verso|réponse|ответ|оборот)/i.test((rows[0][1] || "").trim())) {
    rows.shift();
    header = true;
  }
  const cards: CardInput[] = [];
  let skipped = 0;
  for (const r of rows) {
    const [front = "", back = "", typeRaw = "", choices = ""] = r;
    let type: CardType = isCardType(typeRaw.trim().toLowerCase()) ? (typeRaw.trim().toLowerCase() as CardType) : "basic";
    if (!typeRaw.trim() && clozeIds(front).length) type = "cloze";
    const c = cleanCard({ type, front, back, options: choices ? choices.split("|") : undefined });
    if (c.ok) cards.push(c.value);
    else skipped++;
  }
  return { cards, skipped, header };
}
const csvCell = (s: string) => {
  // Cells starting with = + - @ are prefixed with ' so spreadsheets don't run them as formulas.
  const v = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
export function exportCsv(cards: Card[]): string {
  const lines = [["front", "back", "type", "choices"].join(",")];
  for (const c of cards) lines.push([c.front, c.back, c.type, (c.options || []).join("|")].map(csvCell).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- tiny math renderer ($…$ → HTML)
// No KaTeX (keeps the bundle and Cloudflare deploy light): common school LaTeX becomes Unicode + <sup>/<sub>
// and stacked fractions. Output is sanitised by DOMPurify where it's used.
const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", sim: "∼", propto: "∝",
  infty: "∞", int: "∫", iint: "∬", oint: "∮", sum: "∑", prod: "∏", partial: "∂", nabla: "∇", to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒", Leftarrow: "⇐", leftrightarrow: "↔", Leftrightarrow: "⇔", implies: "⇒", iff: "⇔",
  in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", supset: "⊃", cup: "∪", cap: "∩", emptyset: "∅", forall: "∀", exists: "∃", neg: "¬", land: "∧", lor: "∨", angle: "∠", perp: "⊥", parallel: "∥", degree: "°", circ: "∘",
  sin: "sin", cos: "cos", tan: "tan", log: "log", ln: "ln", lim: "lim", exp: "exp", min: "min", max: "max",
  ldots: "…", cdots: "⋯", dots: "…", quad: " ", qquad: "  ", ",": " ", ";": " ", "!": "", " ": " ", left: "", right: "", displaystyle: "",
  mathbb: "", R: "ℝ", N: "ℕ", Z: "ℤ", Q: "ℚ", C: "ℂ",
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function group(src: string, i: number): [string, number] {
  // returns [content, nextIndex] for {…} or a single token at i
  while (src[i] === " ") i++;
  if (src[i] === "{") {
    let depth = 1, j = i + 1;
    while (j < src.length && depth) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}") depth--;
      j++;
    }
    return [src.slice(i + 1, j - 1), j];
  }
  if (src[i] === "\\") {
    const m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
    if (m) return [m[0], i + m[0].length];
  }
  return [src[i] || "", i + 1];
}
export function mathToHtml(tex: string): string {
  let out = "";
  let i = 0;
  const s = String(tex || "");
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\") {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      const name = m ? m[1] : "";
      i += m ? m[0].length : 1;
      if (name === "frac" || name === "dfrac" || name === "tfrac") {
        const [a, j] = group(s, i);
        const [b, k] = group(s, j);
        i = k;
        out += `<span class="mfrac"><span class="mnum">${mathToHtml(a)}</span><span class="mden">${mathToHtml(b)}</span></span>`;
      } else if (name === "sqrt") {
        let idx = "";
        if (s[i] === "[") {
          const e = s.indexOf("]", i);
          idx = s.slice(i + 1, e);
          i = e + 1;
        }
        const [a, j] = group(s, i);
        i = j;
        out += `${idx ? `<sup>${mathToHtml(idx)}</sup>` : ""}√<span class="msqrt">${mathToHtml(a)}</span>`;
      } else if (name === "text" || name === "mathrm" || name === "textbf" || name === "mathbf" || name === "operatorname") {
        const [a, j] = group(s, i);
        i = j;
        out += name.includes("bf") ? `<b>${esc(a)}</b>` : esc(a);
      } else if (name === "vec" || name === "overline" || name === "bar" || name === "hat") {
        const [a, j] = group(s, i);
        i = j;
        out += `<span class="mover">${mathToHtml(a)}</span>${name === "vec" ? "⃗" : name === "hat" ? "̂" : ""}`;
      } else if (name === "mathbb") {
        const [a, j] = group(s, i);
        i = j;
        out += SYMBOLS[a] || esc(a);
      } else if (name in SYMBOLS) out += SYMBOLS[name];
      else if (name === "{" || name === "}" || name === "%" || name === "$" || name === "#" || name === "&" || name === "_") out += esc(name);
      else out += esc("\\" + name);
    } else if (ch === "^" || ch === "_") {
      const [a, j] = group(s, i + 1);
      i = j;
      const tag = ch === "^" ? "sup" : "sub";
      out += `<${tag}>${mathToHtml(a)}</${tag}>`;
    } else if (ch === "{" || ch === "}") i++;
    else {
      out += esc(ch);
      i++;
    }
  }
  return out;
}
/** Replaces $…$, $$…$$, \(…\) and \[…\] in already-HTML text with rendered math. */
export function renderMathIn(html: string): string {
  const unescape = (x: string) => x.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  return html
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, x) => `<span class="math block">${mathToHtml(unescape(x))}</span>`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, x) => `<span class="math block">${mathToHtml(unescape(x))}</span>`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, x) => `<span class="math">${mathToHtml(unescape(x))}</span>`)
    .replace(/(^|[^\\$\w])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\w)/g, (_m, pre, x) => `${pre}<span class="math">${mathToHtml(unescape(x))}</span>`);
}

// ---------------------------------------------------------------- reading a deck doc
export function readDeck(id: string, x: any): Deck {
  const st = x?.stats || {};
  return {
    id,
    name: String(x?.name || "Deck"),
    emoji: String(x?.emoji || "📚"),
    color: isColor(x?.color) ? x.color : DECK_COLORS[0],
    subject: String(x?.subject || ""),
    exam_date: isYmd(x?.exam_date) ? x.exam_date : "",
    new_per_day: Number.isFinite(Number(x?.new_per_day)) ? Number(x.new_per_day) : DEFAULT_NEW_PER_DAY,
    reviews_per_day: Number.isFinite(Number(x?.reviews_per_day)) ? Number(x.reviews_per_day) : DEFAULT_REVIEWS_PER_DAY,
    card_count: Number(x?.card_count) || 0,
    chunk_ids: Array.isArray(x?.chunk_ids) ? x.chunk_ids.map(String) : [],
    today: x?.today && isYmd(x.today.day) ? { day: x.today.day, new: Number(x.today.new) || 0, reviews: Number(x.today.reviews) || 0 } : { day: "", new: 0, reviews: 0 },
    tests: Array.isArray(x?.tests) ? x.tests.map((t: any) => ({ at: Number(t.at) || 0, score: Number(t.score) || 0, total: Number(t.total) || 0, seconds: Number(t.seconds) || 0 })) : [],
    match_best: Number(x?.match_best) || 0,
    calendar_event_id: x?.calendar_event_id ? String(x.calendar_event_id) : null,
    automation_ids: Array.isArray(x?.automation_ids) ? x.automation_ids.map(String) : [],
    exam_tz: isTz(x?.exam_tz) ? x.exam_tz : "",
    studied_days: Array.isArray(x?.studied_days) ? x.studied_days.filter(isYmd).slice(-STUDIED_DAYS_KEPT) : [],
    stats: {
      new: Number(st.new) || 0,
      learning: Number(st.learning) || 0,
      review: Number(st.review) || 0,
      mastered: Number(st.mastered) || 0,
      due_at: Array.isArray(st.due_at) ? st.due_at.map(Number).filter(Number.isFinite) : [],
    },
  };
}
export function readMeta(x: any): StudyMeta {
  const days: Record<string, DayStat> = {};
  if (x?.days && typeof x.days === "object")
    for (const [k, v] of Object.entries<any>(x.days))
      if (isYmd(k))
        days[k] = {
          reviews: Number(v?.reviews) || 0,
          correct: Number(v?.correct) || 0,
          new: Number(v?.new) || 0,
          seconds: Number(v?.seconds) || 0,
          studied: Number(v?.studied) || 0,
          mature_reviews: Number(v?.mature_reviews) || 0,
          mature_correct: Number(v?.mature_correct) || 0,
        };
  return { deck_count: Number(x?.deck_count) || 0, total_cards: Number(x?.total_cards) || 0, days };
}
