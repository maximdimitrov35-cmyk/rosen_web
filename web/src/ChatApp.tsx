import { useEffect, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import {
  ACCEPT,
  MAX_FILES,
  answerNotesCard,
  type NotesChoice,
  MAX_IMAGES,
  api,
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
import UpdateLogPage from "./UpdateLogPage";
import AdminPage from "./AdminPage";
import TasksPage from "./TasksPage";
import CalendarPage from "./CalendarPage";
import VaultPage from "./VaultPage";
import RichReply from "./RichReply";
import SpeakButton from "./Speak";
import Guide, { guestGuideSeen, markGuestGuideSeen } from "./Guide";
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
import MemoryPage from "./MemoryPage";
import { ProBadge, ProLock, usePro, useUpsell } from "./ProBits";
import { FREE_LIMITS, canRegenerate, pinnedFirst } from "./pro";
import ProjectsPage from "./ProjectsPage";
import { ErrorBoundary } from "./ErrorBoundary";
import AutomationsPage from "./AutomationsPage"; // 4.3w Pro Phase 3: 🤖 Automations
import { ProjectChip, ProjectCommandsBar, ProjectsSection } from "./ProjectBits";
import type { Project, ProjectCommand } from "./projects";
import { TemplatesDialog, type TemplatesLoad } from "./TemplatesDialog";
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
function siteName(url?: string): string {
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

function renderMarkdown(text: string) {
  // Interactive [[ROSEN_…]] blocks are pulled out first by <RichReply>; only plain text reaches here.
  return { __html: DOMPurify.sanitize(marked.parse(text || "") as string) };
}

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
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [searchOn, setSearchOn] = useState(false); // 🔎 stays on until tapped off, like ChatGPT
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [warningSeen, setWarningSeen] = useState(false);
  const [pending, setPending] = useState<Upload[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const [view, setView] = useState<"chat" | "admin" | "tasks" | "calendar" | "updates" | "vault" | "memory" | "project" | "automations">("chat");
  // 4.3w Rosen Pro: limits follow the server's answer in /api/me (guests: free, and no Pro features).
  const { pro, limits } = usePro();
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
  const fileRef = useRef<HTMLInputElement>(null);
  // First-time guide: signed in → once per account (server remembers), guests → once per browser.
  const [guideOpen, setGuideOpen] = useState(() => (guest ? !guestGuideSeen() : me.guideSeen === false));
  const guideSaved = useRef(false);
  function closeGuide() {
    setGuideOpen(false);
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

  async function liveInfo(content: string, files: Upload[]): Promise<LiveInfo> {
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
    if (!isGuest) refreshChats();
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
    const onVis = () => document.visibilityState === "visible" && refreshChats();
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

  // Scroll to the bottom only when a message is added or a reply is streaming in.
  // Ticking a checklist / answering a quiz only changes `ui`, so it no longer jumps the page.
  const last = messages[messages.length - 1];
  const scrollKey = `${messages.length}:${last?.id ?? ""}:${last?.content.length ?? 0}:${last?.image ? 1 : 0}`;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [scrollKey]);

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
    if (el && el.scrollTop < 200) tx.loadOlder();
  }

  async function openChat(id: string) {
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
    setMessagesLoading(true);
    setMessages([]);
    try {
      const loadLang = lang;
      const data = await api<{ messages: (Message & { ui_state?: UiState })[] }>(`/api/chats/${id}/messages`);
      setMessages(data.messages.map(({ ui_state, ...m }) => ({ ...m, savedId: m.id, ui: ui_state || {} })));
      setTrLang(loadLang as TLang);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setMessagesLoading(false);
    }
  }

  function newChat() {
    if (isGuest && sending) return;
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

  const replyHandlers = (replyId: string) => ({
    onDelta: (delta: string) => setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, content: msg.content + delta } : msg))),
    onImage: (img: string) => setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, image: img, type: "image" } : msg))),
  });
  const finishReply = (replyId: string, caption?: string, sources?: ReplyDone["sources"], savedId?: string) =>
    setMessages((m) =>
      m.map((msg) =>
        msg.id === replyId
          ? {
              ...msg,
              streaming: false,
              content: caption && msg.image ? caption : msg.content,
              ...(sources?.length ? { sources } : {}),
              ...(savedId ? { savedId } : {}),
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

  async function send(text?: string, opts: { fastAsk?: boolean } = {}) {
    const files = text === undefined ? pending : [];
    let content = (text ?? input).trim();
    if ((!content && !files.length) || sending || preparing) return;
    if (!content) content = t("chat.analyzeFiles");
    setError("");
    setSending(true);
    setTranscriptShown(false);
    if (text === undefined) {
      setInput("");
      setPending([]);
      if (inputRef.current) inputRef.current.style.height = "auto";
    }
    if (guest) return sendAsGuest(content, files, opts.fastAsk);
    let chatId = activeId;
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
      const replyId = `a-${Date.now()}`;
      const live = await liveInfo(content, files);
      liveIds.current.add(userMsg.id).add(replyId);
      setMessages((m) => [...m, userMsg, { id: replyId, role: "assistant", content: "", streaming: true, reading: replyLabel(content, files, searchOn) }]);
      const done = await sendMessage(chatId, content, files, replyHandlers(replyId), live);
      finishReply(replyId, done.caption, done.sources, done.messageId);
      if (done.notesPermission) setMessages((m) => m.map((msg) => (msg.id === replyId ? { ...msg, type: "notes_permission" } : msg)));
      flushWaitingUi(replyId, done.messageId);
      const resumeChat = chatId;
      if (done.needLocation) setTimeout(() => afterReply(done, content, resumeChat), 0);
      // Pick up the generated title (made in the background on the first message).
      setTimeout(refreshChats, 1500);
    } catch (e: any) {
      setMessages((m) => m.filter((msg) => !(msg.streaming && !msg.content)).map((msg) => ({ ...msg, streaming: false })));
      setError(e.message);
      if (!activeId && !chatId && !opts.fastAsk) {
        setInput(content);
        setPending(files);
      }
    } finally {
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
    try {
      const done = await answerNotesCard(chatId, savedId, choice, replyHandlers(replyId));
      finishReply(replyId, done.caption, done.sources, done.messageId);
      flushWaitingUi(replyId, done.messageId);
    } catch (e: any) {
      setMessages((all) => all.filter((x) => !(x.streaming && !x.content)).map((x) => ({ ...x, streaming: false })));
      if (e.data?.answered) setMessages((all) => all.map((x) => (x.id === m.id ? { ...x, ui: { ...(x.ui || {}), notes: "expired" } } : x)));
      else setMessages((all) => all.map((x) => (x.id === m.id ? { ...x, ui: { ...(x.ui || {}), notes: "" } } : x)));
      setError(e.message);
    } finally {
      setSending(false);
    }
  }

  async function sendAsGuest(content: string, files: Upload[], fastAsk = false) {
    const history = messages.filter((m) => m.content).map((m) => ({ role: m.role, content: m.content }));
    const replyId = `a-${Date.now()}`;
    const live = await liveInfo(content, files);
    setMessages((m) => [...m, { id: `u-${Date.now()}`, role: "user", content, files }, { id: replyId, role: "assistant", content: "", streaming: true, reading: replyLabel(content, files, searchOn) }]);
    setActiveId("guest");
    try {
      const done = await sendGuestMessage(guest!.token, history, content, files, replyHandlers(replyId), live);
      finishReply(replyId, done.caption, done.sources);
      if (done.usage) onGuestUpdate?.({ ...guest!, usage: done.usage });
      if (done.needLocation) setTimeout(() => afterReply(done, content, null), 0);
    } catch (e: any) {
      setMessages((m) => m.filter((msg) => !(msg.streaming && !msg.content)).map((msg) => ({ ...msg, streaming: false })));
      if (e.status === 401) {
        onGuestUpdate?.(null);
        return;
      }
      if (e.data?.usage) onGuestUpdate?.({ ...guest!, usage: e.data.usage });
      setError(e.message);
      setMessages((m) => (m.length && m[m.length - 1].role === "user" && m[m.length - 1].content === content ? m.slice(0, -1) : m));
      if (!fastAsk) {
        // A FastAsk tap never puts its prompt in the message box (Max, 9 Dec), not even after an error.
        setInput(content);
        setPending(files);
      }
    } finally {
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
    try {
      const done = await regenerateMessage(chatId, m.savedId, replyHandlers(id));
      setMessages((ms) => ms.map((x) => (x.id === id ? { ...x, streaming: false, versions: done.versions ?? x.versions, version: done.version ?? x.version } : x)));
    } catch (e: any) {
      setMessages((ms) => ms.map((x) => (x.id === id ? { ...x, ...prev, streaming: false } : x)));
      setError(e.message);
    } finally {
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
          <span className="plus">＋</span> {t("chat.newChat")}
        </button>
        {!isGuest && (
          <div className="nav-row">
            <button
              className={`btn new-chat nav-btn ${view === "tasks" ? "on" : ""}`}
              onClick={() => { setView("tasks"); setSidebarOpen(false); setMenuFor(null); }}
            >
              {t("chat.tasks")}
            </button>
            <button
              className={`btn new-chat nav-btn ${view === "calendar" ? "on" : ""}`}
              onClick={() => { setView("calendar"); setSidebarOpen(false); setMenuFor(null); }}
            >
              {t("chat.calendar")}
            </button>
          </div>
        )}
        {!isGuest && (
          <button
            className={`btn new-chat nav-btn updlog-btn vault-btn ${view === "vault" ? "on" : ""}`}
            onClick={() => { setView("vault"); setSidebarOpen(false); setMenuFor(null); }}
          >
            {t("chat.vault")}
          </button>
        )}
        {!isGuest && (
          <button
            className={`btn new-chat nav-btn updlog-btn auto-btn ${view === "automations" ? "on" : ""}`}
            onClick={() => { setView("automations"); setSidebarOpen(false); setMenuFor(null); }}
          >
            {t("automations.nav")}
          </button>
        )}
        {!isGuest && (
          <ProjectsSection projects={projects} pro={pro} activeProjectId={view === "project" ? projectId : null} onOpen={openProject} onCreate={createProject} />
        )}
        <div className="quick-links">
          <button className="quick-toggle" onClick={() => setLinksOpen((o) => !o)} aria-expanded={linksOpen}>
            <span>{t("chat.quickLinks")}</span>
            <span className="chev">{linksOpen ? "▾" : "▸"}</span>
          </button>
          {linksOpen && (
            <div className="quick-list">
              {QUICK_LINKS.map(([label, url]) => (
                <a key={url} href={url} target="_blank" rel="noopener noreferrer">{t(label)}</a>
              ))}
            </div>
          )}
        </div>
        <button
          className={`btn new-chat nav-btn updlog-btn ${view === "updates" ? "on" : ""}`}
          onClick={() => { setView("updates"); setSidebarOpen(false); setMenuFor(null); }}
        >
          {t("chat.updateLog")}
        </button>
        <button
          className="btn new-chat nav-btn updlog-btn guide-btn"
          onClick={() => { setGuideOpen(true); setSidebarOpen(false); setMenuFor(null); }}
        >
          {t("chat.guide")}
        </button>
        {me.isAdmin && !isGuest && (
          <button
            className={`btn new-chat nav-btn updlog-btn admin-btn ${view === "admin" ? "on" : ""}`}
            onClick={() => { setView("admin"); setSidebarOpen(false); setMenuFor(null); }}
          >
            {t("chat.moderation")}
          </button>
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
          <div className="chat-list">
            {chatsLoading && [0, 1, 2].map((i) => <div key={i} className="skeleton" />)}
            {!chatsLoading && chats.length === 0 && <p className="muted small pad">{t("chat.noChats")}</p>}
            {[...chats].sort(pinnedFirst).map((c) => (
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
          {!isGuest && activeId && <PersonalityChip override={activeChat?.personality} onChange={setChatPersonality} />}
          <div className="model-pill"><span className="dot small" /> gpt-oss-120b</div>
          <SettingsButton />
          {me.isAdmin && !isGuest && <AdminStatsButton />}
        </header>

        {me.moderation.warnings > 0 && !warningSeen && (
          <div className="warning">
            {tp("chat.warnings", me.moderation.warnings)}
            {me.moderation.last_warning && <>{" "}{t("chat.latestWarning", { text: me.moderation.last_warning })}</>}
            <button className="link small" onClick={() => setWarningSeen(true)}>{t("chat.iUnderstand")}</button>
          </div>
        )}

        <div className="messages" ref={messagesBoxRef} onScroll={onMessagesScroll}>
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
            <div key={m.id} className={`msg ${m.role}`}>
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
                ) : (
                  <div className="plain">{tx.textFor(m)}</div>
                )}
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
                <SpeakButton chatId={activeId || "guest"} message={m} />
                {m.sources && m.sources.length > 0 && (
                  <div className="sources">
                    {m.sources.slice(0, 6).map((s, i) => (
                      <a key={i} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title || siteName(s.url)}>
                        🔗 {s.label || siteName(s.url) || s.title || t("chat.source")}
                      </a>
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
            <button className="send" onClick={() => send()} disabled={sending || preparing > 0 || (!input.trim() && !pending.length)} aria-label={t("chat.send")}>↑</button>
          </div>
          <div className="fineprint">{t("chat.fineprint")}</div>
        </div>
        </>
        )}
      </main>
      {zoom && (
        <div className="lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="" />
          <a className="btn" href={zoom} download="rosen-image.jpg" onClick={(e) => e.stopPropagation()}>{t("chat.download")}</a>
        </div>
      )}
      {guideOpen && <Guide guest={isGuest} onClose={closeGuide} />}
      {tplOpen && !isGuest && (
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
