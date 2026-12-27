import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import {
  ACCEPT,
  MAX_FILES,
  answerNotesCard,
  type NotesChoice,
  MAX_IMAGES,
  api,
  editMessage,
  loadSavedAttachments,
  loadSavedImage,
  pickVersion,
  prepareFile,
  regenerateMessage,
  saveUiState,
  sendGuestMessage,
  sendMessage,
  transcribeAudio,
  type LiveInfo,
  type ReplyDone,
  type Upload,
} from "./api";
import { isSearchQuestion, isWeatherQuestion, looksLikeImageRequest } from "../worker/detect";
import { askPosition, silentPosition, type Coords, type GeoState } from "./geo";
import type { Guest, Me } from "./App";
// QoL 12 Dec: pages that aren't needed for the first screen load only when they're opened (smaller first download).
const UpdateLogPage = lazy(() => import("./UpdateLogPage"));
const AdminPage = lazy(() => import("./AdminPage"));
const TasksPage = lazy(() => import("./TasksPage"));
const CalendarPage = lazy(() => import("./CalendarPage"));
const VaultPage = lazy(() => import("./VaultPage"));
import RichReply from "./RichReply";
import SpeakButton from "./Speak";
import { OPEN_CHAT_KEY } from "./shareCore";
import Guide, { guestGuideSeen, markGuestGuideSeen } from "./Guide";
import { guestChangelogSeen, guestFirstVisit, markGuestChangelogSeen } from "./changelogVersion";
const Changelog = lazy(() => import("./Changelog")); // 📰 What's new pop-up (loaded only when shown)
import type { UiState, UiValue } from "./blocks";
import { FastAskBar, FastAskManager, fastAskError, type FastAskLoad } from "./FastAskBar";
import { STARTER_BUTTONS, type FastAskButton } from "./fastask";
import { SettingsButton } from "./Settings";
import { AdminStatsButton } from "./AdminStats"; // 📊 admins only
import { PersonalityChip } from "./PersonalityChip";
import type { PersonalityId } from "./personality";
import { useChatTranslation, useTitleTranslation, type Tr } from "./useChatTranslation";
import type { TLang } from "./translateText";
import { t, useT, type TKey } from "./i18n";
const MemoryPage = lazy(() => import("./MemoryPage"));
import { ProBadge, ProLock, usePro, useUpsell } from "./ProBits";
import { FREE_LIMITS, canRegenerate, pinnedFirst } from "./pro";
const ProjectsPage = lazy(() => import("./ProjectsPage"));
import { ErrorBoundary } from "./ErrorBoundary";
const AutomationsPage = lazy(() => import("./AutomationsPage"));
const ShareDialog = lazy(() => import("./ShareChat")); // 🔗 Share chats (loaded only when opened)
const StudyHubPage = lazy(() => import("./StudyHubPage")); // 📚 Study Hub (Phase 1) // 4.3w Pro Phase 3: 🤖 Automations
import { ProjectChip, ProjectCommandsBar, ProjectsSection } from "./ProjectBits";
import type { Project, ProjectCommand } from "./projects";
import type { TemplatesLoad } from "./TemplatesDialog";
const TemplatesDialog = lazy(() => import("./TemplatesDialog").then((m) => ({ default: m.TemplatesDialog })));
import { parseReply } from "./blocks";
import { CanvasBusContext, useCanvasController } from "./canvasBus"; // 🖼️ Canvas Phase 1
import { canvasLimitsFor, guessTitle } from "./canvas";
import { VoiceLoop, type SendResult } from "./voiceLoop"; // 🎙️ hands-free voice (Canvas plan Phase 2)
import { VOICE_APPLIED, canvasBlocksIn, matchVoiceCommand, readBackText, spokenLine, type VoiceCommand } from "./voiceCanvas"; // 🎙️🖼️ Phase 3
import { asksAboutSketch } from "./sketch"; // 🎨 Phase 4
import { isSketchFile, sketchUpload } from "./sketchImage";
import { setPendingMakeText } from "./studyHandoff";
import { cancelVoiceSpeech, createCapture, speakVoiceReply, unlockVoiceAudio, voiceSupported } from "./voiceRuntime";
import { HandsFreeButton, VoiceBar } from "./VoiceBar";
const CanvasPanel = lazy(() => import("./CanvasPanel"));
const CanvasPage = lazy(() => import("./CanvasPage"));
const ReservationsPage = lazy(() => import("./ReservationsPage")); // 🗓️ Reservations (owner page)
import type { Template } from "./templates";

interface Chat {
  id: string;
  title: string;
  updated_at: string | null;
  title_tr?: string; // 4.4w fixes: the title in the app language (cached on the server)
  personality?: PersonalityId; // 4.2w: this chat's own personality (missing = account default)
  pinned?: boolean; // 4.3w Rosen Pro: pinned at the top of the list
  pinned_at?: string | null;
  project_id?: string | null; // 4.3w Pro Phase 2: the 📁 project this chat is in (missing = none)
  unread?: boolean; // 4.3w Pro Phase 3: a new 🤖 automation result arrived (dot in the list)
  automations?: boolean; // the 🤖 Automations chat
}

/** What to show next to the dots while Rosen works on attached files. */
function readingLabel(files: Upload[]): string | undefined {
  if (!files.length) return undefined;
  const pics = files.every((f) => f.kind === "image");
  if (pics) return files.length > 1 ? t("chat.lookingScreenshots") : t("chat.lookingScreenshot");
  return files.length > 1 ? t("chat.readingFiles") : t("chat.readingFile");
}

/** Label next to the typing dots: files, the web search, or the weather check (same rules as the Worker). */
function replyLabel(content: string, files: Upload[], searchOn = false): string | undefined {
  const reading = readingLabel(files);
  if (reading) return reading;
  const weather = !searchOn && isWeatherQuestion(content, false);
  if (!weather && !looksLikeImageRequest(content) && (searchOn || isSearchQuestion(content, false))) return t("chat.searchingWeb");
  return weather ? t("chat.checkingWeather") : undefined;
}

