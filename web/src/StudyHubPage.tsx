// 📚 Study Hub (Phase 1) — decks, cards, spaced repetition, Test/Match, stats, CSV import/export.
// Lazy-loaded page. Guests get a demo deck in the browser only (nothing is saved).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { DeckCalendarRow, StudyPlannerModal, linkDeckToEvent, loadStudyPlans, removeStudyPlan, takeStudyOpen, type StudyPlanInfo } from "./StudyPlanner"; // 📚 Phase 3
import { api, ApiError } from "./api";
import { DeckAutomationsRow, DeckShareRow, SharedWithMe } from "./StudyHubExtras"; // 📚 Phase 4
import { SettingsButton } from "./Settings";
import { getLang, useT } from "./i18n";
import { ProBadge, ProLock } from "./ProBits";
import {
  ADD_BATCH_MAX,
  DECK_COLORS,
  NEW,
  REVIEW,
  STUDY_FREE,
  STUDY_PRO,
  addDaysYmd,
  cardDue,
  cleanCard,
  dueLabel,
  dayKey,
  examCountdown,
  exportCsv,
  forecast,
  heatmap,
  importCards,
  itemsOf,
  masteryPct,
  nextDueAt,
  retention,
  sides,
  streak,
  todayCounters,
  totalItems,
  type Card,
  type CardInput,
  type CardType,
  type DueLabel,
  type Deck,
  type StudyLimits,
  type StudyMeta,
} from "./study";
import { cardHtml, demoDeck } from "./studyRender";
import { MakeCardsPanel } from "./StudyMakeCards";
import { takePendingMakeText } from "./studyHandoff"; // 🖼️ Canvas → ✨ Make cards
import { MatchGame, ReviewSession, TestSession, localTz, type Saver } from "./StudySession";

interface Hub {
  meta: StudyMeta;
  decks: Deck[];
  limits: StudyLimits;
  pro: boolean;
}
type View =
  | { kind: "hub" }
  | { kind: "deck"; id: string }
  | { kind: "study"; id: string; mode: "review" | "learn" | "cram" | "test" | "match" };

const emptyMeta = (): StudyMeta => ({ deck_count: 0, total_cards: 0, days: {} });

/** Due now / new available for a deck tile, from the deck's cached stats (no cards needed). */
export function dueSummary(deck: Deck, now: number, day: string): { due: number; fresh: number } {
  const tc = todayCounters(deck, day);
  const due = deck.stats.due_at.filter((x) => x <= now).length;
  const fresh = Math.max(0, Math.min(deck.stats.new, deck.new_per_day - tc.new));
  return { due: Math.min(due, Math.max(0, deck.reviews_per_day - tc.reviews) + deck.stats.learning), fresh };
}

/** Words for a DueLabel ("Due in 5 min", "Due 18:40", "Due 18 Dec"). `next` = the Review tile's "Next due …" line. */
export function dueText(l: DueLabel, t: (k: any, p?: any) => string, tp: (k: any, n: number, p?: any) => string, locale?: string, next = false): string {
  const time = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const date = (at: number) => new Date(at).toLocaleDateString(locale, { day: "numeric", month: "short" });
  if (l.kind === "new") return t("study.stateNew");
  if (l.kind === "now") return t("study.dueNow");
  if (l.kind === "mins") return next ? tp("study.nextDueIn", l.n) : tp("study.dueInMin", l.n);
  const when = l.kind === "time" ? time(l.at) : date(l.at);
  return next ? t("study.nextDueAt", { when }) : l.kind === "time" ? t("study.dueAt", { time: when }) : t("study.dueOn", { date: when });
}

