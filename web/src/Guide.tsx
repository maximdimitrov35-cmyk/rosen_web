import { useEffect, useRef, useState } from "react";
import { useT } from "./i18n";
import en from "./i18n/en/guide";

/**
 * 5.0w first-time guide: a short, skippable walkthrough.
 * Signed in: shown once (remembered on users/{uid}.guide_seen). Guests: once per browser (localStorage).
 * Reopen any time from "❓ Guide" in the sidebar.
 */
export interface GuideStep {
  icon: string;
  title: string;
  body: string;
}

type GuideKey = keyof typeof en;
/** A step names its dictionary keys; English title/body are filled from the English file. */
const step = (icon: string, titleKey: GuideKey, bodyKey: GuideKey): GuideStep & { titleKey: GuideKey; bodyKey: GuideKey } => ({
  icon,
  title: en[titleKey],
  body: en[bodyKey],
  titleKey,
  bodyKey,
});

export const GUIDE_VERSION = 3; // 2 = 12 Dec 2026 refresh (read aloud, + menu, Projects, Templates, Automations, Pro); 3 = 16 Dec 2026 📚 Study Hub step
export const GUEST_GUIDE_KEY = `rosen_guide_seen_v${GUIDE_VERSION}`;

export const SIGNED_IN_STEPS = [
  step("👋", "welcomeTitle", "welcomeBody"),
  step("📎", "filesTitle", "filesBody"),
  step("🔎", "searchTitle", "searchBody"),
  step("✨", "interactiveTitle", "interactiveBody"),
  step("🔊", "speakTitle", "speakBody"),
  step("⚡", "fastaskTitle", "fastaskBody"),
  step("📅", "tasksTitle", "tasksBody"),
  step("📚", "studyTitle", "studyBody"),
  step("🖼️", "canvasTitle", "canvasBody"), // Canvas + 🎙️ voice + 🎨 sketch (added without a GUIDE_VERSION bump: reopen ❓ Guide to see it)
  step("💰", "financesTitle", "financesBody"),
  step("📁", "projectsTitle", "projectsBody"),
  step("🤖", "automationsTitle", "automationsBody"),
  step("💎", "proTitle", "proBody"),
];

export const GUEST_STEPS = [
  step("👋", "welcomeTitle", "welcomeGuestBody"),
  step("📎", "filesTitle", "filesBody"),
  step("🔎", "searchGuestTitle", "searchGuestBody"),
  step("✨", "interactiveTitle", "interactiveBody"),
  step("⚡", "fastaskTitle", "fastaskGuestBody"),
  step("📚", "studyTitle", "studyGuestBody"),
  step("🖼️", "canvasTitle", "canvasGuestBody"),
  step("🔓", "moreTitle", "moreBody"),
];

export function guestGuideSeen(): boolean {
  try {
    return localStorage.getItem(GUEST_GUIDE_KEY) === "1";
  } catch {
    return true; // storage blocked: don't nag every visit
  }
}

export function markGuestGuideSeen() {
  try {
    localStorage.setItem(GUEST_GUIDE_KEY, "1");
  } catch {
    /* storage blocked */
  }
}

export default function Guide({ guest, onClose }: { guest: boolean; onClose: () => void }) {
  const { t } = useT();
  const steps = guest ? GUEST_STEPS : SIGNED_IN_STEPS;
  const [i, setI] = useState(0);
  const cur = steps[i];
  const last = i === steps.length - 1;
  const primaryRef = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);

  const close = () => {
    if (closed.current) return; // double tap on Done / Skip
    closed.current = true;
    onClose();
  };

  useEffect(() => {
    primaryRef.current?.focus();
  }, [i]);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowRight" && !last) {
      e.preventDefault();
      setI(i + 1);
    } else if (e.key === "ArrowLeft" && i > 0) {
      e.preventDefault();
      setI(i - 1);
    } else if (e.key === "Tab") {
      // keep focus inside the guide
      const els = Array.from(
        (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      );
      if (!els.length) return;
      const first = els[0];
      const end = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        end.focus();
      } else if (!e.shiftKey && document.activeElement === end) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  return (
    <div className="guide-wrap" onKeyDown={onKey}>
      <div className="guide" role="dialog" aria-modal="true" aria-labelledby="guide-title" aria-describedby="guide-body">
        <div className="guide-top">
          <span className="guide-count" aria-live="polite">
            {i + 1} / {steps.length}
          </span>
          {!last && (
            <button className="guide-skip" onClick={close}>
              {t("guide.skip")}
            </button>
          )}
        </div>
        <div className="guide-icon" aria-hidden="true">
          {cur.icon}
        </div>
        <h2 id="guide-title" className="guide-title">
          {t(`guide.${cur.titleKey}`)}
        </h2>
        <p id="guide-body" className="guide-body">
          {t(`guide.${cur.bodyKey}`)}
        </p>
        <div className="guide-dots" aria-hidden="true">
          {steps.map((_, n) => (
            <span key={n} className={`guide-dot ${n === i ? "on" : ""}`} />
          ))}
        </div>
        <div className="guide-actions">
          <button className="btn" onClick={() => setI(i - 1)} disabled={i === 0}>
            {t("common.back")}
          </button>
          <button ref={primaryRef} className="btn primary" onClick={() => (last ? close() : setI(i + 1))}>
            {last ? t("common.done") : t("guide.next")}
          </button>
        </div>
      </div>
    </div>
  );
}
