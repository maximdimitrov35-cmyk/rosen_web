import { useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { PAST_UPDATES, UPDATE_LOG } from "./updateLog";

const html = (md: string) => ({ __html: DOMPurify.sanitize(marked.parse(md) as string) });

export default function UpdateLogPage({ onBack, onMenu }: { onBack: () => void; onMenu: () => void }) {
  const [pastOpen, setPastOpen] = useState(false);
  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label="Open menu" onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">📜 Update Log</div>
          <div className="subtitle">What's new in Rosen</div>
        </div>
        <button className="btn small-btn" onClick={onBack}>⬅ Back to chat</button>
      </header>
      <div className="updlog">
        <button className={`updlog-past-toggle ${pastOpen ? "open" : ""}`} onClick={() => setPastOpen((o) => !o)} aria-expanded={pastOpen}>
          <span>🟢 ROSEN AI — PAST UPDATES</span>
          <span className="chev">{pastOpen ? "▾" : "▸"}</span>
        </button>
        {pastOpen && <div className="updlog-md updlog-past" dangerouslySetInnerHTML={html(PAST_UPDATES)} />}
        <div className="updlog-md" dangerouslySetInnerHTML={html(UPDATE_LOG)} />
        <button className="btn small-btn updlog-back" onClick={onBack}>⬅ Back to chat</button>
      </div>
    </>
  );
}
