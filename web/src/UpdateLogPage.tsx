import { useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { PAST_UPDATES, UPDATE_LOG } from "./updateLog";
import { SettingsButton } from "./Settings";
import { useT } from "./i18n";

const html = (md: string) => ({ __html: DOMPurify.sanitize(marked.parse(md) as string) });

export default function UpdateLogPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const { t } = useT();
  const [pastOpen, setPastOpen] = useState(false);
  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{t("app.updateLogTitle")}</div>
          <div className="subtitle">{t("app.updateLogSubtitle")}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>
      <div className="updlog">
        <button className={`updlog-past-toggle ${pastOpen ? "open" : ""}`} onClick={() => setPastOpen((o) => !o)} aria-expanded={pastOpen}>
          <span>{t("app.pastUpdates")}</span>
          <span className="chev">{pastOpen ? "▾" : "▸"}</span>
        </button>
        {pastOpen && <div className="updlog-md updlog-past" dangerouslySetInnerHTML={html(PAST_UPDATES)} />}
        <div className="updlog-md" dangerouslySetInnerHTML={html(UPDATE_LOG)} />
        <button className="btn small-btn updlog-back" onClick={onBack}>{t("common.backToChat")}</button>
      </div>
    </>
  );
}
