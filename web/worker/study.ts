// 📚 Study Hub API (Phase 1). Signed-in only; auth + moderation are checked in index.ts first.
// Not behind the Hash Pass (it's study material, not private money/notes). Phase 2: Rosen's chat sees deck names and
// due/new counts (study talk only) and "quiz me on <deck>" builds a quiz from the cards — see worker/studygen.ts.
//
//   GET    /api/study                         → { meta, decks, limits, pro }          (no cards: cheap)
//   POST   /api/study/decks          {deck}   → { deck }                              deck limit
//   GET    /api/study/decks/:id               → { deck, cards }                       1 + chunks reads
//   PATCH  /api/study/decks/:id      {…}      → { deck }
//   DELETE /api/study/decks/:id               → { ok }
//   POST   /api/study/decks/:id/cards {cards} → { deck, added }                       card limit (≤ 200 per call)
//   PATCH  /api/study/decks/:id/cards/:cid {card} → { deck, card }
//   POST   /api/study/decks/:id/cards/delete {ids} → { deck, removed }
//   POST   /api/study/decks/:id/reset {ids?}  → { deck }                               progress back to New
//   POST   /api/study/decks/:id/session {mode, results, seconds, tz, …} → { deck, meta } one atomic write at the end
//
// Limits (src/study.ts): Free 10 decks / 1,000 cards, Pro 50 / 10,000. Losing Pro never deletes anything:
// studying, editing and deleting keep working; only creating decks / adding cards over the limit is blocked.
import { Firestore, serverTime, toFields, type Doc } from "./firestore";
import { clearEventLinkForDeck } from "./studyplan"; // 📚 Phase 3
import {
  ADD_BATCH_MAX,
  addStudiedDay,
  SCHEDULED_MODES,
  TESTS_KEPT,
  applyResults,
  chunkCards,
  cleanCard,
  cleanDeck,
  cleanSession,
  dayKey,
  deckStats,
  emptyDay,
  makeCard,
  newSrs,
  placeCards,
  readCard,
  readDeck,
  readMeta,
  studyLimitsFor,
  todayCounters,
  trimDays,
  type Card,
  type CardInput,
  type Deck,
  type StudyMeta,
} from "../src/study";

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error: message, ...extra } });

const decksCol = (uid: string) => `users/${uid}/study_decks`;
const deckPath = (uid: string, id: string) => `${decksCol(uid)}/${id}`;
const chunkPath = (uid: string, id: string, c: string) => `${deckPath(uid, id)}/chunks/${c}`;
const metaPath = (uid: string) => `users/${uid}/study_meta/main`;
const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v);

/** A card as stored: no undefined fields (Firestore would turn them into nulls). */
function storeCard(c: Card): Record<string, any> {
  const o: Record<string, any> = { id: c.id, type: c.type, front: c.front, back: c.back, srs: c.srs, created: c.created };
  if (c.options) o.options = c.options;
  if (c.srs2) o.srs2 = c.srs2;
  return o;
}
/** Deck fields written to Firestore (everything except id). */
function deckFields(d: Deck): Record<string, any> {
  const { id: _id, ...rest } = d;
  void _id;
  return rest;
}

async function loadMeta(db: Firestore, uid: string): Promise<{ doc: Doc | null; meta: StudyMeta }> {
  const doc = await db.get(metaPath(uid));
  return { doc, meta: readMeta(doc?.data) };
}
async function loadDeck(db: Firestore, uid: string, id: string): Promise<{ doc: Doc; deck: Deck } | null> {
  const doc = await db.get(deckPath(uid, id));
  return doc ? { doc, deck: readDeck(id, doc.data) } : null;
}
async function loadChunks(db: Firestore, uid: string, deck: Deck): Promise<{ id: string; cards: Card[]; doc: Doc | null }[]> {
  const docs = await Promise.all(deck.chunk_ids.map((c) => db.get(chunkPath(uid, deck.id, c))));
  return deck.chunk_ids.map((c, i) => ({
    id: c,
    doc: docs[i],
    cards: ((docs[i]?.data.cards as any[]) || []).map(readCard).filter((x): x is Card => !!x),
  }));
}
const pre = (doc: Doc | null) => (doc?.updateTime ? { updateTime: doc.updateTime } : { exists: false });
const metaWrite = (db: Firestore, uid: string, doc: Doc | null, meta: StudyMeta) => ({
  update: { name: db.docName(metaPath(uid)), fields: toFields({ deck_count: meta.deck_count, total_cards: meta.total_cards, days: trimDays(meta.days) as any }) },
  currentDocument: pre(doc),
  updateTransforms: [serverTime("updated_at")],
});
const deckWrite = (db: Firestore, uid: string, doc: Doc | null, deck: Deck) => ({
  update: { name: db.docName(deckPath(uid, deck.id)), fields: toFields(deckFields(deck)) },
  currentDocument: pre(doc),
  updateTransforms: [serverTime("updated_at")],
});
const chunkWrite = (db: Firestore, uid: string, deckId: string, id: string, cards: Card[]) =>
  cards.length
    ? { update: { name: db.docName(chunkPath(uid, deckId, id)), fields: toFields({ cards: cards.map(storeCard) }) } }
    : { delete: db.docName(chunkPath(uid, deckId, id)) };

