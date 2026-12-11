// 4.3w Rosen Pro Phase 2 — 🧩 Templates: pick a template, fill in its {blanks}, send it (like a FastAsk tap:
// it never goes into the message box). Pro users can also add / edit / delete templates here.
// Free users (and Pro users after Pro ends) see the list locked; the Worker refuses saves without Pro.
import { useEffect, useRef, useState } from "react";
import { t, tp, useT, type TKey } from "./i18n";
import { STARTER_TEMPLATES, TEMPLATE_LIMITS, cleanTemplates, fillTemplate, newTemplateId, placeholders, type Template } from "./templates";
import { ProLock } from "./ProBits";

export type TemplatesLoad = "idle" | "loading" | "ready" | "error";

/** "[topic]" in the translation files → "{topic}" (square brackets there so each language names its own blanks). */
export const bracesFrom = (s: string) => s.replace(/\[([^[\]\n]{1,30})\]/g, "{$1}");

const STARTER_KEYS: Record<string, [TKey, TKey]> = {
  "starter-summary": ["templates.starterSummaryName", "templates.starterSummaryText"],
  "starter-quiz": ["templates.starterQuizName", "templates.starterQuizText"],
  "starter-explain": ["templates.starterExplainName", "templates.starterExplainText"],
  "starter-plan": ["templates.starterPlanName", "templates.starterPlanText"],
  "starter-email": ["templates.starterEmailName", "templates.starterEmailText"],
  "starter-translate": ["templates.starterTranslateName", "templates.starterTranslateText"],
};

/** An untouched starter template is shown in the app language; anything the user wrote is shown as it is. */
export function shownTemplate(tpl: Template): Template {
  const keys = STARTER_KEYS[tpl.id];
  const starter = STARTER_TEMPLATES.find((s) => s.id === tpl.id);
  if (!keys || !starter || starter.name !== tpl.name || starter.text !== tpl.text) return tpl;
  return { ...tpl, name: t(keys[0]), text: bracesFrom(t(keys[1])) };
}

/** cleanTemplates() (shared with the Worker) answers in English; show its messages in the app language. */
export function templateError(message: string): string {
  let m: RegExpMatchArray | null;
  if (message === "Something went wrong saving your templates.") return t("templates.errSave");
  if (message === "Every template needs a name.") return t("templates.errNoName");
  if ((m = message.match(/^You can have up to (\d+) templates\.$/))) return tp("templates.errMax", Number(m[1]));
  if ((m = message.match(/^“([\s\S]*)” needs some text\.$/))) return t("templates.errNoText", { name: m[1] });
  if ((m = message.match(/^Template names can be up to (\d+) characters\.$/))) return tp("templates.errNameLong", Number(m[1]));
  if ((m = message.match(/^A template can be up to (\d+) characters\.$/))) return tp("templates.errTextLong", Number(m[1]));
  if ((m = message.match(/^A template can have up to (\d+) different \{blanks\}\.$/))) return tp("templates.errBlanks", Number(m[1]));
  return message;
}

type Mode = { kind: "list" } | { kind: "fill"; tpl: Template } | { kind: "edit"; id: string | null; name: string; text: string };

