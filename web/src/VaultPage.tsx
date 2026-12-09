// 5.0w Hash Pass — "💰 Finances & Notes". Same flow as Streamlit 3.9w:
// first visit → create a Hash Pass; after that → enter it, or reset it with an email code.
// Unlocked → menu: 💰 Finances / 🗒️ Notes / 🔒 Lock (4.0w pages: FinancesPage / NotesPage).
// The unlock token only lives in this page's memory: leaving the page, reloading or 15 minutes idle locks it.
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, vaultRequest, type VaultCall } from "./api";
// Loaded only once the Hash Pass is open, so the chat page stays as small as before.
const FinancesPage = lazy(() => import("./FinancesPage"));
const NotesPage = lazy(() => import("./NotesPage"));
const pageSpinner = <div className="center-inline"><div className="spinner" /></div>;

export const HASH_PASS_MIN_LENGTH = 8;
export const IDLE_MS = 15 * 60 * 1000;
const REFRESH_AFTER_MS = 2 * 60 * 1000; // renew the server token at most every 2 min while active

/** Same rules and wording as the Worker (and Streamlit), so mistakes show before anything is sent. */
export function hashPassProblem(pass: string, confirm?: string): string {
  if ([...pass].length < HASH_PASS_MIN_LENGTH) return `Your Hash Pass must be at least ${HASH_PASS_MIN_LENGTH} characters.`;
  if (pass.length > 256) return "That Hash Pass is too long.";
  if (!/\p{L}/u.test(pass)) return "Your Hash Pass must include at least one letter.";
  if (!/\p{Nd}/u.test(pass)) return "Your Hash Pass must include at least one number.";
  if (confirm !== undefined && pass !== confirm) return "The two Hash Passes don't match.";
  return "";
}

/** A Cloudflare "Worker exceeded resource limits" page isn't JSON, so the error has no message from Rosen. */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status >= 500 && !e.data?.error)
      return "Rosen's server was too busy to check that. Try again in a moment — it didn't count as a wrong try.";
    return e.message;
  }
  return "Network problem. Check your connection and try again.";
}

type Stage = "loading" | "error" | "setup" | "locked" | "recover" | "open";
type Section = "menu" | "finances" | "notes";

interface Status {
  exists: boolean;
  locked_seconds: number;
  email: string;
}

