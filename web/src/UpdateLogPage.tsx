import { useEffect, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { EN_UPDATE_LOG, loadUpdateLog, type UpdateLogText } from "./updateLogI18n";
import { SettingsButton } from "./Settings";
import { useT } from "./i18n";

const html = (md: string) => ({ __html: DOMPurify.sanitize(marked.parse(md) as string) });

export default function UpdateLogPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const { t, lang } = useT();
  const [pastOpen, setPastOpen] = useState(false);
  const [log, setLog] = useState<UpdateLogText>(EN_UPDATE_LOG);
  useEffect(() => {
    let live = true;
    loadUpdateLog(lang).then((l) => { if (live) setLog(l); });
    return () => { live = false; };
  }, [lang]);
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
          <span>{log.pastLabel}</span>
          <span className="chev">{pastOpen ? "▾" : "▸"}</span>
        </button>
        {pastOpen && <div className="updlog-md updlog-past" dangerouslySetInnerHTML={html(log.PAST_UPDATES)} />}
        <div className="updlog-md" dangerouslySetInnerHTML={html(log.UPDATE_LOG)} />
        <button className="btn small-btn updlog-back" onClick={onBack}>{t("common.backToChat")}</button>
      </div>
    </>
  );
}