/** Firestore said someone else changed the same doc in between (two tabs). */
const isConflict = (e: unknown) => /\((400|409)\)/.test(String(e)) && /FAILED_PRECONDITION|ABORTED|ALREADY_EXISTS|updateTime|precondition|exists/i.test(String(e));
async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isConflict(e)) throw e;
    return fn(); // one retry with fresh reads
  }
}

export async function handleStudy(db: Firestore, uid: string, method: string, path: string, body: any, pro: boolean, now = Date.now()): Promise<Reply> {
  const limits = studyLimitsFor(pro);

  // ------------------------------------------------ hub
  if (path === "" && method === "GET") {
    const [{ doc: mdoc, meta }, docs] = await Promise.all([loadMeta(db, uid), db.query(`users/${uid}`, "study_decks", { limit: 200 })]);
    const decks = docs.map((d) => readDeck(d.id, d.data)).sort((a, b) => a.name.localeCompare(b.name));
    // Self-heal the counters (they decide the limits) from the decks themselves.
    const deck_count = decks.length;
    const total_cards = decks.reduce((a, d) => a + d.card_count, 0);
    if (deck_count !== meta.deck_count || total_cards !== meta.total_cards) {
      meta.deck_count = deck_count;
      meta.total_cards = total_cards;
      await db.commit([metaWrite(db, uid, mdoc, meta)]).catch((e) => console.error("study meta heal failed", String(e).slice(0, 200)));
    }
    return ok({ meta, decks, limits, pro });
  }

  // ------------------------------------------------ create deck
  if (path === "/decks" && method === "POST") {
    const c = cleanDeck(body?.deck);
    if (!c.ok) return no(c.message);
    return retrying(async () => {
      const { doc: mdoc, meta } = await loadMeta(db, uid);
      if (meta.deck_count >= limits.decks)
        return no(pro ? `You can have up to ${limits.decks} decks.` : `Free accounts can have up to ${limits.decks} decks.`, 403, { limit: "decks", pro: !pro });
      const id = db.newId();
      const deck = readDeck(id, { ...c.value, card_count: 0, chunk_ids: [], stats: deckStats([]) });
      meta.deck_count++;
      await db.commit([
        { ...deckWrite(db, uid, null, deck), updateTransforms: [serverTime("created_at"), serverTime("updated_at")] },
        metaWrite(db, uid, mdoc, meta),
      ]);
      return ok({ deck });
    });
  }

  const m = path.match(/^\/decks\/([^/]+)(\/.*)?$/);
  if (!m || !isId(m[1])) return no("Not found", 404);
  const deckId = m[1];
  const sub = m[2] || "";

  // ------------------------------------------------ read one deck with its cards
  if (sub === "" && method === "GET") {
    const d = await loadDeck(db, uid, deckId);
    if (!d) return no("That deck no longer exists.", 404);
    const chunks = await loadChunks(db, uid, d.deck);
    return ok({ deck: d.deck, cards: chunks.flatMap((c) => c.cards) });
  }

  // ------------------------------------------------ edit deck settings
  if (sub === "" && method === "PATCH") {
    const c = cleanDeck(body?.deck, true);
    if (!c.ok) return no(c.message);
    return retrying(async () => {
      const d = await loadDeck(db, uid, deckId);
      if (!d) return no("That deck no longer exists.", 404);
      // 📚 Phase 3: a deck linked to a 📝 Test event takes its exam date from the event (move the event, or unlink first).
      if (d.deck.calendar_event_id && "exam_date" in c.value && c.value.exam_date !== d.deck.exam_date)
        return no("This deck's exam date comes from its 📝 calendar event — move the event, or unlink it first.", 409, { linked: true });
      const deck = { ...d.deck, ...c.value };
      await db.commit([deckWrite(db, uid, d.doc, deck)]);
      return ok({ deck });
    });
  }

  // ------------------------------------------------ delete deck (and its chunks)
  if (sub === "" && method === "DELETE") {
    return retrying(async () => {
      const d = await loadDeck(db, uid, deckId);
      if (!d) return ok({ ok: true });
      const { doc: mdoc, meta } = await loadMeta(db, uid);
      meta.deck_count = Math.max(0, meta.deck_count - 1);
      meta.total_cards = Math.max(0, meta.total_cards - d.deck.card_count);
      await db.commit([
        ...d.deck.chunk_ids.map((c) => ({ delete: db.docName(chunkPath(uid, deckId, c)) })),
        { delete: db.docName(deckPath(uid, deckId)), currentDocument: { updateTime: d.doc.updateTime } },
        metaWrite(db, uid, mdoc, meta),
      ]);
      // 📚 Phase 4: a shared deck stops being shared (recipients' own copies stay theirs).
      await db.commit([{ delete: db.docName(`deck_shares/${uid}_${deckId}`) }]).catch(() => {});
      // 📚 Phase 3: the 📝 event stays, but forgets this deck.
      await clearEventLinkForDeck(db, uid, d.deck.calendar_event_id, deckId).catch(() => {});
      return ok({ ok: true });
    });
  }

  // ------------------------------------------------ add cards (also used by CSV import, ≤ 200 per call)
  if (sub === "/cards" && method === "POST") {
    const raw = Array.isArray(body?.cards) ? body.cards : [];
    if (!raw.length) return no("Add at least one card.");
    if (raw.length > ADD_BATCH_MAX) return no(`Add up to ${ADD_BATCH_MAX} cards at a time.`);
    const inputs: CardInput[] = [];
    for (const r of raw) {
      const c = cleanCard(r);
      if (!c.ok) return no(c.message);
      inputs.push(c.value);
    }
    return retrying(async () => {
      const d = await loadDeck(db, uid, deckId);
      if (!d) return no("That deck no longer exists.", 404);
      const { doc: mdoc, meta } = await loadMeta(db, uid);
      if (meta.total_cards + inputs.length > limits.cards) {
        const left = Math.max(0, limits.cards - meta.total_cards);
        return no(
          pro ? `You can have up to ${limits.cards} cards (${left} left).` : `Free accounts can have up to ${limits.cards} cards (${left} left).`,
          403,
          { limit: "cards", left, pro: !pro },
        );
      }
      const chunks = await loadChunks(db, uid, d.deck);
      const added = inputs.map((x, i) => makeCard(x, db.newId(), now + i)); // +i keeps import order for new cards
      const placed = placeCards(chunks, added, () => db.newId());
      const all = placed.flatMap((c) => c.cards);
      const deck: Deck = { ...d.deck, chunk_ids: placed.map((c) => c.id), card_count: all.length, stats: deckStats(all, now) };
      meta.total_cards += added.length;
      await db.commit([
        ...placed.filter((c) => c.changed).map((c) => chunkWrite(db, uid, deckId, c.id, c.cards)),
        deckWrite(db, uid, d.doc, deck),
        metaWrite(db, uid, mdoc, meta),
      ]);
      return ok({ deck, added });
    });
  }

  // ------------------------------------------------ edit one card
  const cm = sub.match(/^\/cards\/([^/]+)$/);
  if (cm && method === "PATCH") {
    if (!isId(cm[1])) return no("Not found", 404);
    const c = cleanCard(body?.card);
    if (!c.ok) return no(c.message);
    return retrying(async () => {
      const d = await loadDeck(db, uid, deckId);
      if (!d) return no("That deck no longer exists.", 404);
      const chunks = await loadChunks(db, uid, d.deck);
      const ch = chunks.find((x) => x.cards.some((k) => k.id === cm[1]));
      if (!ch) return no("That card no longer exists.", 404);
      const i = ch.cards.findIndex((k) => k.id === cm[1]);
      const old = ch.cards[i];
      // Progress is kept when you fix a typo; changing the card type starts it again.
      const card: Card = old.type === c.value.type ? { ...old, ...c.value } : makeCard(c.value, old.id, old.created);
      if (card.type !== "mc") delete card.options;
      if (card.type === "reversible" && !card.srs2) card.srs2 = newSrs(now);
      if (card.type !== "reversible") delete card.srs2;
      ch.cards[i] = card;
      const all = chunks.flatMap((x) => x.cards);
      const deck: Deck = { ...d.deck, stats: deckStats(all, now) };
      await db.commit([chunkWrite(db, uid, deckId, ch.id, ch.cards), deckWrite(db, uid, d.doc, deck)]);
      return ok({ deck, card });
    });
  }

  // ------------------------------------------------ delete cards / reset progress
  if ((sub === "/cards/delete" || sub === "/reset") && method === "POST") {
    const ids: string[] | null = Array.isArray(body?.ids) ? body.ids.filter(isId).slice(0, 10_000) : null;
    if (sub === "/cards/delete" && !ids?.length) return no("Pick at least one card.");
    return retrying(async () => {
      const d = await loadDeck(db, uid, deckId);
      if (!d) return no("That deck no longer exists.", 404);
      const chunks = await loadChunks(db, uid, d.deck);
      const pick = ids ? new Set(ids) : null; // reset with no ids = the whole deck
      let removed = 0;
      const writes: any[] = [];
      for (const ch of chunks) {
        const before = ch.cards.length;
        if (sub === "/cards/delete") ch.cards = ch.cards.filter((k) => !pick!.has(k.id));
        else ch.cards = ch.cards.map((k) => (!pick || pick.has(k.id) ? { ...k, srs: newSrs(now), ...(k.srs2 ? { srs2: newSrs(now) } : {}) } : k));
        const changed = sub === "/reset" ? ch.cards.some((k) => !pick || pick.has(k.id)) : ch.cards.length !== before;
        removed += before - ch.cards.length;
        if (changed) writes.push(chunkWrite(db, uid, deckId, ch.id, ch.cards));
      }
      const kept = chunks.filter((c) => c.cards.length);
      const all = kept.flatMap((c) => c.cards);
      const deck: Deck = { ...d.deck, chunk_ids: kept.map((c) => c.id), card_count: all.length, stats: deckStats(all, now) };
      writes.push(deckWrite(db, uid, d.doc, deck));
      if (removed) {
        const { doc: mdoc, meta } = await loadMeta(db, uid);
        meta.total_cards = Math.max(0, meta.total_cards - removed);
        writes.push(metaWrite(db, uid, mdoc, meta));
      }
      await db.commit(writes);
      return ok({ deck, removed });
    });
  }

  // ------------------------------------------------ save a study session (one write at the end)
  if (sub === "/session" && method === "POST") {
    const c = cleanSession(body, now);
    if (!c.ok) return no(c.message);
    const s = c.value;
    return retrying(async () => {
      const d = await loadDeck(db, uid, deckId);
      if (!d) return no("That deck no longer exists.", 404);
      const { doc: mdoc, meta } = await loadMeta(db, uid);
      const day = dayKey(now, s.tz);
      const stat = { ...emptyDay(), ...(meta.days[day] || {}) };
      stat.studied++;
      stat.seconds += s.seconds;
      // 📚 Phase 3: any session counts as "studied today" for this deck (✓ on its calendar study blocks).
      let deck: Deck = { ...d.deck, studied_days: addStudiedDay(d.deck.studied_days, day) };
      const writes: any[] = [];
      if (SCHEDULED_MODES.includes(s.mode) && s.results.length) {
        const chunks = await loadChunks(db, uid, d.deck);
        const byId = new Map<string, Card>();
        const where = new Map<string, number>();
        chunks.forEach((ch, i) => ch.cards.forEach((k) => (byId.set(k.id, k), where.set(k.id, i))));
        const r = applyResults(byId, s.results);
        const dirty = new Set<number>();
        for (const id of r.touched) {
          const i = where.get(id)!;
          const ch = chunks[i];
          ch.cards = ch.cards.map((k) => (k.id === id ? byId.get(id)! : k));
          dirty.add(i);
        }
        for (const i of dirty) writes.push(chunkWrite(db, uid, deckId, chunks[i].id, chunks[i].cards));
        const tc = todayCounters(d.deck, day);
        deck.today = { day, new: tc.new + r.fresh, reviews: tc.reviews + r.reviews };
        deck.stats = deckStats(chunks.flatMap((x) => x.cards), now);
        stat.reviews += s.results.length;
        stat.correct += r.correct;
        stat.new += r.fresh;
        stat.mature_reviews = (stat.mature_reviews || 0) + r.mature;
        stat.mature_correct = (stat.mature_correct || 0) + r.matureCorrect;
      }
      if (s.mode === "test" && s.total) deck.tests = [...deck.tests, { at: now, score: s.score || 0, total: s.total, seconds: s.seconds }].slice(-TESTS_KEPT);
      if (s.mode === "match" && s.match_seconds) deck.match_best = deck.match_best ? Math.min(deck.match_best, s.match_seconds) : s.match_seconds;
      meta.days = { ...meta.days, [day]: stat };
      writes.push(deckWrite(db, uid, d.doc, deck), metaWrite(db, uid, mdoc, meta));
      await db.commit(writes);
      return ok({ deck, meta: { ...meta, days: trimDays(meta.days) } });
    });
  }

  return no("Not found", 404);
}