export default function VaultPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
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
        lock("Hash Pass locked after 15 minutes of inactivity.");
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
    const t = token.current;
    if (!t || Date.now() - t.issued < REFRESH_AFTER_MS) return;
    try {
      const fresh = await api<{ token: string }>("/api/hashpass/refresh", { method: "POST", body: JSON.stringify({ token: t.token }) });
      if (token.current) token.current = { token: fresh.token, issued: Date.now() };
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) lock("Hash Pass locked. Enter it again.");
    }
  }

  // Finances/Notes calls: send the unlock token, keep the newest one the server hands back, lock on 401.
  const call: VaultCall = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const t = token.current?.token || (init.keepalive ? flushToken.current : null);
      if (!t) {
        lock("Hash Pass locked. Enter it again.");
        throw new ApiError("Hash Pass locked. Enter it again.", 401, { locked: true });
      }
      lastActive.current = Date.now();
      try {
        const r = await vaultRequest(path, t, init);
        if (r.token && token.current) token.current = { token: r.token, issued: Date.now() };
        return r.data;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && e.data?.locked && !init.keepalive) lock("Hash Pass locked. Enter it again.");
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
      opened(r, r.message || "Your Hash Pass is set.");
    });
  };

  const unlock = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!pass) return setError("Enter your Hash Pass.");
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
      setNotice(r.message);
    });

  const recover = (ev: React.FormEvent) => {
    ev.preventDefault();
    const problem = hashPassProblem(pass, confirm);
    if (problem) return setError(problem);
    if (!/^\d{6}$/.test(code.trim())) return setError("Enter the 6-digit code from your email.");
    run(async () => {
      const r = await api<{ token: string; message: string }>("/api/hashpass/recover/finish", {
        method: "POST",
        body: JSON.stringify({ code: code.trim(), passcode: pass, confirm }),
      });
      opened(r, r.message || "Your new Hash Pass is set.");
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
    stage === "open" ? (section === "finances" ? "💰 Finances · unlocked" : section === "notes" ? "🗒️ Notes · unlocked" : "Unlocked") : stage === "setup" ? "Create your Hash Pass" : stage === "recover" ? "Reset your Hash Pass" : "Locked";

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label="Open menu" onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">💰 Finances &amp; Notes</div>
          <div className="subtitle">{subtitle}</div>
        </div>
        <button className="btn small-btn" onClick={onBack}>⬅ Back to chat</button>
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
              <button className="btn" onClick={loadStatus}>Try again</button>
            </>
          )}

          {stage === "setup" && (
            <>
              <div className="vault-icon" aria-hidden="true">🔐</div>
              <h2>Create your Hash Pass</h2>
              <p className="muted small">
                Finances &amp; Notes are protected by a Hash Pass, a separate passcode just for this page. It needs at least{" "}
                {HASH_PASS_MIN_LENGTH} characters, with a letter and a number, and should be different from your login password.
              </p>
              <form onSubmit={create}>
                <input type="password" autoComplete="new-password" placeholder="Hash Pass" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="Hash Pass" />
                <input type="password" autoComplete="new-password" placeholder="Confirm Hash Pass" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm Hash Pass" />
                <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Create Hash Pass"}</button>
              </form>
            </>
          )}

          {stage === "locked" && (
            <>
              <div className="vault-icon" aria-hidden="true">🔒</div>
              <h2>Enter your Hash Pass to open Finances &amp; Notes</h2>
              {lockLeft > 0 ? (
                <p className="error">
                  Too many wrong tries. Try again in {Math.max(1, Math.ceil(lockLeft / 60))} minute(s), or reset your Hash Pass.
                </p>
              ) : (
                <form onSubmit={unlock}>
                  <input type="password" autoComplete="current-password" placeholder="Hash Pass" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="Hash Pass" autoFocus />
                  <button className="btn primary" disabled={busy}>{busy ? "Checking…" : "Unlock"}</button>
                </form>
              )}
              <button className="link small" onClick={startRecover}>Forgot Hash Pass? Reset it with an email code</button>
            </>
          )}

          {stage === "recover" && (
            <>
              <div className="vault-icon" aria-hidden="true">✉️</div>
              <h2>Reset your Hash Pass</h2>
              {!status?.email ? (
                <p className="error">Your account has no email address, so a recovery code can't be sent.</p>
              ) : !codeSent ? (
                <>
                  <p className="muted small">We'll email a 6-digit code to <strong>{status.email}</strong>.</p>
                  <button className="btn primary" onClick={sendCode} disabled={busy}>{busy ? "Sending…" : "Send recovery code"}</button>
                </>
              ) : (
                <>
                  <form onSubmit={recover}>
                    <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code from your email" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-label="6-digit code from your email" />
                    <input type="password" autoComplete="new-password" placeholder="New Hash Pass" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="New Hash Pass" />
                    <input type="password" autoComplete="new-password" placeholder="Confirm new Hash Pass" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm new Hash Pass" />
                    <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Set new Hash Pass"}</button>
                  </form>
                  <button className="link small" onClick={sendCode} disabled={busy}>Resend code</button>
                </>
              )}
              <button className="btn" onClick={cancelRecover} disabled={busy}>Cancel</button>
            </>
          )}

          {stage === "open" && section === "menu" && (
            <>
              <h2>Unlocked — where to?</h2>
              <div className="vault-menu">
                <button className="btn vault-tile" onClick={() => go("finances")}><span className="vault-tile-icon">💰</span>Finances</button>
                <button className="btn vault-tile" onClick={() => go("notes")}><span className="vault-tile-icon">🗒️</span>Notes</button>
                <button className="btn vault-tile" onClick={() => lock()}><span className="vault-tile-icon">🔒</span>Lock</button>
              </div>
              <p className="muted small">Locks again when you leave this page or after 15 minutes idle.</p>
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
