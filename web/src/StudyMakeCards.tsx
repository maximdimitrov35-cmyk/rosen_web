// 📚 Study Hub Phase 2 (browser): ✨ Make cards (with a preview), the chat FLASHCARDS block's "Save as deck",
// and the 🤔 Explain button. Card text is shown through the same safe cardHtml() as the rest of the Study Hub.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { getLang, useT, type TKey } from "./i18n";
import { ADD_BATCH_MAX, CARD_TYPES, cleanCard, type CardInput, type CardType, type Deck } from "./study";
import { cardHtml } from "./studyRender";
import { DEFAULT_GEN_TYPES, GEN_LIMITS, GEN_COUNT_DEFAULT, GEN_COUNT_MAX, GEN_COUNT_MIN, type GenSource } from "./studygen";

const TYPE_KEY: Record<CardType, TKey> = { basic: "study.typeBasic", reversible: "study.typeReversible", cloze: "study.typeCloze", mc: "study.typeMc", typed: "study.typeTyped" };

/** Saves cards into an existing deck, or a new one (target ""), in batches. Returns the deck and how many were added. */
export async function saveCardsToDeck(target: string, name: string, cards: CardInput[]): Promise<{ deck: Deck; added: number }> {
  let id = target;
  let deck: Deck | null = null;
  if (!id) {
    const r = await api<{ deck: Deck }>("/api/study/decks", { method: "POST", body: JSON.stringify({ deck: { name: name.trim().slice(0, 60) || "Rosen cards" } }) });
    deck = r.deck;
    id = r.deck.id;
  }
  let added = 0;
  for (let i = 0; i < cards.length; i += ADD_BATCH_MAX) {
    const r = await api<{ deck: Deck }>(`/api/study/decks/${id}/cards`, { method: "POST", body: JSON.stringify({ cards: cards.slice(i, i + ADD_BATCH_MAX) }) });
    deck = r.deck;
    added += Math.min(ADD_BATCH_MAX, cards.length - i);
  }
  return { deck: deck!, added };
}

/** Friendly text for an AI error (429 busy / daily cap, anything else). */
export function aiErrorText(e: any, t: (k: TKey, v?: Record<string, string | number>) => string): string {
  const d = e instanceof ApiError ? e.data : null;
  if (e instanceof ApiError && e.status === 429) {
    if (d?.busy) return t("study.genBusy");
    if (d?.limit === "ai" && d?.kind === "gen") return d.upsell ? t("study.genLimitFree", { n: GEN_LIMITS.free.gen }) : t("study.genLimitPro", { n: GEN_LIMITS.pro.gen });
    if (d?.limit === "ai") return String(e.message || t("study.genBusy"));
    return t("study.genBusy");
  }
  if (d?.limit === "decks" || d?.limit === "cards") return String(e.message);
  return String(e?.message || t("study.genFailed"));
}

// ---------------------------------------------------------------- deck picker (existing or new)
function DeckPicker({ decks, canCreateDeck, target, setTarget, name, setName }: {
  decks: Deck[];
  canCreateDeck: boolean;
  target: string;
  setTarget: (v: string) => void;
  name: string;
  setName: (v: string) => void;
}) {
  const { t } = useT();
  return (
    <div className="sh-form-row">
      <label className="sh-field grow">
        <span>{t("study.saveInto")}</span>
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
  );
}