function download(name: string, text: string) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, "_") || "deck"}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function StudyHubPage({ onBack, onMenu, guest = false }: { onBack: () => void; onMenu: () => void; guest?: boolean }) {
  const { t, tp } = useT();
  const tz = localTz();
  const [hub, setHub] = useState<Hub | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [view, setView] = useState<View>({ kind: "hub" });
  const [tab, setTab] = useState<"decks" | "stats">("decks");
  const [cards, setCards] = useState<Record<string, Card[]>>({});
  const [deckForm, setDeckForm] = useState<null | { deck: Deck | null }>(null);
  const [importing, setImporting] = useState<null | { deckId: string | null }>(null);
  const [making, setMaking] = useState<null | { deckId: string | null; text?: string }>(() => {
    // 🖼️ Canvas Phase 1: "✨ Make flashcards" in a Canvas opens ✨ Make cards with its text (signed-in only)
    const text = guest ? null : takePendingMakeText();
    return text ? { deckId: null, text } : null;
  }); // ✨ Phase 2
  const [notice, setNotice] = useState("");
  const [, setTick] = useState(0);

  const limitMsg = (e: any): string => {
    const d = e instanceof ApiError ? e.data : null;
    if (d?.limit === "decks") return t("study.limitDecks", { n: hub?.limits.decks || STUDY_FREE.decks });
    if (d?.limit === "cards") return t("study.limitCards", { n: hub?.limits.cards || STUDY_FREE.cards, left: d.left ?? 0 });
    return String(e?.message || t("common.somethingWrong"));
  };

  async function load() {
    setLoadErr(false);
    if (guest) {
      const demo = demoDeck(getLang());
      setHub({ meta: emptyMeta(), decks: [demo.deck], limits: STUDY_FREE, pro: false });
      setCards({ demo: demo.cards });
      return;
    }
    try {
      setHub(await api<Hub>("/api/study"));
    } catch {
      setLoadErr(true);
    }
  }
  useEffect(() => {
    load();
  }, []);
  // 📚 Phase 3: study plans in the calendar (signed-in only) + "▶️ Study now" from a calendar event.
  const [plans, setPlans] = useState<StudyPlanInfo[]>([]);
  const [planFor, setPlanFor] = useState<{ deckId: string; planId: string | null } | null>(null);
  const loadPlans = () => {
    if (!guest) loadStudyPlans().then((r) => setPlans(r.plans || [])).catch(() => {});
  };
  useEffect(loadPlans, []);
  useEffect(() => {
    if (!hub || guest) return;
    const want = takeStudyOpen();
    const d = want ? hub.decks.find((x) => x.id === want.deckId) : null;
    if (!d) return;
    const s = dueSummary(d, Date.now(), dayKey(Date.now(), tz));
    openDeck(d.id)
      .then(() => setView({ kind: "study", id: d.id, mode: s.due > 0 || s.fresh === 0 ? "review" : "learn" }))
      .catch(() => {
        setView({ kind: "deck", id: d.id });
        setNotice(t("study.loadFailed"));
      });
  }, [!!hub]);
  // A deck that was deleted (or never existed) → back to the hub.
  useEffect(() => {
    if (hub && view.kind !== "hub" && !hub.decks.some((d) => d.id === view.id)) setView({ kind: "hub" });
  }, [hub, view]);
  // Due counts move with the clock (learning steps are minutes).
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  async function openDeck(id: string, force = false) {
    if (!cards[id] || force) {
      if (guest) return;
      const r = await api<{ deck: Deck; cards: Card[] }>(`/api/study/decks/${id}`);
      setCards((c) => ({ ...c, [id]: r.cards }));
      replaceDeck(r.deck);
    }
  }
  const replaceDeck = (d: Deck) => setHub((h) => (h ? { ...h, decks: h.decks.some((x) => x.id === d.id) ? h.decks.map((x) => (x.id === d.id ? d : x)) : [...h.decks, d].sort((a, b) => a.name.localeCompare(b.name)) } : h));

  const deckOf = (id: string) => hub?.decks.find((d) => d.id === id) || null;
  const now = Date.now();
  const today = dayKey(now, tz);
  const totalCards = hub ? hub.decks.reduce((a, d) => a + d.card_count, 0) : 0;
  const overLimit = !!hub && !guest && (hub.decks.length > hub.limits.decks || totalCards > hub.limits.cards);

  const saver = (deckId: string): Saver | null =>
    guest
      ? null
      : async (a) => {
          const r = await api<{ deck: Deck; meta: StudyMeta }>(`/api/study/decks/${deckId}/session`, { method: "POST", body: JSON.stringify({ ...a, tz }) });
          replaceDeck(r.deck);
          setHub((h) => (h ? { ...h, meta: r.meta } : h));
        };

  // ------------------------------------------------------------------ ✨ Make cards (Phase 2)
  const makePanel = making && hub && (
    <MakeCardsPanel
      decks={hub.decks}
      deckId={making.deckId}
      initialText={making.text}
      guest={guest}
      cardsLeft={Math.max(0, hub.limits.cards - totalCards)}
      canCreateDeck={hub.decks.length < hub.limits.decks}
      onClose={() => setMaking(null)}
      onDone={(d, n) => {
        replaceDeck(d);
        setMaking(null);
        setNotice(tp("study.genSaved", n));
        openDeck(d.id, true).catch(() => {});
        setView({ kind: "deck", id: d.id });
      }}
    />
  );

  // ------------------------------------------------------------------ header
  const header = (
    <header className="topbar">
      <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
      <div className="topbar-title">
        <div className="title">{t("study.title")}</div>
        <div className="subtitle">{t("study.subtitle")}</div>
      </div>
      <SettingsButton />
      <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
    </header>
  );

  if (!hub) {
    return (
      <>
        {header}
        <div className="study-page">
          {loadErr ? (
            <div className="sh-panel">
              <p className="small">{t("study.loadFailed")}</p>
              <button type="button" className="btn" onClick={load}>{t("common.retry")}</button>
            </div>
          ) : (
            <div className="skeleton" />
          )}
        </div>
      </>
    );
  }

  // ------------------------------------------------------------------ study session
  if (view.kind === "study") {
    const deck = deckOf(view.id);
    const list = cards[view.id];
    if (!deck || !list) return <>{header}<div className="study-page"><div className="skeleton" /></div></>;
    const exit = (changed: boolean) => {
      setView({ kind: "deck", id: view.id });
      if (changed) openDeck(view.id, true).catch(() => {});
    };
    return (
      <>
        {header}
        <div className="study-page">
          <div className="sh-crumbs">
            <button type="button" className="link small" onClick={() => exit(true)}>{t("study.backToDecks")}</button>
            <span className="small muted">{`${deck.emoji} ${deck.name}`}</span>
          </div>
          {guest && <p className="small muted">{t("study.guestNoSave")}</p>}
          {view.mode === "test" ? (
            <TestSession deck={deck} cards={list} save={saver(deck.id)} onExit={exit} />
          ) : view.mode === "match" ? (
            <MatchGame deck={deck} cards={list} save={saver(deck.id)} onExit={exit} />
          ) : (
            <ReviewSession deck={deck} cards={list} mode={view.mode} day={today} save={saver(deck.id)} onExit={exit} />
          )}
        </div>
      </>
    );
  }

  // ------------------------------------------------------------------ one deck
  if (view.kind === "deck") {
    const deck = deckOf(view.id);
    if (!deck) return null; // the effect below sends us back to the hub
    return (
      <>
        {header}
        <div className="study-page">
          <DeckView
            deck={deck}
            cards={cards[deck.id]}
            guest={guest}
            pro={hub.pro}
            canAdd={guest ? false : totalCards < hub.limits.cards}
            cardsLeft={Math.max(0, hub.limits.cards - totalCards)}
            today={today}
            onLoad={() => openDeck(deck.id)}
            onBack={() => setView({ kind: "hub" })}
            onStudy={(mode) => setView({ kind: "study", id: deck.id, mode })}
            calendarRow={
              guest ? null : (
                <DeckCalendarRow
                  deck={deck}
                  plans={plans}
                  onPlan={(planId) => setPlanFor({ deckId: deck.id, planId })}
                  onRemovePlan={async (id) => {
                    const r = await removeStudyPlan(id);
                    setPlans((l) => l.filter((p) => p.id !== id));
                    setNotice(tp("studyplan.removed", (r.removed || []).length));
                  }}
                  onUnlink={async () => {
                    const r = await linkDeckToEvent(deck.id, null);
                    replaceDeck(r.deck);
                  }}
                />
              )
            }
            extraRow={
              guest ? null : (
                <>
                  <DeckAutomationsRow deck={deck} pro={hub.pro} />
                  <DeckShareRow deck={deck} />
                </>
              )
            }
            onSettings={() => setDeckForm({ deck })}
            onImport={() => setImporting({ deckId: deck.id })}
            onMake={() => setMaking({ deckId: deck.id })}
            onCards={(list, d) => {
              setCards((c) => ({ ...c, [deck.id]: list }));
              if (d) replaceDeck(d);
            }}
            onDeleted={() => {
              setHub((h) => (h ? { ...h, decks: h.decks.filter((x) => x.id !== deck.id) } : h));
              setView({ kind: "hub" });
            }}
            limitMsg={limitMsg}
          />
          {planFor && (
            <StudyPlannerModal
              deckId={planFor.deckId}
              planId={planFor.planId}
              onClose={() => setPlanFor(null)}
              onDone={(r) => {
                setPlanFor(null);
                loadPlans();
                setNotice(tp("studyplan.added", r.events.length));
              }}
            />
          )}
          {deckForm && (
            <DeckForm
              deck={deckForm.deck}
              onClose={() => setDeckForm(null)}
              onSaved={(d) => {
                replaceDeck(d);
                setDeckForm(null);
              }}
              limitMsg={limitMsg}
            />
          )}
          {importing && (
            <ImportPanel
              decks={hub.decks}
              deckId={importing.deckId}
              cardsLeft={Math.max(0, hub.limits.cards - totalCards)}
              canCreateDeck={hub.decks.length < hub.limits.decks}
              onClose={() => setImporting(null)}
              onDone={(d, n) => {
                replaceDeck(d);
                setImporting(null);
                setNotice(tp("study.imported", n));
                openDeck(d.id, true).catch(() => {});
              }}
              limitMsg={limitMsg}
            />
          )}
          {making && makePanel}
          {notice && <p className="small sh-ok" role="status">{notice}</p>}
        </div>
      </>
    );
  }

  // ------------------------------------------------------------------ hub
  return (
    <>
      {header}
      <div className="study-page">
        {guest && <p className="sh-guest small" role="note">{t("study.guestDemo")}</p>}
        <div className="sh-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "decks"} className={`sh-tab ${tab === "decks" ? "on" : ""}`} onClick={() => setTab("decks")}>{t("study.tabDecks")}</button>
          <button type="button" role="tab" aria-selected={tab === "stats"} className={`sh-tab ${tab === "stats" ? "on" : ""}`} onClick={() => setTab("stats")}>{t("study.tabStats")}</button>
          {!guest && (
            <span className="sh-usage small muted" translate="no">
              {t("study.usage", { decks: hub.decks.length, maxDecks: hub.limits.decks, cards: totalCards.toLocaleString(), maxCards: hub.limits.cards.toLocaleString() })}
              {hub.pro && <ProBadge />}
            </span>
          )}
        </div>
        {overLimit && <p className="small muted sh-note" role="note">{t("study.keptLocked")}</p>}
        {tab === "stats" ? (
          <StatsView hub={hub} tz={tz} />
        ) : (
          <>
            <div className="sh-row">
              {!guest && <button type="button" className="btn primary" disabled={hub.decks.length >= hub.limits.decks} onClick={() => setDeckForm({ deck: null })}>{t("study.newDeck")}</button>}
              <button type="button" className="btn sh-gen-btn" onClick={() => setMaking({ deckId: null })}>{t("study.genBtn")}</button>
              {!guest && <button type="button" className="btn" onClick={() => setImporting({ deckId: null })}>{t("study.importBtn")}</button>}
            </div>
            {making && makePanel}
            {!guest && hub.decks.length >= hub.limits.decks && (
              hub.pro ? <p className="small muted">{t("study.limitDecks", { n: hub.limits.decks })}</p> : <ProLock text={`${t("study.limitDecks", { n: hub.limits.decks })} ${t("study.proMore")}`} />
            )}
            {hub.decks.length === 0 && <p className="sh-empty">{t("study.emptyHub")}</p>}
            <div className="sh-grid">
              {hub.decks.map((d) => {
                const s = dueSummary(d, now, today);
                const exam = examCountdown(d.exam_date, today);
                const pct = masteryPct(d.stats);
                return (
                  <div key={d.id} className="sh-deck" style={{ borderTopColor: d.color }}>
                    <button type="button" className="sh-deck-main" aria-label={t("study.openLabel", { name: d.name })} onClick={() => setView({ kind: "deck", id: d.id })}>
                      <span className="sh-emoji" aria-hidden="true">{d.emoji}</span>
                      <span className="sh-deck-name">{d.name}</span>
                      {d.subject && <span className="sh-subject small muted">{d.subject}</span>}
                    </button>
                    <div className="sh-deck-counts small">
                      <span className="sh-due">{tp("study.due", s.due)}</span>
                      <span className="sh-new">{tp("study.newCount", s.fresh)}</span>
                      <span className="muted">{tp("study.cards", d.card_count)}</span>
                    </div>
                    <div className="sh-bar" title={t("study.mastered", { pct })}><span style={{ width: `${pct}%`, background: d.color }} /></div>
                    <div className="sh-deck-foot small">
                      <span className="muted">{t("study.mastered", { pct })}</span>
                      {exam !== null && <span className="sh-exam">{exam === 0 ? t("study.examToday") : tp("study.examIn", exam)}</span>}
                    </div>
                    <button
                      type="button"
                      className="btn small sh-study-btn"
                      aria-label={t("study.studyLabel", { name: d.name })}
                      onClick={async () => {
                        try {
                          await openDeck(d.id);
                          setView({ kind: "study", id: d.id, mode: s.due > 0 || s.fresh === 0 ? "review" : "learn" });
                        } catch {
                          setNotice(t("study.loadFailed"));
                        }
                      }}
                    >
                      {t("study.study")}
                    </button>
                  </div>
                );
              })}
            </div>
            {notice && <p className="small sh-ok" role="status">{notice}</p>}
            {!guest && <SharedWithMe onCopied={(d) => replaceDeck(d)} />}
          </>
        )}
        {deckForm && (
          <DeckForm
            deck={deckForm.deck}
            onClose={() => setDeckForm(null)}
            onSaved={(d) => {
              replaceDeck(d);
              setDeckForm(null);
              setCards((c) => ({ ...c, [d.id]: c[d.id] || [] }));
              setView({ kind: "deck", id: d.id });
            }}
            limitMsg={limitMsg}
          />
        )}
        {importing && (
          <ImportPanel
            decks={hub.decks}
            deckId={importing.deckId}
            cardsLeft={Math.max(0, hub.limits.cards - totalCards)}
            canCreateDeck={hub.decks.length < hub.limits.decks}
            onClose={() => setImporting(null)}
            onDone={(d, n) => {
              replaceDeck(d);
              setImporting(null);
              setNotice(tp("study.imported", n));
              setCards((c) => {
                const x = { ...c };
                delete x[d.id];
                return x;
              });
            }}
            limitMsg={limitMsg}
          />
        )}
      </div>
    </>
  );
}

