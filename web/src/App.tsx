import { useEffect, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { api, auth, loadConfig, publicPost, type Config, type GuestUsage } from "./api";
import Login from "./Login";
import ChatApp from "./ChatApp";

export interface Me {
  uid: string;
  email: string;
  name: string;
  isAdmin: boolean;
  /** false = first sign-in, show the guide. Missing (older server) = don't show. */
  guideSeen?: boolean;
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

  useEffect(() => {
    loadConfig()
      .then((c) => {
        setConfig(c);
        if (!auth) return setUser(null);
        return onAuthStateChanged(auth, (u) => setUser(u));
      })
      .catch(() => setConfigError("Rosen couldn't load. Check your connection and refresh."));
  }, []);

  useEffect(() => {
    setMe(null);
    setMeError("");
    if (!user) return;
    api<Me>("/api/me")
      .then(setMe)
      .catch((e) => setMeError(e.message));
  }, [user]);

  if (configError) return <Center>{configError}</Center>;
  if (!config || user === undefined) return <Center><div className="spinner" /></Center>;
  if (!config.configured || !auth)
    return (
      <Center>
        <h2>Almost there</h2>
        <p className="muted">Rosen's settings aren't filled in on Cloudflare yet (Firebase + Groq keys).</p>
      </Center>
    );
  if (user && guest) saveGuest(null); // signed in, so guest mode ends
  if (!user && guest)
    return (
      <ChatApp
        me={{ uid: "guest", email: "", name: "Guest", isAdmin: false, moderation: { blocked: false, status: "active", message: "", warnings: 0 } }}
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
        <button className="btn" onClick={() => signOut(auth!)}>Sign out</button>
      </Center>
    );
  if (!me) return <Center><div className="spinner" /></Center>;

  if (me.moderation.blocked) {
    const until = me.moderation.expires_at ? new Date(me.moderation.expires_at).toLocaleString() : null;
    return (
      <Center>
        <div className="blocked">
          <h2>{me.moderation.status === "banned" ? "🚫 Account banned" : "⏸️ Account suspended"}</h2>
          {me.moderation.reason && <p><strong>Reason:</strong> {me.moderation.reason}</p>}
          {until && <p className="muted">Suspended until {until}</p>}
          <button className="btn" onClick={() => signOut(auth!)}>Sign out</button>
        </div>
      </Center>
    );
  }

  return <ChatApp me={me} onSignOut={() => signOut(auth!)} />;
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="center">{children}</div>;
}