export function TemplatesDialog({
  templates,
  custom = false,
  load,
  pro,
  startWith,
  onUse,
  onSave,
  onRetry,
  onClose,
}: {
  templates: Template[];
  /** true once the user has saved their own list (false = the starters). */
  custom?: boolean;
  load: TemplatesLoad;
  pro: boolean;
  /** Open straight into the fill-in form of this template (a project command that uses a template). */
  startWith?: string | null;
  onUse: (text: string) => void;
  onSave: (next: Template[]) => Promise<string | null>; // null = saved, else an error message
  onRetry: () => void;
  onClose: () => void;
}) {
  const { t, tp } = useT();
  const shown = templates.map(shownTemplate);
  const first = startWith ? shown.find((x) => x.id === startWith) : undefined;
  const [mode, setMode] = useState<Mode>(first && pro ? { kind: "fill", tpl: first } : { kind: "list" });
  const [values, setValues] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    boxRef.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
    return () => prev?.focus?.();
  }, []);
  // A template opened before the list loaded: jump to it once it arrives.
  useEffect(() => {
    if (mode.kind === "list" && startWith && pro && load === "ready") {
      const tpl = shown.find((x) => x.id === startWith);
      if (tpl) setMode({ kind: "fill", tpl });
    }
  }, [load]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (mode.kind !== "list") setMode({ kind: "list" });
      else onClose();
      return;
    }
    if (e.key !== "Tab" || !boxRef.current) return; // keep Tab inside the dialog
    const items = [...boxRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input, textarea, select")];
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && i <= 0) {
      e.preventDefault();
      items[items.length - 1].focus();
    } else if (!e.shiftKey && i === items.length - 1) {
      e.preventDefault();
      items[0].focus();
    }
  }

  function openFill(tpl: Template) {
    setErr("");
    setValues({});
    setMode({ kind: "fill", tpl });
  }
  function sendFilled() {
    if (mode.kind !== "fill") return;
    const r = fillTemplate(mode.tpl.text, values);
    if (!r.ok) {
      setErr(r.missing.length ? t("templates.missing", { names: r.missing.join(", ") }) : t("templates.valueTooLong", { names: r.tooLong.join(", ") }));
      return;
    }
    onUse(r.text);
    onClose();
  }
  async function save(next: Template[]) {
    setBusy(true);
    setErr("");
    const problem = await onSave(next);
    setBusy(false);
    if (problem) setErr(templateError(problem));
    return !problem;
  }
  async function saveEdit() {
    if (mode.kind !== "edit") return;
    const draft = { id: mode.id || newTemplateId(), name: mode.name, text: mode.text };
    const next = mode.id ? templates.map((x) => (x.id === mode.id ? draft : x)) : [...templates, draft];
    const c = cleanTemplates(next); // same checks as the Worker, so most mistakes show without a round trip
    if (!c.ok) return setErr(templateError(c.message));
    if (await save(c.value)) setMode({ kind: "list" });
  }
  const remove = (tpl: Template) => save(templates.filter((x) => x.id !== tpl.id));

  const full = templates.length >= TEMPLATE_LIMITS.templates;
  const editBlanks = mode.kind === "edit" ? placeholders(mode.text) : [];

  return (
    <div className="fa-scrim" onClick={onClose}>
      <div
        ref={boxRef}
        className="fa-dialog tpl-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tpl-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="fa-head">
          <h2 id="tpl-title">{mode.kind === "fill" ? mode.tpl.name : t("templates.title")}</h2>
          <button type="button" className="fa-x" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>

        {mode.kind === "list" && (
          <>
            <p className="muted small">{t("templates.intro")}</p>
            {!pro && <ProLock text={custom && templates.length ? t("templates.keptLocked") : t("templates.locked")} />}
            {load === "loading" && <p className="muted small">{t("templates.loading")}</p>}
            {load === "error" && (
              <div>
                <p className="small">{t("templates.loadFailed")}</p>
                <button type="button" className="btn" onClick={onRetry}>{t("common.retry")}</button>
              </div>
            )}
            {load === "ready" && shown.length === 0 && <p className="muted small">{t("templates.empty")}</p>}
            {load === "ready" && (
              <ul className="tpl-list">
                {shown.map((tpl, i) => (
                  <li key={tpl.id} className="tpl-item">
                    <div className="tpl-main">
                      <div className="tpl-name">{tpl.name}</div>
                      <div className="tpl-text muted small">{tpl.text}</div>
                    </div>
                    <div className="tpl-actions">
                      <button type="button" className="btn small-btn" disabled={!pro} aria-label={t("templates.useLabel", { name: tpl.name })} onClick={() => openFill(tpl)}>
                        {t("templates.use")}
                      </button>
                      {pro && (
                        <>
                          <button type="button" className="link small" disabled={busy} aria-label={t("templates.edit", { name: tpl.name })} onClick={() => { setErr(""); setMode({ kind: "edit", id: templates[i].id, name: tpl.name, text: tpl.text }); }}>
                            {t("common.edit")}
                          </button>
                          <button type="button" className="link small danger" disabled={busy} aria-label={t("templates.remove", { name: tpl.name })} onClick={() => remove(templates[i])}>
                            {t("common.delete")}
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {pro && load === "ready" && (
              full ? (
                <p className="muted small">{tp("templates.full", templates.length)}</p>
              ) : (
                <button type="button" className="btn tpl-add" disabled={busy} onClick={() => { setErr(""); setMode({ kind: "edit", id: null, name: "", text: "" }); }}>
                  {t("templates.add")}
                </button>
              )
            )}
          </>
        )}

        {mode.kind === "fill" && (
          <div className="fa-form tpl-fill">
            {placeholders(mode.tpl.text).length === 0 && <p className="muted small">{t("templates.noBlanks")}</p>}
            {placeholders(mode.tpl.text).length > 0 && <p className="muted small">{t("templates.fillHint")}</p>}
            {placeholders(mode.tpl.text).map((name) => (
              <label key={name} className="tpl-field">
                <span className="small">{name}</span>
                <input
                  value={values[name] || ""}
                  maxLength={TEMPLATE_LIMITS.value}
                  onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
                  onKeyDown={(e) => e.key === "Enter" && sendFilled()}
                />
              </label>
            ))}
            <div className="tpl-preview">
              <div className="small muted">{t("templates.preview")}</div>
              <div className="small">{(() => { const r = fillTemplate(mode.tpl.text, values); return r.ok ? r.text : mode.tpl.text; })()}</div>
            </div>
            <div className="fa-form-actions">
              <button type="button" className="btn primary" onClick={sendFilled}>{t("templates.send")}</button>
              <button type="button" className="link small" onClick={() => setMode({ kind: "list" })}>{t("common.back")}</button>
            </div>
          </div>
        )}

        {mode.kind === "edit" && (
          <div className="fa-form tpl-edit">
            <label className="tpl-field">
              <span className="small">{t("templates.nameLabel")}</span>
              <input value={mode.name} placeholder={t("templates.namePh")} onChange={(e) => setMode({ ...mode, name: e.target.value })} />
              <span className="muted small" translate="no">{`${Array.from(mode.name).length}/${TEMPLATE_LIMITS.name}`}</span>
            </label>
            <label className="tpl-field">
              <span className="small">{t("templates.textLabel")}</span>
              <textarea rows={4} value={mode.text} placeholder={bracesFrom(t("templates.textPh"))} onChange={(e) => setMode({ ...mode, text: e.target.value })} />
              <span className="muted small" translate="no">{`${Array.from(mode.text).length}/${TEMPLATE_LIMITS.text}`}</span>
            </label>
            <p className="muted small">{t("templates.textHint", { example: `{${t("templates.exampleBlank")}}` })}</p>
            {editBlanks.length > 0 && <p className="small">{t("templates.blanksFound", { names: editBlanks.join(", ") })}</p>}
            <div className="fa-form-actions">
              <button type="button" className="btn primary" disabled={busy} onClick={saveEdit}>{busy ? t("common.saving") : t("common.save")}</button>
              <button type="button" className="link small" onClick={() => setMode({ kind: "list" })}>{t("common.cancel")}</button>
            </div>
          </div>
        )}
        {err && <p className="error small" role="alert">{err}</p>}
      </div>
    </div>
  );
}
