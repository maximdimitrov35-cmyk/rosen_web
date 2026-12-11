// 4.4w fixes: automatic translation of the open chat (and chat titles) into the app language.
// Kept within Groq's free limits: only the open chat, newest messages first (20 at a time, more as you
// scroll up), messages already in the app language are skipped in the browser, every translation is
// cached on the message in Firestore (so it's translated once per language), one request at a time with
// a pause between them, and a silent back-off when Groq is busy (originals stay on screen meanwhile).
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { needsTranslation, translatable, type TLang } from "./translateText";

export interface Tr {
  t?: string;
  same?: true;
}
interface Msg {
  id: string;
  role: string;
  content: string;
  type?: string;
  savedId?: string;
  streaming?: boolean;
  tr?: Tr;
}

export const PAGE = 20; // messages per step (newest first)
const GAP_MS = 8000; // pause between calls (~2.5K tokens each; gpt-oss-20b free tier ≈ 8K tokens/min, shared with Search + titles)
const BACKOFF_MS = [20_000, 40_000, 80_000, 120_000];
const SHOW_ORIGINAL_KEY = "rosen_show_original";

function readShowOriginal(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(SHOW_ORIGINAL_KEY) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** The ids to translate next: saved, translatable, not done, newest first, inside the visible window. */
export function pickIds(messages: Msg[], done: Record<string, Tr>, windowSize: number, lang: TLang, live: Set<string>): { ids: string[]; skip: string[] } {
  const ids: string[] = [];
  const skip: string[] = [];
  const recent = messages.slice(-windowSize).reverse();
  for (const m of recent) {
    if (!m.savedId || m.savedId !== m.id || m.streaming || live.has(m.id) || done[m.id]) continue;
    if (!translatable(m)) continue;
    if (!needsTranslation(m.content, lang)) skip.push(m.id);
    else ids.push(m.id);
  }
  return { ids, skip };
}

export function useChatTranslation(opts: { enabled: boolean; chatId: string | null; lang: TLang; messages: Msg[]; live: Set<string>; trLang: TLang | null }) {
  const { enabled, chatId, lang, messages, live, trLang } = opts;
  const [done, setDone] = useState<Record<string, Tr>>({});
  const [busy, setBusy] = useState(false); // Groq said 429; waiting before trying again
  const [working, setWorking] = useState(false);
  const [windowSize, setWindowSize] = useState(PAGE);
  const [showOriginal, setShowOriginalMap] = useState<Record<string, boolean>>(readShowOriginal);
  const gen = useRef(0);
  const inflight = useRef(false);
  const failures = useRef(0);
  const attempts = useRef<Record<string, number>>({}); // per message: calls that came back without it
  const timer = useRef<number | undefined>(undefined);
  const [tick, setTick] = useState(0);

  // New chat or new language: start over, seeded from translations that came with the messages.
  useEffect(() => {
    gen.current++;
    inflight.current = false;
    failures.current = 0;
    attempts.current = {};
    window.clearTimeout(timer.current);
    setBusy(false);
    setWorking(false);
    setWindowSize(PAGE);
    setDone({});
  }, [chatId, lang]);

  // Translations loaded with the chat (cached in Firestore) — only if they were loaded for this language.
  useEffect(() => {
    if (trLang !== lang) return;
    const seeded: Record<string, Tr> = {};
    for (const m of messages) if (m.tr) seeded[m.id] = m.tr;
    if (Object.keys(seeded).length) setDone((d) => ({ ...seeded, ...d }));
  }, [messages, trLang, lang]);

  useEffect(() => {
    if (!enabled || !chatId || inflight.current) return;
    if (trLang !== lang) return; // wait until the chat's cached translations for this language have loaded
    if (showOriginal[chatId]) return;
    // Cached translations that came with the messages count as done straight away.
    const known: Record<string, Tr> = { ...done };
    for (const m of messages) if (m.tr && !known[m.id]) known[m.id] = m.tr;
    const { ids, skip } = pickIds(messages, known, windowSize, lang, live);
    if (skip.length) {
      setDone((d) => ({ ...d, ...Object.fromEntries(skip.map((id) => [id, { same: true } as Tr])) }));
      return; // re-runs with the updated map
    }
    if (!ids.length) {
      setWorking(false);
      return;
    }
    const myGen = gen.current;
    const sent = ids.slice(0, PAGE);
    inflight.current = true;
    setWorking(true);
    api<{ translations: Record<string, Tr>; left: string[]; busy?: boolean }>(`/api/chats/${chatId}/translate`, {
      method: "POST",
      body: JSON.stringify({ ids: sent }),
    })
      .then((r) => {
        if (myGen !== gen.current) return;
        // A message that came back untranslated twice (not just "left for later") stays in the original.
        const leftSet = new Set(r.left || []);
        const giveUp: Record<string, Tr> = {};
        if (!r.busy)
          for (const id of sent) {
            if (r.translations[id] || leftSet.has(id)) continue;
            attempts.current[id] = (attempts.current[id] || 0) + 1;
            if (attempts.current[id] >= 2) giveUp[id] = { same: true };
          }
        setDone((d) => ({ ...d, ...giveUp, ...r.translations }));
        const progressed = Object.keys(r.translations).length + Object.keys(giveUp).length > 0;
        if (r.busy || !progressed) {
          const wait = BACKOFF_MS[Math.min(failures.current, BACKOFF_MS.length - 1)];
          failures.current++;
          setBusy(Boolean(r.busy));
          return wait;
        }
        failures.current = 0;
        setBusy(false);
        return GAP_MS;
      })
      .catch(() => {
        if (myGen !== gen.current) return;
        const wait = BACKOFF_MS[Math.min(failures.current, BACKOFF_MS.length - 1)];
        failures.current++;
        return wait;
      })
      .then((wait) => {
        if (myGen !== gen.current || wait === undefined) return;
        timer.current = window.setTimeout(() => {
          if (myGen !== gen.current) return;
          inflight.current = false;
          setTick((n) => n + 1);
        }, wait);
      });
  }, [enabled, chatId, lang, trLang, messages, done, windowSize, showOriginal, tick]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const original = Boolean(chatId && showOriginal[chatId]);
  const translatedCount =
    Object.values(done).filter((x) => x.t).length || (trLang === lang ? messages.filter((m) => m.tr?.t).length : 0);
  return {
    /** Text to show for a message (the translation unless "Show original" is on). */
    textFor: (m: { id: string; content: string; tr?: Tr }) =>
      original ? m.content : done[m.id]?.t || (trLang === lang ? m.tr?.t : undefined) || m.content,
    translatedCount,
    translating: enabled && !original && working,
    busy: enabled && !original && busy,
    original,
    toggleOriginal() {
      if (!chatId) return;
      setShowOriginalMap((s) => {
        const next = { ...s };
        if (next[chatId]) delete next[chatId];
        else next[chatId] = true;
        try {
          localStorage.setItem(SHOW_ORIGINAL_KEY, JSON.stringify(next));
        } catch {
          /* private mode */
        }
        return next;
      });
    },
    /** Call when the user scrolls near the top: translate the next 20 older messages too. */
    loadOlder() {
      setWindowSize((w) => (w < messages.length ? w + PAGE : w));
    },
  };
}

/** Chat titles in the app language: asks once per language per session for any titles not cached yet. */
export function useTitleTranslation(opts: {
  enabled: boolean;
  lang: TLang;
  chats: { id: string; title: string; title_tr?: string }[];
  onTitles: (titles: Record<string, string>) => void;
}) {
  const { enabled, lang, chats, onTitles } = opts;
  const asked = useRef<Record<string, string>>({}); // lang → key of titles already asked about
  const retry = useRef<number | undefined>(undefined);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const missing = chats.filter((c) => c.title && c.title !== "New Chat" && !c.title_tr && needsTranslation(c.title, lang));
    if (!missing.length) return;
    const key = missing.map((c) => c.id + ":" + c.title).join("|");
    if (asked.current[lang] === key) return;
    asked.current[lang] = key;
    api<{ titles: Record<string, string>; busy?: boolean }>("/api/chats/translate-titles", { method: "POST", body: "{}" })
      .then((r) => {
        onTitles(r.titles || {});
        if (r.busy) {
          window.clearTimeout(retry.current);
          retry.current = window.setTimeout(() => {
            delete asked.current[lang];
            setTick((n) => n + 1);
          }, 30_000);
        }
      })
      .catch(() => {});
  }, [enabled, lang, chats, tick]);
  useEffect(() => () => window.clearTimeout(retry.current), []);
}
