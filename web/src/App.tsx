import { Suspense, lazy, useEffect, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { api, auth, invalidateCache, loadConfig, publicPost, type Config, type GuestUsage } from "./api";
import Login from "./Login";
import ChatApp from "./ChatApp";
import { adoptAccountPrefs, setPrefsSaver } from "./prefs";
import { adoptAccountPersonality, loadGuestPersonality, setPersonalitySaver } from "./personality";
import { useT } from "./i18n";
import { setBilling, setPro, type BillingInfo, type Limits, type ProInfo } from "./pro";
import { ProReturnToast, readProReturn, type ProReturn } from "./ProReturn";
import { shareIdFromPath } from "./shareCore";
import { bookingIdFromPath } from "./resvCore";

const SharedChatPage = lazy(() => import("./SharedChatPage")); // 🔗 /s/<id> (loaded only there)
const BookingPage = lazy(() => import("./BookingPage")); // 🗓️ /b/<id> public booking page (no account needed)

export interface Me {
  uid: string;
  email: string;
  name: string;
  isAdmin: boolean;
  /** false = first sign-in, show the guide. Missing (older server) = don't show. */
  guideSeen?: boolean;
  /** 📰 false = a changelog this account hasn't seen yet. Missing (older server) = don't show. */
  changelogSeen?: boolean;
  /** 📰 true = brand-new account (never closed any guide): the current changelog is skipped for them. */
  firstVisit?: boolean;
  /** 4.4w: saved app language/theme (missing = not chosen yet). */
  settings?: { language?: string; theme?: string; personality?: string; personalityCustom?: string };
  /** 4.3w Rosen Pro (the server decides; missing = older server = free). */
  pro?: ProInfo;
  limits?: Limits;
  /** 4.3w payments (Stripe): no ids, no prices. Missing = older server = payments off. */
  billing?: BillingInfo;
  moderation: { blocked: boolean; status: string; reason?: string; expires_at?: string | null; message: string; warnings: number; last_warning?: string | null };
}

export interface Guest {
  token: string;
  usage: GuestUsage;
}

/** Older sessions (before uploads) stored {token, used, limit}. */
function upgradeGuest(g: any): Guest | null {
  if (!g || typeof g.token !== "string") return null;
  if (g.usage) return g as Guest;
  return {
    token: g.token,
    usage: { messages: Number(g.used || 0), images: 0, files: 0, limits: { messages: Number(g.limit || 20), images: 2, files: 3 } },
  };
}

const GUEST_KEY = "rosen_guest";

export default function App() {
  const { t, locale } = useT();
  const [guest, setGuest] = useState<Guest | null>(() => {
    try {
      return upgradeGuest(JSON.parse(sessionStorage.getItem(GUEST_KEY) || "null"));
    } catch {
      return null;
    }
  });
  function saveGuest(g: Guest | null) {
    setGuest(g);
    if (g) sessionStorage.setItem(GUEST_KEY, JSON.stringify(g));
    else sessionStorage.removeItem(GUEST_KEY);
  }
  async function startGuest() {
    const g = await publicPost<Guest>("/api/guest/start", {});
    saveGuest(g);
  }

  const [config, setConfig] = useState<Config | null>(null);
  const [configError, setConfigError] = useState("");
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null>(null);
  const [meError, setMeError] = useState("");
  // 4.3w payments: back from Stripe (?pro=success|cancel|portal). Read once, then removed from the address bar.
  const [proReturn, setProReturn] = useState<ProReturn | null>(() => readProReturn());
  const [proToast, setProToast] = useState<"thanks" | "on" | "slow" | "cancel" | "">(() =>
    proReturn === "success" ? "thanks" : proReturn === "cancel" ? "cancel" : "",
  );

  useEffect(() => {
    loadConfig()
      .then((c) => {
        setConfig(c);
        if (!auth) return setUser(null);
        return onAuthStateChanged(auth, (u) => setUser(u));
      })
      .catch(() => setConfigError("load"));
  }, []);

  useEffect(() => {
    setMe(null);
    setMeError("");
    invalidateCache(); // QoL 12 Dec: another account (or signed out) never sees the last one's cached tasks/events
    setPrefsSaver(null);
    setPersonalitySaver(null);
    setPro(false); // 4.3w: guests and signed-out visitors never have Pro
    setBilling({ enabled: config?.payments === true, guest: true });
    if (!user) return loadGuestPersonality(); // 4.2w: guests / signed out use this browser's preset

    api<Me>("/api/me")
      .then(async (m) => {
        // The account's language/theme win over this browser's cache; later changes save to the account.
        await adoptAccountPrefs(m.settings).catch(() => {});
        setPrefsSaver((change) => api("/api/settings", { method: "PUT", body: JSON.stringify(change) }));
        // 4.2w: the account's personality default + custom text; changes save to the account.
        adoptAccountPersonality(m.settings);
        setPersonalitySaver((change) => api("/api/settings", { method: "PUT", body: JSON.stringify(change) }));
        setPro(m.pro?.active === true);
        setBilling({ ...(m.billing || { enabled: false }), guest: false });
        setMe(m);
        // Back from Checkout: the webhook may land a moment after Stripe redirects, so re-check /api/me a few times.
        if (proReturn === "success" || proReturn === "portal") void waitForPro(proReturn, m.pro?.active === true);
      })
      .catch((e) => setMeError(e.message));
  }, [user, config?.payments]); // eslint-disable-line react-hooks/exhaustive-deps

  async function waitForPro(kind: ProReturn, already: boolean) {
    setProReturn(null);
    if (kind === "success" && already) return setProToast("on");
    for (let i = 0; i < (kind === "success" ? 6 : 1); i++) {
      await new Promise((r) => setTimeout(r, kind === "success" ? 2500 : 0));
      const m = await api<Me>("/api/me").catch(() => null);
      if (!m) continue;
      setPro(m.pro?.active === true);
      setBilling({ ...(m.billing || { enabled: false }), guest: false });
      if (kind === "success" && m.pro?.active) return setProToast("on");
    }
    if (kind === "success") setProToast("slow");
  }
  const toast = proToast ? <ProReturnToast kind={proToast} onClose={() => setProToast("")} /> : null;

  if (configError) return <Center>{t("app.loadFailed")}</Center>;
  if (!config || user === undefined) return <Center><div className="spinner" /></Center>;
  if (!config.configured || !auth)
    return (
      <Center>
        <h2>{t("app.almostThere")}</h2>
        <p className="muted">{t("app.notConfigured")}</p>
      </Center>
    );
  // 🗓️ A booking link: its own page, for anyone (customers don't need an account).
  const bookingId = bookingIdFromPath(location.pathname);
  if (bookingId)
    return (
      <Suspense fallback={<Center><div className="spinner" /></Center>}>
        <BookingPage id={bookingId} />
      </Suspense>
    );
  // 🔗 A shared chat link: its own page, for guests and signed-in viewers alike.
  const shareId = shareIdFromPath(location.pathname);
  if (shareId)
    return (
      <Suspense fallback={<Center><div className="spinner" /></Center>}>
        <SharedChatPage id={shareId} signedIn={Boolean(user)} />
      </Suspense>
    );
  if (user && guest) saveGuest(null); // signed in, so guest mode ends
  if (!user && guest)
    return (
      <ChatApp
        me={{ uid: "guest", email: "", name: t("app.guestName"), isAdmin: false, moderation: { blocked: false, status: "active", message: "", warnings: 0 } }}
        guest={guest}
        onGuestUpdate={saveGuest}
        onSignOut={() => saveGuest(null)}
      />
    );
  if (!user) return <Login onGuest={startGuest} />;
  if (meError)
    return (
      <Center>
        <p>{meError}</p>
        <button className="btn" onClick={() => signOut(auth!)}>{t("common.signOut")}</button>
      </Center>
    );
  if (!me) return <Center><div className="spinner" /></Center>;

  if (me.moderation.blocked) {
    const until = me.moderation.expires_at ? new Date(me.moderation.expires_at).toLocaleString(locale) : null;
    return (
      <Center>
        <div className="blocked">
          <h2>{me.moderation.status === "banned" ? t("app.banned") : t("app.suspended")}</h2>
          {me.moderation.reason && <p><strong>{t("app.reason")}</strong> {me.moderation.reason}</p>}
          {until && <p className="muted">{t("app.suspendedUntil", { until })}</p>}
          <button className="btn" onClick={() => signOut(auth!)}>{t("common.signOut")}</button>
        </div>
      </Center>
    );
  }

  return (
    <>
      <ChatApp me={me} onSignOut={() => signOut(auth!)} />
      {toast}
    </>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="center">{children}</div>;
}
