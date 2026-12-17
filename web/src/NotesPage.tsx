// 4.0w 🗒️ Notes — behind the Hash Pass. Two sections:
//   Normal  → Rosen can read these in chat, but only after you tap Allow on its card — or, since Study Hub Phase 2,
//             straight away when you name a note by its title (just that note; a 📝 Read note chip shows it).
//   Private → Rosen can never read these.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { ApiError, type VaultCall } from "./api";
import { Toasts } from "./TasksPage";
import { useUndoDelete } from "./planner";
import { cleanTags, type Note, type NoteSection } from "./notes";
import { usePro } from "./ProBits";
import { ShareDialog, SharedWithMe } from "./ShareBits"; // 4.3w Pro Phase 3: 👥 Shared Notes
import { dateLocale, getLang, t as tr, useT, type TKey } from "./i18n";

// Server messages (from the Worker / notes.ts) shown in the chosen language when they match exactly.
const SERVER_MSGS: Record<string, TKey> = {
  "Pick Normal or Private.": "notes.errSection",
  "That note no longer exists.": "notes.errGone",
  "Write something first.": "notes.errEmpty",
  "Hash Pass locked. Enter it again.": "vault.lockedAgain",
};
const SERVER_PATTERNS: [RegExp, TKey][] = [
  [/^You've reached ([\d,]+) notes\. Delete some first\.$/, "notes.errMaxNotes"],
  [/^Notes can be up to ([\d,]+) characters\.$/, "notes.errTooLong"],
];
function serverText(msg: string): string {
  if (getLang() === "en") return msg;
  const key = SERVER_MSGS[msg];
  if (key) return tr(key);
  for (const [re, k] of SERVER_PATTERNS) {
    const m = re.exec(msg);
    if (m) return tr(k, { n: Number(m[1].replace(/,/g, "")).toLocaleString(dateLocale()) });
  }
  return msg;
}
const errText = (e: unknown) => (e instanceof ApiError ? serverText(e.message) : tr("vault.networkError"));

/** Markdown → safe HTML. Checklist boxes are made clickable (they tick the note itself). */
export function noteHtml(body: string) {
  const html = DOMPurify.sanitize(marked.parse(body || "", { breaks: true, gfm: true, async: false }) as string);
  return html.replace(/<input([^>]*?)\sdisabled=""([^>]*)>/g, "<input$1$2>");
}

/** Ticks/unticks the n-th "- [ ]" checklist item in the Markdown. */
export function toggleChecklist(body: string, n: number) {
  let i = -1;
  return body.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/gm, (m, a, mark, b) => {
    i++;
    return i === n ? a + (mark === " " ? "x" : " ") + b : m;
  });
}

interface Draft { id: string | null; title: string; body: string; tags: string; pinned: boolean; section: NoteSection }

