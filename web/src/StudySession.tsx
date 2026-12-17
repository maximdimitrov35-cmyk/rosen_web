// 📚 Study Hub — study sessions: Review / Learn new / Cram, Test (timed, scored) and the Match game.
// Answers are kept in the browser and saved once at the end (or every 50 answers), so a session costs a few writes.
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./i18n";
import { ExplainButton } from "./StudyMakeCards";
import {
  LEARNING,
  RELEARNING,
  buildQueue,
  checkTyped,
  fmtInterval,
  forwardFirst,
  itemsOf,
  previewIntervals,
  review,
  shuffle,
  sides,
  testChoices,
  type Card,
  type Deck,
  type Item,
  type Mode,
  type Rating,
  type Result,
} from "./study";
import { cardHtml } from "./studyRender";

export interface SaveArgs {
  mode: Mode;
  results: Result[];
  seconds: number;
  score?: number;
  total?: number;
  match_seconds?: number;
}
export type Saver = (a: SaveArgs) => Promise<void>;

const MIN = 60_000;
const CHECKPOINT = 50;
export const localTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
export const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function Face({ text, className = "" }: { text: string; className?: string }) {
  return <div className={`sh-face ${className}`} dangerouslySetInnerHTML={{ __html: cardHtml(text) }} />;
}

function useUnits() {
  const { t } = useT();
  return { m: t("study.unitM"), h: t("study.unitH"), d: t("study.unitD"), mo: t("study.unitMo"), y: t("study.unitY") };
}

/** The session's starting queue. Review = due learning + reviews; Learn = today's new + due learning; Cram = everything. */
export function startQueue(deck: Deck, cards: Card[], mode: Mode, now: number, day: string, rnd: () => number = Math.random): Item[] {
  if (mode === "cram") return forwardFirst(shuffle(cards.flatMap(itemsOf), rnd));
  const q = buildQueue(deck, cards, now, day);
  if (mode === "learn") return [...q.learning, ...q.fresh];
  return [...q.learning, ...q.review];
}

