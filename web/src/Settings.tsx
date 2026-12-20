import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { LANGS, useT, type Lang } from "./i18n";
import { getTheme, onThemeChange, updatePrefs, type ThemeChoice } from "./prefs";
import {
  CUSTOM_MAX,
  PERSONALITY_ICONS,
  PERSONALITY_IDS,
  canUseCustom,
  getPersonality,
  onPersonalityChange,
  personalityDesc,
  personalityName,
  updatePersonality,
  type PersonalityId,
} from "./personality";
import { GetProButton, ProBadge, openPortal, useBilling, usePro, useUpsell } from "./ProBits";
import { getPro } from "./pro";

const SharedLinksDialog = lazy(() => import("./ShareChat").then((m) => ({ default: m.SharedLinksDialog }))); // 🔗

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
    const items = Array.from(box.current.querySelectorAll<HTMLElement>("button, select, textarea")).filter((el) => !(el as HTMLButtonElement).disabled);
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

        <PersonalitySection />

        {canUseCustom() && <ProSection onClose={onClose} />}

        {canUseCustom() && <SharedLinksEntry />}

        {/* 🔀 AI provider mix (19 Dec 2026): who writes the replies, and what never leaves Rosen */}
        <p className="muted small settings-hint settings-ai-privacy">{t("settings.aiPrivacy")}</p>

        <p className="small settings-status" role="status" aria-live="polite">
          {status === "account" ? t("settings.savedAccount") : status === "device" ? t("settings.savedDevice") : status === "failed" ? t("settings.saveFailed") : ""}
        </p>
      </div>
    </div>
  );
}

