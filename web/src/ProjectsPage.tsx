// 4.3w Rosen Pro Phase 2 — 📁 one project: its chats, instructions, commands, notes, tasks and memory.
// Everything is saved by the Worker, which checks Pro again on every change. Without Pro the project is
// read-only (it can still be opened, its chats used, and things deleted).
import { useEffect, useRef, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { api } from "./api";
import { SettingsButton } from "./Settings";
import { useT } from "./i18n";
import { ProBadge, ProLock } from "./ProBits";
import {
  COMMAND_LABEL_MAX,
  COMMAND_PROMPT_MAX,
  MEMORY_ITEM_CHARS,
  PROJECT_LIMITS,
  chars,
  newCommandId,
  type Project,
  type ProjectCommand,
  type ProjectNote,
} from "./projects";
import type { Template } from "./templates";
import { shownTemplate } from "./TemplatesDialog";

export type ProjectTab = "chats" | "instructions" | "commands" | "notes" | "tasks" | "memory";
const TABS: ProjectTab[] = ["chats", "instructions", "commands", "notes", "tasks", "memory"];
const TAB_KEY = {
  chats: "projects.tabChats",
  instructions: "projects.tabInstructions",
  commands: "projects.tabCommands",
  notes: "projects.tabNotes",
  tasks: "projects.tabTasks",
  memory: "projects.tabMemory",
} as const;

interface Task {
  id: string;
  text: string;
  done: boolean;
  project_id?: string | null;
}

export default function ProjectsPage({
  project,
  pro,
  chats,
  templates,
  onNeedTemplates,
  onBack,
  onMenu,
  onOpenChat,
  onNewChat,
  onRemoveChat,
  onChanged,
  onDeleted,
}: {
  project: Project;
  pro: boolean;
  chats: { id: string; title: string }[];
  templates: Template[];
  onNeedTemplates: () => void;
  onBack: () => void;
  onMenu: () => void;
  onOpenChat: (id: string) => void;
  onNewChat: (projectId: string) => void;
  onRemoveChat: (chatId: string) => void;
  onChanged: (p: Project) => void;
  onDeleted: (id: string) => void;
}) {
  const { t, tp } = useT();
  const [tab, setTab] = useState<ProjectTab>("chats");
  const [renaming, setRenaming] = useState<{ name: string; emoji: string } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);

  useEffect(() => {
    setTab("chats");
    setRenaming(null);
    setConfirmDel(false);
    setErr("");
  }, [project.id]);

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ project: Project }>(`/api/projects/${project.id}`, { method: "PATCH", body: JSON.stringify(body) });
      onChanged(r.project);
      return true;
    } catch (e: any) {
      setErr(e?.message || t("projects.saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/api/projects/${project.id}`, { method: "DELETE" });
      onDeleted(project.id);
    } catch (e: any) {
      setErr(e?.message || t("projects.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">
            <span aria-hidden="true">{project.emoji}</span> {project.name}
          </div>
          <div className="subtitle">{tp("projects.chatsCount", chats.length)}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>
      <div className="project-page memory-page">
        {!pro && <ProLock text={t("projects.readOnly")} />}
        <div className="project-head memory-card">
          {renaming ? (
            <div className="project-rename">
              <input className="project-emoji-input" aria-label={t("projects.emojiLabel")} value={renaming.emoji} maxLength={8} onChange={(e) => setRenaming({ ...renaming, emoji: e.target.value })} />
              <input aria-label={t("projects.nameLabel")} value={renaming.name} maxLength={PROJECT_LIMITS.name * 2} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
              <button type="button" className="btn small-btn" disabled={busy} onClick={async () => (await patch({ name: renaming.name, emoji: renaming.emoji })) && setRenaming(null)}>
                {busy ? t("common.saving") : t("common.save")}
              </button>
              <button type="button" className="link small" onClick={() => setRenaming(null)}>{t("common.cancel")}</button>
            </div>
          ) : (
            <div className="project-head-row">
              <span className="project-name"><span aria-hidden="true">{project.emoji}</span> {project.name}</span>
              {pro && <ProBadge />}
              {pro && (
                <button type="button" className="link small" onClick={() => setRenaming({ name: project.name, emoji: project.emoji })}>{t("projects.rename")}</button>
              )}
              {confirmDel ? (
                <span className="project-confirm">
                  <span className="small">{t("projects.confirmDelete", { name: project.name })}</span>
                  <button type="button" className="link small danger" disabled={busy} onClick={remove}>{t("common.delete")}</button>
                  <button type="button" className="link small" onClick={() => setConfirmDel(false)}>{t("common.cancel")}</button>
                </span>
              ) : (
                <button type="button" className="link small danger" onClick={() => setConfirmDel(true)}>{t("projects.deleteProject")}</button>
              )}
            </div>
          )}
        </div>
        <div className="project-tabs" role="tablist" aria-label={t("projects.tabsLabel")}>
          {TABS.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`project-tab ${tab === k ? "on" : ""}`} onClick={() => setTab(k)}>
              {t(TAB_KEY[k])}
            </button>
          ))}
        </div>
        {err && <p className="error small" role="alert">{err}</p>}
        <div className="project-panel" role="tabpanel">
          <ErrorBoundary key={`${project.id}:${tab}`} hint="project">
          {tab === "chats" && (
            <ChatsTab chats={chats} pro={pro} onOpen={onOpenChat} onNew={() => onNewChat(project.id)} onRemove={onRemoveChat} />
          )}
          {tab === "instructions" && <InstructionsTab key={project.id} project={project} pro={pro} busy={busy} onSave={(text) => patch({ instructions: text })} />}
          {tab === "commands" && (
            <CommandsTab key={project.id} project={project} pro={pro} busy={busy} templates={templates} onNeedTemplates={onNeedTemplates} onSave={(commands) => patch({ commands })} />
          )}
          {tab === "notes" && <NotesTab key={project.id} projectId={project.id} pro={pro} />}
          {tab === "tasks" && <TasksTab key={project.id} projectId={project.id} pro={pro} />}
          {tab === "memory" && <MemoryTab key={project.id} project={project} pro={pro} onChanged={onChanged} />}
          </ErrorBoundary>
        </div>
      </div>
    </>
  );
}