/** "bbc.co.uk" from a source link, for the little source bubbles. */
export function siteName(url?: string): string {
  try {
    return new URL(url || "").hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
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
  reading?: string; // "Reading your file…" while Rosen works on an upload
  image?: string; // base64 JPEG, for images made in this session
  files?: Upload[]; // files attached in this session
  savedId?: string; // Firestore id of the saved reply (for saving ticks/quiz answers)
  ui?: UiState; // interactive state: checklist ticks, quiz answers, "added" buttons
  tr?: Tr; // 4.4w fixes: cached translation into the app language (from the server)
  versions?: number; // 4.3w Rosen Pro: regenerated versions of this reply (≥ 2 when present)
  version?: number; // which version is shown (0-based)
  stopped?: boolean; // QoL 12 Dec: ⏹ Stop generating cut this reply short
  ai?: string; // 🔀 admins only: which model answered (from the server's done line)
  agent_run?: { agent_id: string; log_id: string }; // 🧠 an agent's run report that can still be ↩️ undone
}


/** "📚 Study Hub" → { icon: "📚", text: "Study Hub" }. Sidebar tiles/chips reuse the existing labels in every language. */
export function splitIcon(label: string): { icon: string; text: string } {
  const m = label.match(/^((?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\uFE0F|\u20E3|[\u{1F3FB}-\u{1F3FF}])*(?:\u200D\p{Extended_Pictographic}\uFE0F?)*)\s*/u);
  return m ? { icon: m[1], text: label.slice(m[0].length) } : { icon: "•", text: label };
}
const VOICE_MAX_SECONDS = 120;
const VOICE_MAX_BYTES = 10 * 1024 * 1024;
const canRecord = () =>
  typeof window !== "undefined" && typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
const pickAudioType = () =>
  ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"].find((t) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  }) || "";
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const isImageName = (name: string) => /\.(png|jpe?g)$/i.test(name);
const jpg = (b64: string) => `data:image/jpeg;base64,${b64}`;
const fileIcon = (name: string) => (/\.pdf$/i.test(name) ? "📄" : /\.(py|json|csv|md)$/i.test(name) ? "🧾" : "📝");

// Same quick links as the top of the Streamlit sidebar.
const QUICK_LINKS: [TKey, string][] = [
  ["chat.bugReport", "https://forms.gle/SisyTha1Z6jZn3S57"],
  ["chat.privacy", "https://docs.google.com/document/d/10hJTvvStHUxQ1vODpxcQSDDAw_NlgqvRfe5RHwnkfWI/edit?usp=sharing"],
  ["chat.refundTerms", "https://docs.google.com/document/d/1_TTx2hwQqc4ipIkTJvethJBDgHX-OyenL2aMIYTDppQ/edit?usp=sharing"],
];

marked.setOptions({ breaks: true, gfm: true });

export function renderMarkdown(text: string) {
  // Interactive [[ROSEN_…]] blocks are pulled out first by <RichReply>; only plain text reaches here.
  // QoL 12 Dec: every code block gets a 📋 Copy button (added after sanitising; clicks are handled on .messages).
  const label = t("chat.copyCode").replace(/[<>&"]/g, "");
  const html = DOMPurify.sanitize(marked.parse(text || "") as string).replace(
    /<pre>/g,
    `<div class="code-wrap"><button type="button" class="code-copy" aria-label="${label}" title="${label}">${label}</button><pre>`,
  ).replace(/<\/pre>/g, "</pre></div>");
  return { __html: html };
}

/** QoL 12 Dec: the text a 📋 Copy on a reply puts on the clipboard (interactive blocks left out). */
export function copyableText(content: string): string {
  const text = parseReply(content)
    .map((seg) => (seg.type === "text" ? seg.text : ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text || String(content || "").trim();
}

/** Clipboard with a fallback for older browsers / non-secure pages. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

// ---- QoL 12 Dec: unsent drafts survive switching chats and refreshing (this browser only) ----
const DRAFT_MAX = 10000;
export const draftKey = (uid: string, chatId: string | null) => `rosen_draft:${uid || "guest"}:${chatId || "new"}`;
export function loadDraft(uid: string, chatId: string | null): string {
  try {
    return localStorage.getItem(draftKey(uid, chatId)) || "";
  } catch {
    return "";
  }
}
export function saveDraft(uid: string, chatId: string | null, text: string) {
  try {
    const key = draftKey(uid, chatId);
    if (text.trim()) localStorage.setItem(key, text.slice(0, DRAFT_MAX));
    else localStorage.removeItem(key);
  } catch {
    /* storage full or blocked: drafts just aren't kept */
  }
}
const isAbort = (e: any, signal?: AbortSignal) => Boolean(signal?.aborted) || e?.name === "AbortError";
/** A failed fetch while offline shows a friendly line instead of "Failed to fetch". */
const friendlyError = (e: any) =>
  (typeof navigator !== "undefined" && navigator.onLine === false) || (e instanceof TypeError && /fetch|network|load failed/i.test(String(e.message)))
    ? t("chat.networkError")
    : e?.message || t("common.somethingWrong");
/** Phones/tablets (no mouse): PC shortcuts like ↑-to-edit stay off. Touchscreen laptops with a mouse still get them. */
const isTouch = () => {
  if (typeof window === "undefined") return false;
  try {
    if (typeof window.matchMedia === "function") return window.matchMedia("(hover: none)").matches;
  } catch {
    /* fall back */
  }
  return "ontouchstart" in window;
};

const SUGGESTIONS: TKey[] = ["chat.sugSchool", "chat.sugWeek", "chat.sugSpace", "chat.sugEmail"];

/** The server's default title for a chat that hasn't been named yet. */
const DEFAULT_TITLE = "New Chat";

/** Renders a translated sentence with one number in bold (the number goes where {n} is). */
function boldCount(text: string, value: number) {
  const [before, after = ""] = text.split("\u0001");
  return (
    <>
      {before}
      <strong>{value}</strong>
      {after}
    </>
  );
}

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
  const { t, tp, lang } = useT();
  const upsell = useUpsell(); // 4.3w payments: drops "ask Maxim" when the 💎 Get Rosen Pro button exists
  const isGuest = Boolean(guest);
  const showTitle = (title?: string) => (title === DEFAULT_TITLE ? t("chat.newChatTitle") : title);
  /** 4.4w fixes: a chat's title in the app language when a translation is cached. */
  const chatTitle = (c?: Chat) => (c ? (c.title !== DEFAULT_TITLE && c.title_tr) || showTitle(c.title) : undefined);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsLoading, setChatsLoading] = useState(!guest);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const draftUid = guest ? "guest" : me.uid;
  const [input, setInput] = useState(() => loadDraft(draftUid, null));
  const [sending, setSending] = useState(false);
  // QoL 12 Dec: ⏹ Stop generating, ✏️ edit, 🔍 chat search, offline notice, scroll-to-bottom.
  const abortRef = useRef<AbortController | null>(null);
  const [streaming, setStreaming] = useState(false); // a reply is coming in and can be stopped
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [chatQuery, setChatQuery] = useState("");
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const [backOnline, setBackOnline] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // 🧠 ↩️ Undo under an agent's run report: "busy" while it runs, then the note to show instead of the button
  const [agentUndo, setAgentUndo] = useState<Record<string, string>>({});
  async function undoAgentRun(m: Message) {
    if (!m.agent_run) return;
    setAgentUndo((u) => ({ ...u, [m.id]: "busy" }));
    try {
      await api(`/api/agents/${m.agent_run.agent_id}/undo/${m.agent_run.log_id}`, { method: "POST", body: "{}" });
      setAgentUndo((u) => ({ ...u, [m.id]: t("agents.undone") }));
    } catch (e: any) {
      setAgentUndo((u) => ({ ...u, [m.id]: String(e?.message || "") || t("agents.undoFailed") }));
    }
  }
  const [searchOn, setSearchOn] = useState(false); // 🔎 stays on until tapped off, like ChatGPT
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [shareFor, setShareFor] = useState<{ id: string; title: string } | null>(null); // 🔗 Share dialog
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [warningSeen, setWarningSeen] = useState(false);
  const [pending, setPending] = useState<Upload[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const [view, setView] = useState<"chat" | "admin" | "tasks" | "calendar" | "updates" | "vault" | "memory" | "project" | "automations" | "study" | "canvas" | "reservations">("chat");
  // 4.3w Rosen Pro: limits follow the server's answer in /api/me (guests: free, and no Pro features).
  const { pro, limits } = usePro();
  // 🖼️ Canvas Phase 1: the open Canvas (signed-in only; guests never get one, nothing is saved for them)
  const canvas = useCanvasController(!isGuest);
  useEffect(() => canvas.setLimits(canvasLimitsFor(pro), pro), [pro]);
  const maxChats = isGuest ? FREE_LIMITS.chats : limits.chats;
  useEffect(() => {
    const open = () => {
      if (isGuest) return;
      setView("memory");
      setSidebarOpen(false);
      setMenuFor(null);
    };
    window.addEventListener("rosen:open-memory", open);
    return () => window.removeEventListener("rosen:open-memory", open);
  }, [isGuest]);
  // 📚 Study Hub Phase 3: "▶️ Study now" on a calendar study block / 📝 Test opens the deck in the Study Hub.
  useEffect(() => {
    const open = () => {
      if (isGuest) return;
      setView("study");
      setSidebarOpen(false);
      setMenuFor(null);
    };
    window.addEventListener("rosen:open-study", open);
    return () => window.removeEventListener("rosen:open-study", open);
  }, [isGuest]);
  const fileRef = useRef<HTMLInputElement>(null);
  // First-time guide: signed in → once per account (server remembers), guests → once per browser.
  const [guideOpen, setGuideOpen] = useState(() => (guest ? !guestGuideSeen() : me.guideSeen === false));
  const guideSaved = useRef(false);
  // 📰 Changelogs: once per CHANGELOG_VERSION, never on top of the guide.
  // Brand-new visitors (first guide ever) just got the whole tour, so the current changelog is marked seen for them.
  // Anyone else whose guide pops up (a guide refresh) gets the changelog right after closing the guide.
  const changelogUnseen = useRef(guest ? !guestChangelogSeen() : me.changelogSeen === false);
  const firstVisit = useRef(guest ? guestFirstVisit() : me.firstVisit === true);
  const [changelogOpen, setChangelogOpen] = useState(() => changelogUnseen.current && !(guest ? !guestGuideSeen() : me.guideSeen === false));
  const changelogSaved = useRef(false);
  function markChangelogSeen() {
    if (!changelogUnseen.current) return;
    changelogUnseen.current = false;
    if (isGuest) return markGuestChangelogSeen();
    if (changelogSaved.current) return;
    changelogSaved.current = true;
    api("/api/changelog/seen", { method: "POST", body: "{}" }).catch(() => {
      changelogSaved.current = false;
      changelogUnseen.current = true; // try again next time it's closed
    });
  }
  function closeChangelog(toLog = false) {
    setChangelogOpen(false);
    markChangelogSeen();
    if (toLog) setView("updates");
  }
  function closeGuide() {
    setGuideOpen(false);
    if (changelogUnseen.current) {
      if (firstVisit.current) markChangelogSeen();
      else setChangelogOpen(true);
    }
    if (isGuest) return markGuestGuideSeen();
    if (me.guideSeen !== false || guideSaved.current) return;
    guideSaved.current = true;
    api("/api/guide/seen", { method: "POST", body: "{}" }).catch(() => {
      guideSaved.current = false; // try again next time it's closed
    });
  }
  const usage = guest?.usage;
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const sendingRef = useRef(false);
  sendingRef.current = sending;
  const chatsRef = useRef<Chat[]>([]);
  chatsRef.current = chats;

  // ---- QoL 12 Dec: opened chats are kept in page memory, so switching back doesn't read every message again ----
  // An entry is used only while the chat's updated_at (from the chat list) is unchanged and it has no 🤖 unread
  // result; anything newer (another device, an automation) is read again. At most 12 chats are kept.
  const msgCache = useRef(new Map<string, { stamp: string | null; lang: string | null; messages: Message[] }>());
  const cacheMessages = (id: string, msgs: Message[], lang: string | null, stamp?: string | null) => {
    const c = msgCache.current;
    const prev = c.get(id);
    c.delete(id);
    c.set(id, { stamp: stamp !== undefined ? stamp : prev?.stamp ?? null, lang, messages: msgs });
    while (c.size > 12) c.delete(c.keys().next().value as string);
  };

  // ---- QoL 12 Dec: drafts (per chat, this browser) ----
  useEffect(() => {
    saveDraft(draftUid, activeId === "guest" ? null : activeId, input);
  }, [input, activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  const restoreDraft = (id: string | null) => {
    const text = loadDraft(draftUid, id);
    setInput(text);
    setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.style.height = "auto";
      if (text) el.style.height = Math.min(el.scrollHeight, 200) + "px";
    }, 0);
  };

  // ---- QoL 12 Dec: offline / back online ----
  useEffect(() => {
    let timer: number | undefined;
    const off = () => {
      setOnline(false);
      setBackOnline(false);
    };
    const on = () => {
      setOnline(true);
      setBackOnline(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setBackOnline(false), 3000);
      if (!isGuest) refreshChats();
    };
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => {
      window.removeEventListener("offline", off);
      window.removeEventListener("online", on);
      window.clearTimeout(timer);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Weather: location only from the browser's permission, kept in memory ----
  const coordsRef = useRef<Coords | null>(null);
  const geoStateRef = useRef<GeoState>("unknown");
  useEffect(() => {
    const apply = (r: { state: GeoState; coords?: Coords }) => {
      geoStateRef.current = r.state;
      coordsRef.current = r.state === "granted" && r.coords ? r.coords : r.state === "denied" ? null : coordsRef.current;
    };
    silentPosition((state) => {
      geoStateRef.current = state;
      if (state === "granted") askPosition(10000).then(apply);
      if (state === "denied") coordsRef.current = null;
    }).then(apply);
  }, []);

  // 🖼️ Canvas Phase 1: while the Canvas panel is open, its text (or outline + selection, if long) goes with the message.
  async function liveInfo(content: string, files: Upload[], voice = false): Promise<LiveInfo> {
    const base = await liveInfoBase(content, files);
    const cv = view === "chat" ? canvas.contextForSend() : null;
    const out = cv ? { ...base, canvas: cv } : base;
    return voice ? { ...out, voice: true } : out;
  }
  /** 🎨 Phase 4: with a Sketch open, a message that asks about it ("what's wrong with my drawing?") takes a picture of it
   *  along (same path and limits as any attached screenshot). Nothing is sent when the question isn't about the sketch. */
  function withSketch(content: string, files: Upload[], force = false): Upload[] {
    const d = canvas.doc;
    if (isGuest || view !== "chat" || !canvas.panelOpen || d?.kind !== "sketch") return files;
    if (!force && !asksAboutSketch(content)) return files;
    if (files.some((f) => isSketchFile(f, d.title))) return files; // 💬 Ask Rosen already put it on the message
    if (files.filter((f) => f.kind === "image").length >= 3 || files.length >= 5) return files;
    const img = sketchUpload(d.content, d.title);
    return img ? [...files, img] : files;
  }
  async function liveInfoBase(content: string, files: Upload[]): Promise<LiveInfo> {
    if (searchOn && !files.length) return { search: true }; // the 🔎 button wins over weather
    if (!isWeatherQuestion(content, files.length > 0)) return {};
    if (!coordsRef.current && geoStateRef.current === "granted") {
      const r = await askPosition(10000);
      geoStateRef.current = r.state;
      if (r.coords) coordsRef.current = r.coords;
    }
    return { geo: coordsRef.current, geoState: geoStateRef.current };
  }

  /** After the "allow location" reply: show the browser's pop-up and remember the location.
   *  Rosen does NOT answer on its own; the user asks again once they've allowed it. */
  async function afterReply(done: ReplyDone, _content: string, _chatId: string | null) {
    if (!done.needLocation || done.blocked) return;
    const r = await askPosition();
    geoStateRef.current = r.state;
    if (r.state === "granted" && r.coords) coordsRef.current = r.coords;
  }

  // ---- 3.5w Rosen Voice (signed-in only): record → transcript in the message box ----
  const voiceOn = !isGuest && canRecord();
  // 📱 Phones: the composer buttons live in a "+" menu that opens upwards, so the textbox gets the width.
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const outside = (e: Event) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMoreOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [moreOpen]);
  useEffect(() => {
    if (sending) setMoreOpen(false);
  }, [sending]);
  const [voice, setVoice] = useState<"idle" | "recording" | "transcribing">("idle");
  const [recSeconds, setRecSeconds] = useState(0);
  const [transcriptShown, setTranscriptShown] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
  };
  useEffect(() => () => {
    try {
      recorderRef.current?.state === "recording" && recorderRef.current.stop();
    } catch {
      /* already stopped */
    }
    stopTracks();
  }, []);

  async function startRecording() {
    setError("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e: any) {
      setError(
        e?.name === "NotAllowedError" || e?.name === "SecurityError"
          ? t("chat.micDenied")
          : t("chat.micMissing"),
      );
      return;
    }
    streamRef.current = stream;
    const type = pickAudioType();
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
    rec.onstop = async () => {
      stopTracks();
      const blob = new Blob(chunks, { type: rec.mimeType || type || "audio/webm" });
      if (blob.size > VOICE_MAX_BYTES) {
        setVoice("idle");
        return setError(t("chat.recordingTooLong"));
      }
      setVoice("transcribing");
      try {
        const text = (await transcribeAudio(blob)).trim();
        if (text) {
          setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
          setTranscriptShown(true);
          setTimeout(() => {
            const el = inputRef.current;
            if (!el) return;
            el.style.height = "auto";
            el.style.height = Math.min(el.scrollHeight, 200) + "px";
            el.focus();
          }, 0);
        }
      } catch (e: any) {
        setError(e.message);
      } finally {
        setVoice("idle");
      }
    };
    recorderRef.current = rec;
    rec.start(1000);
    setRecSeconds(0);
    setVoice("recording");
    timerRef.current = window.setInterval(() => {
      setRecSeconds((s) => {
        if (s + 1 >= VOICE_MAX_SECONDS && rec.state === "recording") rec.stop();
        return s + 1;
      });
    }, 1000);
  }

  function toggleRecording() {
    if (voice === "recording") recorderRef.current?.state === "recording" && recorderRef.current.stop();
    else if (voice === "idle") startRecording();
  }

  // ---- 🎙️ Hands-free voice (Canvas plan Phase 2): talk → Rosen answers aloud → listens again ----
  // The loop itself is src/voiceLoop.ts; here it gets the real mic, Whisper, send() and the device voice.
  // The normal mic above is unchanged (it only fills the textbox).
  const sendRef = useRef<(text: string) => Promise<SendResult>>(async () => ({ ok: false }));
  const langRef = useRef(lang);
  langRef.current = lang;
  const voiceLoopRef = useRef<VoiceLoop | null>(null);
  if (!voiceLoopRef.current) {
    const cap = createCapture();
    voiceLoopRef.current = new VoiceLoop({
      startCapture: cap.startCapture,
      stopCapture: cap.stopCapture,
      transcribe: transcribeAudio,
      send: (text) => sendRef.current(text),
      speak: (reply) => speakVoiceReply(reply, langRef.current, t("voice.restOnScreen")),
      cancelSpeech: cancelVoiceSpeech,
      abortSend: () => abortRef.current?.abort(),
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    });
  }
  const voiceLoop = voiceLoopRef.current;
  const vstate = useSyncExternalStore(voiceLoop.subscribe, voiceLoop.getState, voiceLoop.getState);
  const handsFreeOn = voiceOn && voiceSupported();
  function startHandsFree() {
    if (voiceLoop.active || voice !== "idle" || sendingRef.current) return;
    unlockVoiceAudio(); // inside the tap: iPhone needs this for the meter and the first spoken reply
    setError("");
    setMoreOpen(false);
    void voiceLoop.start();
  }
  // Turned off by itself (quiet stretch, rate limit, mic blocked…): say why under the composer.
  const lastVoicePhase = useRef(vstate.phase);
  useEffect(() => {
    if (lastVoicePhase.current !== "off" && vstate.phase === "off" && vstate.note)
      setError(vstate.note.key === "voice.noteRate" && vstate.note.text ? vstate.note.text : t(vstate.note.key));
    lastVoicePhase.current = vstate.phase;
  }, [vstate.phase]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (view !== "chat") voiceLoop.stop(); // opening Tasks, Calendar, Study Hub… turns voice off
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the page / switching the app away / unmounting turns voice off (the mic never stays open unseen).
  useEffect(() => {
    const onVis = () => document.visibilityState === "hidden" && voiceLoop.stop("hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      voiceLoop.stop();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const activeChat = chats.find((c) => c.id === activeId);

  // 4.2w: give the open chat its own personality (null = back to the account default).
  async function setChatPersonality(id: PersonalityId | null) {
    const chatId = activeId;
    if (!chatId) return;
    await api(`/api/chats/${chatId}/personality`, { method: "PUT", body: JSON.stringify({ personality: id }) });
    setChats((cs) => cs.map((c) => (c.id === chatId ? { ...c, personality: id || undefined } : c)));
  }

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
    if (isGuest) return;
    refreshChats();
    // 🔗 Back from "Continue this chat" on a shared page: open the new copy once.
    let open: string | null = null;
    try {
      open = sessionStorage.getItem(OPEN_CHAT_KEY);
      if (open) sessionStorage.removeItem(OPEN_CHAT_KEY);
    } catch {
      /* ignore */
    }
    if (open && /^[A-Za-z0-9_-]{1,64}$/.test(open)) openChat(open);
  }, []);

  // 4.3w Pro Phase 3: 🤖 automation results arrive while the app is closed or in the background.
  // Coming back to the tab (or leaving the Automations page, which may create the 🤖 chat) reloads the list,
  // so the unread dots show up. One small request, no polling.
  const prevView = useRef(view);
  useEffect(() => {
    if (!isGuest && prevView.current === "automations" && view !== "automations") refreshChats();
    prevView.current = view;
  }, [view]);
  useEffect(() => {
    if (isGuest) return;
    // QoL 12 Dec: only after the tab was away for over a minute (a quick tab switch no longer reads the whole list).
    let hiddenAt = 0;
    const onVis = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 60_000) refreshChats();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // ---- 4.1w FastAsk: quick-ask buttons. Signed in → saved to the account; guests → the starter buttons. ----
  const [faButtons, setFaButtons] = useState<FastAskButton[]>(isGuest ? STARTER_BUTTONS : []);
  const [faLoad, setFaLoad] = useState<FastAskLoad>(isGuest ? "ready" : "loading");
  const [faOpen, setFaOpen] = useState(false);
  const [faMeta, setFaMeta] = useState<{ limit?: number; hidden: number }>({ hidden: 0 }); // 4.3w: 16 with Pro, 8 without
  const faGood = useRef<FastAskButton[]>(faButtons); // last list the server accepted
  const faChain = useRef<Promise<unknown>>(Promise.resolve()); // saves go out one at a time, in order
  async function loadFastAsk() {
    setFaLoad("loading");
    try {
      const data = await api<{ buttons: FastAskButton[]; limit?: number; hidden?: number }>("/api/fastask");
      setFaMeta({ limit: data.limit, hidden: data.hidden || 0 });
      faGood.current = data.buttons;
      setFaButtons(data.buttons);
      setFaLoad("ready");
    } catch {
      setFaLoad("error");
    }
  }
  useEffect(() => {
    if (!isGuest) loadFastAsk();
  }, [pro]); // 4.3w: Pro on/off changes how many buttons show
  function saveFastAsk(next: FastAskButton[]): Promise<boolean> {
    if (isGuest) return Promise.resolve(false);
    setFaButtons(next); // show it straight away
    const run = faChain.current.then(async () => {
      try {
        const data = await api<{ buttons: FastAskButton[]; limit?: number; hidden?: number }>("/api/fastask", { method: "PUT", body: JSON.stringify({ buttons: next }) });
        setFaMeta({ limit: data.limit, hidden: data.hidden || 0 });
        faGood.current = data.buttons;
        return true;
      } catch (e: any) {
        setFaButtons(faGood.current);
        setError(e.message ? fastAskError(e.message) : t("chat.fastAskSaveFailed"));
        return false;
      }
    });
    faChain.current = run;
    return run;
  }
  function askFast(b: FastAskButton) {
    if (sending || preparing) return;
    send(b.prompt, { fastAsk: true });
  }

  // ---- 4.3w Rosen Pro Phase 2: 📁 Project Spaces. The Worker checks Pro on every change. ----
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null); // project page that is open (view "project")
  const [newChatProject, setNewChatProject] = useState<string | null>(null); // next new chat goes into this project
  const [movePickFor, setMovePickFor] = useState<string | null>(null); // chat whose "Move to project" list is open
  async function loadProjects() {
    try {
      setProjects((await api<{ projects: Project[] }>("/api/projects")).projects || []);
    } catch {
      /* the sidebar just shows no projects */
    }
  }
  useEffect(() => {
    if (!isGuest) loadProjects();
  }, [pro]);
  const projectOf = (id?: string | null) => (id ? projects.find((p) => p.id === id) : undefined);
  function openProject(id: string) {
    setProjectId(id);
    setView("project");
    setSidebarOpen(false);
    setMenuFor(null);
  }
  async function createProject(name: string): Promise<string | null> {
    try {
      const r = await api<{ project: Project }>("/api/projects", { method: "POST", body: JSON.stringify({ name }) });
      setProjects((ps) => [...ps, r.project]);
      openProject(r.project.id);
      return null;
    } catch (e: any) {
      return e?.message || t("projects.saveFailed");
    }
  }
  function newChatInProject(id: string) {
    newChat();
    setNewChatProject(id);
  }
  async function moveChat(chatId: string, to: string | null) {
    setMenuFor(null);
    setMovePickFor(null);
    if (to && !pro) return setError(upsell(t("pro.askMaxim")));
    const before = chats;
    setChats((cs) => cs.map((c) => (c.id === chatId ? { ...c, project_id: to } : c)));
    try {
      await api(`/api/chats/${chatId}/project`, { method: "PUT", body: JSON.stringify({ project_id: to }) });
    } catch (e: any) {
      setChats(before);
      setError(e.message);
    }
  }
  function projectDeleted(id: string) {
    setProjects((ps) => ps.filter((p) => p.id !== id));
    setChats((cs) => cs.map((c) => (c.project_id === id ? { ...c, project_id: null } : c)));
    if (newChatProject === id) setNewChatProject(null);
    setProjectId(null);
    setView("chat");
  }

  // ---- 4.3w Rosen Pro Phase 2: 🧩 Templates (signed-in only; using and editing need Pro) ----
  const [tplList, setTplList] = useState<Template[]>([]);
  const [tplCustom, setTplCustom] = useState(false);
  const [tplLoad, setTplLoad] = useState<TemplatesLoad>("idle");
  const [tplOpen, setTplOpen] = useState<{ start: string | null } | null>(null);
  async function loadTemplates(force = false) {
    if (isGuest || (!force && (tplLoad === "ready" || tplLoad === "loading"))) return;
    setTplLoad("loading");
    try {
      const r = await api<{ templates: Template[]; custom?: boolean }>("/api/templates");
      setTplList(r.templates || []);
      setTplCustom(Boolean(r.custom));
      setTplLoad("ready");
    } catch {
      setTplLoad("error");
    }
  }
  async function saveTemplates(next: Template[]): Promise<string | null> {
    try {
      const r = await api<{ templates: Template[] }>("/api/templates", { method: "PUT", body: JSON.stringify({ templates: next }) });
      setTplList(r.templates);
      setTplCustom(true);
      return null;
    } catch (e: any) {
      return e?.message || t("templates.saveFailed");
    }
  }
  function openTemplates(start: string | null = null) {
    loadTemplates();
    setTplOpen({ start });
  }
  function runCommand(c: ProjectCommand) {
    if (sending || preparing) return;
    if (c.template_id) return openTemplates(c.template_id);
    send(c.prompt, { fastAsk: true });
  }

  // ---- QoL 12 Dec (Max): keep the view at the TOP of the latest reply ----
  // When a reply arrives (or a chat opens on a saved reply) the page no longer jumps to the reply's bottom.
  // The view follows a new reply only until the reply's top (with the end of your question just above it)
  // reaches the top of the screen; after that it stays put and you scroll yourself (or tap ↓).
  // Ticking a checklist / answering a quiz only changes `ui`, so it never moves the page.
  const autoScroll = useRef(true); // off once the user scrolls by hand, back on when they send or open a chat
  const ownScroll = useRef(false);
  const last = messages[messages.length - 1];
  const scrollKey = `${messages.length}:${last?.id ?? ""}:${last?.content.length ?? 0}:${last?.image ? 1 : 0}`;
  function anchorTop(box: HTMLElement): number | null {
    const msgs = messagesRef.current;
    let i = msgs.length - 1;
    if (i < 0 || msgs[i].role !== "assistant") return null; // last is your own message → just show the bottom
    const reply = box.querySelector<HTMLElement>(`[data-mid="${msgs[i].id}"]`);
    if (!reply) return null;
    const boxTop = box.getBoundingClientRect().top;
    const y = (el: HTMLElement) => el.getBoundingClientRect().top - boxTop + box.scrollTop;
    let top = y(reply) - 12;
    const prev = msgs[i - 1];
    const asked = prev?.role === "user" ? box.querySelector<HTMLElement>(`[data-mid="${prev.id}"]`) : null;
    if (asked) top = Math.max(y(asked) - 12, top - box.clientHeight * 0.3); // keep (the end of) your question in view
    return Math.max(0, top);
  }
  function placeView() {
    const box = messagesBoxRef.current;
    if (!box || !autoScroll.current) return;
    const bottom = box.scrollHeight - box.clientHeight;
    const anchor = anchorTop(box);
    const target = anchor === null ? bottom : Math.min(bottom, anchor);
    if (Math.abs(box.scrollTop - target) < 2) return;
    ownScroll.current = true;
    box.scrollTop = target;
  }
  useLayoutEffect(placeView, [scrollKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pictures and saved files load a moment later and change heights: place the view again while it's ours.
  useEffect(() => {
    const box = messagesBoxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => placeView());
    box.querySelectorAll(".msg").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [messages.length, activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  function jumpToBottom() {
    const box = messagesBoxRef.current;
    if (!box) return;
    autoScroll.current = false;
    box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }
  // Hand scrolling (wheel, touch, keys, scrollbar) stops the view from moving on its own.
  const stopAuto = () => {
    autoScroll.current = false;
  };

  // ---- 4.4w fixes: automatic translation of the open chat and of chat titles ----
  const [trLang, setTrLang] = useState<TLang | null>(null); // language the messages' cached translations were loaded for
  const liveIds = useRef(new Set<string>()); // messages written this session: already in the user's language
  const tx = useChatTranslation({ enabled: !isGuest, chatId: activeId, lang: lang as TLang, messages, live: liveIds.current, trLang });
  useTitleTranslation({
    enabled: !isGuest,
    lang: lang as TLang,
    chats,
    onTitles: (titles) => setChats((cs) => cs.map((c) => (titles[c.id] ? { ...c, title_tr: titles[c.id] } : c))),
  });
  const firstLang = useRef(lang);
  useEffect(() => {
    if (isGuest || lang === firstLang.current) return;
    firstLang.current = lang;
    // Language changed: titles and the open chat's cached translations for the new language.
    setChats((cs) => cs.map(({ title_tr, ...c }) => c));
    refreshChats();
    const id = activeId;
    if (!id) return;
    const loadLang = lang as TLang;
    setTrLang(null);
    api<{ messages: { id: string; tr?: Tr }[] }>(`/api/chats/${id}/messages`)
      .then((data) => {
        const byId = new Map(data.messages.map((m) => [m.id, m.tr]));
        setMessages((ms) => ms.map((m) => ({ ...m, tr: byId.get(m.id) })));
        setTrLang(loadLang);
      })
      .catch(() => setTrLang(loadLang));
  }, [lang]);
  const messagesBoxRef = useRef<HTMLDivElement>(null);
  function onMessagesScroll() {
    const el = messagesBoxRef.current;
    if (!el) return;
    if (el.scrollTop < 200) tx.loadOlder();
    if (ownScroll.current) ownScroll.current = false;
    setShowJump(el.scrollHeight - el.clientHeight - el.scrollTop > 320);
  }

  async function openChat(id: string) {
    voiceLoopRef.current?.stop(); // 🎙️ switching chats turns hands-free voice off
    setView("chat");
    setNewChatProject(null);
    setActiveId(id);
    setSidebarOpen(false);
    setMenuFor(null);
    setError("");
    // 4.3w Pro Phase 3: opening a chat with a new 🤖 automation result clears its dot.
    if (chats.some((c) => c.id === id && c.unread)) {
      setChats((cs) => cs.map((c) => (c.id === id ? { ...c, unread: undefined } : c)));
      api(`/api/chats/${id}/read`, { method: "PUT" }).catch(() => {});
    }
    setEditing(null);
    autoScroll.current = true;
    if (id !== activeIdRef.current) restoreDraft(id);
    const listed = chats.find((c) => c.id === id);
    const hit = msgCache.current.get(id);
    if (hit && listed && !listed.unread && hit.stamp === (listed.updated_at ?? null) && hit.lang === lang) {
      // QoL 12 Dec: nothing changed since it was last open: no Firestore reads.
      setMessagesLoading(false);
      setMessages(hit.messages);
      setTrLang(lang as TLang);
      return;
    }
    setMessagesLoading(true);
    setMessages([]);
    try {
      const loadLang = lang;
      const data = await api<{ messages: (Message & { ui_state?: UiState })[] }>(`/api/chats/${id}/messages`);
      const loaded = data.messages.map(({ ui_state, ...m }) => ({ ...m, savedId: m.id, ui: ui_state || {} }));
      cacheMessages(id, loaded, loadLang, listed?.updated_at ?? null);
      if (activeIdRef.current !== id) return; // switched to another chat while this one loaded
      setMessages(loaded);
      setTrLang(loadLang as TLang);
    } catch (e: any) {
      setError(friendlyError(e));
    } finally {
      if (activeIdRef.current === id) setMessagesLoading(false);
    }
  }

  /** Re-reads the open chat from the server (after ⏹ Stop or a failed edit), keeping what the server saved. */
  async function syncFromServer(chatId: string) {
    if (activeIdRef.current !== chatId || sendingRef.current) return;
    try {
      const data = await api<{ messages: (Message & { ui_state?: UiState })[] }>(`/api/chats/${chatId}/messages`);
      if (activeIdRef.current !== chatId || sendingRef.current) return;
      const loaded = data.messages.map(({ ui_state, ...m }) => ({ ...m, savedId: m.id, ui: ui_state || {} }));
      const shown = messagesRef.current;
      // Keep the "stopped" note on the last reply if it's the same one.
      const lastShown = shown[shown.length - 1];
      const lastLoaded = loaded[loaded.length - 1];
      if (lastShown?.stopped && lastLoaded?.role === "assistant") lastLoaded.stopped = true;
      for (const m of loaded) liveIds.current.add(m.id); // already in the user's language
      setMessages(loaded);
      setTrLang(lang as TLang);
    } catch {
      /* the chat shows what it had; reopening it reads it again */
    }
  }

  // QoL 12 Dec: the open chat's cache entry follows what's on screen (ticks, new replies, edits).
  useEffect(() => {
    if (isGuest || !activeId || activeId === "guest" || messagesLoading || sending) return;
    if (messages.some((m) => m.streaming)) return;
    cacheMessages(activeId, messages, trLang);
  }, [messages, sending, messagesLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  function newChat() {
    voiceLoopRef.current?.stop();
    if (isGuest && sending) return;
    if (activeIdRef.current !== null || view !== "chat") restoreDraft(null);
    setEditing(null);
    autoScroll.current = true;
    setView("chat");
    setNewChatProject(null);
    setActiveId(null);
    setMessages([]);
    setError("");
    setSidebarOpen(false);
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  async function addFiles(list: FileList | File[] | null) {
    const files = Array.from(list || []);
    if (!files.length) return;
    setError("");
    const room = MAX_FILES - pending.length;
    if (room <= 0) return setError(tp("chat.tooManyFiles", MAX_FILES));
    if (usage) {
      const left = usage.limits.files - usage.files - pending.length;
      if (left <= 0) return setError(tp("chat.guestUploads", usage.limits.files));
      files.splice(left);
    }
    files.splice(room);
    setPreparing((n) => n + files.length);
    const ready: Upload[] = [];
    for (const f of files) {
      try {
        ready.push(await prepareFile(f));
      } catch (e: any) {
        setError(e.message);
      } finally {
        setPreparing((n) => n - 1);
      }
    }
    setPending((p) => {
      const next = [...p];
      for (const u of ready) {
        if (u.kind === "image" && next.filter((x) => x.kind === "image").length >= MAX_IMAGES) {
          setError(tp("chat.tooManyScreenshots", MAX_IMAGES));
          continue;
        }
        next.push(u);
      }
      return next.slice(0, MAX_FILES);
    });
    inputRef.current?.focus();
  }

  const replyHandlers = (replyId: string, signal?: AbortSignal) => ({
    onDelta: (delta: string) => setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, content: msg.content + delta } : msg))),
    onImage: (img: string) => setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, image: img, type: "image" } : msg))),
    // 12 Dec: Rosen's search router chose a web search (the patterns here didn't): show "Searching the web…".
    onSearching: () =>
      setMessages((m) => m.map((msg) => (msg.id === replyId && msg.streaming && !msg.content ? { ...msg, reading: t("chat.searchingWeb") } : msg))),
    ...(signal ? { signal } : {}),
  });

  // ---- QoL 12 Dec: ⏹ Stop generating ----
  /** A new stoppable reply: returns its signal. */
  function startStream(): AbortSignal {
    abortRef.current?.abort();
    const ctl = new AbortController();
    abortRef.current = ctl;
    setStreaming(true);
    return ctl.signal;
  }
  function endStream(signal: AbortSignal) {
    if (abortRef.current?.signal === signal) {
      abortRef.current = null;
      setStreaming(false);
    }
  }
  function stopGenerating() {
    abortRef.current?.abort();
  }
  /** After ⏹: keep what arrived (an empty reply is dropped) and mark it "stopped". */
  function markStopped(replyId: string) {
    setMessages((m) =>
      m
        .filter((msg) => !(msg.id === replyId && !msg.content && !msg.image))
        .map((msg) => (msg.id === replyId ? { ...msg, streaming: false, reading: undefined, stopped: true } : msg.streaming ? { ...msg, streaming: false } : msg)),
    );
  }
  const finishReply = (replyId: string, caption?: string, sources?: ReplyDone["sources"], savedId?: string, ai?: string) =>
    setMessages((m) =>
      m.map((msg) =>
        msg.id === replyId
          ? {
              ...msg,
              streaming: false,
              content: caption && msg.image ? caption : msg.content,
              ...(sources?.length ? { sources } : {}),
              ...(savedId ? { savedId } : {}),
              ...(ai ? { ai } : {}),
            }
          : msg,
      ),
    );

  // ---- Interactive chats: ticks, quiz answers and "Added" buttons ----
  // Signed in: saved on the message in Firestore (debounced). Guests: kept in page memory only.
  // Each pending save remembers how to run itself, so it can be sent right away when the page closes.
  const uiTimers = useRef<Record<string, { timer: number; fire: () => void }>>({});
  // Taps on a reply whose saved id hasn't come back yet (the rest of it was still streaming): sent once it arrives.
  const uiWaiting = useRef<Record<string, { chatId: string; values: Record<string, UiValue> }>>({});
  function queueUiSave(chatId: string, savedId: string, key: string, value: UiValue) {
    const timerKey = `${chatId}:${savedId}:${key}`;
    const prev = uiTimers.current[timerKey];
    if (prev) window.clearTimeout(prev.timer);
    const fire = () => {
      delete uiTimers.current[timerKey];
      saveUiState(chatId, savedId, key, value).catch((e: any) => {
        if (e?.status !== 404) setError(t("chat.tickSaveFailed")); // 404 = chat/message deleted meanwhile
      });
    };
    uiTimers.current[timerKey] = { timer: window.setTimeout(fire, 400), fire };
  }
  function flushWaitingUi(replyId: string, savedId?: string) {
    const w = uiWaiting.current[replyId];
    delete uiWaiting.current[replyId];
    if (!w || !savedId) return;
    for (const [key, value] of Object.entries(w.values)) queueUiSave(w.chatId, savedId, key, value);
  }
  useEffect(
    () => () => {
      // Leaving the chat screen (sign out, other page): send pending saves now instead of dropping them.
      for (const t of Object.values(uiTimers.current)) {
        window.clearTimeout(t.timer);
        t.fire();
      }
    },
    [],
  );
  function changeUi(msgId: string, key: string, value: UiValue) {
    setMessages((m) => m.map((msg) => (msg.id === msgId ? { ...msg, ui: { ...(msg.ui || {}), [key]: value } } : msg)));
    const msg = messagesRef.current.find((x) => x.id === msgId);
    const chatId = activeId; // the chat this message belongs to, captured now (switching chats later can't redirect the save)
    if (isGuest || !msg || !chatId || chatId === "guest") return;
    if (!msg.savedId) {
      if (msg.streaming) {
        const w = (uiWaiting.current[msgId] ||= { chatId, values: {} });
        w.values[key] = value;
      }
      return;
    }
    queueUiSave(chatId, msg.savedId, key, value);
  }

  async function send(text?: string, opts: { fastAsk?: boolean; voice?: boolean; files?: Upload[]; sketch?: boolean } = {}): Promise<SendResult> {
    const files = withSketch((text ?? input).trim(), opts.files ?? (text === undefined ? pending : []), opts.sketch);
    let content = (text ?? input).trim();
    if ((!content && !files.length) || sending || preparing) return { ok: false };
    if (!content) content = t("chat.analyzeFiles");
    setError("");
    setSending(true);
    setEditing(null);
    autoScroll.current = true;
    setTranscriptShown(false);
    if (text === undefined) {
      setInput("");
      saveDraft(draftUid, activeId === "guest" ? null : activeId, ""); // sent → this chat's draft is done
      setPending([]);
      if (inputRef.current) inputRef.current.style.height = "auto";
    }
    if (guest) {
      await sendAsGuest(content, files, opts.fastAsk);
      return { ok: true };
    }
    let chatId = activeId;
    const wasNew = !chatId;
    const signal = startStream();
    let replyId = "";
    let replyText = ""; // 🎙️ hands-free voice reads this back
    let replyImage = false;
    try {
      if (!chatId) {
        // 4.3w Pro Phase 2: a chat started from a project page goes into that project (the Worker checks Pro).
        const inProject = newChatProject;
        const created = await api<{ id: string; title: string }>(
          "/api/chats",
          inProject ? { method: "POST", body: JSON.stringify({ project_id: inProject }) } : { method: "POST" },
        );
        chatId = created.id;
        setActiveId(chatId);
        setNewChatProject(null);
        setChats((c) => [{ id: created.id, title: "New Chat", updated_at: new Date().toISOString(), ...(inProject ? { project_id: inProject } : {}) }, ...c]);
      }
      const userMsg: Message = { id: `u-${Date.now()}`, role: "user", content, files };
      replyId = `a-${Date.now()}`;
      const live = await liveInfo(content, files, opts.voice);
      liveIds.current.add(userMsg.id).add(replyId);
      setMessages((m) => [...m, userMsg, { id: replyId, role: "assistant", content: "", streaming: true, reading: replyLabel(content, files, searchOn) }]);
      const handlers = replyHandlers(replyId, signal);
      const done = await sendMessage(
        chatId,
        content,
        files,
        {
          ...handlers,
          onDelta: (d: string) => ((replyText += d), handlers.onDelta(d)),
          onImage: (img: string) => ((replyImage = true), handlers.onImage(img)),
        },
        live,
      );
      finishReply(replyId, done.caption, done.sources, done.messageId, done.ai);
      if (done.userMessageId) setMessages((m) => m.map((msg) => (msg.id === userMsg.id ? { ...msg, savedId: done.userMessageId } : msg)));
      if (done.notesPermission) setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, type: "notes_permission" } : msg)));
      flushWaitingUi(replyId, done.messageId);
      const resumeChat = chatId;
      if (done.needLocation) setTimeout(() => afterReply(done, content, resumeChat), 0);
      if (wasNew) {
        // Pick up the generated title (made in the background on the first message).
        setTimeout(() => {
          refreshChats().then(() => {
            if (chatsRef.current.find((c) => c.id === chatId)?.title === DEFAULT_TITLE) setTimeout(refreshChats, 4000);
          });
        }, 1500);
      } else {
        // QoL 12 Dec: no full list reload after every message (up to 50 reads): just move this chat to the top.
        const id = chatId;
        setChats((cs) => {
          const i = cs.findIndex((c) => c.id === id);
          return i <= 0 ? cs : [cs[i], ...cs.slice(0, i), ...cs.slice(i + 1)];
        });
      }
      return { ok: true, text: done.notesPermission ? "" : replyText, image: replyImage, replyId };
    } catch (e: any) {
      if (isAbort(e, signal)) {
        if (replyId) markStopped(replyId);
        const id = chatId;
        if (id) setTimeout(() => syncFromServer(id), 2000); // pick up the saved ids (and the part the server kept)
        return { ok: false, aborted: true };
      }
      setMessages((m) => m.filter((msg) => !(msg.streaming && !msg.content)).map((msg) => ({ ...msg, streaming: false })));
      setError(friendlyError(e));
      if (!activeId && !chatId && !opts.fastAsk && !opts.voice) {
        setInput(content);
        setPending(files);
      }
      return { ok: false, rateLimited: e?.status === 429 };
    } finally {
      endStream(signal);
      setSending(false);
    }
  }
  sendRef.current = (text: string) => voiceSend(text);

  // ---- 🎙️🖼️ Canvas plan Phase 3: hands-free voice + the open Canvas ----
  const afterVoiceOff = useRef<(() => void) | null>(null);
  async function voiceSend(text: string): Promise<SendResult> {
    const d = view === "chat" && canvas.panelOpen ? canvas.doc : null;
    const cmd: VoiceCommand | null = d ? matchVoiceCommand(text) : null;
    if (d && cmd && !(d.kind === "sketch" && cmd === "flashcards")) return { ok: true, ...(await voiceCommand(cmd, d)) };
    const res = await send(text, { voice: true, sketch: d?.kind === "sketch" && cmd === "flashcards" });
    if (!d || d.kind === "sketch" || !res.ok || !res.text || !res.replyId) return res;
    const blocks = canvasBlocksIn(res.text);
    if (!blocks.length) return res;
    // Rosen's change applies straight away (typed edits stay preview-first); it says one line, never the document.
    const said: string[] = [];
    const line = spokenLine(res.text);
    for (const { block, key } of blocks) {
      if (block.action === "create") {
        try {
          await canvas.create({ title: block.title, kind: block.docKind, lang: block.lang, content: block.content });
          changeUi(res.replyId, key, "added");
          said.push(t("voice.cvCreated", { title: block.title }));
        } catch (e: any) {
          said.push(e?.data?.kind === "canvases" ? t("canvas.limitNew") : t("voice.cvFailed"));
        }
        continue;
      }
      const r = await canvas.applyBlock(block, "instant");
      if (r.ok) {
        changeUi(res.replyId, key, VOICE_APPLIED);
        said.push(line ? `${line} ${t("voice.cvUndoHint")}` : t("voice.cvApplied"));
      } else said.push(r.reason === "anchor_missing" || r.reason === "anchor_ambiguous" || r.reason === "overlap" ? t("voice.cvRefused") : t("voice.cvFailed"));
    }
    return { ...res, text: said.join(" ") };
  }
  async function voiceCommand(cmd: VoiceCommand, d: NonNullable<typeof canvas.doc>): Promise<{ text: string; endAfterSpeak?: boolean }> {
    if (cmd === "undo") {
      if (d.kind === "sketch") return { text: canvas.sketchUndo() ? t("voice.cvUndone") : t("voice.cvNothingToUndo") };
      if (!canvas.undo) return { text: t("voice.cvNothingToUndo") };
      canvas.undoLast();
      return { text: t("voice.cvUndone") };
    }
    if (cmd === "readBack") {
      if (d.kind === "sketch") return { text: t("voice.cvReadSketch") };
      const said = readBackText(d.content, d.kind, { selection: canvas.selectionRange(), highlight: canvas.highlight });
      return { text: said || t("voice.cvReadEmpty") };
    }
    if (cmd === "saveNotes") {
      // Normal Notes only (the Worker's /note route never writes Private Notes)
      if (d.kind === "sketch") return { text: t("voice.cvNoNotesSketch") };
      if (!d.content.trim()) return { text: t("voice.cvReadEmpty") };
      try {
        await canvas.flush();
        await api(`/api/canvas/${d.id}/note`, { method: "POST", body: JSON.stringify({ content: d.content }) });
        return { text: t("voice.cvSaved") };
      } catch (e: any) {
        return { text: e?.status === 403 || e?.status === 413 ? String(e?.message || t("voice.cvFailed")) : t("voice.cvFailed") };
      }
    }
    // flashcards (doc/code): Study Hub → ✨ Make cards opens with the text filled in; the user taps Make to generate.
    if (!d.content.trim()) return { text: t("voice.cvReadEmpty") };
    await canvas.flush();
    setPendingMakeText(d.content);
    afterVoiceOff.current = () => setView("study");
    return { text: t("voice.cvFlashcards"), endAfterSpeak: true };
  }
  useEffect(() => {
    if (vstate.phase === "off" && afterVoiceOff.current) {
      const go = afterVoiceOff.current;
      afterVoiceOff.current = null;
      go();
    }
  }, [vstate.phase]);

  // ---- QoL 12 Dec: ✏️ edit one of your messages and send it again ----
  // Everything after it is replaced (Rosen answers again from there), incl. any ‹ 1/2 › versions of later replies.
  const canEdit = (m: Message) => m.role === "user" && !m.files?.length && !m.attachments && (isGuest || Boolean(m.savedId));
  function lastEditable(): Message | undefined {
    return [...messagesRef.current].reverse().find((m) => m.role === "user");
  }
  async function submitEdit(m: Message, text: string) {
    const content = text.trim();
    if (!content || sending || preparing) return;
    if (content === m.content.trim()) return setEditing(null);
    const idx = messagesRef.current.findIndex((x) => x.id === m.id);
    if (idx < 0) return setEditing(null);
    const base = messagesRef.current.slice(0, idx);
    setEditing(null);
    setError("");
    setSending(true);
    autoScroll.current = true;
    if (isGuest) return sendAsGuest(content, [], true, base);
    const chatId = activeId;
    if (!chatId || !m.savedId) {
      setSending(false);
      return;
    }
    const signal = startStream();
    const userMsg: Message = { id: `u-${Date.now()}`, role: "user", content };
    const replyId = `a-${Date.now()}`;
    liveIds.current.add(userMsg.id).add(replyId);
    setMessages([...base, userMsg, { id: replyId, role: "assistant", content: "", streaming: true, reading: replyLabel(content, [], searchOn) }]);
    try {
      const live = await liveInfo(content, []);
      const done = await editMessage(chatId, m.savedId, content, replyHandlers(replyId, signal), live);
      finishReply(replyId, done.caption, done.sources, done.messageId, done.ai);
      if (done.notesPermission) setMessages((ms) => ms.map((x) => (x.id === replyId ? { ...x, type: "notes_permission" } : x)));
      if (done.userMessageId) setMessages((ms) => ms.map((x) => (x.id === userMsg.id ? { ...x, savedId: done.userMessageId } : x)));
      flushWaitingUi(replyId, done.messageId);
      if (done.needLocation) setTimeout(() => afterReply(done, content, chatId), 0);
    } catch (e: any) {
      if (isAbort(e, signal)) markStopped(replyId);
      else {
        setMessages((ms) => ms.filter((x) => !(x.streaming && !x.content)).map((x) => ({ ...x, streaming: false })));
        setError(friendlyError(e));
      }
      // The server may already have replaced the old messages: show what it actually has.
      setTimeout(() => syncFromServer(chatId), isAbort(e, signal) ? 2000 : 400);
    } finally {
      endStream(signal);
      setSending(false);
    }
  }

  // 4.0w: "Rosen wants to read your Normal notes" → Allow this once / Allow for the whole chat / Deny.
  // The server decides what Rosen gets; this just sends the choice and streams the answer.
  async function answerNotes(m: Message, choice: NotesChoice) {
    const chatId = activeId;
    const savedId = m.savedId;
    if (!chatId || !savedId || sending || m.ui?.notes) return;
    setError("");
    setSending(true);
    setMessages((all) => all.map((x) => (x.id === m.id ? { ...x, ui: { ...(x.ui || {}), notes: choice } } : x)));
    const replyId = `a-${Date.now()}`;
    liveIds.current.add(replyId);
    setMessages((all) => [...all, { id: replyId, role: "assistant", content: "", streaming: true, reading: choice === "deny" ? "" : t("chat.readingNotes") }]);
    autoScroll.current = true;
    const signal = startStream();
    try {
      const done = await answerNotesCard(chatId, savedId, choice, replyHandlers(replyId, signal));
      finishReply(replyId, done.caption, done.sources, done.messageId, done.ai);
      flushWaitingUi(replyId, done.messageId);
    } catch (e: any) {
      if (isAbort(e, signal)) {
        markStopped(replyId);
        setTimeout(() => syncFromServer(chatId), 2000);
        return;
      }
      setMessages((all) => all.filter((x) => !(x.streaming && !x.content)).map((x) => ({ ...x, streaming: false })));
      if (e.data?.answered) setMessages((all) => all.map((x) => (x.id === m.id ? { ...x, ui: { ...(x.ui || {}), notes: "expired" } } : x)));
      else setMessages((all) => all.map((x) => (x.id === m.id ? { ...x, ui: { ...(x.ui || {}), notes: "" } } : x)));
      setError(friendlyError(e));
    } finally {
      endStream(signal);
      setSending(false);
    }
  }

  /** Guests: nothing is saved; `base` = the messages to continue from (✏️ edit cuts the chat there). */
  async function sendAsGuest(content: string, files: Upload[], fastAsk = false, base?: Message[]) {
    const from = base ?? messagesRef.current;
    const history = from.filter((m) => m.content).map((m) => ({ role: m.role, content: m.content }));
    const replyId = `a-${Date.now()}`;
    const live = await liveInfo(content, files);
    const userMsg: Message = { id: `u-${Date.now()}`, role: "user", content, files };
    const reply: Message = { id: replyId, role: "assistant", content: "", streaming: true, reading: replyLabel(content, files, searchOn) };
    setMessages((m) => [...(base ?? m), userMsg, reply]);
    setActiveId("guest");
    const signal = startStream();
    try {
      const done = await sendGuestMessage(guest!.token, history, content, files, replyHandlers(replyId, signal), live);
      finishReply(replyId, done.caption, done.sources, undefined, done.ai);
      if (done.usage) onGuestUpdate?.({ ...guest!, usage: done.usage });
      if (done.needLocation) setTimeout(() => afterReply(done, content, null), 0);
    } catch (e: any) {
      if (isAbort(e, signal)) return markStopped(replyId);
      setMessages((m) => m.filter((msg) => !(msg.streaming && !msg.content)).map((msg) => ({ ...msg, streaming: false })));
      if (e.status === 401) {
        onGuestUpdate?.(null);
        return;
      }
      if (e.data?.usage) onGuestUpdate?.({ ...guest!, usage: e.data.usage });
      setError(friendlyError(e));
      setMessages((m) => (m.length && m[m.length - 1].role === "user" && m[m.length - 1].content === content ? m.slice(0, -1) : m));
      if (!fastAsk) {
        // A FastAsk tap never puts its prompt in the message box (Max, 9 Dec), not even after an error.
        setInput(content);
        setPending(files);
      }
    } finally {
      endStream(signal);
      setSending(false);
    }
  }

  // ---- 4.3w Rosen Pro: pinned chats ----
  async function setPinned(id: string, pinned: boolean) {
    setMenuFor(null);
    if (pinned && !pro) return setError(upsell(t("pro.askMaxim")));
    const before = chats;
    setChats((cs) => cs.map((c) => (c.id === id ? { ...c, pinned: pinned || undefined, pinned_at: pinned ? new Date().toISOString() : null } : c)));
    try {
      await api(`/api/chats/${id}/pin`, { method: "PUT", body: JSON.stringify({ pinned }) });
    } catch (e: any) {
      setChats(before);
      setError(e.message);
    }
  }

  // ---- 4.3w Rosen Pro: conversation branching (‹ 1/2 › versions of Rosen's reply) ----
  async function regenerate(m: Message) {
    const chatId = activeId;
    if (!chatId || !m.savedId || sending) return;
    if (!pro) return setError(upsell(t("pro.askMaxim")));
    const id = m.id;
    const prev = { content: m.content, ui: m.ui, versions: m.versions, version: m.version };
    setError("");
    setSending(true);
    liveIds.current.add(id); // the new version is already in the user's language
    setMessages((ms) => ms.map((x) => (x.id === id ? { ...x, content: "", streaming: true, ui: {}, tr: undefined } : x)));
    autoScroll.current = true;
    const signal = startStream();
    try {
      const done = await regenerateMessage(chatId, m.savedId, replyHandlers(id, signal));
      setMessages((ms) => ms.map((x) => (x.id === id ? { ...x, streaming: false, versions: done.versions ?? x.versions, version: done.version ?? x.version, ...(done.ai ? { ai: done.ai } : {}) } : x)));
    } catch (e: any) {
      if (isAbort(e, signal)) {
        // Stopped before any text: the old version stays. Otherwise keep the part that arrived.
        setMessages((ms) => ms.map((x) => (x.id === id ? (x.content ? { ...x, streaming: false, stopped: true } : { ...x, ...prev, streaming: false }) : x)));
        setTimeout(() => syncFromServer(chatId), 2000);
        return;
      }
      setMessages((ms) => ms.map((x) => (x.id === id ? { ...x, ...prev, streaming: false } : x)));
      setError(friendlyError(e));
    } finally {
      endStream(signal);
      setSending(false);
    }
  }
  async function flipVersion(m: Message, dir: -1 | 1) {
    const chatId = activeId;
    if (!chatId || !m.savedId || !m.versions || sending) return;
    const cur = m.version ?? m.versions - 1;
    const next = cur + dir;
    if (next < 0 || next >= m.versions) return;
    try {
      const r = await pickVersion(chatId, m.savedId, next);
      liveIds.current.add(m.id);
      setMessages((ms) => ms.map((x) => (x.id === m.id ? { ...x, content: r.content, version: r.version, versions: r.versions, ui: {}, tr: undefined } : x)));
    } catch {
      setError(t("pro.versionFailed"));
    }
  }

  async function saveRename() {
    if (!renaming) return;
    const title = renaming.title.trim();
    if (!title) return;
    setChats((c) => c.map((ch) => (ch.id === renaming.id ? { ...ch, title, title_tr: title } : ch)));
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
    msgCache.current.delete(id);
    saveDraft(draftUid, id, "");
    if (activeId === id) newChat();
    try {
      await api(`/api/chats/${id}`, { method: "DELETE" });
    } catch (e: any) {
      setError(e.message);
      refreshChats();
    }
  }

  // ---- QoL 12 Dec: PC keyboard shortcuts — Ctrl/⌘+K new chat · Esc stop generating · ↑ (empty box) edit last message ----
  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (!(isGuest && sending)) newChat();
      return;
    }
    if (e.key === "Escape" && streaming && !e.defaultPrevented) {
      // Not while a dialog, menu or an edit box is open (Esc closes those first).
      if (guideOpen || changelogOpen || tplOpen || faOpen || zoom || moreOpen || editing || renaming || menuFor || shareFor) return;
      e.preventDefault();
      stopGenerating();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 📋 Copy on code blocks (the buttons are inside the rendered Markdown, so one click handler on the list).
  function onMessagesClick(e: ReactMouseEvent) {
    const btn = (e.target as HTMLElement).closest?.(".code-copy") as HTMLButtonElement | null;
    if (!btn) return;
    const code = btn.parentElement?.querySelector("pre")?.textContent || "";
    copyText(code).then((ok) => {
      btn.textContent = ok ? t("chat.copied") : t("chat.copyFailed");
      btn.classList.toggle("done", ok);
      window.setTimeout(() => {
        btn.textContent = t("chat.copyCode");
        btn.classList.remove("done");
      }, 1600);
    });
  }
  // 🖼️ Canvas Phase 1: "Open in Canvas" under a Rosen reply → a new 📝 Canvas with the reply's text (blocks left out).
  async function openReplyInCanvas(m: Message) {
    const text = copyableText(tx.textFor(m)).trim();
    if (!text) return;
    try {
      await canvas.create({ kind: "doc", title: guessTitle(text, "doc"), content: text });
    } catch (e: any) {
      setError(e?.data?.kind === "canvases" ? t("canvas.limitNew") : String(e?.message || t("common.somethingWrong")));
    }
  }
  function copyReply(m: Message) {
    copyText(copyableText(tx.textFor(m))).then((ok) => {
      if (!ok) return setError(t("chat.copyFailed"));
      setCopiedId(m.id);
      window.setTimeout(() => setCopiedId((c) => (c === m.id ? null : c)), 1600);
    });
  }

  // 🔍 Chat search: titles, plus the text of chats already opened in this session (no extra Firestore reads).
  const q = chatQuery.trim().toLocaleLowerCase();
  const matchesQuery = (c: Chat) => {
    if (!q) return true;
    if (`${chatTitle(c) || ""} ${c.title || ""}`.toLocaleLowerCase().includes(q)) return true;
    const cached = c.id === activeId ? messages : msgCache.current.get(c.id)?.messages;
    return Boolean(cached?.some((m) => m.content.toLocaleLowerCase().includes(q)));
  };
  const shownChats = [...chats].sort(pinnedFirst).filter(matchesQuery);

  const showCanvas = !isGuest && view === "chat" && canvas.panelOpen && Boolean(canvas.doc);
  // 18 Dec 2026 sidebar: one entry per destination. A new feature (🖼️ Canvas, 🎙️ Voice…) is one more line here.
  const goTo = (v: typeof view) => { setView(v); setSidebarOpen(false); setMenuFor(null); };
  const navTiles: { view: typeof view; label: string; cls: string; show: boolean }[] = [
    { view: "tasks", label: t("chat.tasks"), cls: "tasks-btn", show: !isGuest },
    { view: "calendar", label: t("chat.calendar"), cls: "cal-btn", show: !isGuest },
    { view: "study", label: t("study.nav"), cls: "study-btn", show: true },
    { view: "vault", label: t("chat.vault"), cls: "vault-btn", show: !isGuest },
    { view: "automations", label: t("automations.nav"), cls: "auto-btn", show: !isGuest },
    { view: "canvas", label: t("canvas.nav"), cls: "canvas-btn", show: !isGuest }, // 🖼️ Canvas Phase 1 (the 6th tile)
  ];
  const infoChips: { key: string; label: string; cls: string; show: boolean; on?: boolean; expanded?: boolean; onClick: () => void }[] = [
    { key: "updates", label: t("chat.updateLog"), cls: "updlog-btn", show: true, on: view === "updates", onClick: () => goTo("updates") },
    { key: "guide", label: t("chat.guide"), cls: "guide-btn", show: true, onClick: () => { setGuideOpen(true); setSidebarOpen(false); setMenuFor(null); } },
    { key: "changelog", label: t("changelog.sidebar"), cls: "changelog-btn", show: true, onClick: () => { setChangelogOpen(true); setSidebarOpen(false); setMenuFor(null); } },
    { key: "links", label: t("chat.quickLinks"), cls: "quick-toggle", show: true, on: linksOpen, expanded: linksOpen, onClick: () => setLinksOpen((o) => !o) },
    { key: "admin", label: t("chat.moderation"), cls: "admin-btn", show: Boolean(me.isAdmin && !isGuest), on: view === "admin", onClick: () => goTo("admin") },
  ];

  const firstName = (me.name || me.email).split(/[ @]/)[0];
  const initials = (me.name || me.email).split(/[ @.]/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join("");

  return (
    <CanvasBusContext.Provider value={isGuest ? null : canvas}>
    <div className={`layout ${sidebarOpen ? "sidebar-open" : ""}${showCanvas ? ` canvas-open canvas-tab-${canvas.mobileTab}` : ""}`}>
      <div className="scrim" onClick={() => setSidebarOpen(false)} />
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="brand">РОСЕН<span className="dot" /></div>
          <span className="beta">5.2</span>
        </div>
        {/* 🗓️ Reservations (26 Dec 2026): Max wanted it at the very top, just below the title. Guests too (they can open booking links). */}
        <button
          type="button"
          className={`btn resv-btn ${view === "reservations" ? "on" : ""}`}
          aria-current={view === "reservations" ? "page" : undefined}
          onClick={() => goTo("reservations")}
        >
          {t("reservations.nav")}
        </button>
        <button className="btn new-chat" onClick={newChat}>
          <span className="plus">＋</span> {t("chat.newChat")}
        </button>
        {/* 18 Dec 2026 sidebar re-compaction: main destinations are a tile grid (add a feature = add one line to
            navTiles), and the info buttons are one row of icon chips, so the chat list keeps its room. */}
        <nav className="nav-tiles" aria-label={t("chat.navLabel")}>
          {navTiles.filter((n) => n.show).map((n) => {
            const { icon, text } = splitIcon(n.label);
            return (
              <button
                key={n.view}
                type="button"
                className={`nav-tile ${n.cls} ${view === n.view ? "on" : ""}`}
                aria-current={view === n.view ? "page" : undefined}
                title={text}
                onClick={() => goTo(n.view)}
              >
                <span className="nav-tile-ico" aria-hidden="true">{icon}</span> <span className="nav-tile-label">{text}</span>
              </button>
            );
          })}
        </nav>
        {!isGuest && (
          <ProjectsSection projects={projects} pro={pro} activeProjectId={view === "project" ? projectId : null} onOpen={openProject} onCreate={createProject} />
        )}
        <div className="info-chips" role="group" aria-label={t("chat.infoLabel")}>
          {infoChips.filter((c) => c.show).map((c) => {
            const { icon, text } = splitIcon(c.label);
            return (
              <button
                key={c.key}
                type="button"
                className={`info-chip ${c.cls} ${c.on ? "on" : ""}`}
                aria-label={text}
                title={text}
                aria-expanded={c.expanded}
                onClick={c.onClick}
              >
                <span aria-hidden="true">{icon}</span>
              </button>
            );
          })}
        </div>
        {linksOpen && (
          <div className="quick-links">
            <div className="quick-list">
              {QUICK_LINKS.map(([label, url]) => (
                <a key={url} href={url} target="_blank" rel="noopener noreferrer">{t(label)}</a>
              ))}
            </div>
          </div>
        )}
        {isGuest ? (
          <div className="guest-box">
            <div className="section-label">{t("chat.guestModeLabel")}</div>
            <p className="muted small">{t("chat.guestNotSaved")}</p>
            <p className="small">
              {(() => {
                const left = Math.max(usage!.limits.messages - usage!.messages, 0);
                return boldCount(tp("chat.messagesLeftOf", left, { n: "\u0001", total: usage!.limits.messages }), left);
              })()}
            </p>
            <p className="muted small">
              {tp("chat.imagesOf", Math.max(usage!.limits.images - usage!.images, 0), { total: usage!.limits.images })} · {tp("chat.uploadsLeftOf", Math.max(usage!.limits.files - usage!.files, 0), { total: usage!.limits.files })}
            </p>
            <button className="btn primary" onClick={onSignOut}>{t("chat.createAccount")}</button>
          </div>
        ) : (
          <>
        <div className="section-label">{t("chat.chatsLabel")} <span className="count" translate="no" key={`count-${chats.length}`}>{`${chats.length}/${maxChats}`}</span></div>
          {!pro && chats.length > maxChats && <p className="muted small pad pro-note">{t("pro.overLimit", { n: maxChats })}</p>}
          {!pro && chats.length === maxChats && <ProLock className="pad" text={t("pro.chatsFull", { n: 25 })} />}
          {chats.length > 0 && (
            <div className="chat-search">
              <input
                type="search"
                value={chatQuery}
                onChange={(e) => setChatQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setChatQuery("")}
                placeholder={t("chat.searchChats")}
                aria-label={t("chat.searchChats")}
                maxLength={80}
              />
            </div>
          )}
          <div className="chat-list">
            {chatsLoading && [0, 1, 2].map((i) => <div key={i} className="skeleton" />)}
            {!chatsLoading && chats.length === 0 && <p className="muted small pad">{t("chat.noChats")}</p>}
            {q && chats.length > 0 && shownChats.length === 0 && <p className="muted small pad">{t("chat.noChatsMatch")}</p>}
            {shownChats.map((c) => (
              <div key={c.id} className={`chat-item ${c.id === activeId ? "active" : ""} ${c.pinned ? "pinned" : ""} ${c.unread ? "unread" : ""}`}>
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
                  <button className="chat-title" onClick={() => openChat(c.id)} title={chatTitle(c)}>
                    {c.pinned && <span className="pin-mark" aria-label={t("pro.pinned")}>📌 </span>}
                    {projectOf(c.project_id) && <span className="project-mark" title={projectOf(c.project_id)!.name}>{projectOf(c.project_id)!.emoji} </span>}
                    {chatTitle(c)}
                    {c.unread && c.id !== activeId && <span className="unread-dot" role="img" aria-label={t("automations.unread")} title={t("automations.unread")} />}
                  </button>
                )}
                <button className="kebab" aria-label={t("chat.chatOptions")} onClick={() => { setMenuFor(menuFor === c.id ? null : c.id); setMovePickFor(null); }}>
                  ⋮
                </button>
                {menuFor === c.id && (
                  <div className="menu">
                    <button onClick={() => { setRenaming({ id: c.id, title: c.title }); setMenuFor(null); }}>{t("chat.rename")}</button>
                    <button onClick={() => { setShareFor({ id: c.id, title: chatTitle(c) || c.title }); setMenuFor(null); }}>{t("sharechat.share")}</button>
                    {c.pinned ? (
                      <button onClick={() => setPinned(c.id, false)}>{t("pro.unpin")}</button>
                    ) : pro ? (
                      <button onClick={() => setPinned(c.id, true)}>{t("pro.pin")}</button>
                    ) : (
                      <button className="pro-locked" title={upsell(t("pro.askMaxim"))} onClick={() => setPinned(c.id, true)}>{t("pro.pinLocked")}</button>
                    )}
                    {projectOf(c.project_id) ? (
                      <button onClick={() => moveChat(c.id, null)}>{t("projects.moveOut")}</button>
                    ) : !pro ? (
                      <button className="pro-locked" title={upsell(t("pro.askMaxim"))} onClick={() => moveChat(c.id, "x")}>{t("projects.moveLocked")}</button>
                    ) : movePickFor === c.id ? (
                      <div className="move-pick" role="group" aria-label={t("projects.movePick")}>
                        <div className="muted small">{projects.length ? t("projects.movePick") : t("projects.noProjectsYet")}</div>
                        {projects.map((p) => (
                          <button key={p.id} onClick={() => moveChat(c.id, p.id)}>{p.emoji} {p.name}</button>
                        ))}
                      </div>
                    ) : (
                      <button onClick={() => setMovePickFor(c.id)}>{t("projects.moveTo")}</button>
                    )}
                    {confirmDelete === c.id ? (
                      <button className="danger" onClick={() => doDelete(c.id)}>{t("chat.confirmDelete")}</button>
                    ) : (
                      <button className="danger" onClick={() => setConfirmDelete(c.id)}>{t("chat.deleteChat")}</button>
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
            <div className="account-name">{me.name || firstName}{pro && !isGuest && <> <ProBadge /></>}</div>
            <div className="account-email">{isGuest ? t("chat.notSignedIn") : me.email}</div>
          </div>
          <button className="link small" onClick={onSignOut}>{isGuest ? t("chat.leave") : t("common.signOut")}</button>
        </div>
      </aside>

      <main
        className={`main ${dragging ? "dragging" : ""}`}
        onDragOver={(e) => {
          if (view === "chat" && Array.from(e.dataTransfer.types).includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (view === "chat") addFiles(e.dataTransfer.files);
        }}
      >
        <Suspense fallback={<div className="page-loading muted small" role="status">{t("common.loading")}</div>}>
        {view === "admin" ? (
          <AdminPage onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "updates" ? (
          <UpdateLogPage onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "tasks" && !isGuest ? (
          <TasksPage onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "calendar" && !isGuest ? (
          <CalendarPage onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "memory" && !isGuest ? (
          <MemoryPage onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "automations" && !isGuest ? (
          <AutomationsPage
            chats={chats.filter((c) => !c.automations).map((c) => ({ id: c.id, title: chatTitle(c) || "" }))}
            onBack={() => setView("chat")}
            onMenu={() => setSidebarOpen(true)}
          />
        ) : view === "canvas" ? (
          <CanvasPage ctrl={isGuest ? null : canvas} guest={isGuest} onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} onOpened={() => setView("chat")} />
        ) : view === "reservations" ? (
          <ReservationsPage guest={isGuest} onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} onSignUp={isGuest ? onSignOut : undefined} />
        ) : view === "study" ? (
          <StudyHubPage guest={isGuest} onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "vault" && !isGuest ? (
          <VaultPage onBack={() => setView("chat")} onMenu={() => setSidebarOpen(true)} />
        ) : view === "project" && !isGuest && projectOf(projectId) ? (
          <ErrorBoundary key={projectId} hint="project">
          <ProjectsPage
            project={projectOf(projectId)!}
            pro={pro}
            chats={chats.filter((c) => c.project_id === projectId).map((c) => ({ id: c.id, title: chatTitle(c) || "" }))}
            templates={tplList}
            onNeedTemplates={() => loadTemplates()}
            onBack={() => setView("chat")}
            onMenu={() => setSidebarOpen(true)}
            onOpenChat={openChat}
            onNewChat={newChatInProject}
            onRemoveChat={(id) => moveChat(id, null)}
            onChanged={(np) => setProjects((ps) => ps.map((p) => (p.id === np.id ? np : p)))}
            onDeleted={projectDeleted}
          />
          </ErrorBoundary>
        ) : (
        <>
        {dragging && <div className="drop-overlay">{t("chat.dropFiles")}</div>}
        <header className="topbar">
          <button className="menu-btn" aria-label={t("chat.openChats")} onClick={() => setSidebarOpen(true)}>☰</button>
          <div className="topbar-title">
            <div className="title">{isGuest ? t("chat.guestChat") : chatTitle(activeChat) || t("chat.newChat")}</div>
            <div className="subtitle">
              {sending ? t("chat.typing") : tx.translating ? t("chat.translating") : t("chat.readyWhenYouAre")}
              {!isGuest && activeId && (tx.translatedCount > 0 || tx.original) && (
                <>
                  {" · "}
                  <button type="button" className="link small tr-toggle" onClick={tx.toggleOriginal}>
                    {tx.original ? t("chat.showTranslation") : t("chat.showOriginal")}
                  </button>
                </>
              )}
            </div>
          </div>
          {!isGuest && projectOf(activeId ? activeChat?.project_id : newChatProject) && (
            <ProjectChip project={projectOf(activeId ? activeChat?.project_id : newChatProject)!} onOpen={() => openProject(projectOf(activeId ? activeChat?.project_id : newChatProject)!.id)} />
          )}
          {!isGuest && activeId && activeChat && (
            <button type="button" className="share-btn" aria-label={t("sharechat.shareChat")} title={t("sharechat.shareChat")} onClick={() => setShareFor({ id: activeId, title: chatTitle(activeChat) || activeChat.title })}>
              <span aria-hidden="true">🔗</span><span className="share-btn-label"> {t("sharechat.share").replace("🔗 ", "")}</span>
            </button>
          )}
          {!isGuest && activeId && <PersonalityChip override={activeChat?.personality} onChange={setChatPersonality} />}
          <div className="model-pill"><span className="dot small" /> gpt-oss-120b</div>
          <SettingsButton />
          {me.isAdmin && !isGuest && <AdminStatsButton />}
          {showCanvas && (
            <button type="button" className="share-btn cv-to-canvas" aria-label={splitIcon(t("canvas.showCanvas")).text} title={splitIcon(t("canvas.showCanvas")).text} onClick={() => canvas.setMobileTab("canvas")}>
              <span aria-hidden="true">{splitIcon(t("canvas.showCanvas")).icon}</span>
            </button>
          )}
        </header>

        {me.moderation.warnings > 0 && !warningSeen && (
          <div className="warning">
            {tp("chat.warnings", me.moderation.warnings)}
            {me.moderation.last_warning && <>{" "}{t("chat.latestWarning", { text: me.moderation.last_warning })}</>}
            <button className="link small" onClick={() => setWarningSeen(true)}>{t("chat.iUnderstand")}</button>
          </div>
        )}

        {!online && <div className="net-bar offline" role="status">{t("chat.offline")}</div>}
        {online && backOnline && <div className="net-bar online" role="status">{t("chat.backOnline")}</div>}

        <div
          className="messages"
          ref={messagesBoxRef}
          onScroll={onMessagesScroll}
          onWheel={stopAuto}
          onTouchMove={stopAuto}
          onKeyDown={(e) => ["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(e.key) && stopAuto()}
          onMouseDown={(e) => e.target === e.currentTarget && stopAuto()}
          onClick={onMessagesClick}
        >
          {isGuest && (
            <div className="guest-banner">
              <strong>{t("chat.guestMode")}</strong> · {tp("chat.guestBanner", Math.max(usage!.limits.messages - usage!.messages, 0))}
            </div>
          )}
          {!activeId && messages.length === 0 && (
            <div className="hero">
              <div className="eyebrow">{t("chat.eyebrow")}</div>
              <h1>{isGuest ? t("chat.heroGuest") : projectOf(newChatProject) ? t("projects.newChatHero", { project: `${projectOf(newChatProject)!.emoji} ${projectOf(newChatProject)!.name}` }) : t("chat.hero", { name: firstName })}</h1>
              <p className="muted">{isGuest ? t("chat.heroSubGuest") : t("chat.heroSub")}</p>
              <div className="suggestions">
                {SUGGESTIONS.map((k) => (
                  <button key={k} className="chip" onClick={() => send(t(k))}>{t(k)} ↗</button>
                ))}
              </div>
            </div>
          )}
          {messagesLoading && <div className="center-inline"><div className="spinner" /></div>}
          {messages.map((m, mi) => (
            <div key={m.id} data-mid={m.id} className={`msg ${m.role}${editing?.id === m.id ? " editing" : ""}`}>
              {m.role === "assistant" && <div className="msg-avatar">Р</div>}
              <div className="bubble">
                {m.files && m.files.length > 0 && <FileStrip files={m.files.map((f) => ({ name: f.name, data: f.kind === "image" ? f.data : null }))} onZoom={setZoom} />}
                {!m.files && !!m.attachments && activeId && !isGuest && <SavedFiles chatId={activeId} messageId={m.id} count={m.attachments} onZoom={setZoom} />}
                {m.image ? (
                  <GeneratedImage src={jpg(m.image)} onZoom={setZoom} />
                ) : m.hasImage && activeId && !isGuest ? (
                  <SavedImage chatId={activeId} messageId={m.id} onZoom={setZoom} />
                ) : null}
                {(m.type === "image" || m.image) && m.role === "assistant" ? (
                  !m.image && !m.hasImage && <div className="typing"><span /><span /><span /></div>
                ) : m.role === "assistant" && m.type === "notes_permission" ? (
                  <NotesCard choice={typeof m.ui?.notes === "string" ? m.ui.notes : ""} busy={sending} ready={Boolean(m.savedId)} onChoose={(c) => answerNotes(m, c)} />
                ) : m.role === "assistant" ? (
                  m.content ? (
                    <RichReply
                      content={tx.textFor(m)}
                      streaming={m.streaming}
                      ui={m.ui}
                      onUi={(key, value) => changeUi(m.id, key, value)}
                      canPlan={!isGuest}
                      markdown={renderMarkdown}
                    />
                  ) : (
                    <div className="typing-row">
                      <div className="typing"><span /><span /><span /></div>
                      {m.streaming && m.reading && <span className="reading">{m.reading}</span>}
                    </div>
                  )
                ) : editing?.id === m.id ? (
                  <div className="edit-box">
                    <textarea
                      autoFocus
                      value={editing.text}
                      aria-label={t("chat.editMessage")}
                      maxLength={20000}
                      rows={Math.min(8, Math.max(2, editing.text.split("\n").length))}
                      onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setEditing(null);
                        } else if (e.key === "Enter" && !e.shiftKey && !isTouch()) {
                          e.preventDefault();
                          submitEdit(m, editing.text);
                        }
                      }}
                    />
                    <p className="muted small edit-hint">{t("chat.editHint")}</p>
                    <div className="edit-btns">
                      <button type="button" className="btn small-btn" onClick={() => setEditing(null)}>{t("common.cancel")}</button>
                      <button type="button" className="btn primary small-btn" disabled={sending || !editing.text.trim()} onClick={() => submitEdit(m, editing.text)}>
                        {t("chat.editSend")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="plain">{tx.textFor(m)}</div>
                )}
                {m.role === "user" && !editing && !sending && canEdit(m) && (
                  <div className="msg-tools user-tools">
                    <button type="button" className="tool-btn" aria-label={t("chat.editMessage")} title={t("chat.editMessage")} onClick={() => setEditing({ id: m.id, text: m.content })}>
                      <span aria-hidden="true">✏️</span>
                    </button>
                  </div>
                )}
                {m.role === "assistant" && m.stopped && <div className="stopped-note muted small">{t("chat.stoppedNote")}</div>}
                {!isGuest && m.role === "assistant" && !m.streaming && ((m.versions || 0) > 1 || canRegenerate(messages, mi)) && (
                  <div className="versions-row">
                    {(m.versions || 0) > 1 && (
                      <span className="versions" role="group" aria-label={t("pro.versionPicked", { i: (m.version ?? m.versions! - 1) + 1, n: m.versions! })}>
                        <button type="button" className="link small" aria-label={t("pro.prevVersion")} disabled={sending || (m.version ?? m.versions! - 1) <= 0} onClick={() => flipVersion(m, -1)}>‹</button>
                        <span className="small" translate="no">{t("pro.versionOf", { i: (m.version ?? m.versions! - 1) + 1, n: m.versions! })}</span>
                        <button type="button" className="link small" aria-label={t("pro.nextVersion")} disabled={sending || (m.version ?? m.versions! - 1) >= m.versions! - 1} onClick={() => flipVersion(m, 1)}>›</button>
                      </span>
                    )}
                    {canRegenerate(messages, mi) && (pro ? (
                      <button type="button" className="link small regen" disabled={sending || (m.versions || 1) >= limits.versions} title={t("pro.regenerateLabel")} aria-label={t("pro.regenerateLabel")} onClick={() => regenerate(m)}>
                        {t("pro.regenerate")}
                      </button>
                    ) : (
                      <button type="button" className="link small regen pro-locked" title={upsell(t("pro.askMaxim"))} onClick={() => regenerate(m)}>
                        {t("pro.regenLocked")}
                      </button>
                    ))}
                  </div>
                )}
                {m.role === "assistant" && !m.streaming && m.content && m.type !== "notes_permission" && !m.image && !m.content.startsWith("Generated image:") ? (
                  <div className="msg-tools">
                    <button type="button" className={`tool-btn${copiedId === m.id ? " done" : ""}`} aria-label={t("chat.copyReply")} title={copiedId === m.id ? t("chat.copied") : t("chat.copyReply")} onClick={() => copyReply(m)}>
                      <span aria-hidden="true">{copiedId === m.id ? "✓" : "📋"}</span>
                    </button>
                    <SpeakButton chatId={activeId || "guest"} message={m} />
                    {!isGuest && (
                      <button type="button" className="tool-btn cv-open-btn" aria-label={t("canvas.openInCanvas")} title={t("canvas.openInCanvas")} onClick={() => openReplyInCanvas(m)}>
                        <span aria-hidden="true">🖼️</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <SpeakButton chatId={activeId || "guest"} message={m} />
                )}
                {m.agent_run && !m.streaming && (
                  <div className="agent-undo">
                    {agentUndo[m.id] && agentUndo[m.id] !== "busy" ? (
                      <span className="muted small" role="status">{agentUndo[m.id]}</span>
                    ) : (
                      <button type="button" className="btn small-btn" disabled={agentUndo[m.id] === "busy"} onClick={() => undoAgentRun(m)}>
                        {agentUndo[m.id] === "busy" ? t("agents.undoing") : t("agents.undo")}
                      </button>
                    )}
                  </div>
                )}
                {m.sources && m.sources.length > 0 && (
                  <div className="sources">
                    {m.sources.slice(0, 6).map((s, i) => (
                      <a key={i} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title || siteName(s.url)}>
                        🔗 {s.label || siteName(s.url) || s.title || t("chat.source")}
                      </a>
                    ))}
                  </div>
                )}
                {m.ai && !m.streaming && (
                  <div className="msg-ai muted" title="Answered by (admins only)">
                    🛠️ {m.ai}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        <div className="composer-wrap">
          {showJump && messages.length > 0 && (
            <button type="button" className="jump-btn" aria-label={t("chat.jumpToBottom")} title={t("chat.jumpToBottom")} onClick={jumpToBottom}>
              <span aria-hidden="true">↓</span>
            </button>
          )}
          {error && <div className="error-bar">{error}</div>}
          {!isGuest && projectOf(activeId ? activeChat?.project_id : newChatProject) && (
            <ProjectCommandsBar commands={projectOf(activeId ? activeChat?.project_id : newChatProject)!.commands} disabled={sending || preparing > 0} onRun={runCommand} />
          )}
          {(faButtons.length > 0 || (!isGuest && faLoad !== "loading")) && (
            <FastAskBar buttons={faButtons} disabled={sending || preparing > 0} onAsk={askFast} onManage={() => setFaOpen(true)} />
          )}
          {(pending.length > 0 || preparing > 0) && (
            <div className="pending">
              {pending.map((f, i) => (
                <div key={i} className="pending-item" title={f.name}>
                  {f.kind === "image" ? <img src={jpg(f.data)} alt={f.name} /> : <span className="file-icon">{fileIcon(f.name)}</span>}
                  <span className="pending-name">{f.name}</span>
                  <button aria-label={t("chat.remove", { name: f.name })} onClick={() => setPending((p) => p.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              {preparing > 0 && <div className="pending-item busy"><div className="spinner tiny" />{" " + t("chat.preparing")}</div>}
            </div>
          )}
          {voiceOn && transcriptShown && input.trim() && (
            <div className="voice-note">
              <span>{t("chat.transcriptNote")}</span>
              <button
                aria-label={t("chat.removeTranscript")}
                title={t("chat.removeTranscriptTitle")}
                onClick={() => {
                  setInput("");
                  setTranscriptShown(false);
                  if (inputRef.current) inputRef.current.style.height = "auto";
                }}
              >
                ✕
              </button>
            </div>
          )}
          {vstate.phase !== "off" ? (
            <VoiceBar state={vstate} onTap={() => voiceLoop.tap()} onStop={() => voiceLoop.stop()} />
          ) : (
          <div className="composer">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <div className="composer-more" ref={moreRef}>
              <button
                type="button"
                className={`attach more-btn${moreOpen ? " open" : ""}`}
                aria-label={t("chat.moreOptions")}
                title={t("chat.moreOptions")}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((v) => !v)}
                disabled={sending}
              >
                +
              </button>
              {moreOpen && (
                <div className="composer-menu" role="menu" aria-label={t("chat.moreOptions")}>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={searchOn}
                    className={searchOn ? "on" : ""}
                    onClick={() => {
                      setSearchOn((v) => !v);
                      setMoreOpen(false);
                    }}
                  >
                    <span aria-hidden="true">🔎</span> {searchOn ? t("chat.menuSearchOn") : t("chat.searchOffAria")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false);
                      fileRef.current?.click();
                    }}
                  >
                    <span aria-hidden="true">📎</span> {t("chat.attachFiles")}
                  </button>
                  {voiceOn && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={voice !== "idle"}
                      onClick={() => {
                        setMoreOpen(false);
                        toggleRecording();
                      }}
                    >
                      <span aria-hidden="true">🎙️</span> {t("chat.menuVoice")}
                    </button>
                  )}
                  {!isGuest && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        openTemplates();
                      }}
                    >
                      <span aria-hidden="true">{t("templates.button")}</span> {t("templates.buttonLabel")}
                    </button>
                  )}
                </div>
              )}
            </div>
            {!isGuest && (
              <button type="button" className="attach tpl-btn" aria-label={t("templates.buttonLabel")} title={t("templates.buttonLabel")} onClick={() => openTemplates()} disabled={sending}>
                {t("templates.button")}
              </button>
            )}
            <button className="attach" aria-label={t("chat.attachFiles")} title={t("chat.attachTitle")} onClick={() => fileRef.current?.click()} disabled={sending}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              placeholder={pending.length ? t("chat.placeholderFiles") : searchOn ? t("chat.placeholderSearch") : t("chat.placeholder")}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files || []);
                if (files.length) {
                  e.preventDefault();
                  addFiles(files);
                }
              }}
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
                } else if (e.key === "ArrowUp" && !input && !pending.length && !sending && !isTouch()) {
                  // QoL 12 Dec: ↑ in an empty box edits your last message.
                  const m = lastEditable();
                  if (m && canEdit(m)) {
                    e.preventDefault();
                    setEditing({ id: m.id, text: m.content });
                  }
                }
              }}
            />
            <button
              className={`search-toggle${searchOn ? " on" : ""}`}
              onClick={() => {
                setSearchOn((v) => !v);
                inputRef.current?.focus();
              }}
              aria-pressed={searchOn}
              aria-label={searchOn ? t("chat.searchOnAria") : t("chat.searchOffAria")}
              title={searchOn ? t("chat.searchOnTitle") : t("chat.searchOffTitle")}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4.3-4.3" />
              </svg>
              {searchOn && <span className="search-label">{t("common.search")}</span>}
            </button>
            {voiceOn && (
              <button
                className={`mic ${voice}`}
                onClick={toggleRecording}
                disabled={voice === "transcribing" || (sending && voice === "idle")}
                aria-label={voice === "recording" ? t("chat.stopRecording") : t("chat.recordVoice")}
                title={voice === "recording" ? t("chat.tapToStop") : voice === "transcribing" ? t("chat.transcribing") : t("chat.speak")}
              >
                {voice === "recording" ? (
                  <><span className="rec-dot" /> {clock(recSeconds)}</>
                ) : voice === "transcribing" ? (
                  <div className="spinner tiny" />
                ) : (
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10a7 7 0 0014 0M12 17v5M8 22h8" />
                  </svg>
                )}
              </button>
            )}
            {handsFreeOn && (
              <HandsFreeButton onStart={startHandsFree} disabled={voice !== "idle" || sending || preparing > 0} />
            )}
            {streaming ? (
              <button type="button" className="send stop" onClick={stopGenerating} aria-label={t("chat.stopGenerating")} title={t("chat.stopGeneratingTitle")}>
                <span className="stop-square" aria-hidden="true" />
              </button>
            ) : (
              <button className="send" onClick={() => send()} disabled={sending || preparing > 0 || (!input.trim() && !pending.length)} aria-label={t("chat.send")}>↑</button>
            )}
          </div>
          )}
          <div className="fineprint">{t("chat.fineprint")}</div>
        </div>
        </>
        )}
        </Suspense>
      </main>
      {showCanvas && (
        <Suspense fallback={<section className="canvas-panel loading" aria-busy="true" />}>
          <CanvasPanel
            ctrl={canvas}
            onFlashcards={() => { canvas.flush(); setView("study"); }}
            onSketchToChat={(img, mode) => {
              // 🎨 "Ask Rosen about this sketch" puts the picture on the message box; "Make flashcards" sends it straight away
              if (mode === "cards") {
                if (sending) return;
                canvas.setMobileTab("chat");
                void send(t("canvas.sketchCardsPrompt"), { files: [img] });
              } else {
                setPending((p) => [...p.filter((f) => f.name !== img.name), img].slice(-5));
                canvas.setMobileTab("chat");
                setTimeout(() => inputRef.current?.focus(), 0);
              }
            }}
          />
        </Suspense>
      )}
      {zoom && (
        <div className="lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="" />
          <a className="btn" href={zoom} download="rosen-image.jpg" onClick={(e) => e.stopPropagation()}>{t("chat.download")}</a>
        </div>
      )}
      {guideOpen && <Guide guest={isGuest} onClose={closeGuide} />}
      {changelogOpen && !guideOpen && (
        <Suspense fallback={null}>
          <Changelog onClose={() => closeChangelog(false)} onFullLog={() => closeChangelog(true)} />
        </Suspense>
      )}
      {shareFor && !isGuest && (
        <Suspense fallback={null}>
          <ShareDialog chatId={shareFor.id} title={shareFor.title} onClose={() => setShareFor(null)} />
        </Suspense>
      )}
      {tplOpen && !isGuest && (
        <Suspense fallback={null}>
        <TemplatesDialog
          templates={tplList}
          custom={tplCustom}
          load={tplLoad === "idle" ? "loading" : tplLoad}
          pro={pro}
          startWith={tplOpen.start}
          onUse={(text) => send(text, { fastAsk: true })}
          onSave={saveTemplates}
          onRetry={() => loadTemplates(true)}
          onClose={() => setTplOpen(null)}
        />
        </Suspense>
      )}
      {faOpen && (
        <FastAskManager
          buttons={faButtons}
          guest={isGuest}
          load={faLoad}
          onSave={saveFastAsk}
          onRetry={loadFastAsk}
          onClose={() => setFaOpen(false)}
          onSignUp={isGuest ? onSignOut : undefined}
          max={faMeta.limit || (pro ? limits.fastask : FREE_LIMITS.fastask)}
          hidden={faMeta.hidden}
          pro={pro}
        />
      )}
    </div>
    </CanvasBusContext.Provider>
  );
}

function FileStrip({ files, onZoom }: { files: { name: string; data: string | null }[]; onZoom: (src: string) => void }) {
  const images = files.filter((f) => isImageName(f.name) && f.data);
  const others = files.filter((f) => !(isImageName(f.name) && f.data));
  return (
    <div className="file-strip">
      {images.length > 0 && (
        <div className="thumbs">
          {images.map((f, i) => (
            <button key={i} className="thumb" onClick={() => onZoom(jpg(f.data!))} title={f.name}>
              <img src={jpg(f.data!)} alt={f.name} loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {others.map((f, i) => (
        <div key={i} className="file-chip">{fileIcon(f.name)} {f.name}</div>
      ))}
    </div>
  );
}

function SavedFiles({ chatId, messageId, count, onZoom }: { chatId: string; messageId: string; count: number; onZoom: (src: string) => void }) {
  const { tp } = useT();
  const [files, setFiles] = useState<{ name: string; data: string | null }[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadSavedAttachments(chatId, messageId)
      .then((a) => live && setFiles(a))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [chatId, messageId]);
  if (failed) return <p className="muted small">{tp("chat.attachmentsFailed", count)}</p>;
  if (!files) return <div className="thumbs">{Array.from({ length: Math.min(count, 3) }, (_, i) => <div key={i} className="thumb skeleton-box" />)}</div>;
  return <FileStrip files={files} onZoom={onZoom} />;
}

function SavedImage({ chatId, messageId, onZoom }: { chatId: string; messageId: string; onZoom: (src: string) => void }) {
  const { t } = useT();
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadSavedImage(chatId, messageId)
      .then((d) => live && setSrc(jpg(d)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [chatId, messageId]);
  if (failed) return <p className="muted small">{t("chat.imageFailed")}</p>;
  if (!src) return <div className="gen-image skeleton-box" />;
  return <GeneratedImage src={src} onZoom={onZoom} />;
}

function GeneratedImage({ src, onZoom }: { src: string; onZoom: (src: string) => void }) {
  const { t } = useT();
  return (
    <button className="gen-image" onClick={() => onZoom(src)} aria-label={t("chat.openImage")}>
      <img src={src} alt={t("chat.imageAlt")} />
    </button>
  );
}

/** 4.0w: the permission card. Nothing from the notes reaches Rosen unless one of the Allow buttons is tapped. */
function NotesCard({ choice, busy, ready, onChoose }: { choice: string; busy: boolean; ready: boolean; onChoose: (c: NotesChoice) => void }) {
  const { t } = useT();
  const done: Record<string, string> = {
    once: t("chat.allowedOnce"),
    chat: t("chat.allowedChat"),
    deny: t("chat.denied"),
    expired: t("chat.notesExpired"),
  };
  return (
    <div className="rb notes-card" role="group" aria-label={t("chat.notesTitle")}>
      <div className="notes-card-title">{"🗒️ " + t("chat.notesTitle")}</div>
      <p className="small muted">{t("chat.notesHint")}</p>
      {choice && done[choice] ? (
        <div className="notes-card-done" role="status">{done[choice]}</div>
      ) : (
        <div className="notes-card-btns">
          <button className="btn primary" disabled={busy || !ready} onClick={() => onChoose("once")}>{t("chat.allowOnce")}</button>
          <button className="btn" disabled={busy || !ready} onClick={() => onChoose("chat")}>{t("chat.allowChat")}</button>
          <button className="btn" disabled={busy || !ready} onClick={() => onChoose("deny")}>{t("chat.deny")}</button>
        </div>
      )}
    </div>
  );
}
