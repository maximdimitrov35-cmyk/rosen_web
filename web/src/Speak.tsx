// 🔊 Rosen talks back: a read-aloud button under each finished Rosen reply, using the device's own voice
// (window.speechSynthesis). Free, unlimited, works for guests, nothing goes to the Worker.
// - One reply plays at a time (module-level state); starting another stops the first.
// - Leaving the chat (the button unmounts) stops it.
// - iPhone Safari: every piece is queued with speak() inside the tap itself, which Safari requires.
// - Long replies are split by sentence (src/speech.ts) so Safari/Chrome don't cut off long utterances.
// - Voices load late on some browsers: the list is re-read on `voiceschanged`.
// - Replies in a language the device has no voice for get a dimmed button that explains why.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useT, type TKey } from "./i18n";
import { pickVoice, speechPlan, SPEECH_BCP47, type SpeechLang, type VoiceLike } from "./speech";
import { textHash } from "./textHash";

interface PlayerState {
  key: string | null;
}

let state: PlayerState = { key: null };
const listeners = new Set<() => void>();
const setState = (s: PlayerState) => {
  state = s;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const getState = () => state;
let run = 0; // bumps on every start/stop, so a late `end` event from an old reply can't change the button

const synth = (): SpeechSynthesis | null => (typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null);

// ---- device voices (load late on Chrome/Android/iPhone) ----
let voices: SpeechSynthesisVoice[] = [];
let voicesHooked = false;
const voiceListeners = new Set<() => void>();
function readVoices() {
  try {
    voices = synth()?.getVoices() || [];
  } catch {
    voices = [];
  }
  voiceListeners.forEach((l) => l());
}
function hookVoices() {
  const s = synth();
  if (voicesHooked || !s) return;
  voicesHooked = true;
  readVoices();
  try {
    s.addEventListener?.("voiceschanged", readVoices);
  } catch {
    /* old browsers */
  }
}
const subscribeVoices = (l: () => void) => (hookVoices(), voiceListeners.add(l), () => void voiceListeners.delete(l));
const getVoices = () => voices;

/** Stops whatever is being read. Safe to call any time. */
export function stopSpeaking() {
  run++;
  try {
    synth()?.cancel();
  } catch {
    /* ignore */
  }
  if (state.key) setState({ key: null });
}

/**
 * Starts reading one reply (stops any other first). Must be called from the tap handler (iPhone).
 * `onFail` runs if the voice reports a real error (not our own stop).
 */
export function startSpeaking(key: string, chunks: string[], lang: Exclude<SpeechLang, "other">, voice: VoiceLike | null, onFail: () => void) {
  const s = synth();
  stopSpeaking();
  if (!s || !chunks.length || typeof SpeechSynthesisUtterance === "undefined") return onFail();
  const my = ++run;
  setState({ key });
  chunks.forEach((text, i) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voice?.lang || SPEECH_BCP47[lang];
    if (voice) u.voice = voice as SpeechSynthesisVoice;
    u.rate = 1;
    if (i === chunks.length - 1) u.onend = () => my === run && setState({ key: null });
    u.onerror = (e: any) => {
      if (my !== run) return;
      const err = String(e?.error || "");
      if (err === "interrupted" || err === "canceled") return;
      stopSpeaking();
      onFail();
    };
    s.speak(u);
  });
  // Chrome sometimes starts paused after a cancel(); nudge it.
  try {
    if (s.paused) s.resume();
  } catch {
    /* ignore */
  }
}

/** For tests: stop and forget voices. */
export function resetSpeech() {
  stopSpeaking();
  voices = [];
  voicesHooked = false;
}

const NO_VOICE: Record<SpeechLang, TKey> = {
  en: "tts.noEn",
  bg: "tts.noBg",
  ru: "tts.noRu",
  fr: "tts.noFr",
  other: "tts.noOther",
};

export interface SpeakMessage {
  id?: string;
  role: string;
  content: string;
  type?: string;
  savedId?: string;
  streaming?: boolean;
  image?: string;
}

/** The 🔊 button for one Rosen reply (renders nothing for replies it can't apply to). */
export default function SpeakButton({ chatId, message }: { chatId: string; message: SpeakMessage }) {
  const { t, lang } = useT();
  const ps = useSyncExternalStore(subscribe, getState, getState);
  const deviceVoices = useSyncExternalStore(subscribeVoices, getVoices, getVoices);
  const [note, setNote] = useState("");
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const m = message;
  const msgId = m.savedId || m.id || "";
  const eligible =
    m.role === "assistant" && !m.streaming && Boolean(msgId) && Boolean(m.content) && m.type !== "image" && m.type !== "notes_permission" && !m.image && !m.content.startsWith("Generated image:");
  const plan = eligible ? speechPlan(m.content, lang) : null;
  const key = eligible ? `${chatId}/${msgId}/${textHash(m.content)}` : "";
  const active = Boolean(key) && ps.key === key;
  const keyRef = useRef(key);
  keyRef.current = key;

  // Leaving the chat / the message going away stops it.
  useEffect(
    () => () => {
      if (keyRef.current && state.key === keyRef.current) stopSpeaking();
      if (noteTimer.current) clearTimeout(noteTimer.current);
    },
    [chatId, msgId],
  );

  if (!eligible || !plan || !plan.chunks.length) return null;

  const flash = (text: string, ms = 5000) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(""), ms);
  };

  const hasSynth = Boolean(synth()) && typeof SpeechSynthesisUtterance !== "undefined";
  const voice = plan.lang === "other" ? null : pickVoice(deviceVoices, plan.lang);
  // Voices not listed yet (some browsers only list them after the first speak): let the browser pick by language.
  const usable = hasSynth && plan.lang !== "other" && (voice !== null || deviceVoices.length === 0);

  if (!usable) {
    const why = hasSynth ? t(NO_VOICE[plan.lang]) : t("tts.noBrowser");
    return (
      <div className="speak-row">
        <button type="button" className="speak-btn off" aria-disabled="true" aria-label={why} title={why} onClick={() => flash(why)}>
          <span aria-hidden="true">🔊</span>
        </button>
        {note && <span className="speak-note" role="status">{note}</span>}
      </div>
    );
  }

  const onClick = () => {
    if (active) {
      stopSpeaking();
      return;
    }
    setNote("");
    startSpeaking(key, plan.chunks, plan.lang as Exclude<SpeechLang, "other">, voice, () => {
      if (keyRef.current === key) flash(t("tts.failed"));
    });
  };
  const label = active ? t("tts.stop") : t("tts.listen");
  return (
    <div className="speak-row">
      <button type="button" className={`speak-btn${active ? " on" : ""}`} aria-label={label} aria-pressed={active} title={label} onClick={onClick}>
        <span aria-hidden="true">{active ? "⏹" : "🔊"}</span>
      </button>
      {note && <span className="speak-note" role="status">{note}</span>}
    </div>
  );
}