export const _test = { storeCard, chunkCards, isConflict };


/**
 * 📚 Phase 4 deck sharing: "Copy to my decks". Copies a deck someone shared with `uid` into uid's own decks with FRESH
 * progress (every card New). The recipient's own deck / card limits apply. One commit (deck + chunks + meta).
 */
export async function copyDeckInto(db: Firestore, uid: string, pro: boolean, ownerUid: string, srcDeckId: string, now = Date.now()): Promise<Reply> {
  const limits = studyLimitsFor(pro);
  const src = await loadDeck(db, ownerUid, srcDeckId);
  if (!src) return no("That deck no longer exists.", 404);
  const srcCards = (await loadChunks(db, ownerUid, src.deck)).flatMap((c) => c.cards);
  return retrying(async () => {
    const { doc: mdoc, meta } = await loadMeta(db, uid);
    if (meta.deck_count >= limits.decks)
      return no(pro ? `You can have up to ${limits.decks} decks.` : `Free accounts can have up to ${limits.decks} decks.`, 403, { limit: "decks", pro: !pro });
    if (meta.total_cards + srcCards.length > limits.cards) {
      const left = Math.max(0, limits.cards - meta.total_cards);
      return no(pro ? `You can have up to ${limits.cards} cards (${left} left).` : `Free accounts can have up to ${limits.cards} cards (${left} left).`, 403, { limit: "cards", left, pro: !pro });
    }
    const cards = srcCards.map((c, i) => makeCard({ type: c.type, front: c.front, back: c.back, ...(c.options ? { options: c.options } : {}) } as CardInput, db.newId(), now + i));
    const groups = chunkCards(cards);
    const chunkIds = groups.map(() => db.newId());
    const id = db.newId();
    const s = src.deck;
    const deck = readDeck(id, {
      name: s.name,
      emoji: s.emoji,
      color: s.color,
      subject: s.subject,
      exam_date: "", // the exam belongs to the owner's calendar, not the copy
      new_per_day: s.new_per_day,
      reviews_per_day: s.reviews_per_day,
      card_count: cards.length,
      chunk_ids: chunkIds,
      stats: deckStats(cards, now),
    });
    meta.deck_count++;
    meta.total_cards += cards.length;
    await db.commit([
      ...groups.map((g, i) => chunkWrite(db, uid, id, chunkIds[i], g)),
      { ...deckWrite(db, uid, null, deck), updateTransforms: [serverTime("created_at"), serverTime("updated_at")] },
      metaWrite(db, uid, mdoc, meta),
    ]);
    return ok({ deck });
  });
}

/** 📚 Phase 4 deck sharing: a read-only look at a shared deck (cards without anyone's progress). */
export async function sharedDeckView(db: Firestore, ownerUid: string, deckId: string): Promise<Reply> {
  const src = await loadDeck(db, ownerUid, deckId);
  if (!src) return no("That deck no longer exists.", 404);
  const cards = (await loadChunks(db, ownerUid, src.deck)).flatMap((c) => c.cards).map((c) => ({ id: c.id, type: c.type, front: c.front, back: c.back, ...(c.options ? { options: c.options } : {}) }));
  const d = src.deck;
  return ok({ deck: { name: d.name, emoji: d.emoji, color: d.color, subject: d.subject, card_count: d.card_count }, cards });
}
