// 4.1w FastAsk: a row of quick-ask chips above the message box + a small manager to make your own.
// Tapping a chip sends its prompt to Rosen straight away (it never goes into the message box).
import { useEffect, useRef, useState } from "react";
import { MAX_BUTTONS, MAX_LABEL, MAX_PROMPT, charLength, cleanButtons, moveButton, newButtonId, type FastAskButton } from "./fastask";

export type FastAskLoad = "loading" | "ready" | "error";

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
  return (
    <div className="fastask" role="toolbar" aria-label="FastAsk buttons">
      {buttons.map((b) => (
        <button key={b.id} type="button" className="fa-chip" disabled={disabled} title={b.prompt} onClick={() => onAsk(b)}>
          {b.label}
        </button>
      ))}
      <button type="button" className="fa-chip fa-edit" aria-label="Edit FastAsk buttons" title="Make your own FastAsk buttons" onClick={onManage}>
        ✏️{buttons.length === 0 && <span> Add FastAsk buttons</span>}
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
}: {
  buttons: FastAskButton[];
  guest: boolean;
  load: FastAskLoad;
  onSave: (next: FastAskButton[]) => Promise<boolean>;
  onRetry: () => void;
  onClose: () => void;
  onSignUp?: () => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState("");
  const [undo, setUndo] = useState<{ button: FastAskButton; index: number } | null>(null);
  const undoTimer = useRef<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [saveError, setSaveError] = useState("");
  const canEdit = !guest && load === "ready";
  const save = (next: FastAskButton[]) =>
    onSave(next).then((ok) => {
      setSaveError(ok ? "" : "Couldn't save that change. Check your connection and try again.");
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
    const next = draft.id
      ? buttons.map((b) => (b.id === draft.id ? { ...b, label: draft.label, prompt: draft.prompt } : b))
      : [...buttons, { id: newButtonId(), label: draft.label, prompt: draft.prompt }];
    const c = cleanButtons(next);
    if (!c.ok) return setFormError(c.message);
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
    if (next.length <= MAX_BUTTONS) save(next);
  }

  const full = buttons.length >= MAX_BUTTONS;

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
          <h2 id="fa-title">⚡ FastAsk</h2>
          <button type="button" className="fa-x" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <p className="muted small">Tap a button above the message box and Rosen answers straight away.</p>

        {guest && (
          <div className="fa-guest">
            <p className="small">Sign in to make your own buttons. They're saved to your account and follow you to every device.</p>
            {onSignUp && <button type="button" className="btn primary" onClick={onSignUp}>Create a free account</button>}
          </div>
        )}
        {!guest && load === "loading" && <p className="muted small">Loading your buttons…</p>}
        {!guest && load === "error" && (
          <div className="fa-guest">
            <p className="small">Couldn't load your buttons.</p>
            <button type="button" className="btn" onClick={onRetry}>Try again</button>
          </div>
        )}

        <ul className="fa-list">
          {buttons.map((b, i) =>
            draft?.id === b.id ? (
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
                    <button type="button" aria-label={`Move ${b.label} up`} disabled={i === 0} onClick={() => save(moveButton(buttons, i, -1))}>↑</button>
                    <button type="button" aria-label={`Move ${b.label} down`} disabled={i === buttons.length - 1} onClick={() => save(moveButton(buttons, i, 1))}>↓</button>
                    <button type="button" aria-label={`Edit ${b.label}`} onClick={() => { setFormError(""); setDraft({ id: b.id, label: b.label, prompt: b.prompt }); }}>✏️</button>
                    <button type="button" className="danger" aria-label={`Delete ${b.label}`} onClick={() => remove(i)}>🗑</button>
                  </div>
                )}
              </li>
            ),
          )}
          {canEdit && buttons.length === 0 && !draft && <li className="muted small fa-empty">No buttons yet. Add one below.</li>}
        </ul>

        {canEdit && draft?.id === null && (
          <div className="fa-row editing">
            <DraftForm draft={draft} setDraft={setDraft} error={formError} onSave={saveDraft} onCancel={() => { setDraft(null); setFormError(""); }} />
          </div>
        )}
        {canEdit && !draft && (
          <button type="button" className="btn fa-add" disabled={full} onClick={() => { setFormError(""); setDraft({ id: null, label: "", prompt: "" }); }}>
            {full ? `You have ${MAX_BUTTONS}, the most you can have` : "＋ Add a button"}
          </button>
        )}

        {saveError && <p className="fa-error small" role="alert">{saveError}</p>}
        {undo && (
          <div className="fa-undo" role="status">
            <span>Deleted “{undo.button.label}”</span>
            <button type="button" className="link" onClick={undoDelete}>Undo</button>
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
  const labelLen = charLength(draft.label.trim());
  const promptLen = charLength(draft.prompt.trim());
  const tooLong = labelLen > MAX_LABEL || promptLen > MAX_PROMPT;
  return (
    <div className="fa-form">
      <label className="small">
        Button name <span className={`fa-count${labelLen > MAX_LABEL ? " over" : ""}`}>{labelLen}/{MAX_LABEL}</span>
        <input
          value={draft.label}
          placeholder="e.g. ☀️ Weather today"
          onChange={(e) => setDraft({ ...draft, label: e.target.value.replace(/\n/g, " ") })}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), onSave())}
        />
      </label>
      <label className="small">
        What it asks Rosen <span className={`fa-count${promptLen > MAX_PROMPT ? " over" : ""}`}>{promptLen}/{MAX_PROMPT}</span>
        <textarea rows={3} value={draft.prompt} placeholder="e.g. What's the weather like today?" onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
      </label>
      {error && <p className="fa-error small" role="alert">{error}</p>}
      <div className="fa-form-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn primary" disabled={!draft.label.trim() || !draft.prompt.trim() || tooLong} onClick={onSave}>Save</button>
      </div>
    </div>
  );
}
