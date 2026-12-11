import { useEffect, useRef, useState } from "react";
import { LANGS, useT, type Lang } from "./i18n";
import { getTheme, onThemeChange, updatePrefs, type ThemeChoice } from "./prefs";

/** ⚙️ gear for top bars. Icon-only on phones; opens the Settings panel. */
export function SettingsButton({ className = "" }: { className?: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`settings-btn ${className}`}
        aria-label={t("settings.open")}
        title={t("settings.open")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">⚙️</span>
        <span className="settings-btn-label">{t("settings.open")}</span>
      </button>
      {open && <SettingsPanel onClose={() => setOpen(false)} />}
    </>
  );
}

const THEMES: { id: ThemeChoice; icon: string; key: "settings.light" | "settings.dark" | "settings.device" }[] = [
  { id: "light", icon: "☀️", key: "settings.light" },
  { id: "dark", icon: "🌙", key: "settings.dark" },
  { id: "device", icon: "💻", key: "settings.device" },
];

/** Small modal (bottom sheet on phones): language picker + Light / Dark / Device. */
export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const { t, lang } = useT();
  const [theme, setTheme] = useState<ThemeChoice>(getTheme());
  const [status, setStatus] = useState<"" | "account" | "device" | "failed">("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => onThemeChange(setTheme), []);
  useEffect(() => {
    opener.current = document.activeElement;
    // Focus the dialog itself, not the language <select>: on phones focusing a <select> pops its picker open.
    box.current?.focus({ preventScroll: true });
    return () => (opener.current as HTMLElement | null)?.focus?.();
  }, []);

  async function change(c: { language?: Lang; theme?: ThemeChoice }) {
    setBusy(true);
    try {
      const r = await updatePrefs(c);
      setStatus(r.saved ? "account" : "device");
    } catch {
      setStatus("failed");
    } finally {
      setBusy(false);
    }
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>("button, select")).filter((el) => !(el as HTMLButtonElement).disabled);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (document.activeElement === box.current) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings-panel" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={box} tabIndex={-1} onKeyDown={onKey}>
        <div className="settings-head">
          <h2 id="settings-title">⚙️ {t("settings.title")}</h2>
          <button type="button" className="settings-x" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>

        <label className="settings-label" htmlFor="settings-lang">{t("settings.language")}</label>
        <select id="settings-lang" className="settings-select" value={lang} disabled={busy} onChange={(e) => change({ language: e.target.value as Lang })}>
          {LANGS.map((l) => (
            <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>
          ))}
        </select>
        <p className="muted small settings-hint">{t("settings.languageHint")}</p>

        <div className="settings-label" id="settings-theme-label">{t("settings.theme")}</div>
        <div className="theme-seg" role="radiogroup" aria-labelledby="settings-theme-label">
          {THEMES.map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={theme === o.id}
              className={`theme-seg-btn ${theme === o.id ? "on" : ""}`}
              onClick={() => change({ theme: o.id })}
            >
              <span aria-hidden="true">{o.icon}</span> <span className="theme-seg-text">{t(o.key)}</span>
            </button>
          ))}
        </div>
        <p className="muted small settings-hint">{t("settings.deviceHint")}</p>

        <p className="small settings-status" role="status" aria-live="polite">
          {status === "account" ? t("settings.savedAccount") : status === "device" ? t("settings.savedDevice") : status === "failed" ? t("settings.saveFailed") : ""}
        </p>
      </div>
    </div>
  );
}

/** Compact language switch for the login page (saved on this device only). */
export function LanguageSwitch() {
  const { t, lang } = useT();
  return (
    <div className="lang-switch">
      <label className="sr-only" htmlFor="login-lang">{t("settings.language")}</label>
      <span aria-hidden="true">🌐</span>
      <select id="login-lang" value={lang} onChange={(e) => void updatePrefs({ language: e.target.value as Lang }).catch(() => {})}>
        {LANGS.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>
        ))}
      </select>
    </div>
  );
}