// ====================================================================== deck view
function DeckView(props: {
  deck: Deck;
  cards: Card[] | undefined;
  guest: boolean;
  pro: boolean;
  canAdd: boolean;
  cardsLeft: number;
  today: string;
  onLoad: () => Promise<void>;
  onBack: () => void;
  onStudy: (m: "review" | "learn" | "cram" | "test" | "match") => void;
  onSettings: () => void;
  onImport: () => void;
  onMake: () => void; // ✨ Phase 2
  calendarRow?: ReactNode; // 📚 Phase 3
  extraRow?: ReactNode; // 📚 Phase 4: 🤖 study automations + 👥 share
  onCards: (list: Card[], deck?: Deck) => void;
  onDeleted: () => void;
  limitMsg: (e: any) => string;
}) {
  const { deck, cards, guest } = props;
  const { t, tp, locale } = useT();
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Card | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!cards) props.onLoad().catch(() => setErr(t("study.loadFailed")));
  }, [deck.id]);

  const now = Date.now();
  const s = dueSummary(deck, now, props.today);
  const exam = examCountdown(deck.exam_date, props.today);
  const reviewHint = reviewTileHint(deck, s, now, t, tp, locale);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = cards || [];
    return needle ? list.filter((c) => `${c.front}\n${c.back}\n${(c.options || []).join(" ")}`.toLowerCase().includes(needle)) : list;
  }, [cards, q]);

  async function del(c: Card) {
    if (!window.confirm(t("study.deleteCardConfirm"))) return;
    setBusy(true);
    try {
      const r = await api<{ deck: Deck }>(`/api/study/decks/${deck.id}/cards/delete`, { method: "POST", body: JSON.stringify({ ids: [c.id] }) });
      props.onCards((cards || []).filter((x) => x.id !== c.id), r.deck);
    } catch (e: any) {
      setErr(props.limitMsg(e));
    } finally {
      setBusy(false);
    }
  }
  async function deleteDeck() {
    if (!window.confirm(t("study.deckDeleteConfirm", { name: deck.name }))) return;
    setBusy(true);
    try {
      await api(`/api/study/decks/${deck.id}`, { method: "DELETE" });
      props.onDeleted();
    } catch (e: any) {
      setErr(props.limitMsg(e));
      setBusy(false);
    }
  }
  async function reset() {
    if (!window.confirm(t("study.resetConfirm"))) return;
    setBusy(true);
    try {
      await api(`/api/study/decks/${deck.id}/reset`, { method: "POST", body: "{}" });
      const r = await api<{ deck: Deck; cards: Card[] }>(`/api/study/decks/${deck.id}`);
      props.onCards(r.cards, r.deck);
    } catch (e: any) {
      setErr(props.limitMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const stateLabel = (c: Card) => {
    const due = cardDue(c);
    const l = dueLabel(due, now, due === null);
    const txt = dueText(l, t, tp, locale);
    // Cards still on their 1/5/10-minute steps say so, with the real time.
    const learning = itemsOf(c).some((i) => i.srs.state !== NEW && i.srs.state !== REVIEW);
    return learning && l.kind !== "new" ? `${t("study.stateLearning")} · ${txt}` : txt;
  };
  const typeLabel = (ty: CardType) =>
    ty === "basic" ? t("study.typeBasic") : ty === "reversible" ? t("study.typeReversible") : ty === "cloze" ? t("study.typeCloze") : ty === "mc" ? t("study.typeMc") : t("study.typeTyped");

  return (
    <div className="sh-deckview">
      <div className="sh-crumbs">
        <button type="button" className="link small" onClick={props.onBack}>{t("study.backToDecks")}</button>
      </div>
      <div className="sh-deck-head" style={{ borderLeftColor: deck.color }}>
        <span className="sh-emoji big" aria-hidden="true">{deck.emoji}</span>
        <div>
          <h2 className="sh-h">{deck.name}</h2>
          <div className="small muted">
            {[deck.subject, tp("study.cards", deck.card_count), t("study.mastered", { pct: masteryPct(deck.stats) })].filter(Boolean).join(" · ")}
            {exam !== null && <> · <span className="sh-exam">{exam === 0 ? t("study.examToday") : tp("study.examIn", exam)}</span></>}
          </div>
        </div>
        {!guest && <button type="button" className="btn small" onClick={props.onSettings}>{t("study.deckSettings")}</button>}
      </div>
      {props.calendarRow}
      {props.extraRow}

      <div className="sh-modes">
        <ModeBtn label={t("study.modeReview")} hint={reviewHint} onClick={() => props.onStudy("review")} disabled={!cards} />
        <ModeBtn label={t("study.modeLearn")} hint={`${t("study.modeLearnHint")} · ${tp("study.newCount", s.fresh)}`} onClick={() => props.onStudy("learn")} disabled={!cards} />
        <ModeBtn label={t("study.modeCram")} hint={t("study.modeCramHint")} onClick={() => props.onStudy("cram")} disabled={!cards?.length} />
        <ModeBtn label={t("study.modeTest")} hint={t("study.modeTestHint")} onClick={() => props.onStudy("test")} disabled={!cards || cards.length < 2} />
        <ModeBtn label={t("study.modeMatch")} hint={t("study.modeMatchHint")} onClick={() => props.onStudy("match")} disabled={!cards || cards.length < 3} />
      </div>

      <div className="sh-row sh-tools">
        <input className="sh-search" type="search" value={q} placeholder={t("study.searchCards")} aria-label={t("study.searchCards")} onChange={(e) => setQ(e.target.value)} />
        {!guest && <button type="button" className="btn small primary" disabled={!props.canAdd || busy} onClick={() => setEditing("new")}>{t("study.addCard")}</button>}
        <button type="button" className="btn small sh-gen-btn" onClick={props.onMake}>{t("study.genBtn")}</button>
        {!guest && <button type="button" className="btn small" onClick={props.onImport}>{t("study.importBtn")}</button>}
        <button type="button" className="btn small" disabled={!cards?.length} onClick={() => download(deck.name, exportCsv(cards || []))}>{t("study.exportCsv")}</button>
      </div>
      {!guest && !props.canAdd && (props.pro ? <p className="small muted">{t("study.limitCards", { n: STUDY_PRO.cards, left: 0 })}</p> : <ProLock text={`${t("study.limitCards", { n: STUDY_FREE.cards, left: props.cardsLeft })} ${t("study.proMore")}`} />)}
      {editing && (
        <CardEditor
          deckId={deck.id}
          card={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(card, d, again) => {
            const list = cards || [];
            props.onCards(list.some((x) => x.id === card.id) ? list.map((x) => (x.id === card.id ? card : x)) : [...list, card], d);
            setEditing(again ? "new" : null);
          }}
          limitMsg={props.limitMsg}
        />
      )}
      {err && <p className="error small" role="alert">{err}</p>}
      {!cards ? (
        <div className="skeleton" />
      ) : cards.length === 0 ? (
        <p className="sh-empty">{t("study.noCardsYet")}</p>
      ) : shown.length === 0 ? (
        <p className="muted small">{t("study.noMatch")}</p>
      ) : (
        <ul className="sh-cards">
          {shown.slice(0, 300).map((c) => (
            <li key={c.id} className="sh-cardrow">
              <div className="sh-cardrow-text">
                <div className="sh-mini" dangerouslySetInnerHTML={{ __html: cardHtml(sides({ card: c, dir: 0, srs: c.srs }).q) }} />
                <div className="sh-mini muted" dangerouslySetInnerHTML={{ __html: cardHtml(sides({ card: c, dir: 0, srs: c.srs }).a) }} />
              </div>
              <div className="sh-cardrow-meta small muted">
                <span>{typeLabel(c.type)}</span>
                <span>{stateLabel(c)}</span>
              </div>
              {!guest && (
                <div className="sh-cardrow-actions">
                  <button type="button" className="link small" disabled={busy} aria-label={t("study.editCard")} onClick={() => setEditing(c)}>{t("common.edit")}</button>
                  <button type="button" className="link small danger" disabled={busy} aria-label={t("study.deleteCard")} onClick={() => del(c)}>{t("common.delete")}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {shown.length > 300 && <p className="small muted" translate="no">{`300 / ${shown.length}`}</p>}
      {!guest && (
        <div className="sh-row sh-danger">
          <button type="button" className="link small" disabled={busy || !cards?.length} onClick={reset}>{t("study.resetProgress")}</button>
          <button type="button" className="link small danger" disabled={busy} onClick={deleteDeck}>{t("study.deckDelete")}</button>
        </div>
      )}
    </div>
  );
}

/** Review tile line: "3 due · 2 new", plus "Next due in 8 min / 18 Dec" when nothing is due right now. Cached deck stats only. */
export function reviewTileHint(deck: Deck, s: { due: number; fresh: number }, now: number, t: (k: any, p?: any) => string, tp: (k: any, n: number, p?: any) => string, locale?: string): string {
  const parts = [tp("study.due", s.due), tp("study.newCount", s.fresh)];
  if (s.due === 0) {
    const nd = nextDueAt(deck.stats, now);
    if (nd !== null) parts.push(dueText(dueLabel(nd, now), t, tp, locale, true));
  }
  return parts.join(" · ");
}

function ModeBtn({ label, hint, onClick, disabled }: { label: string; hint: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="sh-mode" disabled={disabled} onClick={onClick}>
      <span className="sh-mode-label">{label}</span>
      <span className="sh-mode-hint small muted">{hint}</span>
    </button>
  );
}

// ====================================================================== deck form
function DeckForm({ deck, onClose, onSaved, limitMsg }: { deck: Deck | null; onClose: () => void; onSaved: (d: Deck) => void; limitMsg: (e: any) => string }) {
  const { t } = useT();
  const [f, setF] = useState({
    name: deck?.name || "",
    emoji: deck?.emoji || "📚",
    color: deck?.color || DECK_COLORS[0],
    subject: deck?.subject || "",
    exam_date: deck?.exam_date || "",
    new_per_day: deck?.new_per_day ?? 20,
    reviews_per_day: deck?.reviews_per_day ?? 200,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function save() {
    if (!f.name.trim()) return setErr(t("study.deckNamePh"));
    setBusy(true);
    setErr("");
    try {
      const r = deck
        ? await api<{ deck: Deck }>(`/api/study/decks/${deck.id}`, { method: "PATCH", body: JSON.stringify({ deck: f }) })
        : await api<{ deck: Deck }>("/api/study/decks", { method: "POST", body: JSON.stringify({ deck: f }) });
      onSaved(r.deck);
    } catch (e: any) {
      setErr(e instanceof ApiError && e.data?.limit ? limitMsg(e) : String(e?.message || t("study.saveDeckFailed")));
      setBusy(false);
    }
  }
  return (
    <div className="sh-panel sh-form" role="dialog" aria-label={deck ? t("study.deckEditTitle") : t("study.deckCreateTitle")}>
      <h3>{deck ? t("study.deckEditTitle") : t("study.deckCreateTitle")}</h3>
      <div className="sh-form-row">
        <label className="sh-field sh-emoji-field">
          <span>{t("study.deckEmoji")}</span>
          <input value={f.emoji} maxLength={8} onChange={(e) => setF({ ...f, emoji: e.target.value })} />
        </label>
        <label className="sh-field grow">
          <span>{t("study.deckName")}</span>
          <input value={f.name} maxLength={60} autoFocus placeholder={t("study.deckNamePh")} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
      </div>
      <div className="sh-field">
        <span>{t("study.deckColor")}</span>
        <div className="sh-colors">
          {DECK_COLORS.map((c, i) => (
            <button key={c} type="button" className={`sh-color ${f.color === c ? "on" : ""}`} style={{ background: c }} aria-label={t("study.colorLabel", { n: i + 1 })} aria-pressed={f.color === c} onClick={() => setF({ ...f, color: c })} />
          ))}
        </div>
      </div>
      <div className="sh-form-row">
        <label className="sh-field grow">
          <span>{t("study.deckSubject")}</span>
          <input value={f.subject} maxLength={40} placeholder={t("study.deckSubjectPh")} onChange={(e) => setF({ ...f, subject: e.target.value })} />
        </label>
        <label className="sh-field">
          <span>{t("study.deckExam")}</span>
          <input type="date" value={f.exam_date} disabled={!!deck?.calendar_event_id} title={deck?.calendar_event_id ? t("studyplan.examLocked") : undefined} onChange={(e) => setF({ ...f, exam_date: e.target.value })} />
        </label>
      </div>
      <div className="sh-form-row">
        <label className="sh-field">
          <span>{t("study.deckNewPerDay")}</span>
          <input type="number" min={0} max={500} value={f.new_per_day} onChange={(e) => setF({ ...f, new_per_day: Number(e.target.value) })} />
        </label>
        <label className="sh-field">
          <span>{t("study.deckReviewsPerDay")}</span>
          <input type="number" min={0} max={9999} value={f.reviews_per_day} onChange={(e) => setF({ ...f, reviews_per_day: Number(e.target.value) })} />
        </label>
      </div>
      {err && <p className="error small" role="alert">{err}</p>}
      <div className="sh-row">
        <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? t("common.saving") : deck ? t("common.save") : t("study.deckCreate")}</button>
        <button type="button" className="link small" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

// ====================================================================== card editor
function CardEditor({ deckId, card, onClose, onSaved, limitMsg }: { deckId: string; card: Card | null; onClose: () => void; onSaved: (c: Card, d: Deck, again: boolean) => void; limitMsg: (e: any) => string }) {
  const { t } = useT();
  const [type, setType] = useState<CardType>(card?.type || "basic");
  const [front, setFront] = useState(card?.front || "");
  const [back, setBack] = useState(card?.back || "");
  const [wrong, setWrong] = useState((card?.options || []).filter((o) => o !== card?.back).join("\n"));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const input = (): CardInput => ({ type, front, back, ...(type === "mc" ? { options: [back, ...wrong.split("\n")] } : {}) });
  async function save(again: boolean) {
    const c = cleanCard(input());
    if (!c.ok) return setErr(c.message);
    setBusy(true);
    setErr("");
    try {
      if (card) {
        const r = await api<{ deck: Deck; card: Card }>(`/api/study/decks/${deckId}/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ card: c.value }) });
        onSaved(r.card, r.deck, false);
      } else {
        const r = await api<{ deck: Deck; added: Card[] }>(`/api/study/decks/${deckId}/cards`, { method: "POST", body: JSON.stringify({ cards: [c.value] }) });
        onSaved(r.added[0], r.deck, again);
        if (again) {
          setFront("");
          setBack("");
          setWrong("");
        }
      }
    } catch (e: any) {
      setErr(e instanceof ApiError && e.data?.limit ? limitMsg(e) : String(e?.message || t("study.saveCardFailed")));
    } finally {
      setBusy(false);
    }
  }
  const types: [CardType, string][] = [
    ["basic", t("study.typeBasic")],
    ["reversible", t("study.typeReversible")],
    ["cloze", t("study.typeCloze")],
    ["mc", t("study.typeMc")],
    ["typed", t("study.typeTyped")],
  ];
  return (
    <div className="sh-panel sh-form" role="dialog" aria-label={card ? t("study.editCard") : t("study.addCard")}>
      <label className="sh-field">
        <span>{t("study.cardType")}</span>
        <select value={type} onChange={(e) => setType(e.target.value as CardType)}>
          {types.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label className="sh-field">
        <span>{type === "cloze" ? t("study.clozeText") : type === "mc" || type === "typed" ? t("study.question") : t("study.front")}</span>
        <textarea rows={3} value={front} autoFocus maxLength={2000} onChange={(e) => setFront(e.target.value)} />
      </label>
      {type === "cloze" && <p className="small muted">{t("study.clozeHint")}</p>}
      <label className="sh-field">
        <span>{type === "cloze" ? t("study.extra") : type === "mc" ? t("study.correctAnswer") : type === "typed" ? t("study.answer") : t("study.back")}</span>
        {type === "mc" || type === "typed" ? (
          <input value={back} maxLength={300} onChange={(e) => setBack(e.target.value)} />
        ) : (
          <textarea rows={3} value={back} maxLength={2000} onChange={(e) => setBack(e.target.value)} />
        )}
      </label>
      {type === "typed" && <p className="small muted">{t("study.answerHint")}</p>}
      {type === "mc" && (
        <label className="sh-field">
          <span>{t("study.wrongChoices")}</span>
          <textarea rows={3} value={wrong} onChange={(e) => setWrong(e.target.value)} />
        </label>
      )}
      <p className="small muted">{t("study.formatHint")}</p>
      {front.trim() && (
        <div className="sh-preview">
          <div className="sh-mini" dangerouslySetInnerHTML={{ __html: cardHtml(type === "cloze" ? sides({ card: { id: "p", type, front, back, srs: { state: 0, due: 0, s: 0, d: 0, reps: 0, lapses: 0, last: 0 }, created: 0 }, dir: 0, srs: { state: 0, due: 0, s: 0, d: 0, reps: 0, lapses: 0, last: 0 } }).q : front) }} />
        </div>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
      <div className="sh-row">
        <button type="button" className="btn primary" disabled={busy} onClick={() => save(false)}>{busy ? t("common.saving") : t("common.save")}</button>
        {!card && <button type="button" className="btn" disabled={busy} onClick={() => save(true)}>{t("study.addAnother")}</button>}
        <button type="button" className="link small" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

// ====================================================================== import
function ImportPanel({ decks, deckId, cardsLeft, canCreateDeck, onClose, onDone, limitMsg }: {
  decks: Deck[];
  deckId: string | null;
  cardsLeft: number;
  canCreateDeck: boolean;
  onClose: () => void;
  onDone: (d: Deck, n: number) => void;
  limitMsg: (e: any) => string;
}) {
  const { t, tp } = useT();
  const [text, setText] = useState("");
  const [target, setTarget] = useState<string>(deckId || (canCreateDeck ? "" : decks[0]?.id || ""));
  const [name, setName] = useState("");
  const [progress, setProgress] = useState<null | { done: number; total: number }>(null);
  const [err, setErr] = useState("");
  const parsed = useMemo(() => (text.trim() ? importCards(text) : null), [text]);

  async function onFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 5_000_000) return setErr(t("common.somethingWrong"));
    setText(await f.text());
    if (!name) setName(f.name.replace(/\.(csv|tsv|txt)$/i, "").slice(0, 60));
  }
  async function go() {
    if (!parsed?.cards.length) return;
    setErr("");
    let id = target;
    let deck: Deck | null = decks.find((d) => d.id === id) || null;
    const list = parsed.cards.slice(0, cardsLeft);
    if (list.length < parsed.cards.length && !list.length) return setErr(t("study.limitCards", { n: 0, left: 0 }));
    setProgress({ done: 0, total: list.length });
    try {
      if (!id) {
        const r = await api<{ deck: Deck }>("/api/study/decks", { method: "POST", body: JSON.stringify({ deck: { name: name.trim() || t("study.importNewDeck") } }) });
        deck = r.deck;
        id = r.deck.id;
      }
      let done = 0;
      for (let i = 0; i < list.length; i += ADD_BATCH_MAX) {
        const r = await api<{ deck: Deck }>(`/api/study/decks/${id}/cards`, { method: "POST", body: JSON.stringify({ cards: list.slice(i, i + ADD_BATCH_MAX) }) });
        deck = r.deck;
        done += Math.min(ADD_BATCH_MAX, list.length - i);
        setProgress({ done, total: list.length });
      }
      onDone(deck!, done);
    } catch (e: any) {
      setErr(`${e instanceof ApiError && e.data?.limit ? limitMsg(e) : String(e?.message || "")} ${t("study.importFailed")}`.trim());
      setProgress(null);
      if (deck) onDone(deck, 0);
    }
  }
  return (
    <div className="sh-panel sh-form" role="dialog" aria-label={t("study.importTitle")}>
      <h3>{t("study.importTitle")}</h3>
      <p className="small muted">{t("study.importHint")}</p>
      <label className="btn small sh-file">
        {t("study.importFile")}
        <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" onChange={(e) => onFile(e.target.files?.[0])} hidden />
      </label>
      <textarea className="sh-paste" rows={6} value={text} placeholder={t("study.importPaste")} aria-label={t("study.importPaste")} onChange={(e) => setText(e.target.value)} />
      {parsed && (
        <p className="small">
          {tp("study.importReady", parsed.cards.length)}
          {parsed.skipped > 0 && <span className="muted">{` · ${tp("study.importSkipped", parsed.skipped)}`}</span>}
        </p>
      )}
      {parsed && parsed.cards.length > cardsLeft && <p className="small error">{t("study.limitCards", { n: parsed.cards.length, left: cardsLeft })}</p>}
      <div className="sh-form-row">
        <label className="sh-field grow">
          <span>{t("study.importInto")}</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {canCreateDeck && <option value="">{t("study.importNewDeck")}</option>}
            {decks.map((d) => <option key={d.id} value={d.id}>{`${d.emoji} ${d.name}`}</option>)}
          </select>
        </label>
        {!target && (
          <label className="sh-field grow">
            <span>{t("study.deckName")}</span>
            <input value={name} maxLength={60} placeholder={t("study.deckNamePh")} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
      </div>
      {progress && <p className="small muted" role="status">{t("study.importing", { done: progress.done, total: progress.total })}</p>}
      {err && <p className="error small" role="alert">{err}</p>}
      <div className="sh-row">
        <button type="button" className="btn primary" disabled={!parsed?.cards.length || !!progress || (!target && !canCreateDeck)} onClick={go}>{t("study.importGo")}</button>
        <button type="button" className="link small" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

// ====================================================================== stats
function StatsView({ hub, tz }: { hub: Hub; tz: string }) {
  const { t, tp, locale } = useT();
  const now = Date.now();
  const today = dayKey(now, tz);
  const st = streak(hub.meta.days, today);
  const ret = retention(hub.meta.days, today);
  const fc = forecast(hub.decks.flatMap((d) => d.stats.due_at), now, tz);
  const max = Math.max(1, ...fc);
  const cells = heatmap(hub.meta.days, today, 26);
  const td = hub.meta.days[today];
  const dayName = (i: number) => new Date(addDaysYmd(today, i) + "T12:00:00Z").toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" });
  if (!hub.decks.length && !Object.keys(hub.meta.days).length) return <p className="sh-empty">{t("study.noDecksStats")}</p>;
  return (
    <div className="sh-stats">
      <div className="sh-stat-cards">
        <div className="sh-stat">
          <div className="small muted">{t("study.statsStreak")}</div>
          <div className="sh-big">{tp("study.streakDays", st.current)}</div>
          <div className="small muted">{t("study.bestStreak", { n: st.best })}</div>
        </div>
        <div className="sh-stat">
          <div className="small muted">{t("study.statsRetention")}</div>
          <div className="sh-big">{ret === null ? "—" : `${ret}%`}</div>
          <div className="small muted">{ret === null ? t("study.noData") : t("study.retentionHint")}</div>
        </div>
        <div className="sh-stat">
          <div className="small muted">{t("study.statsToday")}</div>
          <div className="sh-big">{tp("study.reviewsToday", td?.reviews || 0)}</div>
        </div>
      </div>

      <div className="sh-panel">
        <div className="small muted">{t("study.statsForecast")}</div>
        <div className="sh-forecast">
          {fc.map((n, i) => (
            <div key={i} className="sh-fc-col">
              <span className="sh-fc-n small" translate="no">{n}</span>
              <span className="sh-fc-bar" style={{ height: `${Math.round((n / max) * 100)}%` }} />
              <span className="sh-fc-day small muted">{dayName(i)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="sh-panel">
        <div className="small muted">{t("study.statsHeatmap")}</div>
        <div className="sh-heat" role="img" aria-label={t("study.statsHeatmap")}>
          {cells.map((c) => (
            <span key={c.day} className={`sh-hc l${c.level}`} title={t("study.heatCell", { day: c.day, n: c.n })} />
          ))}
        </div>
        <div className="sh-heat-key small muted">
          {t("study.less")} {[0, 1, 2, 3, 4].map((l) => <span key={l} className={`sh-hc l${l}`} />)} {t("study.more")}
        </div>
      </div>

      <div className="sh-panel">
        <div className="small muted">{t("study.statsMastery")}</div>
        <ul className="sh-mastery">
          {hub.decks.map((d) => {
            const pct = masteryPct(d.stats);
            return (
              <li key={d.id}>
                <span className="sh-m-name">{`${d.emoji} ${d.name}`}</span>
                <span className="sh-bar"><span style={{ width: `${pct}%`, background: d.color }} /></span>
                <span className="small muted" translate="no">{`${pct}% · ${d.stats.mastered}/${totalItems(d.stats)}`}</span>
              </li>
            );
          })}
        </ul>
        <p className="small muted">{t("study.masteryHint")}</p>
      </div>
    </div>
  );
}

export const _test = { dueSummary, itemsOf };
