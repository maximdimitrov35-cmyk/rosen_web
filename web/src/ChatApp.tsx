import { useEffect, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { api, sendGuestMessage, sendMessage } from "./api";
import type { Guest, Me } from "./App";

interface Chat {
  id: string;
  title: string;
  updated_at: string | null;
}
interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  type?: string;
  hasImage?: boolean;
  attachments?: number;
  sources?: { url?: string; title?: string; label?: string }[];
  streaming?: boolean;
}

marked.setOptions({ breaks: true, gfm: true });

function renderMarkdown(text: string) {
  // Rosen's old Streamlit-only blocks ([[ROSEN_CARD]] etc.) are shown as plain text for now.
  return { __html: DOMPurify.sanitize(marked.parse(text || "") as string) };
}

const SUGGESTIONS = [
  "Explain something I'm learning in school",
  "Help me plan my week",
  "Give me a fun fact about space",
  "Help me write an email",
];

export default function ChatApp({
  me,
  onSignOut,
  guest,
  onGuestUpdate,
}: {
  me: Me;
  onSignOut: () => void;
  guest?: Guest;
  onGuestUpdate?: (g: Guest | null) => void;
}) {
  const isGuest = Boolean(guest);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsLoading, setChatsLoading] = useState(!guest);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [warningSeen, setWarningSeen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const activeChat = chats.find((c) => c.id === activeId);

  async function refreshChats() {
    try {
      const data = await api<{ chats: Chat[] }>("/api/chats");
      setChats(data.chats);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setChatsLoading(false);
    }
  }

  useEffect(() => {
    if (!isGuest) refreshChats();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  async function openChat(id: string) {
    setActiveId(id);
    setSidebarOpen(false);
    setMenuFor(null);
    setError("");
    setMessagesLoading(true);
    setMessages([]);
    try {
      const data = await api<{ messages: Message[] }>(`/api/chats/${id}/messages`);
      setMessages(data.messages);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setMessagesLoading(false);
    }
  }

  function newChat() {
    if (isGuest && sending) return;
    setActiveId(null);
    setMessages([]);
    setError("");
    setSidebarOpen(false);
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  async function send(text?: string) {
    const content = (text ?? input).trim();
    if (!content || sending) return;
    setError("");
    setSending(true);
    setInput("");
    if (guest) return sendAsGuest(content);
    let chatId = activeId;
    try {
      if (!chatId) {
        const created = await api<{ id: string; title: string }>("/api/chats", { method: "POST" });
        chatId = created.id;
        setActiveId(chatId);
        setChats((c) => [{ id: created.id, title: "New Chat", updated_at: new Date().toISOString() }, ...c]);
      }
      const userMsg: Message = { id: `u-${Date.now()}`, role: "user", content };
      const replyId = `a-${Date.now()}`;
      setMessages((m) => [...m, userMsg, { id: replyId, role: "assistant", content: "", streaming: true }]);
      await sendMessage(chatId, content, (delta) => {
        setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, content: msg.content + delta } : msg)));
      });
      setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, streaming: false } : msg)));
      // Pick up the generated title (made in the background on the first message).
      setTimeout(refreshChats, 1500);
    } catch (e: any) {
      setMessages((m) => m.filter((msg) => !(msg.streaming && !msg.content)).map((msg) => ({ ...msg, streaming: false })));
      setError(e.message);
      if (!activeId && !chatId) setInput(content);
    } finally {
      setSending(false);
    }
  }

  async function sendAsGuest(content: string) {
    const history = messages.filter((m) => m.content).map((m) => ({ role: m.role, content: m.content }));
    const replyId = `a-${Date.now()}`;
    setMessages((m) => [...m, { id: `u-${Date.now()}`, role: "user", content }, { id: replyId, role: "assistant", content: "", streaming: true }]);
    setActiveId("guest");
    try {
      const done = await sendGuestMessage(guest!.token, history, content, (delta) => {
        setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, content: msg.content + delta } : msg)));
      });
      setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, streaming: false } : msg)));
      if (typeof done.used === "number") onGuestUpdate?.({ ...guest!, used: done.used });
    } catch (e: any) {
      setMessages((m) => m.filter((msg) => !(msg.streaming && !msg.content)).map((msg) => ({ ...msg, streaming: false })));
      if (e.status === 401) {
        onGuestUpdate?.(null);
        return;
      }
      if (typeof e.data?.used === "number") onGuestUpdate?.({ ...guest!, used: e.data.used });
      setError(e.message);
      setMessages((m) => (m.length && m[m.length - 1].role === "user" && m[m.length - 1].content === content ? m.slice(0, -1) : m));
      setInput(content);
    } finally {
      setSending(false);
    }
  }

  async function saveRename() {
    if (!renaming) return;
    const title = renaming.title.trim();
    if (!title) return;
    setChats((c) => c.map((ch) => (ch.id === renaming.id ? { ...ch, title } : ch)));
    setRenaming(null);
    try {
      await api(`/api/chats/${renaming.id}`, { method: "PATCH", body: JSON.stringify({ title }) });
    } catch (e: any) {
      setError(e.message);
      refreshChats();
    }
  }

  async function doDelete(id: string) {
    setConfirmDelete(null);
    setMenuFor(null);
    setChats((c) => c.filter((ch) => ch.id !== id));
    if (activeId === id) newChat();
    try {
      await api(`/api/chats/${id}`, { method: "DELETE" });
    } catch (e: any) {
      setError(e.message);
      refreshChats();
    }
  }

  const firstName = (me.name || me.email).split(/[ @]/)[0];
  const initials = (me.name || me.email).split(/[ @.]/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join("");

  return (
    <div className={`layout ${sidebarOpen ? "sidebar-open" : ""}`}>
      <div className="scrim" onClick={() => setSidebarOpen(false)} />
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="brand">РОСЕН<span className="dot" /></div>
          <span className="beta">5.0w</span>
        </div>
        <button className="btn new-chat" onClick={newChat}>
          <span className="plus">＋</span> New chat
        </button>
        {isGuest ? (
          <div className="guest-box">
            <div className="section-label">GUEST MODE</div>
            <p className="muted small">Chats aren't saved. Close the tab and they're gone.</p>
            <p className="small">
              <strong>{Math.max(guest!.limit - guest!.used, 0)}</strong> of {guest!.limit} messages left
            </p>
            <button className="btn primary" onClick={onSignOut}>Create a free account</button>
          </div>
        ) : (
          <>
        <div className="section-label">CHATS <span className="count">{chats.length}/8</span></div>
          <div className="chat-list">
            {chatsLoading && [0, 1, 2].map((i) => <div key={i} className="skeleton" />)}
            {!chatsLoading && chats.length === 0 && <p className="muted small pad">No chats yet. Start one and it will live here.</p>}
            {chats.map((c) => (
              <div key={c.id} className={`chat-item ${c.id === activeId ? "active" : ""}`}>
                {renaming?.id === c.id ? (
                  <input
                    className="rename"
                    autoFocus
                    value={renaming.title}
                    onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveRename();
                      if (e.key === "Escape") setRenaming(null);
                    }}
                    onBlur={saveRename}
                  />
                ) : (
                  <button className="chat-title" onClick={() => openChat(c.id)} title={c.title}>
                    {c.title}
                  </button>
                )}
                <button className="kebab" aria-label="Chat options" onClick={() => setMenuFor(menuFor === c.id ? null : c.id)}>
                  ⋮
                </button>
                {menuFor === c.id && (
                  <div className="menu">
                    <button onClick={() => { setRenaming({ id: c.id, title: c.title }); setMenuFor(null); }}>✏️ Rename</button>
                    {confirmDelete === c.id ? (
                      <button className="danger" onClick={() => doDelete(c.id)}>Confirm delete</button>
                    ) : (
                      <button className="danger" onClick={() => setConfirmDelete(c.id)}>🗑️ Delete</button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          </>
        )}
        <div className="account">
          <div className="avatar">{initials || "?"}</div>
          <div className="account-text">
            <div className="account-name">{me.name || firstName}</div>
            <div className="account-email">{isGuest ? "Not signed in" : me.email}</div>
          </div>
          <button className="link small" onClick={onSignOut}>{isGuest ? "Leave" : "Sign out"}</button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <button className="menu-btn" aria-label="Open chats" onClick={() => setSidebarOpen(true)}>☰</button>
          <div className="topbar-title">
            <div className="title">{isGuest ? "Guest chat" : activeChat?.title || "New chat"}</div>
            <div className="subtitle">{sending ? "Росен is typing…" : "Ready when you are"}</div>
          </div>
          <div className="model-pill"><span className="dot small" /> gpt-oss-120b</div>
        </header>

        {me.moderation.warnings > 0 && !warningSeen && (
          <div className="warning">
            ⚠️ Your account has {me.moderation.warnings} warning{me.moderation.warnings === 1 ? "" : "s"}.
            {me.moderation.last_warning && <> Latest: {me.moderation.last_warning}</>}
            <button className="link small" onClick={() => setWarningSeen(true)}>I understand</button>
          </div>
        )}

        <div className="messages">
          {isGuest && (
            <div className="guest-banner">
              <strong>Guest mode</strong> · {Math.max(guest!.limit - guest!.used, 0)} messages left this session. Create a free account to save chats and remove the limit.
            </div>
          )}
          {!activeId && messages.length === 0 && (
            <div className="hero">
              <div className="eyebrow">— ROSEN AI 5.0W PREVIEW</div>
              <h1>{isGuest ? "What are we doing today?" : <>What are we doing today, {firstName}?</>}</h1>
              <p className="muted">{isGuest ? "Ask anything. Guest chats aren't saved." : "Ask anything. Your chats from the old Rosen are in the sidebar."}</p>
              <div className="suggestions">
                {SUGGESTIONS.map((s) => (
                  <button key={s} className="chip" onClick={() => send(s)}>{s} ↗</button>
                ))}
              </div>
            </div>
          )}
          {messagesLoading && <div className="center-inline"><div className="spinner" /></div>}
          {messages.map((m) => (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.role === "assistant" && <div className="msg-avatar">Р</div>}
              <div className="bubble">
                {m.hasImage && <p className="muted small">🖼️ Image (shown in a later 5.0w phase)</p>}
                {!!m.attachments && <p className="muted small">📎 {m.attachments} attachment(s) (shown in a later 5.0w phase)</p>}
                {m.role === "assistant" ? (
                  m.content ? (
                    <div className={`md ${m.streaming ? "streaming" : ""}`} dangerouslySetInnerHTML={renderMarkdown(m.content)} />
                  ) : (
                    <div className="typing"><span /><span /><span /></div>
                  )
                ) : (
                  <div className="plain">{m.content}</div>
                )}
                {m.sources && m.sources.length > 0 && (
                  <div className="sources">
                    {m.sources.slice(0, 6).map((s, i) => (
                      <a key={i} href={s.url} target="_blank" rel="noreferrer" title={s.title}>{s.label || s.title || "Source"}</a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        <div className="composer-wrap">
          {error && <div className="error-bar">{error}</div>}
          <div className="composer">
            <textarea
              ref={inputRef}
              rows={1}
              placeholder="Message Росен…"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = Math.min(e.target.scrollHeight, 200) + "px";
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="send" onClick={() => send()} disabled={sending || !input.trim()} aria-label="Send">↑</button>
          </div>
          <div className="fineprint">Росен can make mistakes. Check anything important.</div>
        </div>
      </main>
    </div>
  );
}
