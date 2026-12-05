import { useState } from "react";
import {
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
} from "firebase/auth";
import { auth, publicPost } from "./api";

function friendly(code: string) {
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found"))
    return "Incorrect email or password.";
  if (code.includes("too-many-requests")) return "Too many tries. Wait a few minutes and try again.";
  if (code.includes("network")) return "Network problem. Check your connection.";
  if (code.includes("unauthorized-domain")) return "This address isn't allowed to sign in yet (add it in Firebase → Authentication → Settings → Authorized domains).";
  if (code.includes("popup-closed")) return "";
  return "Couldn't sign in. Please try again.";
}

type Mode = "signin" | "signup" | "reset";

export default function Login({ onGuest }: { onGuest: () => Promise<void> }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [codeStep, setCodeStep] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function switchMode(next: Mode) {
    setMode(next);
    setCodeStep(false);
    setCode("");
    setConfirm("");
    setError("");
    setNotice("");
  }

  async function google() {
    setError("");
    setBusy(true);
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth!, provider);
    } catch (e: any) {
      if (String(e?.code).includes("popup-blocked")) await signInWithRedirect(auth!, provider);
      else setError(friendly(String(e?.code || "")));
    } finally {
      setBusy(false);
    }
  }

  async function emailLogin(ev: React.FormEvent) {
    ev.preventDefault();
    setError("");
    setBusy(true);
    try {
      await signInWithEmailAndPassword(auth!, email.trim(), password);
    } catch (e: any) {
      setError(friendly(String(e?.code || "")));
    } finally {
      setBusy(false);
    }
  }

  // Sign-up and password reset both: 1) email a code, 2) code + password.
  async function requestCode(ev?: React.FormEvent) {
    ev?.preventDefault();
    setError("");
    setNotice("");
    if (mode === "signup" && password !== confirm) return setError("Passwords don't match.");
    setBusy(true);
    try {
      const r = await publicPost<{ message: string }>(mode === "signup" ? "/api/signup/start" : "/api/reset/start", {
        email: email.trim(),
        password,
      });
      setNotice(r.message);
      setCodeStep(true);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function finish(ev: React.FormEvent) {
    ev.preventDefault();
    setError("");
    if (mode === "reset" && password !== confirm) return setError("Passwords don't match.");
    setBusy(true);
    try {
      await publicPost(mode === "signup" ? "/api/signup/finish" : "/api/reset/finish", { email: email.trim(), password, code });
      await signInWithEmailAndPassword(auth!, email.trim(), password);
    } catch (e: any) {
      setError(e.code ? friendly(String(e.code)) : e.message);
    } finally {
      setBusy(false);
    }
  }

  async function guest() {
    setError("");
    setBusy(true);
    try {
      await onGuest();
    } catch (e: any) {
      setError(e.message || "Couldn't start guest mode.");
    } finally {
      setBusy(false);
    }
  }

  const codeInput = (
    <input
      inputMode="numeric"
      autoComplete="one-time-code"
      placeholder="6-digit code"
      maxLength={6}
      value={code}
      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
    />
  );

  if (mode !== "signin") {
    const isSignup = mode === "signup";
    return (
      <div className="login">
        <div className="login-card">
          <div className="brand">РОСЕН<span className="dot" /> <span className="beta">5.0w PREVIEW</span></div>
          <h1>{isSignup ? "Create your account" : "Forgot password"}</h1>
          <p className="muted">
            {isSignup
              ? "We'll email you a code to confirm it's really you."
              : "We'll email you a code, then you pick a new password. Signed up with Google? This adds a password too."}
          </p>

          {!codeStep ? (
            <form onSubmit={requestCode}>
              <input type="email" placeholder="Email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              {isSignup && (
                <>
                  <input type="password" placeholder="Password (6+ characters)" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  <input type="password" placeholder="Confirm password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </>
              )}
              <button className="btn primary" type="submit" disabled={busy || !email || (isSignup && (!password || !confirm))}>
                {busy ? "Sending…" : "Email me a code"}
              </button>
            </form>
          ) : (
            <form onSubmit={finish}>
              {codeInput}
              {!isSignup && (
                <>
                  <input type="password" placeholder="New password (6+ characters)" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  <input type="password" placeholder="Confirm new password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </>
              )}
              <button className="btn primary" type="submit" disabled={busy || code.length !== 6 || !password}>
                {busy ? "Checking…" : isSignup ? "Create account" : "Save password & sign in"}
              </button>
              <button type="button" className="link" onClick={() => requestCode()} disabled={busy}>Send a new code</button>
            </form>
          )}

          {error && <p className="error">{error}</p>}
          {notice && !error && <p className="notice">{notice}</p>}
          <button className="link" onClick={() => switchMode("signin")}>← Back to sign in</button>
        </div>
      </div>
    );
  }

  return (
    <div className="login">
      <div className="login-card">
        <div className="brand">РОСЕН<span className="dot" /> <span className="beta">5.0w PREVIEW</span></div>
        <h1>Welcome back</h1>
        <p className="muted">Sign in with your Rosen account. Your chats come with you.</p>

        <button className="btn google" onClick={google} disabled={busy}>
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/>
            <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/>
          </svg>
          Continue with Google
        </button>

        <div className="divider"><span>or</span></div>

        <form onSubmit={emailLogin}>
          <input type="email" placeholder="Email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input type="password" placeholder="Password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="btn primary" type="submit" disabled={busy || !email || !password}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <button className="link" onClick={() => switchMode("reset")}>Forgot password?</button>

        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}

        <div className="login-actions">
          <button className="btn" onClick={() => switchMode("signup")} disabled={busy}>Create account</button>
          <button className="btn ghost" onClick={guest} disabled={busy}>Continue as guest</button>
        </div>
        <p className="muted small">Guests get 20 messages per session. Nothing is saved.</p>
      </div>
    </div>
  );
}
