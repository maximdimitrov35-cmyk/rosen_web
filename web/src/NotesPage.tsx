// 4.0w 🗒️ Notes — behind the Hash Pass. Two sections:
//   Normal  → Rosen can read these in chat, but only after you tap Allow on its card.
//   Private → Rosen can never read these.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { ApiError, type VaultCall } from "./api";
import { Toasts } from "./TasksPage";
import { useUndoDelete } from "./planner";
import { MAX_NOTE_BODY, cleanTags, type Note, type NoteSection } from "./notes";

const errText = (e: unknown) => (e instanceof ApiError ? e.message : "Network problem. Check your connection and try again.");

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
  const [section, setSection] = useState<NoteSection>("normal");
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
    if (notes[section] === null) load(section);
  }, [section, notes, load]);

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
        if (r.note.section !== section) setNotice(`Moved to ${r.note.section === "private" ? "Private" : "Normal"}.`);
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
          <button className="btn small-btn" onClick={onMenu}>⬅ Menu</button>
          <h2 className="fin-h">🗒️ Notes</h2>
          <button className="btn small-btn" onClick={onLock}>🔒 Lock</button>
        </div>
        <div className="fin-tabs" role="tablist" aria-label="Notes sections">
          {(["normal", "private"] as NoteSection[]).map((s) => (
            <button key={s} role="tab" aria-selected={section === s} className={`fin-tab${section === s ? " active" : ""}`} onClick={() => { setSection(s); setTag(""); setDraft(null); }}>
              {s === "normal" ? "📄 Normal" : "🔏 Private"}
            </button>
          ))}
        </div>
        <p className="muted small notes-explain">
          {section === "normal"
            ? "Rosen can read Normal notes in chat only when you ask it to and tap Allow. Nothing is shared otherwise."
            : "Private notes are never shown to Rosen, not even if you ask."}
        </p>
      </div>
      <div aria-live="polite">
        {notice && <p className="notice small">{notice}</p>}
        {error && <p className="error small">{error}</p>}
      </div>

      {draft ? (
        <div className="fin-card note-editor">
          <input className="note-title-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Title" maxLength={120} aria-label="Title" />
          <div className="note-toolbar" role="toolbar" aria-label="Formatting">
            <Fmt label="Bold" text="B" onClick={() => wrap(setDraft, draft, "**", "**")} />
            <Fmt label="Bullet list" text="• List" onClick={() => linePrefix(setDraft, draft, "- ")} />
            <Fmt label="Numbered list" text="1. List" onClick={() => linePrefix(setDraft, draft, "1. ")} />
            <Fmt label="Checklist" text="☐ Checklist" onClick={() => linePrefix(setDraft, draft, "- [ ] ")} />
            <button className={`chip${preview ? " on" : ""}`} aria-pressed={preview} onClick={() => setPreview((p) => !p)}>{preview ? "✏️ Edit" : "👁 Preview"}</button>
          </div>
          {preview ? (
            <div className="note-body md" dangerouslySetInnerHTML={{ __html: noteHtml(draft.body) || "<p class='muted'>Nothing yet.</p>" }} />
          ) : (
            <textarea
              id="note-body"
              className="note-textarea"
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              placeholder={"Write here. **bold**, - lists, - [ ] checklists"}
              maxLength={MAX_NOTE_BODY}
              aria-label="Note text"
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
            <label>Tags (comma separated)<input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} placeholder="school, ideas" /></label>
            <label>Section
              <select value={draft.section} onChange={(e) => setDraft({ ...draft, section: e.target.value as NoteSection })}>
                <option value="normal">📄 Normal (Rosen can read with your OK)</option>
                <option value="private">🔏 Private (Rosen never reads)</option>
              </select>
            </label>
          </div>
          <label className="note-pin"><input type="checkbox" checked={draft.pinned} onChange={(e) => setDraft({ ...draft, pinned: e.target.checked })} /> 📌 Pin to top</label>
          <div className="fin-actions">
            <button className="btn primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save note"}</button>
            <button className="btn" onClick={() => setDraft(null)} disabled={busy}>Cancel</button>
            <span className="muted small">{draft.body.length.toLocaleString("en-US")} / {MAX_NOTE_BODY.toLocaleString("en-US")}</span>
          </div>
        </div>
      ) : (
        <>
          <div className="fin-filters">
            <input type="search" placeholder="Search notes…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search notes" />
            <button className="btn primary" onClick={fresh}>➕ New note</button>
          </div>
          {allTags.length > 0 && (
            <div className="note-tags" aria-label="Filter by tag">
              <button className={`chip${!tag ? " on" : ""}`} aria-pressed={!tag} onClick={() => setTag("")}>All</button>
              {allTags.map((t) => (
                <button key={t} className={`chip${tag === t ? " on" : ""}`} aria-pressed={tag === t} onClick={() => setTag(tag === t ? "" : t)}>#{t}</button>
              ))}
            </div>
          )}
          {notes[section] === null && !error ? (
            <div className="center-inline"><div className="spinner" /></div>
          ) : !list.length ? (
            <p className="muted small">{(notes[section] || []).length ? "No notes match." : section === "normal" ? "No Normal notes yet." : "No Private notes yet."}</p>
          ) : (
            <div className="note-grid">
              {list.map((n) => (
                <article key={n.id} className={`note-card${n.pinned ? " pinned" : ""}`}>
                  <div className="note-card-top">
                    <h3>{n.title || "Untitled"}</h3>
                    <button className="note-pin-btn" aria-pressed={n.pinned} aria-label={n.pinned ? "Unpin" : "Pin"} title={n.pinned ? "Unpin" : "Pin"} onClick={() => quickPatch(n, { pinned: !n.pinned })}>📌</button>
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
                  {n.tags.length > 0 && <div className="note-card-tags">{n.tags.map((t) => <span key={t} className="fin-cat">#{t}</span>)}</div>}
                  <div className="fin-row-btns">
                    <button className="btn small-btn" onClick={() => edit(n)}>Edit</button>
                    <button className="btn small-btn danger" onClick={() => undo.schedule(`${n.section}:${n.id}`, n.title || "Untitled")}>Delete</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}
      <Toasts toasts={undo.toasts} onUndo={undo.undo} noun="Note" />
    </div>
  );
}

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