/** 4.2w: Rosen's personality (account default; guests: presets in this browser). */
export function PersonalitySection() {
  const { t } = useT();
  const [st, setSt] = useState(getPersonality());
  const [draft, setDraft] = useState(st.custom);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<"" | "saved" | "failed" | "empty">("");
  const [busy, setBusy] = useState(false);
  useEffect(() => onPersonalityChange((s) => setSt(s)), []);
  useEffect(() => {
    if (!editing) setDraft(st.custom);
  }, [st.custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const custom = canUseCustom();
  const { pro } = usePro(); // 4.3w: ✍️ Custom is a Rosen Pro feature (presets stay free)
  const upsell = useUpsell();
  const ids = PERSONALITY_IDS.filter((id) => id !== "custom" || custom);
  const showEditor = custom && pro && (editing || (st.id === "custom" && !!st.custom));
  const shownId = st.id === "custom" && !pro ? "classic" : st.id;
  const [locked, setLocked] = useState(false);

  async function pick(id: PersonalityId) {
    setMsg("");
    if (id === "custom" && !getPro()) {
      setLocked(true); // free: show the Pro note instead (the server would say no too)
      return;
    }
    if (id === "custom" && !st.custom) {
      setEditing(true); // nothing saved yet: write it first, Save picks it
      return;
    }
    setBusy(true);
    try {
      await updatePersonality({ id });
      setMsg("saved");
    } catch {
      setMsg("failed");
    } finally {
      setBusy(false);
    }
  }
  async function saveCustom() {
    const text = draft.replace(/\s+/g, " ").trim();
    if (!text) return setMsg("empty");
    setBusy(true);
    setMsg("");
    try {
      await updatePersonality({ id: "custom", custom: text });
      setEditing(false);
      setMsg("saved");
    } catch {
      setMsg("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="personality-section">
      <div className="settings-label" id="settings-personality-label">{t("personality.title")}</div>
      <p className="muted small settings-hint">{t("personality.hint")}</p>
      <div className="personality-list" role="radiogroup" aria-labelledby="settings-personality-label">
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={shownId === id}
            className={`personality-opt ${shownId === id ? "on" : ""} ${id === "custom" && !pro ? "pro-locked" : ""}`}
            disabled={busy}
            onClick={() => pick(id)}
          >
            <span className="personality-icon" aria-hidden="true">{PERSONALITY_ICONS[id]}</span>
            <span className="personality-text">
              <span className="personality-name">{personalityName(id)}{id === "custom" && !pro && <> <ProBadge /></>}</span>
              <span className="personality-desc muted small">{personalityDesc(id)}</span>
            </span>
          </button>
        ))}
      </div>
      {!custom && <p className="muted small settings-hint">{t("personality.guestCustom")}</p>}
      {custom && !pro && (locked || !!st.custom) && (
        <p className="small settings-hint pro-lock" role="note">
          💎 {st.custom ? t("pro.customKept") : t("pro.customLocked")} {upsell(t("pro.askShort"))} <GetProButton />
        </p>
      )}
      {showEditor && (
        <div className="personality-custom">
          <label className="settings-label" htmlFor="personality-custom">{t("personality.customLabel")}</label>
          <textarea
            id="personality-custom"
            className="personality-textarea"
            rows={3}
            maxLength={CUSTOM_MAX}
            value={draft}
            placeholder={t("personality.customPlaceholder")}
            onChange={(e) => {
              setDraft(e.target.value);
              setEditing(true);
            }}
          />
          <div className="personality-custom-row">
            <span className="muted small">{t("personality.customCount", { n: draft.length, max: CUSTOM_MAX })}</span>
            <button type="button" className="btn small" disabled={busy || !draft.trim() || draft.trim() === st.custom} onClick={saveCustom}>
              {busy ? t("common.saving") : t("common.save")}
            </button>
          </div>
          <p className="muted small settings-hint">{t("personality.customHint")}</p>
        </div>
      )}
      <p className="small settings-status" role="status" aria-live="polite">
        {msg === "saved" ? t("personality.customSaved") : msg === "failed" ? t("personality.saveFailed") : msg === "empty" ? t("personality.writeFirst") : ""}
      </p>
    </div>
  );
}

/** 4.3w: Rosen Pro status (signed in only) + the 🧠 Memory Manager entry. No prices, ever. */
export function ProSection({ onClose }: { onClose?: () => void }) {
  const { t, locale } = useT();
  const { pro } = usePro();
  const billing = useBilling();
  const upsell = useUpsell();
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalErr, setPortalErr] = useState("");
  // 4.3w payments: renewal / end date of a Stripe subscription (Stripe's period end, not Rosen's grace time).
  const date = billing.periodEnd ? new Date(billing.periodEnd).toLocaleDateString(locale ?? "en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";
  const viaStripe = pro && billing.hasCustomer && billing.status && billing.status !== "canceled";
  return (
    <div className="pro-section">
      <div className="settings-label">{t("pro.settingsTitle")}</div>
      <p className="small settings-hint">
        {pro ? <><ProBadge /> {t("pro.statusOn")}</> : t("pro.statusOff")}
      </p>
      {viaStripe && billing.status === "payment_failed" && <p className="small settings-hint error">{t("pro.paymentFailed")}</p>}
      {viaStripe && date && billing.status !== "payment_failed" && (
        <p className="muted small settings-hint">{billing.cancelAtPeriodEnd ? t("pro.endsOn", { date }) : t("pro.renewsOn", { date })}</p>
      )}
      {pro && !viaStripe && billing.enabled && !billing.hasCustomer && <p className="muted small settings-hint">{t("pro.viaAdmin")}</p>}
      {billing.enabled && billing.hasCustomer && (
        <p className="settings-hint">
          <button
            type="button"
            className="btn small manage-sub"
            disabled={portalBusy}
            onClick={async () => {
              setPortalBusy(true);
              setPortalErr("");
              try {
                await openPortal();
              } catch (e: any) {
                setPortalErr(e?.status && e?.message ? e.message : t("pro.checkoutFailed"));
                setPortalBusy(false);
              }
            }}
          >
            {portalBusy ? t("pro.opening") : t("pro.manage")}
          </button>
          {portalErr && <span className="error small" role="alert"> {portalErr}</span>}
        </p>
      )}
      {!pro && (
        <p className="muted small settings-hint">
          {t("pro.perks")} {upsell(t("pro.askShort"))}
        </p>
      )}
      {!pro && <GetProButton className="settings-hint get-pro-block" />}
      <button
        type="button"
        className="btn small memory-open"
        onClick={() => {
          window.dispatchEvent(new CustomEvent("rosen:open-memory"));
          onClose?.();
        }}
      >
        {t("pro.memOpen")}
      </button>
      <p className="muted small settings-hint">{t("pro.memOpenHint")}</p>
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

/** 🔗 Share chats: Settings → Shared links (signed in only). */
function SharedLinksEntry() {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="shared-links-entry">
      <button type="button" className="btn small" onClick={() => setOpen(true)}>{t("sharechat.manage")}</button>
      {open && (
        <Suspense fallback={null}>
          <SharedLinksDialog onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
