// 4.1w FastAsk: a row of quick-ask chips above the message box + a small manager to make your own.
// Tapping a chip sends its prompt to Rosen straight away (it never goes into the message box).
import { useEffect, useRef, useState } from "react";
import { MAX_BUTTONS, MAX_BUTTONS_PRO, MAX_LABEL, MAX_PROMPT, STARTER_BUTTONS, charLength, cleanButtons, moveButton, newButtonId, type FastAskButton } from "./fastask";
import { t, tp, useT, type TKey } from "./i18n";
import { ProLock } from "./ProBits";

export type FastAskLoad = "loading" | "ready" | "error";

// 4.4w: the 3 starter buttons come from fastask.ts (shared with the Worker, English only).
// While a button is still an untouched starter (same id + same English label/prompt), show it in the
// chosen language. What's stored never changes.
const STARTER_KEYS: Record<string, [TKey, TKey]> = {
  "starter-weather": ["fastask.starterWeatherLabel", "fastask.starterWeatherPrompt"],
  "starter-day": ["fastask.starterDayLabel", "fastask.starterDayPrompt"],
  "starter-quiz": ["fastask.starterQuizLabel", "fastask.starterQuizPrompt"],
};
export function shownButton(b: FastAskButton): FastAskButton {
  const keys = STARTER_KEYS[b.id];
  const starter = STARTER_BUTTONS.find((s) => s.id === b.id);
  if (!keys || !starter || starter.label !== b.label || starter.prompt !== b.prompt) return b;
  return { ...b, label: t(keys[0]), prompt: t(keys[1]) };
}

/** 4.4w: cleanButtons() (shared with the Worker) answers in English; show its messages in the chosen language. */
export function fastAskError(message: string): string {
  let m: RegExpMatchArray | null;
  if (message === "Something went wrong saving your buttons.") return t("fastask.errSave");
  if (message === "Every button needs a name.") return t("fastask.errNoName");
  if ((m = message.match(/^You can have up to (\d+) FastAsk buttons\.$/))) return tp("fastask.errMax", Number(m[1]));
  if ((m = message.match(/^“([\s\S]*)” needs something to ask Rosen\.$/))) return t("fastask.errNoPrompt", { label: m[1] });
  if ((m = message.match(/^Button names can be up to (\d+) characters\.$/))) return tp("fastask.errNameLong", Number(m[1]));
  if ((m = message.match(/^What a button asks can be up to (\d+) characters\.$/))) return tp("fastask.errPromptLong", Number(m[1]));
  return message;
}

export function FastAskBar({
  buttons,
  disabled,
  onAsk,
  onManage,
}: {
  buttons: FastAskButton[];
  disabled: boolean;
  onAsk: (b: FastAskButton) => void;
  onManage: () => void;
}) {
  const { t } = useT();
  return (
    <div className="fastask" role="toolbar" aria-label={t("fastask.toolbar")}>
      {buttons.map(shownButton).map((b) => (
        <button key={b.id} type="button" className="fa-chip" disabled={disabled} title={b.prompt} onClick={() => onAsk(b)}>
          {b.label}
        </button>
      ))}
      <button type="button" className="fa-chip fa-edit" aria-label={t("fastask.edit")} title={t("fastask.editTitle")} onClick={onManage}>
        ✏️{buttons.length === 0 && <span>{" " + t("fastask.addButtons")}</span>}
      </button>
    </div>
  );
}

type Draft = { id: string | null; label: string; prompt: string }; // id null = a new button

