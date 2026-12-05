import { useEffect, useState } from "react";
import { onAuthStateChanged, signOut, type User } from "firebase/auth";
import { api, auth, loadConfig, type Config } from "./api";
import Login from "./Login";
import ChatApp from "./ChatApp";

export interface Me {
  uid: string;
  email: string;
  name: string;
  isAdmin: boolean;
  moderation: { blocked: boolean; status: string; reason?: string; expires_at?: string | null; message: string; warnings: number; last_warning?: string | null };
}

export default function App() {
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
  if (!user) return <Login />;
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
