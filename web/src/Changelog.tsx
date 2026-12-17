import { useEffect, useRef, useState } from "react";
import { useT } from "./i18n";
import { EN_CHANGELOG, loadChangelog, mergeChangelog, releasedOnly, type ChangelogEntry } from "./changelog";

/**
 * 📰 Changelogs: "What's new" pop-up. Shown once per CHANGELOG_VERSION (see changelogVersion.ts),
 * and reopened any time from "📰 What's New" in the sidebar. Loaded lazily (not in the main bundle).
 * Newest entry is open; earlier ones are listed below and expand on tap.
 */
export default function Changelog({ onClose, onFullLog }: { onClose: () => void; onFullLog: () => void }) {
  const { t, lang } = useT();
  const [entries, setEntries] = useState<ChangelogEntry[]>(() => releasedOnly(mergeChangelog(EN_CHANGELOG, null)));
  const [olderOpen, setOlderOpen] = useState<number | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);

  useEffect(() => {
    let live = true;
    loadChangelog(lang).then((e) => { if (live) setEntries(e); });
    return () => { live = false; };
  }, [lang]);
  useEffect(() => { primaryRef.current?.focus(); }, []);

  const close = () => {
    if (closed.current) return; // double tap
    closed.current = true;
    onClose();
  };
  const fullLog = () => {
    if (closed.current) return;
    closed.current = true;
    onFullLog();
  };

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      const els = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      if (!els.length) return;
      const first = els[0];
      const end = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        end.focus();
      } else if (!e.shiftKey && document.activeElement === end) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  const [latest, ...older] = entries;
  return (
    <div className="guide-wrap cl-wrap" onKeyDown={onKey} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="guide cl" role="dialog" aria-modal="true" aria-labelledby="cl-heading">
        <div className="cl-top">
          <h2 id="cl-heading" className="cl-heading">{t("changelog.heading")}</h2>
          <button className="guide-skip cl-x" onClick={close} aria-label={t("changelog.close")}>✕</button>
        </div>
        {latest && <Entry entry={latest} />}
        {older.length > 0 && (
          <div className="cl-older">
            <div className="cl-older-label">{t("changelog.older")}</div>
            {older.map((e) => (
              <div key={e.version} className="cl-older-item">
                <button
                  className={`cl-older-toggle ${olderOpen === e.version ? "open" : ""}`}
                  aria-expanded={olderOpen === e.version}
                  onClick={() => setOlderOpen((v) => (v === e.version ? null : e.version))}
                >
                  <span>{e.title} · {e.date}</span>
                  <span className="chev">{olderOpen === e.version ? "▾" : "▸"}</span>
                </button>
                {olderOpen === e.version && <Entry entry={e} compact />}
              </div>
            ))}
          </div>
        )}
        <div className="guide-actions cl-actions">
          <button className="btn" onClick={fullLog}>{t("changelog.fullLog")}</button>
          <button ref={primaryRef} className="btn primary" onClick={close}>{t("changelog.gotIt")}</button>
        </div>
      </div>
    </div>
  );
}

function Entry({ entry, compact = false }: { entry: ChangelogEntry; compact?: boolean }) {
  return (
    <section className={`cl-entry ${compact ? "compact" : ""}`}>
      {!compact && (
        <>
          <h3 className="cl-title">{entry.title}</h3>
          <div className="cl-date">{entry.date}</div>
        </>
      )}
      <ul className="cl-items">
        {entry.items.map((it, i) => (
          <li key={i} className="cl-item">
            <span className="cl-icon" aria-hidden="true">{it.icon}</span>
            <span className="cl-text"><strong>{it.title}</strong> — {it.body}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
