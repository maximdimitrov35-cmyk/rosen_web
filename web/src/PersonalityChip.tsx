import { useEffect, useRef, useState } from "react";
import { useT } from "./i18n";
import {
  PERSONALITY_ICONS,
  PERSONALITY_IDS,
  effectivePersonality,
  getPersonality,
  onPersonalityChange,
  personalityName,
  type PersonalityId,
} from "./personality";
import { GetProButton, usePro, useUpsell } from "./ProBits";

/**
 * 4.2w: the chip in the chat top bar. Shows the personality this chat uses and lets the user give
 * this chat its own (or go back to the account default). Signed-in saved chats only.
 */
export function PersonalityChip({
  override,
  onChange,
}: {
  override?: PersonalityId;
  onChange: (id: PersonalityId | null) => Promise<void>;
}) {
  const { t } = useT();
  const [acct, setAcct] = useState(getPersonality());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const { pro } = usePro(); // 4.3w: ✍️ Custom is Rosen Pro only
  const upsell = useUpsell();
  useEffect(() => onPersonalityChange(setAcct), []);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent | TouchEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("touchstart", away);
    };
  }, [open]);

  const current = effectivePersonality(override, acct, pro);
  const accountId = effectivePersonality(undefined, acct, pro);
  const options = PERSONALITY_IDS.filter((id) => id !== "custom" || (pro && !!acct.custom));

  async function choose(id: PersonalityId | null) {
    setBusy(true);
    setErr("");
    try {
      await onChange(id);
      setOpen(false);
    } catch {
      setErr(t("personality.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      wrap.current?.querySelector<HTMLButtonElement>(".personality-chip")?.focus();
    }
  }

  return (
    <div className="personality-chip-wrap" ref={wrap} onKeyDown={onKey}>
      <button
        type="button"
        className={`personality-chip ${override ? "own" : ""}`}
        aria-label={`${t("personality.chipLabel")}: ${personalityName(current)}`}
        title={`${t("personality.chipLabel")}: ${personalityName(current)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden="true">{PERSONALITY_ICONS[current]}</span>
        <span className="personality-chip-name">{personalityName(current)}</span>
      </button>
      {open && (
        <div className="personality-menu" role="menu" aria-label={t("personality.menuTitle")}>
          <div className="personality-menu-title muted small">{t("personality.menuTitle")}</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!override}
            className={`personality-menu-item ${!override ? "on" : ""}`}
            disabled={busy}
            onClick={() => choose(null)}
          >
            <span aria-hidden="true">{PERSONALITY_ICONS[accountId]}</span>{" "}
            {t("personality.useDefault", { name: personalityName(accountId) })}
          </button>
          <div className="personality-menu-sep" role="separator" />
          {options.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={override === id}
              className={`personality-menu-item ${override === id ? "on" : ""}`}
              disabled={busy}
              onClick={() => choose(id)}
            >
              <span aria-hidden="true">{PERSONALITY_ICONS[id]}</span> {personalityName(id)}
            </button>
          ))}
          {!pro ? (
            <div className="small personality-menu-note pro-lock">💎 {t("pro.customLocked")} {upsell(t("pro.askShort"))} <GetProButton /></div>
          ) : (
            !acct.custom && <div className="muted small personality-menu-note">{t("personality.customMissing")}</div>
          )}
          {err && <div className="small personality-menu-err" role="alert">{err}</div>}
        </div>
      )}
    </div>
  );
}
