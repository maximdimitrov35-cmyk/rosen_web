// 🔗 The public page of a shared chat: /s/<id>. Works without an account.
// - A read-only snapshot. Checklists can be ticked and quizzes played here, but nothing is saved.
// - Quiz answers are NOT in the page data: each pick asks the server for that one question's answer.
// - Signed-in viewers can "Continue this chat" (copy into a new chat of their own).
import { useEffect, useRef, useState } from "react";
import { api, ApiError, publicPost } from "./api";
import { useT } from "./i18n";
import RichReply from "./RichReply";
import SpeakButton from "./Speak";
import type { UiState, UiValue } from "./blocks";
import { OPEN_CHAT_KEY, SQUIZ_RE, splitShared, type SharedChatView, type SharedMessage, type SharedQuizPublic } from "./shareCore";
import { renderMarkdown, siteName } from "./ChatApp";

const REPORT_EMAIL = "rosen.ai.noreply@gmail.com";
const viewedKey = (id: string) => `rosen_share_viewed:${id}`;

export default function SharedChatPage({ id, signedIn }: { id: string; signedIn: boolean }) {
  const { t, tp, locale } = useT();
  const [view, setView] = useState<SharedChatView | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    // Never indexed (the Worker also sends X-Robots-Tag), and no referrer with the link in it.
    const metas = [
      ["robots", "noindex, nofollow"],
      ["referrer", "no-referrer"],
    ].map(([name, content]) => {
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.appendChild(m);
      return m;
    });
    return () => metas.forEach((m) => m.remove());
  }, []);

  useEffect(() => {
    let live = true;
    (signedIn ? api<SharedChatView>(`/api/share/${id}`) : fetch(`/api/share/${id}`).then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new ApiError(d.error || "", r.status, d);
      return d as SharedChatView;
    }))
      .then((v) => {
        if (!live) return;
        setView(v);
        document.title = `${v.title} · Rosen`;
        // One view per browser per link, never the owner's own visits.
        try {
          if (!v.mine && !localStorage.getItem(viewedKey(id))) {
            localStorage.setItem(viewedKey(id), "1");
            publicPost(`/api/share/${id}/view`, {}).catch(() => {});
          }
        } catch {
          /* private mode: skip counting */
        }
      })
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
  }, [id, signedIn]);

  async function continueChat() {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ id: string }>(`/api/share/${id}/continue`, { method: "POST" });
      try {
        sessionStorage.setItem(OPEN_CHAT_KEY, r.id);
      } catch {
        /* ignore */
      }
      location.assign("/");
    } catch (e: any) {
      setErr(e?.message || t("common.somethingWrong"));
      setBusy(false);
    }
  }

  if (missing)
    return (
      <div className="center">
        <div className="share-missing">
          <h2>🔗 {t("sharechat.notFound")}</h2>
          <p className="muted">{t("sharechat.notFoundHint")}</p>
          <a className="btn primary" href="/">{t("sharechat.goHome")}</a>
        </div>
      </div>
    );
  if (!view) return <div className="center"><div className="spinner" /></div>;

  const when = view.updated_at || view.created_at;
  const date = when ? new Date(when).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) : "";
  return (
    <div className="share-page">
      <header className="share-top">
        <a className="share-brand" href="/">
          <span className="msg-avatar" aria-hidden="true">Р</span> {t("sharechat.banner")}
        </a>
        <a className="btn small primary" href="/">{t("sharechat.tryRosen")}</a>
      </header>
      <main className="share-main">
        <h1 className="share-title">{view.title}</h1>
        <p className="muted small">
          {view.owner ? t("sharechat.sharedBy", { name: view.owner }) : t("sharechat.sharedByAnon")}
          {date && <> · {t("sharechat.snapshotOf", { date })}</>}
        </p>
        {view.trimmed > 0 && <p className="muted small">{tp("sharechat.olderLeftOut", view.trimmed)}</p>}
        <div className="share-messages">
          {view.messages.map((m, i) => (
            <SharedMessageView key={i} shareId={id} index={i} m={m} />
          ))}
        </div>
        <div className="share-foot">
          {view.mine ? (
            <p className="muted small">{t("sharechat.yours")}</p>
          ) : signedIn ? (
            <>
              <button type="button" className="btn primary" disabled={busy} onClick={continueChat}>{busy ? t("sharechat.continuing") : t("sharechat.continue")}</button>
              <p className="muted small">{t("sharechat.continueHint")}</p>
            </>
          ) : (
            <a className="btn primary" href="/">{t("sharechat.signInToContinue")}</a>
          )}
          {err && <p className="small error" role="alert">{err}</p>}
          <a
            className="link small share-report"
            href={`mailto:${REPORT_EMAIL}?subject=${encodeURIComponent("Report shared chat " + id)}&body=${encodeURIComponent(location.href)}`}
          >
            {t("sharechat.report")}
          </a>
        </div>
      </main>
    </div>
  );
}

