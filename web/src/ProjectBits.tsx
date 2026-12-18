// 4.3w Rosen Pro Phase 2 — small pieces of Project Spaces used inside ChatApp:
// the 📁 Projects sidebar section, the project chip in the top bar and the project command chips.
import { useState } from "react";
import { useT } from "./i18n";
import { GetProButton, useUpsell } from "./ProBits";
import { PROJECT_LIMITS, type Project, type ProjectCommand } from "./projects";

/** Sidebar section. Pro: list + "＋ New project". Free with no projects: one locked row.
 *  After Pro ends (projects still there): the list stays, marked read-only, and nothing is deleted. */
export function ProjectsSection({
  projects,
  pro,
  activeProjectId,
  onOpen,
  onCreate,
}: {
  projects: Project[];
  pro: boolean;
  activeProjectId: string | null;
  onOpen: (id: string) => void;
  onCreate: (name: string) => Promise<string | null>; // null = made, else an error message
}) {
  const { t } = useT();
  const upsell = useUpsell(); // 4.3w payments
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // 18 Dec 2026 sidebar re-compaction: the project list folds away (remembered per browser); the open project stays visible.
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("rosen_projects_open") !== "0";
    } catch {
      return true;
    }
  });
  const toggle = () =>
    setOpen((o) => {
      try {
        localStorage.setItem("rosen_projects_open", o ? "0" : "1");
      } catch {
        /* storage blocked */
      }
      return !o;
    });

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setErr("");
    const problem = await onCreate(name);
    setBusy(false);
    if (problem) setErr(problem);
    else {
      setName("");
      setAdding(false);
    }
  }

  if (!pro && projects.length === 0)
    return (
      <div className="projects-box">
        <button type="button" className="btn new-chat nav-btn updlog-btn projects-locked pro-locked" title={upsell(t("pro.askMaxim"))} onClick={() => setErr(err ? "" : upsell(t("pro.askMaxim")))}>
          {t("projects.locked")}
        </button>
        {err && <p className="muted small pad">{t("projects.perks")} {err} <GetProButton /></p>}
      </div>
    );

  return (
    <div className="projects-box">
      <button type="button" className="section-label projects-toggle" aria-expanded={open} onClick={toggle}>
        <span>{t("projects.section")} <span className="count" translate="no">{`${projects.length}/${PROJECT_LIMITS.projects}`}</span></span>
        <span className="chev" aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && !pro && <p className="muted small pad pro-note">{t("projects.readOnlyShort")}</p>}
      <div className="project-list">
        {projects.filter((p) => open || p.id === activeProjectId).map((p) => (
          <button key={p.id} type="button" className={`project-row ${p.id === activeProjectId ? "on" : ""}`} onClick={() => onOpen(p.id)} title={p.name}>
            <span aria-hidden="true">{p.emoji}</span> <span className="project-row-name">{p.name}</span>
          </button>
        ))}
      </div>
      {open && pro && projects.length < PROJECT_LIMITS.projects && (
        adding ? (
          <div className="project-new">
            <input
              autoFocus
              aria-label={t("projects.nameLabel")}
              placeholder={t("projects.namePh")}
              value={name}
              maxLength={PROJECT_LIMITS.name * 2}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") create();
                if (e.key === "Escape") setAdding(false);
              }}
            />
            <button type="button" className="btn small-btn" disabled={busy || !name.trim()} onClick={create}>{t("projects.create")}</button>
          </div>
        ) : (
          <button type="button" className="link small project-add" aria-label={t("projects.newProjectAria")} onClick={() => setAdding(true)}>
            {t("projects.newProject")}
          </button>
        )
      )}
      {err && <p className="error small pad" role="alert">{err}</p>}
    </div>
  );
}

/** Project chip in the chat top bar (opens the project page). */
export function ProjectChip({ project, onOpen }: { project: Project; onOpen: () => void }) {
  const { t } = useT();
  return (
    <button type="button" className="project-chip" aria-label={t("projects.chipLabel", { name: project.name })} title={project.name} onClick={onOpen}>
      <span aria-hidden="true">{project.emoji}</span> <span className="project-chip-name">{project.name}</span>
    </button>
  );
}

/** Project command chips above the FastAsk row. A tap sends the prompt straight away (never into the
 *  message box), or opens the template's fill-in form when the command uses a template. */
export function ProjectCommandsBar({ commands, disabled, onRun }: { commands: ProjectCommand[]; disabled: boolean; onRun: (c: ProjectCommand) => void }) {
  const { t } = useT();
  if (!commands.length) return null;
  return (
    <div className="fastask project-cmds" role="toolbar" aria-label={t("projects.commandsToolbar")}>
      {commands.map((c) => (
        <button key={c.id} type="button" className="fa-chip project-cmd" disabled={disabled} title={c.template_id ? undefined : c.prompt} onClick={() => onRun(c)}>
          {c.template_id ? "🧩 " : ""}
          {c.label}
        </button>
      ))}
    </div>
  );
}
