// 4.3w Rosen Pro — small shared UI bits: the 💎 badge, the upsell lock, the 💎 Get Rosen Pro button and hooks.
// The browser only *shows* Pro; every gate is enforced again by the Worker. No prices, ever.
import { useEffect, useState } from "react";
import { api } from "./api";
import { useT } from "./i18n";
import { getBilling, getPro, limitsFor, onBillingChange, onProChange, stripAskMaxim, type BillingInfo, type Limits } from "./pro";

/** true while the signed-in account has Rosen Pro (from /api/me). Guests: always false. */
export function usePro(): { pro: boolean; limits: Limits } {
  const [pro, set] = useState(getPro());
  useEffect(() => onProChange(set), []);
  return { pro, limits: limitsFor(pro) };
}

/** Stripe billing state from /api/me (or /api/config for guests). */
export function useBilling(): BillingInfo {
  const [b, set] = useState(getBilling());
  useEffect(() => onBillingChange(set), []);
  return b;
}

/** Upsell text: with payments on, the "ask Maxim" part goes (the button replaces it). */
export function useUpsell() {
  const b = useBilling();
  return (text: string) => (b.enabled ? stripAskMaxim(text) : text);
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

/** Sends the browser to Stripe Checkout (subscription). The Worker makes the session; Stripe shows the price. */
export async function startCheckout(): Promise<void> {
  const { url } = await api<{ url: string }>("/api/stripe/checkout", { method: "POST", body: "{}" });
  if (!/^https:\/\/checkout\.stripe\.com\//.test(url)) throw new Error("bad url");
  window.location.assign(url);
}

/** Opens Stripe's Customer Portal (change card, cancel, invoices). */
export async function openPortal(): Promise<void> {
  const { url } = await api<{ url: string }>("/api/stripe/portal", { method: "POST", body: "{}" });
  if (!/^https:\/\/billing\.stripe\.com\//.test(url)) throw new Error("bad url");
  window.location.assign(url);
}

/** 💎 Get Rosen Pro. Renders nothing if payments are off or the user already has Pro; guests get "sign in". */
export function GetProButton({ className = "" }: { className?: string }) {
  const { t } = useT();
  const b = useBilling();
  const { pro } = usePro();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!b.enabled || pro) return null;
  if (b.guest) return <span className={`small pro-signin ${className}`}>{t("pro.signInForPro")}</span>;
  return (
    <span className={`get-pro-wrap ${className}`}>
      <button
        type="button"
        className="btn small get-pro"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr("");
          try {
            await startCheckout();
          } catch (e: any) {
            setErr(e?.status && e?.message ? e.message : t("pro.checkoutFailed"));
            setBusy(false);
          }
        }}
      >
        {busy ? t("pro.opening") : t("pro.getPro")}
      </button>
      {b.testMode && <span className="muted small get-pro-test"> {t("pro.testMode")}</span>}
      {err && <span className="error small" role="alert"> {err}</span>}
    </span>
  );
}

/** Tasteful upsell line for a locked feature, plus the 💎 Get Rosen Pro button when payments are on. Never shows a price. */
export function ProLock({ text, className = "" }: { text?: string; className?: string }) {
  const { t } = useT();
  const upsell = useUpsell();
  const shown = upsell(text || t("pro.askMaxim"));
  return (
    <p className={`pro-lock small ${className}`} role="note">
      <span aria-hidden="true">💎</span> {shown}
      <GetProButton />
    </p>
  );
}