export default function NotesPage({ call, onMenu, onLock }: { call: VaultCall; onMenu: () => void; onLock: () => void }) {
  const { t, locale } = useT();
  const noteMax = usePro().limits.noteChars; // 4.3w: 60,000 characters with Rosen Pro, 20,000 without
  const [section, setSection] = useState<NoteSection>("normal");
  const [sharedTab, setSharedTab] = useState(false); // 4.3w Phase 3: "👥 Shared with me"
  const [sharing, setSharing] = useState<Note | null>(null); // note whose Share dialog is open
  const [notes, setNotes] = useState<Record<NoteSection, Note[] | null>>({ normal: null, private: null });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const load = useCallback(
    async (s: NoteSection) => {
      setError("");
      try {
        const d = await call<{ notes: Note[] }>(`/api/notes?section=${s}`);
        if (alive.current) setNotes((n) => ({ ...n, [s]: d.notes }));
      } catch (e) {
        if (alive.current) setError(errText(e));
      }
    },
    [call],
  );
  useEffect(() => {
    if (!sharedTab && notes[section] === null) load(section);
  }, [section, notes, load, sharedTab]);

  const undo = useUndoDelete((key, keepalive) => {
    const [s, id] = key.split(":") as [NoteSection, string];
    return call(`/api/notes/${s}/${id}`, { method: "DELETE", keepalive }).then(() => alive.current && setNotes((n) => ({ ...n, [s]: (n[s] || []).filter((x) => x.id !== id) })));
  }, setError);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (notes[section] || [])
      .filter((n) => !undo.hidden.has(`${section}:${n.id}`))
      .filter((n) => !tag || n.tags.includes(tag))
      .filter((n) => !needle || n.title.toLowerCase().includes(needle) || n.body.toLowerCase().includes(needle) || n.tags.some((t) => t.includes(needle)))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
  }, [notes, section, q, tag, undo.hidden]);
  const allTags = useMemo(() => [...new Set((notes[section] || []).flatMap((n) => n.tags))].sort(), [notes, section]);

  function put(n: Note, from?: NoteSection) {
    setNotes((all) => {
      const next = { ...all };
      if (from && from !== n.section) next[from] = (next[from] || []).filter((x) => x.id !== n.id);
      const cur = next[n.section];
      if (cur) next[n.section] = [n, ...cur.filter((x) => x.id !== n.id)];
      return next;
    });
  }

  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const body = { title: draft.title, body: draft.body, tags: cleanTags(draft.tags), pinned: draft.pinned };
      if (draft.id) {
        const r = await call<{ note: Note }>(`/api/notes/${section}/${draft.id}`, { method: "PATCH", body: JSON.stringify({ ...body, move_to: draft.section }) });
        put(r.note, section);
        if (r.note.section !== section) setNotice(r.note.section === "private" ? t("notes.movedToPrivate") : t("notes.movedToNormal"));
      } else {
        const r = await call<{ note: Note }>("/api/notes", { method: "POST", body: JSON.stringify({ ...body, section: draft.section }) });
        put(r.note);
      }
      setDraft(null);
      setPreview(false);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function quickPatch(n: Note, change: Partial<Note>) {
    const before = n;
    put({ ...n, ...change });
    try {
      const r = await call<{ note: Note }>(`/api/notes/${n.section}/${n.id}`, { method: "PATCH", body: JSON.stringify({ ...change }) });
      put(r.note);
    } catch (e) {
      put(before);
      setError(errText(e));
    }
  }

  const edit = (n: Note) => {
    setDraft({ id: n.id, title: n.title, body: n.body, tags: n.tags.join(", "), pinned: n.pinned, section: n.section });
    setPreview(false);
  };
  const fresh = () => {
    setDraft({ id: null, title: "", body: "", tags: "", pinned: false, section });
    setPreview(false);
  };

  return (
    <div className="fin notes">
      <div className="fin-head">
        <div className="fin-head-row">
          <button className="btn small-btn" onClick={onMenu}>{t("finances.menu")}</button>
          <h2 className="fin-h">{t("notes.title")}</h2>
          <button className="btn small-btn" onClick={onLock}>{t("finances.lock")}</button>
        </div>
        <div className="fin-tabs" role="tablist" aria-label={t("notes.sections")}>
          {(["normal", "private"] as NoteSection[]).map((s) => (
            <button key={s} role="tab" aria-selected={!sharedTab && section === s} className={`fin-tab${!sharedTab && section === s ? " active" : ""}`} onClick={() => { setSection(s); setSharedTab(false); setTag(""); setDraft(null); }}>
              {s === "normal" ? t("notes.tabNormal") : t("notes.tabPrivate")}
            </button>
          ))}
          <button role="tab" aria-selected={sharedTab} className={`fin-tab${sharedTab ? " active" : ""}`} onClick={() => { setSharedTab(true); setDraft(null); }}>
            {t("shares.sharedTab")}
          </button>
        </div>
        <p className="muted small notes-explain">
          {sharedTab
            ? t("shares.explain")
            : section === "normal"
            ? t("notes.explainNormal")
            : t("notes.explainPrivate")}
        </p>
      </div>
      <div aria-live="polite">
        {notice && <p className="notice small">{notice}</p>}
        {error && <p className="error small">{error}</p>}
      </div>

      {sharedTab ? (
        <SharedWithMe call={call} />
      ) : draft ? (
        <div className="fin-card note-editor">
          <input className="note-title-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder={t("notes.titlePh")} maxLength={120} aria-label={t("notes.titlePh")} />
          <div className="note-toolbar" role="toolbar" aria-label={t("notes.formatting")}>
            <Fmt label={t("notes.bold")} text="B" onClick={() => wrap(setDraft, draft, "**", "**")} />
            <Fmt label={t("notes.bulletList")} text={t("notes.bulletText")} onClick={() => linePrefix(setDraft, draft, "- ")} />
            <Fmt label={t("notes.numberedList")} text={t("notes.numberedText")} onClick={() => linePrefix(setDraft, draft, "1. ")} />
            <Fmt label={t("notes.checklist")} text={t("notes.checklistText")} onClick={() => linePrefix(setDraft, draft, "- [ ] ")} />
            <button className={`chip${preview ? " on" : ""}`} aria-pressed={preview} onClick={() => setPreview((p) => !p)}>{preview ? t("notes.editMode") : t("notes.preview")}</button>
          </div>
          {preview ? (
            <div className="note-body md" dangerouslySetInnerHTML={{ __html: noteHtml(draft.body) || `<p class='muted'>${escapeHtml(t("notes.nothingYet"))}</p>` }} />
          ) : (
            <textarea
              id="note-body"
              className="note-textarea"
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              placeholder={t("notes.bodyPh")}
              maxLength={Math.max(noteMax, draft.body.length)}
              aria-label={t("notes.bodyAria")}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") save();
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
                  e.preventDefault();
                  wrap(setDraft, draft, "**", "**");
                }
              }}
            />
          )}
          <div className="fin-grid">
            <label>{t("notes.tags")}<input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} placeholder={t("notes.tagsPh")} /></label>
            <label>{t("notes.section")}
              <select value={draft.section} onChange={(e) => setDraft({ ...draft, section: e.target.value as NoteSection })}>
                <option value="normal">{t("notes.optNormal")}</option>
                <option value="private">{t("notes.optPrivate")}</option>
              </select>
            </label>
          </div>
          <label className="note-pin"><input type="checkbox" checked={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })} /> {t("notes.pinTop")}</label>
          <div className="fin-actions">
            <button className="btn primary" onClick={save} disabled={busy}>{busy ? t("common.saving") : t("notes.saveNote")}</button>
            <button className="btn" onClick={() => setDraft(null)} disabled={busy}>{t("common.cancel")}</button>
            <span className="muted small">{draft.body.length.toLocaleString(locale ?? "en-US")} / {noteMax.toLocaleString(locale ?? "en-US")}</span>
          </div>
        </div>
      ) : (
        <>
          <div className="fin-filters">
            <input type="search" placeholder={t("notes.searchPh")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("notes.searchAria")} />
            <button className="btn primary" onClick={fresh}>{t("notes.newNote")}</button>
          </div>
          {allTags.length > 0 && (
            <div className="note-tags" aria-label={t("notes.filterTag")}>
              <button className={`chip${!tag ? " on" : ""}`} aria-pressed={!tag} onClick={() => setTag("")}>{t("notes.all")}</button>
              {allTags.map((tg) => (
                <button key={tg} className={`chip${tag === tg ? " on" : ""}`} aria-pressed={tag === tg} onClick={() => setTag(tag === tg ? "" : tg)}>#{tg}</button>
              ))}
            </div>
          )}
          {notes[section] === null && !error ? (
            <div className="center-inline"><div className="spinner" /></div>
          ) : !list.length ? (
            <p className="muted small">{(notes[section] || []).length ? t("notes.noMatch") : section === "normal" ? t("notes.noNormal") : t("notes.noPrivate")}</p>
          ) : (
            <div className="note-grid">
              {list.map((n) => (
                <article key={n.id} className={`note-card${n.pinned ? " pinned" : ""}`}>
                  <div className="note-card-top">
                    <h3>{n.title || t("notes.untitled")}</h3>
                    <button className="note-pin-btn" aria-pressed={n.pinned} aria-label={n.pinned ? t("notes.unpin") : t("notes.pin")} title={n.pinned ? t("notes.unpin") : t("notes.pin")} onClick={() => quickPatch(n, { pinned: !n.pinned })}>📌</button>
                  </div>
                  <div
                    className="note-body md"
                    dangerouslySetInnerHTML={{ __html: noteHtml(n.body.length > 1500 ? n.body.slice(0, 1500) + "…" : n.body) }}
                    onClick={(e) => {
                      const box = e.target as HTMLElement;
                      if (box.tagName !== "INPUT") return;
                      const boxes = Array.from(e.currentTarget.querySelectorAll("input[type=checkbox]"));
                      const i = boxes.indexOf(box);
                      if (i >= 0) quickPatch(n, { body: toggleChecklist(n.body, i) });
                    }}
                  />
                  {n.tags.length > 0 && <div className="note-card-tags">{n.tags.map((tg) => <span key={tg} className="fin-cat">#{tg}</span>)}</div>}
                  <div className="fin-row-btns">
                    <button className="btn small-btn" onClick={() => edit(n)}>{t("common.edit")}</button>
                    {n.section === "normal" && (
                      <button className="btn small-btn" aria-label={t("shares.shareLabel", { name: n.title || t("notes.untitled") })} onClick={() => setSharing(n)}>{t("shares.share")}</button>
                    )}
                    <button className="btn small-btn danger" onClick={() => undo.schedule(`${n.section}:${n.id}`, n.title || t("notes.untitled"))}>{t("common.delete")}</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}
      {sharing && <ShareDialog call={call} noteId={sharing.id} name={sharing.title || t("notes.untitled")} onClose={() => setSharing(null)} />}
      <Toasts toasts={undo.toasts} onUndo={undo.undo} noun="Note" text={t("notes.toastNote")} />
    </div>
  );
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function Fmt({ label, text, onClick }: { label: string; text: string; onClick: () => void }) {
  return (
    <button className="chip" aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {text === "B" ? <strong>B</strong> : text}
    </button>
  );
}

type SetDraft = React.Dispatch<React.SetStateAction<Draft | null>>;
function selection(): [HTMLTextAreaElement | null, number, number] {
  const el = document.getElementById("note-body") as HTMLTextAreaElement | null;
  return [el, el?.selectionStart ?? 0, el?.selectionEnd ?? 0];
}
function wrap(set: SetDraft, d: Draft, before: string, after: string) {
  const [el, a, b] = selection();
  const body = d.body.slice(0, a) + before + d.body.slice(a, b) + after + d.body.slice(b);
  set({ ...d, body });
  requestAnimationFrame(() => el?.setSelectionRange(a + before.length, b + before.length));
}
function linePrefix(set: SetDraft, d: Draft, prefix: string) {
  const [el, a, b] = selection();
  const start = d.body.lastIndexOf("\n", a - 1) + 1;
  const chunk = d.body.slice(start, b);
  const lines = chunk.split("\n").map((l) => (l.startsWith(prefix) ? l : prefix + l));
  const body = d.body.slice(0, start) + lines.join("\n") + d.body.slice(b);
  set({ ...d, body });
  requestAnimationFrame(() => el?.focus());
}
