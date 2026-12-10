// 5.0w Hash Pass — "💰 Finances & Notes". Same flow as Streamlit 3.9w:
// first visit → create a Hash Pass; after that → enter it, or reset it with an email code.
// Unlocked → menu: 💰 Finances / 🗒️ Notes / 🔒 Lock (4.0w pages: FinancesPage / NotesPage).
// The unlock token only lives in this page's memory: leaving the page, reloading or 15 minutes idle locks it.
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, vaultRequest, type VaultCall } from "./api";
import { SettingsButton } from "./Settings";
import { getLang, t, tp, useT, type PKey, type TKey } from "./i18n";
// Loaded only once the Hash Pass is open, so the chat page stays as small as before.
const FinancesPage = lazy(() => import("./FinancesPage"));
const NotesPage = lazy(() => import("./NotesPage"));
const pageSpinner = <div className="center-inline"><div className="spinner" /></div>;

export const HASH_PASS_MIN_LENGTH = 8;
export const IDLE_MS = 15 * 60 * 1000;
const REFRESH_AFTER_MS = 2 * 60 * 1000; // renew the server token at most every 2 min while active

/** Same rules and wording as the Worker (and Streamlit), so mistakes show before anything is sent. */
export function hashPassProblem(pass: string, confirm?: string): string {
  if ([...pass].length < HASH_PASS_MIN_LENGTH) return tp("vault.minLength", HASH_PASS_MIN_LENGTH);
  if (pass.length > 256) return t("vault.tooLong");
  if (!/\p{L}/u.test(pass)) return t("vault.needLetter");
  if (!/\p{Nd}/u.test(pass)) return t("vault.needNumber");
  if (confirm !== undefined && pass !== confirm) return t("vault.noMatch");
  return "";
}

// Messages from the Worker shown in the chosen language when they match exactly (English stays as sent).
const SERVER_MSGS: Record<string, TKey> = {
  "That Hash Pass is too long.": "vault.tooLong",
  "Your Hash Pass must include at least one letter.": "vault.needLetter",
  "Your Hash Pass must include at least one number.": "vault.needNumber",
  "The two Hash Passes don't match.": "vault.noMatch",
  "Enter your Hash Pass.": "vault.enterPass",
  "Your Hash Pass is set.": "vault.isSet",
  "Your new Hash Pass is set.": "vault.newIsSet",
  "You already have a Hash Pass. Enter it, or reset it with an email code.": "vault.errAlready",
  "You haven't set a Hash Pass yet.": "vault.errNotSet",
  "Too many wrong tries. Hash Pass is locked for 15 minutes.": "vault.errLocked15",
  "Your Hash Pass record looks damaged. Reset it with an email code.": "vault.errDamaged",
  "Your Hash Pass just changed. Please try again.": "vault.errChanged",
  "Please wait a moment and try again.": "vault.errWait",
  "Your account has no email address, so a recovery code can't be sent.": "vault.noEmail",
  "Too many codes requested. Please wait 15 minutes and try again.": "vault.codeTooManySent",
  "This code is no longer valid. Please request a new one.": "vault.codeInvalid",
  "This code has expired. Please request a new one.": "vault.codeExpired",
  "Too many incorrect attempts. Please request a new code.": "vault.codeTooManyTries",
  "Hash Pass locked. Enter it again.": "vault.lockedAgain",
};
const SERVER_PLURALS: [RegExp, PKey][] = [
  [/^Your Hash Pass must be at least (\d+) characters\.$/, "vault.minLength"],
  [/^Too many wrong tries\. Hash Pass is locked for (\d+) more minute\(s\)\.$/, "vault.errLockedFor"],
  [/^Wrong Hash Pass\. (\d+) attempts? left\.$/, "vault.errWrong"],
  [/^Please wait (\d+) seconds before requesting another code\.$/, "vault.codeWait"],
  [/^Incorrect code\. (\d+) attempts? left\.$/, "vault.codeWrong"],
];
/** Server text → chosen language (unknown messages stay as they are). */
export function serverText(msg: string): string {
  if (getLang() === "en" || !msg) return msg;
  const key = SERVER_MSGS[msg];
  if (key) return t(key);
  for (const [re, k] of SERVER_PLURALS) {
    const m = re.exec(msg);
    if (m) return tp(k, Number(m[1]));
  }
  const sent = /^We sent a 6-digit code to (.+)\.$/.exec(msg);
  if (sent) return t("vault.codeSent", { email: sent[1] });
  return msg;
}