function ChatsTab({ chats, pro, onOpen, onNew, onRemove }: { chats: { id: string; title: string }[]; pro: boolean; onOpen: (id: string) => void; onNew: () => void; onRemove: (id: string) => void }) {
  const { t } = useT();
  return (
    <div className="project-section">
      <button type="button" className={`btn ${pro ? "" : "pro-locked"}`} disabled={!pro} title={pro ? undefined : t("pro.askMaxim")} onClick={onNew}>
        {t("projects.newChatIn")}
      </button>
      {chats.length === 0 && <p className="muted small">{t("projects.noChats")}</p>}
      <ul className="memory-list project-chats">
        {chats.map((c) => (
          <li key={c.id} className="memory-item">
            <button type="button" className="link project-chat-link" onClick={() => onOpen(c.id)}>{c.title}</button>
            <button type="button" className="link small" onClick={() => onRemove(c.id)}>{t("projects.removeChat")}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InstructionsTab({ project, pro, busy, onSave }: { project: Project; pro: boolean; busy: boolean; onSave: (text: string) => Promise<boolean> }) {
  const { t } = useT();
  const [text, setText] = useState(project.instructions ?? "");
  const [saved, setSaved] = useState(false);
  const n = chars(text);
  if (!pro)
    return (
      <div className="project-section">
        <p className="muted small">{t("projects.instructionsHint")}</p>
        {project.instructions ? <div className="project-readonly">{project.instructions}</div> : <p className="muted small">{t("projects.instructionsEmpty")}</p>}
      </div>
    );
  return (
    <div className="project-section">
      <p className="muted small">{t("projects.instructionsHint")}</p>
      <textarea className="memory-textarea project-instructions" rows={6} value={text} placeholder={t("projects.instructionsPh")} onChange={(e) => { setText(e.target.value); setSaved(false); }} />
      <div className="memory-editor-row">
        <span className={`muted small ${n > PROJECT_LIMITS.instructions ? "over" : ""}`} translate="no">{`${n}/${PROJECT_LIMITS.instructions}`}</span>
        <button type="button" className="btn small-btn" disabled={busy || n > PROJECT_LIMITS.instructions} onClick={async () => setSaved(await onSave(text))}>
          {busy ? t("common.saving") : t("common.save")}
        </button>
        {saved && <span className="small" role="status">{t("projects.instructionsSaved")}</span>}
      </div>
    </div>
  );
}

type CmdDraft = { id: string | null; label: string; prompt: string; template_id: string };

function CommandsTab({ project, pro, busy, templates, onNeedTemplates, onSave }: {
  project: Project;
  pro: boolean;
  busy: boolean;
  templates: Template[];
  onNeedTemplates: () => void;
  onSave: (commands: ProjectCommand[]) => Promise<boolean>;
}) {
  const { t, tp } = useT();
  const [draft, setDraft] = useState<CmdDraft | null>(null);
  // Braces matter: returning the Promise from onNeedTemplates() made React call it as a clean-up
  // when this tab closed ("destroy is not a function"), which crashed the whole app to a blank screen.
  useEffect(() => {
    onNeedTemplates();
  }, []);
  const list = project.commands ?? [];
  const tplName = (id?: string) => {
    const tpl = templates.find((x) => x.id === id);
    return tpl ? shownTemplate(tpl).name : t("projects.commandMissingTemplate");
  };
  async function saveDraft() {
    if (!draft) return;
    const cmd: ProjectCommand = draft.template_id
      ? { id: draft.id || newCommandId(), label: draft.label, prompt: "", template_id: draft.template_id }
      : { id: draft.id || newCommandId(), label: draft.label, prompt: draft.prompt };
    const next = draft.id ? list.map((c) => (c.id === draft.id ? cmd : c)) : [...list, cmd];
    if (await onSave(next)) setDraft(null);
  }
  return (
    <div className="project-section">
      <p className="muted small">{t("projects.commandsHint")}</p>
      {list.length === 0 && <p className="muted small">{t("projects.commandsEmpty")}</p>}
      <ul className="memory-list">
        {list.map((c) => (
          <li key={c.id} className="memory-item">
            <span className="memory-text">
              <strong>{c.label}</strong>
              <span className="muted small"> — {c.template_id ? t("projects.commandUsesTemplate", { name: tplName(c.template_id) }) : c.prompt}</span>
            </span>
            {pro && (
              <>
                <button type="button" className="link small" disabled={busy} onClick={() => setDraft({ id: c.id, label: c.label, prompt: c.prompt, template_id: c.template_id || "" })}>{t("common.edit")}</button>
                <button type="button" className="link small danger" disabled={busy} onClick={() => onSave(list.filter((x) => x.id !== c.id))}>{t("common.delete")}</button>
              </>
            )}
            {!pro && (
              <button type="button" className="link small danger" disabled title={t("pro.askMaxim")}>{t("common.delete")}</button>
            )}
          </li>
        ))}
      </ul>
      {pro && draft && (
        <div className="memory-editor project-cmd-form">
          <label className="small">
            {t("projects.commandName")}
            <input value={draft.label} placeholder={t("projects.commandNamePh")} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
            <span className="muted small" translate="no">{`${chars(draft.label)}/${COMMAND_LABEL_MAX}`}</span>
          </label>
          <label className="small">
            {t("projects.commandTemplate")}
            <select value={draft.template_id} onChange={(e) => setDraft({ ...draft, template_id: e.target.value })}>
              <option value="">{t("projects.commandNoTemplate")}</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>{shownTemplate(tpl).name}</option>
              ))}
            </select>
          </label>
          {!draft.template_id && (
            <label className="small">
              {t("projects.commandPrompt")}
              <textarea className="memory-textarea" rows={2} value={draft.prompt} placeholder={t("projects.commandPromptPh")} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
              <span className="muted small" translate="no">{`${chars(draft.prompt)}/${COMMAND_PROMPT_MAX}`}</span>
            </label>
          )}
          <div className="memory-editor-row">
            <button type="button" className="btn small-btn" disabled={busy} onClick={saveDraft}>{busy ? t("common.saving") : t("common.save")}</button>
            <button type="button" className="link small" onClick={() => setDraft(null)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
      {pro && !draft && (
        list.length >= PROJECT_LIMITS.commands ? (
          <p className="muted small">{tp("projects.commandsFull", list.length)}</p>
        ) : (
          <button type="button" className="btn memory-add" disabled={busy} onClick={() => setDraft({ id: null, label: "", prompt: "", template_id: "" })}>{t("projects.addCommand")}</button>
        )
      )}
    </div>
  );
}

function NotesTab({ projectId, pro }: { projectId: string; pro: boolean }) {
  const { t, tp } = useT();
  const [notes, setNotes] = useState<ProjectNote[] | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{ id: string | null; title: string; body: string } | null>(null);
  const loadSeq = useRef(0);
  async function load() {
    const seq = ++loadSeq.current;
    setLoadErr(false);
    try {
      const r = await api<{ notes: ProjectNote[] }>(`/api/projects/${projectId}/notes`);
      if (seq === loadSeq.current) setNotes(Array.isArray(r?.notes) ? r.notes : []);
    } catch {
      if (seq === loadSeq.current) setLoadErr(true);
    }
  }
  useEffect(() => {
    load();
    return () => void loadSeq.current++; // a reply arriving after the tab closed is ignored
  }, [projectId]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e: any) {
      setErr(e?.message || t("projects.saveFailed"));
    } finally {
      setBusy(false);
    }
  }
  const save = () =>
    run(async () => {
      if (!draft) return;
      const body = JSON.stringify({ title: draft.title, body: draft.body });
      const r = draft.id
        ? await api<{ note: ProjectNote }>(`/api/projects/${projectId}/notes/${draft.id}`, { method: "PATCH", body })
        : await api<{ note: ProjectNote }>(`/api/projects/${projectId}/notes`, { method: "POST", body });
      setNotes((ns) => [r.note, ...(ns || []).filter((n) => n.id !== r.note.id)]);
      setDraft(null);
    });
  const remove = (id: string) =>
    run(async () => {
      await api(`/api/projects/${projectId}/notes/${id}`, { method: "DELETE" });
      setNotes((ns) => (ns || []).filter((n) => n.id !== id));
    });
  const full = !!notes && notes.length >= PROJECT_LIMITS.notes;
  return (
    <div className="project-section">
      <p className="muted small">{t("projects.notesHint")}</p>
      {loadErr && (
        <div>
          <p className="small">{t("projects.loadSectionFailed")}</p>
          <button type="button" className="btn" onClick={load}>{t("common.retry")}</button>
        </div>
      )}
      {!notes && !loadErr && <div className="skeleton" />}
      {notes && notes.length === 0 && <p className="muted small">{t("projects.notesEmpty")}</p>}
      {notes && (
        <ul className="memory-list project-notes">
          {notes.map((n) => (
            <li key={n.id} className="memory-item project-note">
              <span className="memory-text">
                {n.title && <strong>{n.title}</strong>}
                <span className="project-note-body small">{n.body}</span>
              </span>
              {pro && <button type="button" className="link small" disabled={busy} onClick={() => setDraft({ id: n.id, title: n.title, body: n.body })}>{t("common.edit")}</button>}
              <button type="button" className="link small danger" disabled={busy} onClick={() => remove(n.id)}>{t("common.delete")}</button>
            </li>
          ))}
        </ul>
      )}
      {pro && draft && (
        <div className="memory-editor">
          <input value={draft.title} placeholder={t("projects.noteTitlePh")} maxLength={PROJECT_LIMITS.noteTitle} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <textarea className="memory-textarea" rows={5} value={draft.body} placeholder={t("projects.noteBodyPh")} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          <div className="memory-editor-row">
            <span className="muted small" translate="no">{`${chars(draft.body)}/${PROJECT_LIMITS.noteChars}`}</span>
            <button type="button" className="btn small-btn" disabled={busy} onClick={save}>{busy ? t("common.saving") : t("common.save")}</button>
            <button type="button" className="link small" onClick={() => setDraft(null)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
      {pro && notes && !draft && (
        full ? <p className="muted small">{tp("projects.notesFull", notes.length)}</p> : <button type="button" className="btn memory-add" disabled={busy} onClick={() => setDraft({ id: null, title: "", body: "" })}>{t("projects.addNote")}</button>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}

function TasksTab({ projectId, pro }: { projectId: string; pro: boolean }) {
  const { t } = useT();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [others, setOthers] = useState<Task[]>([]);
  const [loadErr, setLoadErr] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const loadSeq = useRef(0);
  async function load() {
    const seq = ++loadSeq.current;
    const fresh = () => seq === loadSeq.current;
    setLoadErr(false);
    try {
      const r = await api<{ tasks: Task[] }>(`/api/projects/${projectId}/tasks`);
      if (!fresh()) return;
      setTasks(Array.isArray(r?.tasks) ? r.tasks : []);
      if (pro) {
        const all = (await api<{ tasks: Task[] }>("/api/tasks").catch(() => ({ tasks: [] as Task[] }))).tasks;
        if (fresh()) setOthers((Array.isArray(all) ? all : []).filter((x) => !x.done && !x.project_id));
      }
    } catch {
      if (fresh()) setLoadErr(true);
    }
  }
  useEffect(() => {
    load();
    return () => void loadSeq.current++; // a reply arriving after the tab closed is ignored
  }, [projectId, pro]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e: any) {
      setErr(e?.message || t("projects.saveFailed"));
    } finally {
      setBusy(false);
    }
  }
  const add = () =>
    run(async () => {
      const name = text.trim();
      if (!name) return;
      const r = await api<{ task: Task }>("/api/tasks", { method: "POST", body: JSON.stringify({ text: name, deadline: null, has_time: false, priority: "none", project_id: projectId }) });
      setTasks((ts) => [...(ts || []), r.task]);
      setText("");
    });
  const attach = (id: string) =>
    run(async () => {
      const r = await api<{ task: Task }>(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ project_id: projectId }) });
      setTasks((ts) => [...(ts || []), r.task]);
      setOthers((os) => os.filter((x) => x.id !== id));
    });
  const toggle = (task: Task) =>
    run(async () => {
      const r = await api<{ task: Task }>(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ done: !task.done }) });
      setTasks((ts) => (ts || []).map((x) => (x.id === task.id ? r.task : x)));
    });
  const detach = (task: Task) =>
    run(async () => {
      await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ project_id: null }) });
      setTasks((ts) => (ts || []).filter((x) => x.id !== task.id));
      if (!task.done) setOthers((os) => [...os, { ...task, project_id: null }]);
    });
  return (
    <div className="project-section">
      <p className="muted small">{t("projects.tasksHint")}</p>
      {loadErr && (
        <div>
          <p className="small">{t("projects.loadSectionFailed")}</p>
          <button type="button" className="btn" onClick={load}>{t("common.retry")}</button>
        </div>
      )}
      {!tasks && !loadErr && <div className="skeleton" />}
      {tasks && tasks.length === 0 && <p className="muted small">{t("projects.tasksEmpty")}</p>}
      {tasks && (
        <ul className="memory-list project-tasks">
          {tasks.map((task) => (
            <li key={task.id} className={`memory-item ${task.done ? "done" : ""}`}>
              <label className="memory-text project-task">
                <input type="checkbox" checked={task.done} disabled={busy} aria-label={t("projects.taskDone", { text: task.text })} onChange={() => toggle(task)} /> {task.text}
              </label>
              <button type="button" className="link small" disabled={busy} onClick={() => detach(task)}>{t("projects.removeTask")}</button>
            </li>
          ))}
        </ul>
      )}
      {pro && tasks && (
        <>
          <div className="memory-editor-row project-add-task">
            <input value={text} placeholder={t("projects.addTaskPh")} maxLength={200} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
            <button type="button" className="btn small-btn" disabled={busy || !text.trim()} onClick={add}>{t("projects.addTask")}</button>
          </div>
          {others.length > 0 && (
            <select className="project-attach" value="" disabled={busy} aria-label={t("projects.attachTask")} onChange={(e) => e.target.value && attach(e.target.value)}>
              <option value="">{t("projects.attachTask")}</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>{o.text}</option>
              ))}
            </select>
          )}
        </>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}

