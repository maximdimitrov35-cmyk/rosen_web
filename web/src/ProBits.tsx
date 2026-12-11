// 4.3w Rosen Pro — small shared UI bits: the 💎 badge, the "ask Maxim" lock and the usePro() hook.
// The browser only *shows* Pro; every gate is enforced again by the Worker.
import { useEffect, useState } from "react";
import { useT } from "./i18n";
import { getPro, limitsFor, onProChange, type Limits } from "./pro";

/** true while the signed-in account has Rosen Pro (from /api/me). Guests: always false. */
export function usePro(): { pro: boolean; limits: Limits } {
  const [pro, set] = useState(getPro());
  useEffect(() => onProChange(set), []);
  return { pro, limits: limitsFor(pro) };
}

/** 💎 Pro pill (sidebar account block, Settings, admin list). */
export function ProBadge({ className = "" }: { className?: string }) {
  const { t } = useT();
  return (
    <span className={`pro-badge ${className}`} title={t("pro.badgeLabel")} aria-label={t("pro.badgeLabel")}>
      <span aria-hidden="true">💎</span> {t("pro.badge")}
    </span>
  );
}

/** Tasteful upsell line for a locked feature. Never shows a price. */
export function ProLock({ text, className = "" }: { text?: string; className?: string }) {
  const { t } = useT();
  return (
    <p className={`pro-lock small ${className}`} role="note">
      <span aria-hidden="true">💎</span> {text || t("pro.askMaxim")}
    </p>
  );
}