// ---------------------------------------------------------------- one card in the preview
function PreviewCard({ c, onChange, onDelete, onRedo, redoing }: { c: CardInput; onChange: (c: CardInput) => void; onDelete: () => void; onRedo: () => void; redoing: boolean }) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ front: c.front, back: c.back, options: (c.options || []).join("\n") });
  const [err, setErr] = useState("");
  useEffect(() => setDraft({ front: c.front, back: c.back, options: (c.options || []).join("\n") }), [c]);
  const done = () => {
    const r = cleanCard({ type: c.type, front: draft.front, back: draft.back, options: draft.options.split("\n") });
    if (!r.ok) return setErr(r.message);
    setErr("");
    onChange(r.value);
    setEditing(false);
  };
  return (
    <li className="sh-gen-card">
      <div className="sh-gen-head small muted">
        <span>{t(TYPE_KEY[c.type])}</span>
        <span className="sh-gen-actions">
          {!editing && <button type="button" className="link small" onClick={() => setEditing(true)}>{t("study.genEdit")}</button>}
          <button type="button" className="link small" disabled={redoing} onClick={onRedo}>{redoing ? t("study.genRedoing") : t("study.genRedo")}</button>
          <button type="button" className="link small danger" onClick={onDelete}>{t("study.genDelete")}</button>
        </span>
      </div>
      {editing ? (
        <div className="sh-gen-edit">
          <textarea rows={2} value={draft.front} aria-label={t("study.front")} onChange={(e) => setDraft({ ...draft, front: e.target.value })} />
          {c.type !== "cloze" && <textarea rows={2} value={draft.back} aria-label={t("study.back")} onChange={(e) => setDraft({ ...draft, back: e.target.value })} />}
          {c.type === "mc" && <textarea rows={4} value={draft.options} aria-label={t("study.genOptions")} placeholder={t("study.genOptions")} onChange={(e) => setDraft({ ...draft, options: e.target.value })} />}
          {err && <p className="error small" role="alert">{err}</p>}
          <button type="button" className="btn small" onClick={done}>{t("study.genDone")}</button>
        </div>
      ) : (
        <>
          <div className="sh-mini" dangerouslySetInnerHTML={{ __html: cardHtml(c.front) }} />
          {c.back && <div className="sh-mini muted" dangerouslySetInnerHTML={{ __html: cardHtml(c.back) }} />}
          {c.type === "mc" && c.options && <div className="small muted">{c.options.join(" · ")}</div>}
        </>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- ✨ Make cards panel
type SrcKind = GenSource["kind"];
export function MakeCardsPanel({ decks, deckId, cardsLeft, canCreateDeck, guest, onClose, onDone, initialText }: {
  decks: Deck[];
  deckId: string | null;
  initialText?: string; // 🖼️ Canvas Phase 1: text handed over from a Canvas (pasted-text source)
  cardsLeft: number;
  canCreateDeck: boolean;
  guest: boolean;
  onClose: () => void;
  onDone: (d: Deck, n: number) => void;
}) {
  const { t, tp } = useT();
  const [kind, setKind] = useState<SrcKind>(initialText ? "text" : "topic");
  const [topic, setTopic] = useState("");
  const [text, setText] = useState(initialText || "");
  const [file, setFile] = useState<null | { name: string; data: string }>(null);
  const [noteQ, setNoteQ] = useState("");
  const [notes, setNotes] = useState<{ id: string; title: string }[] | null>(null);
  const [note, setNote] = useState<null | { id: string; title: string }>(null);
  const [types, setTypes] = useState<CardType[]>(DEFAULT_GEN_TYPES);
  const [count, setCount] = useState(GEN_COUNT_DEFAULT);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [left, setLeft] = useState<number | null>(null);
  const [cards, setCards] = useState<CardInput[] | null>(null);
  const [redoing, setRedoing] = useState<number | null>(null);
  const [target, setTarget] = useState<string>(deckId || (canCreateDeck ? "" : decks[0]?.id || ""));
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (guest) return;
    api<{ gen: number }>("/api/study/ai").then((r) => setLeft(r.gen)).catch(() => {});
  }, [guest]);
  useEffect(() => {
    if (guest || kind !== "note") return;
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => {
      api<{ notes: { id: string; title: string }[] }>(`/api/study/notes?q=${encodeURIComponent(noteQ.trim())}`).then((r) => setNotes(r.notes)).catch(() => setNotes([]));
    }, 250);
    return () => {
      if (noteTimer.current) clearTimeout(noteTimer.current);
    };
  }, [kind, noteQ, guest]);

  const source = useMemo((): GenSource | null => {
    if (kind === "topic") return topic.trim().length >= 2 ? { kind, topic: topic.trim() } : null;
    if (kind === "text") return text.trim().length >= 20 ? { kind, text } : null;
    if (kind === "note") return note ? { kind, id: note.id } : null;
    return file ? { kind: "file", name: file.name, mime: /\.pdf$/i.test(file.name) ? "application/pdf" : "text/plain", data: file.data } : null;
  }, [kind, topic, text, note, file]);

  if (guest) {
    return (
      <div className="sh-panel sh-form" role="dialog" aria-label={t("study.genTitle")}>
        <h3>{t("study.genTitle")}</h3>
        <p className="small">{t("study.genGuest")}</p>
        <button type="button" className="link small" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    );
  }

  async function onFile(f: File | undefined) {
    setErr("");
    if (!f) return;
    if (f.size > 10_000_000) return setErr(t("study.genFileHint"));
    if (/\.pdf$/i.test(f.name)) {
      const b64 = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1] || "");
        r.onerror = () => rej(r.error);
        r.readAsDataURL(f);
      });
      setFile({ name: f.name, data: b64 });
    } else if (/\.(txt|md|csv|json|py)$/i.test(f.name)) setFile({ name: f.name, data: await f.text() });
    else setErr(t("study.genFileHint"));
  }
  const body = (extra: Record<string, unknown> = {}) => JSON.stringify({ source, types, count, lang: getLang(), ...extra });
  async function generate() {
    if (!source || busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ deck: string; cards: CardInput[]; left: number }>("/api/study/generate", { method: "POST", body: body() });
      setCards(r.cards);
      setLeft(r.left);
      if (!name) setName(r.deck || (note?.title ?? topic).slice(0, 60));
    } catch (e) {
      setErr(aiErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }
  async function redo(i: number) {
    if (!cards || !source) return;
    setRedoing(i);
    setErr("");
    try {
      const keep = cards[i];
      const r = await api<{ card: CardInput }>("/api/study/regenerate", { method: "POST", body: body({ types: [keep.type], avoid: cards.map((c) => c.front) }) });
      setCards((list) => (list ? list.map((c, k) => (k === i ? r.card : c)) : list));
    } catch (e) {
      setErr(aiErrorText(e, t));
    } finally {
      setRedoing(null);
    }
  }
  async function save() {
    if (!cards?.length) return;
    const list = cards.slice(0, cardsLeft);
    if (!list.length) return setErr(t("study.limitCards", { n: cards.length, left: cardsLeft }));
    setSaving(true);
    setErr("");
    try {
      const r = await saveCardsToDeck(target, name, list);
      onDone(r.deck, r.added);
    } catch (e: any) {
      setErr(String(e?.message || t("common.somethingWrong")));
      setSaving(false);
    }
  }
  const toggleType = (ty: CardType) => setTypes((ts) => (ts.includes(ty) ? (ts.length > 1 ? ts.filter((x) => x !== ty) : ts) : [...ts, ty]));

  return (
    <div className="sh-panel sh-form sh-gen" role="dialog" aria-label={t("study.genTitle")}>
      <h3>{t("study.genTitle")}</h3>
      {!cards ? (
        <>
          <div className="sh-field">
            <span>{t("study.genFrom")}</span>
            <div className="sh-seg" role="radiogroup" aria-label={t("study.genFrom")}>
              {(["topic", "text", "note", "file"] as SrcKind[]).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={`sh-seg-btn ${kind === k ? "on" : ""}`} onClick={() => setKind(k)}>
                  {t(k === "topic" ? "study.genSrcTopic" : k === "text" ? "study.genSrcText" : k === "note" ? "study.genSrcNote" : "study.genSrcFile")}
                </button>
              ))}
            </div>
          </div>
          {kind === "topic" && <input className="sh-gen-topic" value={topic} maxLength={300} placeholder={t("study.genTopicPh")} aria-label={t("study.genSrcTopic")} onChange={(e) => setTopic(e.target.value)} />}
          {kind === "text" && <textarea className="sh-paste" rows={6} value={text} placeholder={t("study.genTextPh")} aria-label={t("study.genSrcText")} onChange={(e) => setText(e.target.value)} />}
          {kind === "note" && (
            <div className="sh-gen-notes">
              <input value={noteQ} placeholder={t("study.genNoteSearch")} aria-label={t("study.genNoteSearch")} onChange={(e) => setNoteQ(e.target.value)} />
              <p className="small muted">{t("study.genNotePrivate")}</p>
              {notes && !notes.length && <p className="small muted">{t("study.genNoteNone")}</p>}
              <div className="sh-gen-notelist" role="listbox" aria-label={t("study.genSrcNote")}>
                {(notes || []).map((n) => (
                  <button key={n.id} type="button" role="option" aria-selected={note?.id === n.id} className={`sh-gen-note ${note?.id === n.id ? "on" : ""}`} onClick={() => setNote(n)}>
                    📝 {n.title}
                  </button>
                ))}
              </div>
            </div>
          )}
          {kind === "file" && (
            <div>
              <label className="btn small sh-file">
                {file ? file.name : t("study.genSrcFile")}
                <input type="file" accept=".pdf,.txt,.md,.csv,.json,.py,application/pdf,text/plain" onChange={(e) => onFile(e.target.files?.[0])} hidden />
              </label>
              <p className="small muted">{t("study.genFileHint")}</p>
            </div>
          )}
          <div className="sh-field">
            <span>{t("study.genTypes")}</span>
            <div className="sh-gen-types">
              {CARD_TYPES.map((ty) => (
                <label key={ty} className="sh-check small">
                  <input type="checkbox" checked={types.includes(ty)} onChange={() => toggleType(ty)} /> {t(TYPE_KEY[ty])}
                </label>
              ))}
            </div>
          </div>
          <label className="sh-field">
            <span>{`${t("study.genCount")}: ${count}`}</span>
            <input type="range" min={GEN_COUNT_MIN} max={GEN_COUNT_MAX} step={1} value={count} onChange={(e) => setCount(Number(e.target.value))} />
          </label>
          {err && <p className="error small" role="alert">{err}</p>}
          {busy && <p className="small muted" role="status">{t("study.genWorking")}</p>}
          <div className="sh-row">
            <button type="button" className="btn primary" disabled={!source || busy || left === 0} onClick={generate}>{t("study.genGo")}</button>
            {left !== null && <span className="small muted">{tp("study.genLeft", left)}</span>}
            <button type="button" className="link small" onClick={onClose}>{t("common.cancel")}</button>
          </div>
        </>
      ) : (
        <>
          <h4>{t("study.genPreview")}</h4>
          <p className="small muted">{t("study.genPreviewHint")}</p>
          <ol className="sh-gen-list">
            {cards.map((c, i) => (
              <PreviewCard
                key={i + ":" + c.front}
                c={c}
                redoing={redoing === i}
                onChange={(nc) => setCards((l) => (l ? l.map((x, k) => (k === i ? nc : x)) : l))}
                onDelete={() => setCards((l) => (l ? l.filter((_, k) => k !== i) : l))}
                onRedo={() => redo(i)}
              />
            ))}
          </ol>
          {cards.length > cardsLeft && <p className="small error">{t("study.limitCards", { n: cards.length, left: cardsLeft })}</p>}
          <DeckPicker decks={decks} canCreateDeck={canCreateDeck} target={target} setTarget={setTarget} name={name} setName={setName} />
          {err && <p className="error small" role="alert">{err}</p>}
          <div className="sh-row">
            <button type="button" className="btn primary" disabled={!cards.length || saving || (!target && !canCreateDeck)} onClick={save}>
              {saving ? t("common.saving") : tp("study.genSave", Math.min(cards.length, cardsLeft))}
            </button>
            <button type="button" className="link small" onClick={() => setCards(null)}>{t("study.genBack")}</button>
            <button type="button" className="link small" onClick={onClose}>{t("common.cancel")}</button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- chat: FLASHCARDS block
export function FlashcardsView({ title, cards, saved, canSave, onSaved }: { title: string; cards: CardInput[]; saved: boolean; canSave: boolean; onSaved: () => void }) {
  const { t, tp } = useT();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(cards);
  const [decks, setDecks] = useState<Deck[] | null>(null);
  const [limits, setLimits] = useState<{ decks: number; cards: number } | null>(null);
  const [target, setTarget] = useState("");
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(0);
  useEffect(() => setList(cards), [cards]);
  async function start() {
    setOpen(true);
    setErr("");
    try {
      const r = await api<{ decks: Deck[]; limits: { decks: number; cards: number } }>("/api/study");
      setDecks(r.decks);
      setLimits(r.limits);
      if (r.decks.length >= r.limits.decks) setTarget(r.decks[0]?.id || "");
    } catch (e: any) {
      setErr(String(e?.message || t("common.somethingWrong")));
    }
  }
  async function save() {
    if (!list.length || busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await saveCardsToDeck(target, name || title, list);
      setDone(r.added);
      setOpen(false);
      onSaved();
    } catch (e: any) {
      setErr(String(e?.message || t("common.somethingWrong")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rb rb-flashcards">
      <div className="rb-row">
        <div className="rb-title"><span aria-hidden>🗂️</span> {title || t("study.genPreview")}</div>
        <span className="rb-muted">{tp("study.fcCards", list.length)}</span>
      </div>
      <ol className="rb-fc-list">
        {list.map((c, i) => (
          <li key={i} className="rb-fc">
            <div className="rb-fc-front" dangerouslySetInnerHTML={{ __html: cardHtml(c.front) }} />
            {c.back && <div className="rb-fc-back" dangerouslySetInnerHTML={{ __html: cardHtml(c.back) }} />}
            {c.type === "mc" && c.options && <div className="rb-muted small">{c.options.join(" · ")}</div>}
            {open && !saved && <button type="button" className="link small danger" aria-label={`${t("study.genDelete")} ${i + 1}`} onClick={() => setList((l) => l.filter((_, k) => k !== i))}>{t("study.genDelete")}</button>}
          </li>
        ))}
      </ol>
      {saved ? (
        <div className="rb-added">{done ? tp("study.genSaved", done) : t("study.fcSaved")}</div>
      ) : !canSave ? (
        <div className="rb-muted small">{t("study.fcSignIn")}</div>
      ) : !open ? (
        <button type="button" className="rb-btn" onClick={start}>{t("study.fcSave")}</button>
      ) : (
        <div className="rb-fc-save">
          {decks && limits ? (
            <DeckPicker decks={decks} canCreateDeck={decks.length < limits.decks} target={target} setTarget={setTarget} name={name} setName={setName} />
          ) : (
            !err && <div className="rb-muted small">…</div>
          )}
          {err && <p className="error small" role="alert">{err}</p>}
          <button type="button" className="rb-btn" disabled={busy || !decks || !list.length} onClick={save}>{busy ? t("study.fcSaving") : tp("study.genSave", list.length)}</button>
          <button type="button" className="link small" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 🤔 Explain (after the answer is shown)
export function ExplainButton({ q, a }: { q: string; a: string }) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function go() {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ text: string }>("/api/study/explain", { method: "POST", body: JSON.stringify({ q, a, lang: getLang() }) });
      setText(r.text);
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 429 ? aiErrorText(e, t) : t("study.explainFailed"));
    } finally {
      setBusy(false);
    }
  }
  if (text) return <div className="sh-explain" role="note" dangerouslySetInnerHTML={{ __html: cardHtml(text) }} />;
  return (
    <div className="sh-explain-row">
      <button type="button" className="btn small sh-explain-btn" disabled={busy} onClick={go}>{busy ? t("study.explaining") : t("study.explain")}</button>
      {err && <span className="error small" role="alert">{err}</span>}
    </div>
  );
}