function MemoryTab({ project, pro, onChanged }: { project: Project; pro: boolean; onChanged: (p: Project) => void }) {
  const { t, tp } = useT();
  const [editing, setEditing] = useState<{ index: number | null; text: string } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const items = project.memory ?? [];
  async function run(fn: () => Promise<string[]>) {
    setBusy(true);
    setErr("");
    try {
      onChanged({ ...project, memory: await fn() });
      setEditing(null);
    } catch (e: any) {
      setErr(e?.message || t("projects.saveFailed"));
    } finally {
      setBusy(false);
    }
  }
  const remove = (i: number) =>
    run(async () => (await api<{ items: string[] }>(`/api/projects/${project.id}/memory/delete`, { method: "POST", body: JSON.stringify({ index: i, text: items[i] }) })).items);
  const save = () =>
    run(async () => {
      const next = items.slice();
      const text = (editing?.text || "").trim();
      if (editing?.index == null) {
        if (text) next.push(text);
      } else if (text) next[editing.index] = text;
      else next.splice(editing.index, 1);
      return (await api<{ items: string[] }>(`/api/projects/${project.id}/memory`, { method: "PUT", body: JSON.stringify({ items: next }) })).items;
    });
  const full = items.length >= PROJECT_LIMITS.memory;
  return (
    <div className="project-section">
      <p className="muted small">{t("projects.memoryHint")}</p>
      <span className="muted small" translate="no">{`${items.length}/${PROJECT_LIMITS.memory}`}</span>
      {!pro && <ProLock text={t("projects.memoryLocked")} />}
      {items.length === 0 && <p className="muted small">{t("projects.memoryEmpty")}</p>}
      <ul className="memory-list">
        {items.map((item, i) =>
          editing?.index === i ? (
            <li key={i} className="memory-item editing">
              <MemoryEditor value={editing.text} busy={busy} onChange={(text) => setEditing({ index: i, text })} onSave={save} onCancel={() => setEditing(null)} />
            </li>
          ) : (
            <li key={i} className="memory-item">
              <span className="memory-text">{item}</span>
              {pro && <button type="button" className="link small" disabled={busy} onClick={() => setEditing({ index: i, text: item })}>{t("common.edit")}</button>}
              <button type="button" className="link small danger" disabled={busy} onClick={() => remove(i)}>{t("common.delete")}</button>
            </li>
          ),
        )}
      </ul>
      {pro && editing?.index === null && (
        <div className="memory-item editing">
          <MemoryEditor value={editing.text} busy={busy} onChange={(text) => setEditing({ index: null, text })} onSave={save} onCancel={() => setEditing(null)} />
        </div>
      )}
      {pro && !editing && (
        <button type="button" className="btn memory-add" disabled={busy || full} onClick={() => setEditing({ index: null, text: "" })}>
          {full ? tp("projects.memoryFull", items.length) : t("projects.memoryAdd")}
        </button>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
    </div>
  );
}

function MemoryEditor({ value, onChange, onSave, onCancel, busy }: { value: string; onChange: (v: string) => void; onSave: () => void; onCancel: () => void; busy: boolean }) {
  const { t } = useT();
  return (
    <div className="memory-editor">
      <textarea className="memory-textarea" rows={2} autoFocus maxLength={MEMORY_ITEM_CHARS} value={value} placeholder={t("projects.memoryPh")} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onCancel()} />
      <div className="memory-editor-row">
        <span className="muted small" translate="no">{`${Array.from(value).length}/${MEMORY_ITEM_CHARS}`}</span>
        <button type="button" className="btn small-btn" disabled={busy} onClick={onSave}>{busy ? t("common.saving") : t("common.save")}</button>
        <button type="button" className="link small" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}