export function FastAskManager({
  buttons,
  guest,
  load,
  onSave,
  onRetry,
  onClose,
  onSignUp,
  max = MAX_BUTTONS,
  hidden = 0,
  pro = false,
}: {
  /** 4.3w Rosen Pro: 16 buttons with Pro, 8 without (the server says which). */
  max?: number;
  /** Buttons saved on Pro that the free limit doesn't show (kept, never deleted). */
  hidden?: number;
  pro?: boolean;
  buttons: FastAskButton[];
  guest: boolean;
  load: FastAskLoad;
  onSave: (next: FastAskButton[]) => Promise<boolean>;
  onRetry: () => void;
  onClose: () => void;
  onSignUp?: () => void;
}) {
  const { t, tp } = useT();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState("");
  const [undo, setUndo] = useState<{ button: FastAskButton; index: number } | null>(null);
  const undoTimer = useRef<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [saveError, setSaveError] = useState("");
  const canEdit = !guest && load === "ready";
  const save = (next: FastAskButton[]) =>
    onSave(next).then((ok) => {
      setSaveError(ok ? "" : t("fastask.saveFailed"));
      return ok;
    });

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    boxRef.current?.querySelector<HTMLElement>("button, input, textarea")?.focus();
    return () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      prev?.focus?.();
    };
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (draft) setDraft(null);
      else onClose();
      return;
    }
    if (e.key !== "Tab" || !boxRef.current) return; // keep Tab inside the dialog
    const items = [...boxRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input, textarea")];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  async function saveDraft() {
    if (!draft) return;
    // An untouched starter shown in another language stays exactly as stored if nothing was changed.
    const same = (b: FastAskButton) => {
      const shown = shownButton(b);
      return shown !== b && shown.label === draft.label && shown.prompt === draft.prompt;
    };
    const next = draft.id
      ? buttons.map((b) => (b.id === draft.id ? (same(b) ? b : { ...b, label: draft.label, prompt: draft.prompt }) : b))
      : [...buttons, { id: newButtonId(), label: draft.label, prompt: draft.prompt }];
    const c = cleanButtons(next, max);
    if (!c.ok) return setFormError(fastAskError(c.message));
    setFormError("");
    if (await save(c.value)) setDraft(null);
  }

  function remove(index: number) {
    const button = buttons[index];
    if (!button) return;
    save(buttons.filter((_, i) => i !== index));
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndo({ button, index });
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000);
  }

  function undoDelete() {
    if (!undo) return;
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    const next = buttons.slice();
    next.splice(Math.min(undo.index, next.length), 0, undo.button);
    setUndo(null);
    if (next.length <= max) save(next);
  }

  const full = buttons.length >= max;

  return (
    <div className="fa-scrim" onClick={onClose}>
      <div
        className="fa-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fa-title"
        ref={boxRef}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="fa-head">
          <h2 id="fa-title">{t("fastask.title")}</h2>
          <button type="button" className="fa-x" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        <p className="muted small">{t("fastask.intro")}</p>

        {guest && (
          <div className="fa-guest">
            <p className="small">{t("fastask.guestHint")}</p>
            {onSignUp && <button type="button" className="btn primary" onClick={onSignUp}>{t("chat.createAccount")}</button>}
          </div>
        )}
        {!guest && load === "loading" && <p className="muted small">{t("fastask.loading")}</p>}
        {!guest && load === "error" && (
          <div className="fa-guest">
            <p className="small">{t("fastask.loadFailed")}</p>
            <button type="button" className="btn" onClick={onRetry}>{t("common.retry")}</button>
          </div>
        )}

        <ul className="fa-list">
          {buttons.map((orig, i) => {
            const b = shownButton(orig);
            return draft?.id === b.id ? (
              <li key={b.id} className="fa-row editing">
                <DraftForm draft={draft} setDraft={setDraft} error={formError} onSave={saveDraft} onCancel={() => { setDraft(null); setFormError(""); }} />
              </li>
            ) : (
              <li key={b.id} className="fa-row">
                <div className="fa-text">
                  <div className="fa-label">{b.label}</div>
                  <div className="fa-prompt muted small">{b.prompt}</div>
                </div>
                {canEdit && (
                  <div className="fa-actions">
                    <button type="button" aria-label={t("fastask.moveUp", { label: b.label })} disabled={i === 0} onClick={() => save(moveButton(buttons, i, -1))}>↑</button>
                    <button type="button" aria-label={t("fastask.moveDown", { label: b.label })} disabled={i === buttons.length - 1} onClick={() => save(moveButton(buttons, i, 1))}>↓</button>
                    <button type="button" aria-label={t("fastask.editOne", { label: b.label })} onClick={() => { setFormError(""); setDraft({ id: b.id, label: b.label, prompt: b.prompt }); }}>✏️</button>
                    <button type="button" className="danger" aria-label={t("fastask.deleteOne", { label: b.label })} onClick={() => remove(i)}>🗑</button>
                  </div>
                )}
              </li>
            );
          })}
          {canEdit && buttons.length === 0 && !draft && <li className="muted small fa-empty">{t("fastask.empty")}</li>}
        </ul>

        {canEdit && draft?.id === null && (
          <div className="fa-row editing">
            <DraftForm draft={draft} setDraft={setDraft} error={formError} onSave={saveDraft} onCancel={() => { setDraft(null); setFormError(""); }} />
          </div>
        )}
        {canEdit && !draft && (
          <button type="button" className="btn fa-add" disabled={full} onClick={() => { setFormError(""); setDraft({ id: null, label: "", prompt: "" }); }}>
            {full ? tp("fastask.full", max) : t("fastask.add")}
          </button>
        )}
        {canEdit && !pro && full && <ProLock text={t("pro.fastaskMore", { n: MAX_BUTTONS_PRO })} />}
        {canEdit && hidden > 0 && <p className="muted small">{tp("pro.fastaskHidden", hidden)}</p>}

        {saveError && <p className="fa-error small" role="alert">{saveError}</p>}
        {undo && (
          <div className="fa-undo" role="status">
            <span>{t("fastask.deleted", { label: shownButton(undo.button).label })}</span>
            <button type="button" className="link" onClick={undoDelete}>{t("common.undo")}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function DraftForm({
  draft,
  setDraft,
  error,
  onSave,
  onCancel,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  error: string;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useT();
  const labelLen = charLength(draft.label.trim());
  const promptLen = charLength(draft.prompt.trim());
  const tooLong = labelLen > MAX_LABEL || promptLen > MAX_PROMPT;
  return (
    <div className="fa-form">
      <label className="small">
        {t("fastask.nameLabel")} <span className={`fa-count${labelLen > MAX_LABEL ? " over" : ""}`}>{labelLen}/{MAX_LABEL}</span>
        <input
          value={draft.label}
          placeholder={t("fastask.namePlaceholder")}
          onChange={(e) => setDraft({ ...draft, label: e.target.value.replace(/\n/g, " ") })}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), onSave())}
        />
      </label>
      <label className="small">
        {t("fastask.promptLabel")} <span className={`fa-count${promptLen > MAX_PROMPT ? " over" : ""}`}>{promptLen}/{MAX_PROMPT}</span>
        <textarea rows={3} value={draft.prompt} placeholder={t("fastask.promptPlaceholder")} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
      </label>
      {error && <p className="fa-error small" role="alert">{error}</p>}
      <div className="fa-form-actions">
        <button type="button" className="btn" onClick={onCancel}>{t("common.cancel")}</button>
        <button type="button" className="btn primary" disabled={!draft.label.trim() || !draft.prompt.trim() || tooLong} onClick={onSave}>{t("common.save")}</button>
      </div>
    </div>
  );
}