/** A Cloudflare "Worker exceeded resource limits" page isn't JSON, so the error has no message from Rosen. */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status >= 500 && !e.data?.error)
      return t("vault.tooBusy");
    return serverText(e.message);
  }
  return t("vault.networkError");
}

type Stage = "loading" | "error" | "setup" | "locked" | "recover" | "open";
type Section = "menu" | "finances" | "notes";

interface Status {
  exists: boolean;
  locked_seconds: number;
  email: string;
}

export default function VaultPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  useT(); // re-render on language change
  const [stage, setStage] = useState<Stage>("loading");
  const [status, setStatus] = useState<Status | null>(null);
  const [section, setSection] = useState<Section>("menu");
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(Date.now());

  // Unlock token: page memory only (never localStorage), so a reload or leaving the page locks it.
  const token = useRef<{ token: string; issued: number } | null>(null);
  const lastActive = useRef(Date.now());
  const busyRef = useRef(false);
  // Deletes still waiting on their 5-second Undo are sent when a page closes; this keeps the token for that moment.
  const flushToken = useRef<string | null>(null);

  const clearInputs = () => {
    setPass("");
    setConfirm("");
    setCode("");
  };

  const lock = useCallback((message = "") => {
    flushToken.current = token.current?.token || null;
    window.setTimeout(() => (flushToken.current = null), 1500);
    token.current = null;
    setSection("menu");
    clearInputs();
    setError("");
    setNotice(message);
    setStage("locked");
  }, []);

  const loadStatus = useCallback(async () => {
    setStage("loading");
    setError("");
    try {
      const s = await api<Status>("/api/hashpass");
      setStatus(s);
      setNow(Date.now());
      setLockedUntil(s.locked_seconds ? Date.now() + s.locked_seconds * 1000 : 0);
      setStage(s.exists ? "locked" : "setup");
    } catch (e) {
      setError(friendlyError(e));
      setStage("error");
    }
  }, []);

  useEffect(() => {
    loadStatus();
    return () => {
      flushToken.current = token.current?.token || null;
      window.setTimeout(() => (flushToken.current = null), 1500);
      token.current = null; // leaving the page locks it
    };
  }, [loadStatus]);

  function opened(t: { token: string }, message = "") {
    token.current = { token: t.token, issued: Date.now() };
    lastActive.current = Date.now();
    clearInputs();
    setError("");
    setNotice(message);
    setSection("menu");
    setCodeSent(false);
    setLockedUntil(0);
    setStatus((s) => (s ? { ...s, exists: true, locked_seconds: 0 } : s));
    setStage("open");
  }

  // ---- idle lock (15 min) + keeping the server token fresh while active ----
  useEffect(() => {
    if (stage !== "open") return;
    // Phones pause timers in the background, so idle is also checked the moment the user comes back or taps.
    const idle = () => {
      if (Date.now() - lastActive.current > IDLE_MS) {
        lock(t("vault.idleLocked"));
        return true;
      }
      return false;
    };
    const touch = () => {
      if (!idle()) lastActive.current = Date.now();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") idle();
    };
    const events = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    events.forEach((ev) => window.addEventListener(ev, touch, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(idle, 15_000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, touch, { capture: true }));
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [stage, lock]);

  async function refreshToken() {
    const cur = token.current;
    if (!cur || Date.now() - cur.issued < REFRESH_AFTER_MS) return;
    try {
      const fresh = await api<{ token: string }>("/api/hashpass/refresh", { method: "POST", body: JSON.stringify({ token: cur.token }) });
      if (token.current) token.current = { token: fresh.token, issued: Date.now() };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) lock(t("vault.lockedAgain"));
    }
  }

  // Finances/Notes calls: send the unlock token, keep the newest one the server hands back, lock on 401.
  const call: VaultCall = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const tok = token.current?.token || (init.keepalive ? flushToken.current : null);
      if (!tok) {
        lock(t("vault.lockedAgain"));
        throw new ApiError(t("vault.lockedAgain"), 401, { locked: true });
      }
      lastActive.current = Date.now();
      try {
        const r = await vaultRequest(path, tok, init);
        if (r.token && token.current) token.current = { token: r.token, issued: Date.now() };
        return r.data;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && e.data?.locked && !init.keepalive) lock(t("vault.lockedAgain"));
        throw e;
      }
    },
    [lock],
  ) as VaultCall;

  function go(next: Section) {
    lastActive.current = Date.now();
    setNotice("");
    setSection(next);
    refreshToken();
  }

  // Lockout countdown
  useEffect(() => {
    if (!lockedUntil) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= lockedUntil) setLockedUntil(0);
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockedUntil]);
  const lockLeft = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;

  async function run(fn: () => Promise<void>) {
    if (busyRef.current) return; // no double submits
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.data?.locked_seconds) {
        setLockedUntil(Date.now() + Number(e.data.locked_seconds) * 1000);
        setNow(Date.now());
      }
      if (e instanceof ApiError && e.data?.exists === false) setStage("setup");
      setError(friendlyError(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const create = (ev: React.FormEvent) => {
    ev.preventDefault();
    const problem = hashPassProblem(pass, confirm);
    if (problem) return setError(problem);
    run(async () => {
      const r = await api<{ token: string; message: string }>("/api/hashpass/create", { method: "POST", body: JSON.stringify({ passcode: pass, confirm }) });
      opened(r, serverText(r.message) || t("vault.isSet"));
    });
  };

  const unlock = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!pass) return setError(t("vault.enterPass"));
    run(async () => {
      try {
        const r = await api<{ token: string }>("/api/hashpass/unlock", { method: "POST", body: JSON.stringify({ passcode: pass }) });
        opened(r);
      } finally {
        setPass("");
      }
    });
  };

  const sendCode = () =>
    run(async () => {
      const r = await api<{ message: string }>("/api/hashpass/recover/start", { method: "POST", body: "{}" });
      setCodeSent(true);
      setNotice(serverText(r.message));
    });

  const recover = (ev: React.FormEvent) => {
    ev.preventDefault();
    const problem = hashPassProblem(pass, confirm);
    if (problem) return setError(problem);
    if (!/^\d{6}$/.test(code.trim())) return setError(t("vault.enterCode"));
    run(async () => {
      const r = await api<{ token: string; message: string }>("/api/hashpass/recover/finish", {
        method: "POST",
        body: JSON.stringify({ code: code.trim(), passcode: pass, confirm }),
      });
      opened(r, serverText(r.message) || t("vault.newIsSet"));
    });
  };

  function startRecover() {
    clearInputs();
    setError("");
    setNotice("");
    setCodeSent(false);
    setStage("recover");
  }
  function cancelRecover() {
    clearInputs();
    setError("");
    setNotice("");
    setCodeSent(false);
    setStage(status?.exists ? "locked" : "setup");
  }

  const subtitle =
    stage === "open"
      ? section === "finances" ? t("vault.subFinances") : section === "notes" ? t("vault.subNotes") : t("vault.unlocked")
      : stage === "setup" ? t("vault.createTitle") : stage === "recover" ? t("vault.resetTitle") : t("vault.locked");

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{t("vault.title")}</div>
          <div className="subtitle">{subtitle}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>
      {stage === "open" && section === "finances" ? (
        <Suspense fallback={pageSpinner}><FinancesPage call={call} onMenu={() => go("menu")} onLock={() => lock()} /></Suspense>
      ) : stage === "open" && section === "notes" ? (
        <Suspense fallback={pageSpinner}><NotesPage call={call} onMenu={() => go("menu")} onLock={() => lock()} /></Suspense>
      ) : (
      <div className="vault">
        <div className="vault-card" aria-live="polite">
          {stage === "loading" && (
            <div className="center-inline"><div className="spinner" /></div>
          )}

          {stage === "error" && (
            <>
              <p className="error">{error}</p>
              <button className="btn" onClick={loadStatus}>{t("common.retry")}</button>
            </>
          )}

          {stage === "setup" && (
            <>
              <div className="vault-icon" aria-hidden="true">🔐</div>
              <h2>{t("vault.createTitle")}</h2>
              <p className="muted small">{tp("vault.createHint", HASH_PASS_MIN_LENGTH)}</p>
              <form onSubmit={create}>
                <input type="password" autoComplete="new-password" placeholder={t("vault.passPh")} value={pass} onChange={(e) => setPass(e.target.value)} aria-label={t("vault.passPh")} />
                <input type="password" autoComplete="new-password" placeholder={t("vault.confirmPh")} value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label={t("vault.confirmPh")} />
                <button className="btn primary" disabled={busy}>{busy ? t("common.saving") : t("vault.create")}</button>
              </form>
            </>
          )}

          {stage === "locked" && (
            <>
              <div className="vault-icon" aria-hidden="true">🔒</div>
              <h2>{t("vault.enterTitle")}</h2>
              {lockLeft > 0 ? (
                <p className="error">{tp("vault.tooMany", Math.max(1, Math.ceil(lockLeft / 60)))}</p>
              ) : (
                <form onSubmit={unlock}>
                  <input type="password" autoComplete="current-password" placeholder={t("vault.passPh")} value={pass} onChange={(e) => setPass(e.target.value)} aria-label={t("vault.passPh")} autoFocus />
                  <button className="btn primary" disabled={busy}>{busy ? t("vault.checking") : t("vault.unlock")}</button>
                </form>
              )}
              <button className="link small" onClick={startRecover}>{t("vault.forgot")}</button>
            </>
          )}

          {stage === "recover" && (
            <>
              <div className="vault-icon" aria-hidden="true">✉️</div>
              <h2>{t("vault.resetTitle")}</h2>
              {!status?.email ? (
                <p className="error">{t("vault.noEmail")}</p>
              ) : !codeSent ? (
                <>
                  <p className="muted small">{t("vault.willEmail")} <strong>{status.email}</strong>{t("vault.willEmailEnd")}</p>
                  <button className="btn primary" onClick={sendCode} disabled={busy}>{busy ? t("vault.sending") : t("vault.sendCode")}</button>
                </>
              ) : (
                <>
                  <form onSubmit={recover}>
                    <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder={t("vault.codePh")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-label={t("vault.codePh")} />
                    <input type="password" autoComplete="new-password" placeholder={t("vault.newPassPh")} value={pass} onChange={(e) => setPass(e.target.value)} aria-label={t("vault.newPassPh")} />
                    <input type="password" autoComplete="new-password" placeholder={t("vault.confirmNewPh")} value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label={t("vault.confirmNewPh")} />
                    <button className="btn primary" disabled={busy}>{busy ? t("common.saving") : t("vault.setNew")}</button>
                  </form>
                  <button className="link small" onClick={sendCode} disabled={busy}>{t("vault.resend")}</button>
                </>
              )}
              <button className="btn" onClick={cancelRecover} disabled={busy}>{t("common.cancel")}</button>
            </>
          )}

          {stage === "open" && section === "menu" && (
            <>
              <h2>{t("vault.whereTo")}</h2>
              <div className="vault-menu">
                <button className="btn vault-tile" onClick={() => go("finances")}><span className="vault-tile-icon">💰</span>{t("vault.tileFinances")}</button>
                <button className="btn vault-tile" onClick={() => go("notes")}><span className="vault-tile-icon">🗒️</span>{t("vault.tileNotes")}</button>
                <button className="btn vault-tile" onClick={() => lock()}><span className="vault-tile-icon">🔒</span>{t("vault.tileLock")}</button>
              </div>
              <p className="muted small">{t("vault.relockHint")}</p>
            </>
          )}

          {notice && <p className="notice small">{notice}</p>}
          {error && stage !== "error" && !(stage === "locked" && lockLeft > 0) && <p className="error small">{error}</p>}
        </div>
      </div>
      )}
    </>
  );
}
