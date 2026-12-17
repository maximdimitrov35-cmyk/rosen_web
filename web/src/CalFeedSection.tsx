// 📡 Private calendar feed link (16 Dec 2026) — Calendar ⚙️ Settings section. Off by default.
// The full link is shown once after Create / Reset; afterwards it's masked and "Copy" asks the Worker for it again.
import { useEffect, useState } from "react";
import { api } from "./api";
import { useT } from "./i18n";
import { browserTz } from "./AutomationsPage";
import type { CalFeedState } from "./calfeed";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

export default function CalFeedSection() {
  const { t, locale } = useT();
  const [state, setState] = useState<CalFeedState | null>(null);
  const [fresh, setFresh] = useState<string | null>(null); // full link, right after create / reset only
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api<CalFeedState>("/api/calendar/feed").then(setState, () => setState({ on: false, masked: null, created_at: null }));
  }, []);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    setCopied(false);
    try {
      await fn();
    } catch (e: any) {
      setErr(String(e?.message || "") || t("calfeed.failed"));
    } finally {
      setBusy(false);
    }
  };
  const make = (path: string) =>
    run(async () => {
      const r = await api<{ state: CalFeedState; url: string }>(path, { method: "POST", body: JSON.stringify({ tz: browserTz() }) });
      setState(r.state);
      setFresh(r.url);
    });
  const copy = () =>
    run(async () => {
      const url = fresh || (await api<{ url: string }>("/api/calendar/feed/copy", { method: "POST", body: "{}" })).url;
      setCopied(await copyText(url));
      if (!fresh && !navigator.clipboard?.writeText) setFresh(url); // no clipboard access: show it so it can be copied by hand
    });
  if (!state) return null;
  const since = state.created_at ? new Date(state.created_at).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" }) : "";
  return (
    <div className="cal-feed">
      <strong>{t("calfeed.title")}</strong>
      <p className="muted small">{t("calfeed.about")}</p>
      <p className="small cal-feed-warn" role="note">{t("calfeed.warning")}</p>
      {!state.on ? (
        <div className="cal-panel-row">
          <span className="muted small">{t("calfeed.off")}</span>
          <button className="btn small-btn" disabled={busy} onClick={() => make("/api/calendar/feed")}>{t("calfeed.create")}</button>
        </div>
      ) : (
        <>
          {fresh ? (
            <>
              <p className="small">{t("calfeed.newLink")}</p>
              <input className="cal-feed-url" readOnly value={fresh} aria-label={t("calfeed.title")} translate="no" onFocus={(e) => e.currentTarget.select()} />
            </>
          ) : (
            <p className="small cal-feed-url" translate="no">{state.masked}</p>
          )}
          {since && <p className="muted small">{t("calfeed.since", { date: since })}</p>}
          <div className="cal-panel-row">
            <button className="btn small-btn" disabled={busy} onClick={copy}>{copied ? t("calfeed.copied") : t("calfeed.copy")}</button>
            <button className="btn small-btn" disabled={busy} onClick={() => window.confirm(t("calfeed.resetConfirm")) && make("/api/calendar/feed/reset")}>{t("calfeed.reset")}</button>
            <button
              className="btn small-btn danger-btn"
              disabled={busy}
              onClick={() =>
                window.confirm(t("calfeed.offConfirm")) &&
                run(async () => {
                  setState(await api<CalFeedState>("/api/calendar/feed", { method: "DELETE" }));
                  setFresh(null);
                })
              }
            >
              {t("calfeed.turnOff")}
            </button>
          </div>
        </>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}
