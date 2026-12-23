// 📨 Messaging apps for 🤖 Automations (12 Dec 2026): connect Discord (channel webhook) or Telegram (Rosen's bot),
// then tick "Also send to Discord / Telegram" on an automation. Automations only — chats are never sent anywhere.
// Lives at the top of the Automations page. The Worker keeps the Discord link; the browser only sees a masked one.
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { useT } from "./i18n";
import type { MessagingState } from "./messaging";
import { TG_CHAT_LIMITS, TG_COMMANDS } from "./tgcommands";

/** The browser's time zone ("" when the browser won't say). */
const browserTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
};

type Note = { kind: "ok" | "error"; text: string } | null;

export default function MessagingCard({ state, setState, pro }: { state: MessagingState; setState: (s: MessagingState) => void; pro: boolean }) {
  const { t } = useT();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"" | "discord" | "telegram" | "admin">("");
  const [notes, setNotes] = useState<{ discord: Note; telegram: Note; admin: Note }>({ discord: null, telegram: null, admin: null });
  const [tgLink, setTgLink] = useState<{ url: string; until: number } | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const canConnect = pro && state.pro;
  const note = (k: "discord" | "telegram" | "admin", n: Note) => setNotes((x) => ({ ...x, [k]: n }));

  async function act(k: "discord" | "telegram" | "admin", fn: () => Promise<void>) {
    setBusy(k);
    note(k, null);
    try {
      await fn();
    } catch (e: any) {
      if (e instanceof ApiError && e.data?.state) setState(e.data.state);
      note(k, { kind: "error", text: String(e?.message || "") || t("automations.msgFailed") });
    } finally {
      setBusy("");
    }
  }

  // While a Telegram link is open, check every 4 s (for up to the link's 10 minutes) whether Start was tapped.
  useEffect(() => {
    if (!tgLink || state.telegram.connected) {
      if (poll.current) clearInterval(poll.current);
      poll.current = null;
      if (state.telegram.connected && tgLink) setTgLink(null);
      return;
    }
    poll.current = setInterval(async () => {
      if (Date.now() > tgLink.until) {
        setTgLink(null);
        return;
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      try {
        setState(await api<MessagingState>("/api/messaging"));
      } catch {
        /* try again next tick */
      }
    }, 4000);
    return () => {
      if (poll.current) clearInterval(poll.current);
      poll.current = null;
    };
  }, [tgLink, state.telegram.connected]);

  // 💬 Telegram chat: keep the saved time zone (for /today and /task) in step with this browser. Once per change, silent.
  const synced = useRef("");
  useEffect(() => {
    const tz = browserTz();
    if (!state.telegram.connected || !tz || state.telegram.tz === tz || synced.current === tz) return;
    synced.current = tz;
    api<MessagingState>("/api/messaging/telegram/sync", { method: "POST", body: JSON.stringify({ tz }) }).then(setState, () => {});
  }, [state.telegram.connected, state.telegram.tz]);

  const connectDiscord = () =>
    act("discord", async () => {
      setState(await api<MessagingState>("/api/messaging/discord", { method: "PUT", body: JSON.stringify({ url: url.trim() }) }));
      setUrl("");
      note("discord", { kind: "ok", text: t("automations.discordDone") });
    });
  const test = (k: "discord" | "telegram") =>
    act(k, async () => {
      setState(await api<MessagingState>(`/api/messaging/${k}/test`, { method: "POST", body: "{}" }));
      note(k, { kind: "ok", text: t("automations.testSent") });
    });
  const disconnect = (k: "discord" | "telegram") =>
    act(k, async () => {
      if (typeof window !== "undefined" && !window.confirm(t("automations.disconnectConfirm", { app: k === "discord" ? "Discord" : "Telegram" }))) return;
      setState(await api<MessagingState>(`/api/messaging/${k}`, { method: "DELETE" }));
      if (k === "telegram") setTgLink(null);
    });
  const linkTelegram = () =>
    act("telegram", async () => {
      const r = await api<{ url: string; expiresInMinutes: number }>("/api/messaging/telegram/link", { method: "POST", body: JSON.stringify({ tz: browserTz() }) });
      setTgLink({ url: r.url, until: Date.now() + r.expiresInMinutes * 60_000 });
    });
  const checkTelegram = () =>
    act("telegram", async () => {
      const s = await api<MessagingState>("/api/messaging");
      setState(s);
      if (!s.telegram.connected) note("telegram", { kind: "error", text: t("automations.tgNotYet") });
    });
  const adminSetup = () =>
    act("admin", async () => {
      const r = await api<{ bot: string; usernameMatches: boolean }>("/api/admin/telegram/setup", { method: "POST", body: "{}" });
      note("admin", { kind: r.usernameMatches ? "ok" : "error", text: t(r.usernameMatches ? "automations.tgAdminDone" : "automations.tgAdminMismatch", { bot: r.bot }) });
      setState(await api<MessagingState>("/api/messaging"));
    });

  const max = state.limits.perChannelPerDay;
  const Note = ({ n }: { n: Note }) => (n ? <p className={`small auto-run-note ${n.kind === "error" ? "error" : ""}`} role={n.kind === "error" ? "alert" : "status"}>{n.text}</p> : null);

  return (
    <section className="memory-card msg-card" aria-labelledby="msg-title">
      <div className="section-label" id="msg-title">{t("automations.msgTitle")}</div>
      <p className="muted small">{t("automations.msgHint")}</p>

      {/* 💬 Discord */}
      <div className="msg-app" data-app="discord">
        <div className="msg-app-head">
          <strong>{t("automations.discord")}</strong>
          {state.discord.connected && (
            <span className="muted small msg-status">
              {state.discord.name ? t("automations.connectedAs", { name: state.discord.name }) : t("automations.connected")}
              {" · "}
              <span translate="no">{t("automations.sentToday", { n: state.discord.sentToday, max })}</span>
            </span>
          )}
        </div>
        {state.discord.connected ? (
          <>
            <div className="muted small msg-masked" translate="no">{state.discord.masked}</div>
            <div className="auto-actions">
              {canConnect && <button type="button" className="link small" disabled={!!busy} onClick={() => test("discord")}>{t("automations.sendTest")}</button>}
              <button type="button" className="link small danger" disabled={!!busy} onClick={() => disconnect("discord")}>{t("automations.disconnect")}</button>
            </div>
          </>
        ) : canConnect ? (
          <>
            {state.discord.broken && <p className="small warn-text">{t("automations.discordBroken")}</p>}
            <div className="msg-connect-row">
              <input
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={url}
                maxLength={300}
                placeholder={t("automations.discordPh")}
                aria-label={t("automations.discordPh")}
                onChange={(e) => setUrl(e.target.value)}
              />
              <button type="button" className="btn" disabled={!!busy || !url.trim()} onClick={connectDiscord}>
                {busy === "discord" ? t("common.saving") : t("automations.connect")}
              </button>
            </div>
            <details className="msg-how">
              <summary className="small">{t("automations.discordHow")}</summary>
              <p className="muted small">{t("automations.discordSteps")}</p>
            </details>
          </>
        ) : (
          <p className="muted small">{state.discord.broken ? t("automations.discordBroken") : t("automations.notConnected")}</p>
        )}
        <Note n={notes.discord} />
      </div>

      {/* ✈️ Telegram */}
      <div className="msg-app" data-app="telegram">
        <div className="msg-app-head">
          <strong>{t("automations.telegram")}</strong>
          {state.telegram.connected && (
            <span className="muted small msg-status">
              {state.telegram.name ? t("automations.connectedAs", { name: state.telegram.name }) : t("automations.connected")}
              {" · "}
              <span translate="no">{t("automations.sentToday", { n: state.telegram.sentToday, max })}</span>
            </span>
          )}
        </div>
        {state.telegram.connected ? (
          <div className="auto-actions">
            {canConnect && state.telegram.available && (
              <button type="button" className="link small" disabled={!!busy} onClick={() => test("telegram")}>{t("automations.sendTest")}</button>
            )}
            <button type="button" className="link small danger" disabled={!!busy} onClick={() => disconnect("telegram")}>{t("automations.disconnect")}</button>
          </div>
        ) : !state.telegram.available ? (
          <p className="muted small">{t("automations.tgUnavailable")}</p>
        ) : canConnect ? (
          <>
            {state.telegram.broken && <p className="small warn-text">{t("automations.tgBroken")}</p>}
            {tgLink ? (
              <div className="msg-tg-link">
                <a className="btn primary" href={tgLink.url} target="_blank" rel="noopener noreferrer">{t("automations.tgOpen")}</a>
                <p className="muted small">{t("automations.tgWaiting", { n: Math.max(1, Math.round((tgLink.until - Date.now()) / 60_000)) })}</p>
                <button type="button" className="link small" disabled={!!busy} onClick={checkTelegram}>{t("automations.tgCheck")}</button>
              </div>
            ) : (
              <button type="button" className="btn" disabled={!!busy} onClick={linkTelegram}>
                {busy === "telegram" ? t("automations.running") : t("automations.tgConnect")}
              </button>
            )}
          </>
        ) : (
          <p className="muted small">{state.telegram.broken ? t("automations.tgBroken") : t("automations.notConnected")}</p>
        )}
        {state.telegram.connected && state.telegram.available && (
          <div className="msg-tg-chat" data-testid="tg-chat-info">
            <p className="small">
              <strong>{t("automations.tgChatTitle")}</strong>
              {state.telegram.bot && (
                <>
                  {" "}
                  <a href={`https://t.me/${state.telegram.bot}`} target="_blank" rel="noopener noreferrer" translate="no">@{state.telegram.bot} ↗</a>
                </>
              )}
            </p>
            <ul className="msg-tg-cmds small">
              {TG_COMMANDS.map((c) => (
                <li key={c}>
                  <code translate="no">/{c}</code> — {t(`automations.tgCmd_${c}`)}
                </li>
              ))}
            </ul>
            <p className="muted small">{canConnect ? t("automations.tgChatHint", { n: TG_CHAT_LIMITS.perDay }) : t("automations.tgChatPro")}</p>
          </div>
        )}
        <Note n={notes.telegram} />
      </div>

      {state.isAdmin && (
        <div className="msg-admin">
          {!state.telegram.available && <p className="muted small">{t("automations.tgAdminMissing")}</p>}
          <button type="button" className="link small" disabled={!!busy} onClick={adminSetup}>{t("automations.tgAdminSetup")}</button>
          <Note n={notes.admin} />
        </div>
      )}
    </section>
  );
}
