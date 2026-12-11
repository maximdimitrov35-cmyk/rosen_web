// 4.3w Rosen Pro payments: the little toast after coming back from Stripe Checkout / the Customer Portal.
import { useEffect } from "react";
import { useT } from "./i18n";

export type ProReturn = "success" | "cancel" | "portal";

/** Reads ?pro=… once and removes it from the address bar (so a reload doesn't show the toast again). */
export function readProReturn(): ProReturn | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  const v = url.searchParams.get("pro");
  if (v !== "success" && v !== "cancel" && v !== "portal") return null;
  url.searchParams.delete("pro");
  url.searchParams.delete("session_id");
  window.history.replaceState(null, "", url.pathname + (url.search || "") + url.hash);
  return v;
}

const KEYS = { thanks: "pro.toastThanks", on: "pro.toastOn", slow: "pro.toastSlow", cancel: "pro.toastCancel" } as const;

export function ProReturnToast({ kind, onClose }: { kind: keyof typeof KEYS; onClose: () => void }) {
  const { t } = useT();
  useEffect(() => {
    if (kind === "thanks") return; // stays until /api/me says Pro is on (or "slow")
    const id = setTimeout(onClose, 6000);
    return () => clearTimeout(id);
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="toasts" role="status" aria-live="polite">
      <div className="toast pro-return">
        <span className="toast-text pro-return-text">{t(KEYS[kind])}</span>
        <button type="button" className="toast-undo" aria-label={t("common.close")} onClick={onClose}>✕</button>
      </div>
    </div>
  );
}