// ======================================================================= Review / Learn / Cram
export function ReviewSession({ deck, cards, mode, day, save, onExit }: { deck: Deck; cards: Card[]; mode: "review" | "learn" | "cram"; day: string; save: Saver | null; onExit: (changed: boolean) => void }) {
  const { t, tp } = useT();
  const units = useUnits();
  const started = useRef(Date.now());
  const [queue, setQueue] = useState<Item[]>(() => startQueue(deck, cards, mode, Date.now(), day));
  const [shown, setShown] = useState(false);
  const [typed, setTyped] = useState("");
  const [verdict, setVerdict] = useState<"right" | "close" | "wrong" | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [answered, setAnswered] = useState(0);
  const [correct, setCorrect] = useState(0);
  const pending = useRef<Result[]>([]);
  const savedAny = useRef(false);
  const [phase, setPhase] = useState<"study" | "saving" | "done" | "error">(queue.length ? "study" : "done");
  const lastSaveSeconds = useRef(0);

  const it = queue[0];
  const s = it ? sides(it) : { q: "", a: "" };
  const kind = it ? (it.card.type === "mc" && it.dir === 0 ? "mc" : it.card.type === "typed" && it.dir === 0 ? "typed" : "flip") : "flip";
  const choices = useMemo(() => (it && kind === "mc" ? shuffle((it.card.options || []).slice()) : []), [it?.card.id, it?.dir, kind]);
  const intervals = it && mode !== "cram" ? previewIntervals(it.srs, Date.now()) : null;

  async function flush(final: boolean) {
    const results = pending.current;
    const seconds = Math.round((Date.now() - started.current) / 1000);
    if (!save) return;
    if (!final && !results.length) return;
    pending.current = [];
    await save({ mode, results: mode === "cram" ? [] : results, seconds: seconds - lastSaveSeconds.current });
    lastSaveSeconds.current = seconds;
    savedAny.current = true;
  }

  async function finish() {
    if (!save) return setPhase("done");
    setPhase("saving");
    try {
      await flush(true);
      setPhase("done");
    } catch {
      setPhase("error");
    }
  }

  function rate(g: Rating) {
    if (!it) return;
    const now = Date.now();
    setAnswered((n) => n + 1);
    if (g > 1) setCorrect((n) => n + 1);
    let rest = queue.slice(1);
    if (mode === "cram") {
      if (g === 1) rest = [...rest, it]; // see it again before the end
    } else {
      pending.current.push({ card_id: it.card.id, dir: it.dir, rating: g, at: now });
      const next = review(it.srs, g, now);
      if ((next.state === LEARNING || next.state === RELEARNING) && next.due - now <= 20 * MIN) {
        const again = { ...it, srs: next };
        // Comes back after a few other cards (or at the end of a short queue).
        const pos = Math.min(rest.length, g === 1 ? 3 : 6);
        rest = [...rest.slice(0, pos), again, ...rest.slice(pos)];
      }
    }
    setQueue(rest);
    setShown(false);
    setTyped("");
    setVerdict(null);
    setPicked(null);
    if (pending.current.length >= CHECKPOINT) flush(false).catch(() => {});
    if (!rest.length) finish();
  }

  function reveal() {
    if (kind === "typed") {
      const v = checkTyped(typed, it!.card.back);
      setVerdict(v);
    }
    setShown(true);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (phase !== "study" || !it) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        if (e.key === "Enter" && !shown) {
          e.preventDefault();
          reveal();
        }
        return;
      }
      if (!shown && (e.key === " " || e.key === "Enter") && kind !== "mc") {
        e.preventDefault();
        reveal();
      } else if (shown && ["1", "2", "3", "4"].includes(e.key)) rate(Number(e.key) as Rating);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const exit = async () => {
    if (save && pending.current.length) {
      setPhase("saving");
      try {
        await flush(true);
      } catch {
        return setPhase("error");
      }
    }
    onExit(savedAny.current);
  };

  if (phase === "done" || phase === "saving" || phase === "error") {
    const secs = Math.round((Date.now() - started.current) / 1000);
    return (
      <div className="sh-session sh-end">
        {answered === 0 && phase === "done" ? (
          <p className="sh-empty">{mode === "learn" ? t("study.nothingNew") : t("study.nothingDue")}</p>
        ) : (
          <>
            <h3>{t("study.sessionDone")}</h3>
            <p className="muted">{t("study.sessionStats", { n: answered, pct: answered ? Math.round((correct / answered) * 100) : 0, time: fmtClock(secs) })}</p>
          </>
        )}
        {phase === "saving" && <p className="small muted" role="status">{t("study.saving")}</p>}
        {phase === "done" && save && answered > 0 && <p className="small sh-ok" role="status">{t("study.saved")}</p>}
        {phase === "error" && (
          <p className="error small" role="alert">
            {t("study.saveFailed")} <button type="button" className="link small" onClick={finish}>{t("common.retry")}</button>
          </p>
        )}
        <div className="sh-row">
          <button type="button" className="btn" disabled={phase === "saving"} onClick={() => onExit(savedAny.current)}>{t("study.backToDecks")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="sh-session">
      <div className="sh-session-top">
        <span className="muted small">{mode === "review" ? t("study.modeReview") : mode === "learn" ? t("study.modeLearn") : t("study.modeCram")}</span>
        <span className="muted small" translate="no">{tp("study.left", queue.length)}</span>
        <button type="button" className="link small" onClick={exit}>{t("study.endSession")}</button>
      </div>
      {mode === "cram" && <p className="small muted sh-note">{t("study.cramNote")}</p>}
      <div className="sh-card" style={{ borderColor: deck.color }}>
        {it.dir === 1 && <span className="sh-rev-tag">{t("study.reverseTag")}</span>}
        <Face text={s.q} className="sh-q" />
        {kind === "mc" && (
          <div className="sh-choices" role="group" aria-label={t("study.pickOne")}>
            {choices.map((o) => (
              <button
                key={o}
                type="button"
                className={`sh-choice ${picked ? (o === it.card.back ? "right" : o === picked ? "wrong" : "") : ""}`}
                disabled={!!picked}
                onClick={() => {
                  setPicked(o);
                  setShown(true);
                }}
              >
                <Face text={o} className="inline" />
              </button>
            ))}
          </div>
        )}
        {kind === "typed" && (
          <input
            className="sh-input"
            value={typed}
            autoFocus
            disabled={shown}
            placeholder={t("study.typeHere")}
            aria-label={t("study.typeHere")}
            onChange={(e) => setTyped(e.target.value)}
          />
        )}
        {shown && (
          <>
            <hr className="sh-sep" />
            {kind === "typed" && verdict && <p className={`sh-verdict ${verdict}`}>{verdict === "right" ? t("study.right") : verdict === "close" ? t("study.almost") : t("study.wrong")}</p>}
            {kind === "mc" && picked && <p className={`sh-verdict ${picked === it.card.back ? "right" : "wrong"}`}>{picked === it.card.back ? t("study.right") : t("study.wrong")}</p>}
            {kind !== "mc" && <Face text={s.a} className="sh-a" />}
            {save && <ExplainButton key={`${it.card.id}:${it.dir}`} q={s.q} a={kind === "mc" ? it.card.back : s.a} />}
          </>
        )}
      </div>
      {!shown ? (
        kind !== "mc" && (
          <button type="button" className="btn sh-show" onClick={reveal}>
            {kind === "typed" ? t("study.check") : t("study.showAnswer")}
          </button>
        )
      ) : (
        <div className="sh-rate">
          {([1, 2, 3, 4] as Rating[]).map((g) => {
            const label = g === 1 ? t("study.again") : g === 2 ? t("study.hard") : g === 3 ? t("study.good") : t("study.easy");
            const suggested = (kind === "typed" && verdict === "wrong" && g === 1) || (kind === "mc" && picked && picked !== it.card.back && g === 1);
            return (
              <button key={g} type="button" className={`sh-rate-btn r${g} ${suggested ? "suggested" : ""}`} onClick={() => rate(g)}>
                <span>{label}</span>
                {intervals && <small translate="no">{fmtInterval(intervals[g], units)}</small>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ======================================================================= Test
export function TestSession({ deck, cards, save, onExit }: { deck: Deck; cards: Card[]; save: Saver | null; onExit: (changed: boolean) => void }) {
  const { t, tp } = useT();
  const pool = useMemo(() => cards.flatMap((c) => itemsOf(c).slice(0, 1)), [cards]);
  const [count, setCount] = useState(Math.min(10, pool.length));
  const [minutes, setMinutes] = useState(0);
  const [qs, setQs] = useState<{ it: Item; choices: string[] }[] | null>(null);
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<(string | null)[]>([]);
  const [typed, setTyped] = useState("");
  const [startAt, setStartAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [done, setDone] = useState<null | { score: number; timeUp: boolean }>(null);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "error">("");

  useEffect(() => {
    if (!qs || done) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [qs, done]);
  const elapsed = Math.round((now - startAt) / 1000);
  const remaining = minutes ? minutes * 60 - elapsed : null;
  useEffect(() => {
    if (remaining !== null && remaining <= 0 && qs && !done) end(true);
  });

  if (pool.length < 2) {
    return (
      <div className="sh-session sh-end">
        <p className="sh-empty">{t("study.testNotEnough")}</p>
        <button type="button" className="btn" onClick={() => onExit(false)}>{t("study.backToDecks")}</button>
      </div>
    );
  }

  function start() {
    const chosen = shuffle(pool.slice()).slice(0, count);
    setQs(chosen.map((it) => ({ it, choices: it.card.type === "typed" ? [] : testChoices(it, pool) })));
    setAnswers(new Array(chosen.length).fill(null));
    setI(0);
    setStartAt(Date.now());
    setNow(Date.now());
  }
  const isRight = (q: { it: Item }, a: string | null) => {
    if (a === null) return false;
    const want = sides(q.it).a;
    return q.it.card.type === "typed" ? checkTyped(a, want) !== "wrong" : a === want;
  };
  async function end(timeUp = false) {
    if (!qs) return;
    const score = qs.reduce((n, q, k) => n + (isRight(q, answers[k]) ? 1 : 0), 0);
    setDone({ score, timeUp });
    if (!save) return;
    setSaveState("saving");
    try {
      await save({ mode: "test", results: [], seconds: Math.round((Date.now() - startAt) / 1000), score, total: qs.length });
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }
  function answer(a: string) {
    const next = answers.slice();
    next[i] = a;
    setAnswers(next);
    setTyped("");
    if (i + 1 < (qs?.length || 0)) setI(i + 1);
  }

  if (!qs) {
    const opts = [5, 10, 20, 50].filter((n) => n < pool.length);
    return (
      <div className="sh-session sh-test-setup">
        <h3>{t("study.testSetup")}</h3>
        <label className="sh-field">
          <span>{t("study.testQuestions")}</span>
          <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {opts.map((n) => <option key={n} value={n}>{n}</option>)}
            <option value={pool.length}>{t("study.testAll", { n: pool.length })}</option>
          </select>
        </label>
        <label className="sh-field">
          <span>{t("study.testTime")}</span>
          <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            <option value={0}>{t("study.testNoLimit")}</option>
            {[2, 5, 10, 20, 30].map((n) => <option key={n} value={n}>{tp("study.testMinutes", n)}</option>)}
          </select>
        </label>
        {deck.tests.length > 0 && (
          <div className="sh-history">
            <div className="small muted">{t("study.testHistory")}</div>
            <div className="sh-history-row" translate="no">
              {deck.tests.slice(-5).reverse().map((x) => (
                <span key={x.at} className="sh-pill">{`${x.score}/${x.total}`}</span>
              ))}
            </div>
          </div>
        )}
        <div className="sh-row">
          <button type="button" className="btn primary" onClick={start}>{t("study.testStart")}</button>
          <button type="button" className="link small" onClick={() => onExit(false)}>{t("common.cancel")}</button>
        </div>
      </div>
    );
  }

  if (done) {
    const pct = Math.round((done.score / qs.length) * 100);
    return (
      <div className="sh-session sh-end">
        {done.timeUp && <p className="sh-verdict wrong">{t("study.testTimeUp")}</p>}
        <h3>{t("study.testResult", { score: done.score, total: qs.length, pct })}</h3>
        <div className="sh-bar big"><span style={{ width: `${pct}%` }} /></div>
        {saveState === "saving" && <p className="small muted" role="status">{t("study.saving")}</p>}
        {saveState === "error" && <p className="error small" role="alert">{t("study.saveFailed")}</p>}
        <div className="small muted">{t("study.testReview")}</div>
        <ol className="sh-test-review">
          {qs.map((q, k) => (
            <li key={k} className={isRight(q, answers[k]) ? "right" : "wrong"}>
              <Face text={sides(q.it).q} className="inline" />
              <span className="small">{isRight(q, answers[k]) ? "✅" : `❌ ${t("study.answerWas", { a: sides(q.it).a })}`}</span>
            </li>
          ))}
        </ol>
        <div className="sh-row">
          <button type="button" className="btn" onClick={() => onExit(saveState === "saved")}>{t("study.backToDecks")}</button>
          <button type="button" className="link small" onClick={() => { setDone(null); setQs(null); setSaveState(""); }}>{t("study.studyAgain")}</button>
        </div>
      </div>
    );
  }

  const q = qs[i];
  const last = i === qs.length - 1;
  return (
    <div className="sh-session">
      <div className="sh-session-top">
        <span className="muted small">{t("study.testOf", { i: i + 1, n: qs.length })}</span>
        <span className={`small sh-timer ${remaining !== null && remaining < 30 ? "low" : ""}`} translate="no">{fmtClock(remaining !== null ? Math.max(0, remaining) : elapsed)}</span>
        <button type="button" className="link small" onClick={() => end(false)}>{t("study.testFinish")}</button>
      </div>
      <div className="sh-card" style={{ borderColor: deck.color }}>
        <Face text={sides(q.it).q} className="sh-q" />
        {q.it.card.type === "typed" ? (
          <>
            <input
              className="sh-input"
              value={answers[i] !== null && !typed ? (answers[i] as string) : typed}
              autoFocus
              placeholder={t("study.typeHere")}
              aria-label={t("study.typeHere")}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && typed.trim()) answer(typed); }}
            />
            <div className="sh-row">
              <button type="button" className="btn" disabled={!typed.trim()} onClick={() => answer(typed)}>{last ? t("common.save") : t("study.testNext")}</button>
            </div>
          </>
        ) : (
          <div className="sh-choices">
            {q.choices.map((o) => (
              <button key={o} type="button" className={`sh-choice ${answers[i] === o ? "picked" : ""}`} onClick={() => answer(o)}>
                <Face text={o} className="inline" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="sh-dots" aria-hidden="true">
        {qs.map((_, k) => (
          <button key={k} type="button" tabIndex={-1} className={`sh-dot ${k === i ? "on" : ""} ${answers[k] !== null ? "done" : ""}`} onClick={() => setI(k)} />
        ))}
      </div>
      {last && answers.every((a) => a !== null) && (
        <button type="button" className="btn primary sh-show" onClick={() => end(false)}>{t("study.testFinish")}</button>
      )}
    </div>
  );
}

// ======================================================================= Match
export function MatchGame({ deck, cards, save, onExit }: { deck: Deck; cards: Card[]; save: Saver | null; onExit: (changed: boolean) => void }) {
  const { t } = useT();
  const pool = useMemo(() => cards.filter((c) => c.type !== "cloze" || c.front).flatMap((c) => itemsOf(c).slice(0, 1)), [cards]);
  const deal = () => {
    const picked = shuffle(pool.slice()).filter((it, k, a) => a.findIndex((x) => sides(x).a === sides(it).a) === k).slice(0, 6);
    return shuffle(picked.flatMap((it, k) => [{ key: `q${k}`, pair: k, text: sides(it).q }, { key: `a${k}`, pair: k, text: sides(it).a }]));
  };
  const [tiles, setTiles] = useState(deal);
  const [gone, setGone] = useState<Set<number>>(new Set());
  const [sel, setSel] = useState<string | null>(null);
  const [miss, setMiss] = useState<string | null>(null);
  const [startAt, setStartAt] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [won, setWon] = useState<number | null>(null);
  const [best, setBest] = useState(deck.match_best);
  const [saved, setSaved] = useState(false);
  const pairs = tiles.length / 2;

  useEffect(() => {
    if (won !== null) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [won]);

  if (pool.length < 3) {
    return (
      <div className="sh-session sh-end">
        <p className="sh-empty">{t("study.matchNotEnough")}</p>
        <button type="button" className="btn" onClick={() => onExit(false)}>{t("study.backToDecks")}</button>
      </div>
    );
  }

  async function tap(key: string) {
    const tile = tiles.find((x) => x.key === key)!;
    if (gone.has(tile.pair) || won !== null) return;
    if (!sel) return setSel(key);
    if (sel === key) return setSel(null);
    const other = tiles.find((x) => x.key === sel)!;
    if (other.pair === tile.pair) {
      const g = new Set(gone);
      g.add(tile.pair);
      setGone(g);
      setSel(null);
      if (g.size === pairs) {
        const secs = Math.max(1, Math.round((Date.now() - startAt) / 1000));
        setWon(secs);
        if (!best || secs < best) setBest(secs);
        if (save) {
          try {
            await save({ mode: "match", results: [], seconds: secs, match_seconds: secs });
            setSaved(true);
          } catch {
            /* the game still counts on screen */
          }
        }
      }
    } else {
      setMiss(key);
      setSel(null);
      setStartAt((s) => s - 1000); // +1 s penalty for a wrong pair
      setTimeout(() => setMiss(null), 450);
    }
  }
  const again = () => {
    setTiles(deal());
    setGone(new Set());
    setSel(null);
    setWon(null);
    setStartAt(Date.now());
    setNow(Date.now());
  };
  const secs = won ?? Math.max(0, Math.round((now - startAt) / 1000));
  return (
    <div className="sh-session">
      <div className="sh-session-top">
        <span className="muted small">{t("study.matchHint")}</span>
        <span className="small sh-timer" translate="no">{t("study.matchTime", { s: secs })}</span>
        <button type="button" className="link small" onClick={() => onExit(saved)}>{t("study.endSession")}</button>
      </div>
      {best > 0 && <p className="small muted" translate="no">{t("study.matchBest", { s: best })}</p>}
      {won !== null ? (
        <div className="sh-end">
          <h3>{t("study.matchWin", { s: won })}</h3>
          {(!deck.match_best || won < deck.match_best) && <p className="sh-ok">{t("study.matchNewBest")}</p>}
          <div className="sh-row">
            <button type="button" className="btn primary" onClick={again}>{t("study.matchAgain")}</button>
            <button type="button" className="btn" onClick={() => onExit(saved)}>{t("study.backToDecks")}</button>
          </div>
        </div>
      ) : (
        <div className="sh-match">
          {tiles.map((x) => (
            <button
              key={x.key}
              type="button"
              className={`sh-tile ${gone.has(x.pair) ? "gone" : ""} ${sel === x.key ? "sel" : ""} ${miss === x.key ? "miss" : ""}`}
              disabled={gone.has(x.pair)}
              onClick={() => tap(x.key)}
            >
              <Face text={x.text} className="inline" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
