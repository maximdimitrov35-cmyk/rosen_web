import { useState } from "react";
import {
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
} from "firebase/auth";
import { auth, publicPost } from "./api";
import { LanguageSwitch } from "./Settings";
import { t, useT } from "./i18n";

function friendly(code: string) {
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found"))
    return t("login.errIncorrect");
  if (code.includes("too-many-requests")) return t("login.errTooMany");
  if (code.includes("network")) return t("login.errNetwork");
  if (code.includes("unauthorized-domain")) return t("login.errDomain");
  if (code.includes("popup-closed")) return "";
  return t("login.errGeneric");
}

type Mode = "signin" | "signup" | "reset";

export default function Login({ onGuest }: { onGuest: () => Promise<void> }) {
  useT();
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
    if (mode === "signup" && password !== confirm) return setError(t("login.passwordsMismatch"));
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
    if (mode === "reset" && password !== confirm) return setError(t("login.passwordsMismatch"));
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
      setError(e.message || t("login.guestFailed"));
    } finally {
      setBusy(false);
    }
  }

  const codeInput = (
    <input
      inputMode="numeric"
      autoComplete="one-time-code"
      placeholder={t("login.codePlaceholder")}
      maxLength={6}
      value={code}
      onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
    />
  );

  if (mode !== "signin") {
    const isSignup = mode === "signup";
    return (
      <div className="login">
        <LanguageSwitch />
        <div className="login-card">
          <div className="brand">РОСЕН<span className="dot" /> <span className="beta">5.0w PREVIEW</span></div>
          <h1>{isSignup ? t("login.createTitle") : t("login.forgotTitle")}</h1>
          <p className="muted">
            {isSignup
              ? t("login.createHint")
              : t("login.forgotHint")}
          </p>

          {!codeStep ? (
            <form onSubmit={requestCode}>
              <input type="email" placeholder={t("login.emailPlaceholder")} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              {isSignup && (
                <>
                  <input type="password" placeholder={t("login.passwordNewPlaceholder")} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  <input type="password" placeholder={t("login.confirmPassword")} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </>
              )}
              <button className="btn primary" type="submit" disabled={busy || !email || (isSignup && (!password || !confirm))}>
                {busy ? t("login.sending") : t("login.emailMeCode")}
              </button>
            </form>
          ) : (
            <form onSubmit={finish}>
              {codeInput}
              {!isSignup && (
                <>
                  <input type="password" placeholder={t("login.newPasswordPlaceholder")} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  <input type="password" placeholder={t("login.confirmNewPassword")} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </>
              )}
              <button className="btn primary" type="submit" disabled={busy || code.length !== 6 || !password}>
                {busy ? t("login.checking") : isSignup ? t("login.createAccount") : t("login.savePasswordSignIn")}
              </button>
              <button type="button" className="link" onClick={() => requestCode()} disabled={busy}>{t("login.sendNewCode")}</button>
            </form>
          )}

          {error && <p className="error">{error}</p>}
          {notice && !error && <p className="notice">{notice}</p>}
          <button className="link" onClick={() => switchMode("signin")}>{t("login.backToSignIn")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="login">
      <LanguageSwitch />
      <div className="login-card">
        <div className="brand">РОСЕН<span className="dot" /> <span className="beta">5.0w PREVIEW</span></div>
        <h1>{t("login.welcomeBack")}</h1>
        <p className="muted">{t("login.signInHint")}</p>

        <button className="btn google" onClick={google} disabled={busy}>
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/>
            <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/>
          </svg>
          {t("login.continueGoogle")}
        </button>

        <div className="divider"><span>{t("login.or")}</span></div>

        <form onSubmit={emailLogin}>
          <input type="email" placeholder={t("login.emailPlaceholder")} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input type="password" placeholder={t("login.passwordPlaceholder")} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="btn primary" type="submit" disabled={busy || !email || !password}>
            {busy ? t("login.signingIn") : t("login.signIn")}
          </button>
        </form>
        <button className="link" onClick={() => switchMode("reset")}>{t("login.forgotPassword")}</button>

        {error && <p className="error">{error}</p>}
        {notice && <p className="notice">{notice}</p>}

        <div className="login-actions">
          <button className="btn" onClick={() => switchMode("signup")} disabled={busy}>{t("login.createAccount")}</button>
          <button className="btn ghost" onClick={guest} disabled={busy}>{t("login.continueGuest")}</button>
        </div>
        <p className="muted small">{t("login.guestHint")}</p>
      </div>
    </div>
  );
}
