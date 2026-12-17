// 📚 Study Hub Phase 4 (browser): 🤖 study-automation quick-create (deck view), 👥 deck sharing (deck view) and the
// hub's "👥 Shared with me" list (view cards / Copy to my decks / Leave). The Worker checks every rule again.
import { useEffect, useState } from "react";
import { api } from "./api";
import { useT } from "./i18n";
import { ProLock } from "./ProBits";
import { bodyFrom, browserTz, fmtWhen, studyDraft } from "./AutomationsPage";
import type { Automation, StudyKind } from "./automations";
import type { Deck } from "./study";
import type { DeckSharesState, SharedDeck } from "./deckshares";

const errText = (e: unknown, fallback: string) => String((e as any)?.message || "") || fallback;

/** Deck view: one tap makes a 📚 / ⏳ / 📈 automation for this deck with sensible defaults (Pro). */
export function DeckAutomationsRow({ deck, pro }: { deck: Deck; pro: boolean }) {
  const { t, locale } = useT();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const make = async (kind: StudyKind) => {
    setBusy(true);
    setMsg(null);
    try {
      const d = studyDraft(kind, kind === "study_weekly" ? "" : deck.id, t);
      if (kind !== "study_weekly") d.title = `${d.title} · ${deck.name}`.slice(0, 60);
      const r = await api<{ automation: Automation }>("/api/automations", { method: "POST", body: JSON.stringify(bodyFrom(d, browserTz())) });
      setMsg({ ok: true, text: t("studyauto.quickMade", { name: r.automation.title, when: fmtWhen(r.automation.next_run_at, locale) }) });
    } catch (e) {
      setMsg({ ok: false, text: errText(e, t("common.somethingWrong")) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sh-panel sh-auto-row">
      <div className="section-label">{t("studyauto.quickTitle")}</div>
      {!pro ? (
        <ProLock text={t("studyauto.quickPro")} />
      ) : (
        <>
          <div className="sh-row">
            <button type="button" className="btn small" disabled={busy} onClick={() => make("study_daily")}>{t("studyauto.quickDaily")}</button>
            <button type="button" className="btn small" disabled={busy || !deck.exam_date} title={deck.exam_date ? "" : t("studyauto.quickNeedsExam")} onClick={() => make("study_countdown")}>{t("studyauto.quickCountdown")}</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => make("study_weekly")}>{t("studyauto.quickWeekly")}</button>
          </div>
          {!deck.exam_date && <p className="small muted">{t("studyauto.quickNeedsExam")}</p>}
        </>
      )}
      {msg && <p className={`small ${msg.ok ? "sh-ok" : "error"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
    </div>
  );
}

/** Deck view: 👥 share this deck by email (Free 2 / Pro 20 shared decks, 10 people each). */
export function DeckShareRow({ deck }: { deck: Deck }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DeckSharesState | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const base = `/api/study/deck-shares/${encodeURIComponent(deck.id)}`;
  useEffect(() => {
    if (open && !state) api<DeckSharesState>(base).then(setState, (e) => setErr(errText(e, t("common.somethingWrong"))));
  }, [open]);
  const run = async (fn: () => Promise<DeckSharesState>) => {
    setBusy(true);
    setErr("");
    try {
      setState(await fn());
    } catch (e) {
      setErr(errText(e, t("common.somethingWrong")));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <div className="sh-row">
        <button type="button" className="btn small" onClick={() => setOpen(true)}>{t("studyauto.shareButton")}</button>
      </div>
    );
  return (
    <div className="sh-panel sh-share">
      <div className="section-label">{t("studyauto.shareTitle")}</div>
      <p className="small muted">{t("studyauto.shareAbout")}</p>
      {state && (
        <>
          {state.recipients.length === 0 ? (
            <p className="small muted">{t("studyauto.shareNobody")}</p>
          ) : (
            <ul className="sh-share-list">
              {state.recipients.map((r) => (
                <li key={r.uid} className="small">
                  <span>{r.email}</span>{" "}
                  <button type="button" className="link small danger" disabled={busy} aria-label={t("studyauto.shareRevokeLabel", { email: r.email })} onClick={() => run(() => api<DeckSharesState>(`${base}/${encodeURIComponent(r.uid)}`, { method: "DELETE" }))}>
                    {t("studyauto.shareRevoke")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="sh-row">
            <input type="email" value={email} placeholder={t("studyauto.shareEmailPh")} aria-label={t("studyauto.shareEmailPh")} onChange={(e) => setEmail(e.target.value)} />
            <button
              type="button"
              className="btn small primary"
              disabled={busy || !email.trim()}
              onClick={() =>
                run(async () => {
                  const r = await api<DeckSharesState>(base, { method: "POST", body: JSON.stringify({ email: email.trim() }) });
                  setEmail("");
                  return r;
                })
              }
            >
              {t("studyauto.shareAdd")}
            </button>
          </div>
          <p className="small muted" translate="no">{t("studyauto.shareUsage", { used: state.used, limit: state.limit })}</p>
          {state.recipients.length > 0 && (
            <button type="button" className="link small danger" disabled={busy} onClick={() => run(() => api<DeckSharesState>(base, { method: "DELETE" }))}>{t("studyauto.shareStop")}</button>
          )}
        </>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
      <button type="button" className="link small" onClick={() => setOpen(false)}>{t("studyauto.sharedClose")}</button>
    </div>
  );
}

/** Hub: decks other people shared with me. Copy = my own deck with fresh progress (my limits apply). */
export function SharedWithMe({ onCopied }: { onCopied: (d: Deck) => void }) {
  const { t, tp } = useT();
  const [list, setList] = useState<SharedDeck[] | null>(null);
  const [viewing, setViewing] = useState<{ id: string; name: string; cards: { id: string; front: string; back: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api<{ decks: SharedDeck[] }>("/api/study/shared").then((r) => setList(r.decks || []), () => setList([]));
  }, []);
  if (!list || !list.length) return null;
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg({ ok: false, text: errText(e, t("studyauto.sharedFailed")) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sh-shared">
      <div className="section-label">{t("studyauto.sharedWithMe")}</div>
      <ul className="sh-share-list">
        {list.map((s) => (
          <li key={s.share_id} className="sh-panel">
            <div>
              <span aria-hidden="true">{s.emoji}</span> <strong>{s.name}</strong>
              <div className="small muted">{t("studyauto.sharedBy", { email: s.owner_email, n: s.card_count })}</div>
            </div>
            <div className="sh-row">
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const r = await api<{ cards: { id: string; front: string; back: string }[] }>(`/api/study/shared/${encodeURIComponent(s.share_id)}`);
                    setViewing({ id: s.share_id, name: s.name, cards: r.cards || [] });
                  })
                }
              >
                {t("studyauto.sharedView")}
              </button>
              <button
                type="button"
                className="btn small primary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const r = await api<{ deck: Deck }>(`/api/study/shared/${encodeURIComponent(s.share_id)}/copy`, { method: "POST", body: "{}" });
                    onCopied(r.deck);
                    setMsg({ ok: true, text: t("studyauto.sharedCopied") });
                  })
                }
              >
                {t("studyauto.sharedCopy")}
              </button>
              <button
                type="button"
                className="link small danger"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (typeof window !== "undefined" && !window.confirm(t("studyauto.sharedLeaveConfirm", { name: s.name }))) return;
                    await api(`/api/study/shared/${encodeURIComponent(s.share_id)}`, { method: "DELETE" });
                    setList((l) => (l || []).filter((x) => x.share_id !== s.share_id));
                  })
                }
              >
                {t("studyauto.sharedLeave")}
              </button>
            </div>
            {viewing?.id === s.share_id && (
              <div className="sh-shared-cards">
                <p className="small muted">{tp("study.cards", viewing.cards.length)}</p>
                <ul className="sh-cards">
                  {viewing.cards.slice(0, 200).map((c) => (
                    <li key={c.id} className="sh-cardrow">
                      <div className="sh-cardrow-text">
                        <div className="sh-mini">{c.front}</div>
                        <div className="sh-mini muted">{c.back}</div>
                      </div>
                    </li>
                  ))}
                </ul>
                <button type="button" className="link small" onClick={() => setViewing(null)}>{t("studyauto.sharedClose")}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {msg && <p className={`small ${msg.ok ? "sh-ok" : "error"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
    </div>
  );
}