function SharedMessageView({ shareId, index, m }: { shareId: string; index: number; m: SharedMessage }) {
  const { t, tp } = useT();
  const [ui, setUi] = useState<Record<number, UiState>>({}); // local only: ticks here are never saved
  const parts = m.r === "assistant" ? splitShared(m.c) : [];
  const speakText = m.c.replace(SQUIZ_RE, "");
  return (
    <div className={`msg ${m.r}`}>
      {m.r === "assistant" && <div className="msg-avatar">Р</div>}
      <div className="bubble">
        {!!m.a && <div className="muted small share-att">{tp("sharechat.attached", m.a)}</div>}
        {m.t === "image" && (typeof m.img === "number" ? <SharedImage shareId={shareId} n={m.img} /> : <div className="muted small">{t("sharechat.pictureMissing")}</div>)}
        {m.r === "user" ? (
          <div className="plain">{m.c}</div>
        ) : m.t === "image" ? null : (
          parts.map((p, pi) =>
            p.kind === "text" ? (
              <RichReply
                key={pi}
                content={p.text}
                ui={ui[pi]}
                onUi={(key: string, value: UiValue) => setUi((u) => ({ ...u, [pi]: { ...(u[pi] || {}), [key]: value } }))}
                canPlan={false}
                markdown={renderMarkdown}
              />
            ) : m.q && m.q[p.index] ? (
              <SharedQuiz key={pi} shareId={shareId} m={index} z={p.index} quiz={m.q[p.index]} />
            ) : null,
          )
        )}
        {m.r === "assistant" && m.t !== "image" && speakText.trim() && <SpeakButton chatId={`share-${shareId}`} message={{ id: `${shareId}-${index}`, role: "assistant", content: speakText }} />}
        {m.s && m.s.length > 0 && (
          <div className="sources">
            {m.s.slice(0, 6).map((s, i) => (
              <a key={i} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title || siteName(s.url)}>
                🔗 {siteName(s.url) || s.title || t("chat.source")}
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SharedImage({ shareId, n }: { shareId: string; n: number }) {
  const { t } = useT();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/share/${shareId}/image/${n}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: { data: string }) => live && setSrc(`data:image/jpeg;base64,${d.data}`))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [shareId, n]);
  if (failed) return <div className="muted small">{t("sharechat.pictureMissing")}</div>;
  if (!src) return <div className="typing"><span /><span /><span /></div>;
  return (
    <a className="gen-image" href={src} target="_blank" rel="noopener noreferrer">
      <img src={src} alt={t("chat.imageAlt")} />
    </a>
  );
}

type Checked = { picked: number; answer: number; explanation: string };

/** A quiz on the shared page: the right answer comes from the server only after a pick. Nothing is saved. */
export function SharedQuiz({ shareId, m, z, quiz }: { shareId: string; m: number; z: number; quiz: SharedQuizPublic }) {
  const { t, tp } = useT();
  const [checked, setChecked] = useState<Record<number, Checked>>({});
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const known = useRef<Record<number, { answer: number; explanation: string }>>({}); // "Try again" doesn't ask twice
  const answered = Object.keys(checked).length;
  const score = Object.values(checked).filter((c) => c.picked === c.answer).length;
  const finished = answered === quiz.questions.length;

  async function pick(q: number, o: number) {
    if (checked[q] || pending[q]) return;
    const cached = known.current[q];
    if (cached) return setChecked((c) => ({ ...c, [q]: { picked: o, ...cached } }));
    setPending((p) => ({ ...p, [q]: true }));
    try {
      const r = await publicPost<{ answer: number; explanation: string }>(`/api/share/${shareId}/check`, { m, z, q, choice: o });
      known.current[q] = { answer: r.answer, explanation: r.explanation };
      setChecked((c) => ({ ...c, [q]: { picked: o, answer: r.answer, explanation: r.explanation } }));
    } catch {
      /* leave it unanswered; the viewer can tap again */
    } finally {
      setPending((p) => ({ ...p, [q]: false }));
    }
  }

  return (
    <div className="rb rb-quiz">
      <div className="rb-row">
        {quiz.title && <div className="rb-title"><span aria-hidden>🧠</span> {quiz.title}</div>}
        <span className="rb-muted">{answered ? t("blocks.rightOf", { score, answered }) : tp("blocks.questions", quiz.questions.length)}</span>
      </div>
      <div className="rb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((answered / quiz.questions.length) * 100)} aria-label={t("blocks.quizProgress")}>
        <div className="rb-bar-fill" style={{ width: `${(answered / quiz.questions.length) * 100}%` }} />
      </div>
      <ol className="rb-questions">
        {quiz.questions.map((q, qi) => {
          const c = checked[qi];
          return (
            <li key={qi} className="rb-question">
              <div className="rb-q">{q.question}</div>
              <div className="rb-options">
                {q.options.map((o, oi) => {
                  const state = !c ? "" : oi === c.answer ? "right" : oi === c.picked ? "wrong" : "dim";
                  return (
                    <button key={oi} className={`rb-option ${state}`} onClick={() => pick(qi, oi)} disabled={!!c || !!pending[qi]} aria-pressed={c?.picked === oi}>
                      <span className="rb-letter">{String.fromCharCode(65 + oi)}</span>
                      <span>{o}</span>
                      {state === "right" && <span className="rb-mark">✓</span>}
                      {state === "wrong" && <span className="rb-mark">✗</span>}
                    </button>
                  );
                })}
              </div>
              {pending[qi] && <div className="muted small">{t("sharechat.quizChecking")}</div>}
              {c && (
                <div className={`rb-feedback ${c.picked === c.answer ? "right" : "wrong"}`}>
                  {c.picked === c.answer ? t("blocks.correct") : t("blocks.notQuite", { letter: String.fromCharCode(65 + c.answer) })}
                  {c.explanation && <> {c.explanation}</>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {finished && (
        <div className="rb-score">
          <strong>{t("blocks.score")} {score}/{quiz.questions.length}</strong>{" "}
          {score === quiz.questions.length ? t("blocks.perfect") : score / quiz.questions.length >= 0.7 ? t("blocks.niceWork") : t("blocks.anotherLook")}
          <button className="rb-btn" onClick={() => setChecked({})}>{t("blocks.tryAgain")}</button>
        </div>
      )}
      <div className="muted small">{t("sharechat.quizLocal")}</div>
    </div>
  );
}
