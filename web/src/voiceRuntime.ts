// 🎙️ Hands-free voice: the browser side of src/voiceLoop.ts — mic + level meter (silence detection), and
// speaking a reply with the device voice. Reuses the existing pieces unchanged:
//   - /api/transcribe (Groq Whisper) through transcribeAudio() in api.ts
//   - cleanForSpeech / sentence chunks / per-language voice picking from speech.ts (same as 🔊 read aloud)
// Nothing here stores audio: each turn's recording lives in memory for one Whisper call.
import { stopSpeaking as stopReadAloud } from "./Speak";
import { pickVoice, speechPlan, splitForSpeech, SPEECH_BCP47, type SpeechLang } from "./speech";
import type { CaptureHandlers, CaptureResult, SpeakOutcome } from "./voiceLoop";
import { voiceSpeakText } from "./voiceLoop";

export const voiceSupported = () =>
  typeof window !== "undefined" &&
  typeof MediaRecorder !== "undefined" &&
  Boolean(navigator.mediaDevices?.getUserMedia) &&
  Boolean((window as any).AudioContext || (window as any).webkitAudioContext);

const pickAudioType = () =>
  ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"].find((t) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  }) || "";

const synth = (): SpeechSynthesis | null => (typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null);

// ---------- unlocking (must run inside the user's tap) ----------
let ctx: AudioContext | null = null;

/**
 * Call synchronously in the 🎙️ tap handler. iPhone Safari only lets a page start audio (the level meter's
 * AudioContext and the first spoken reply) from inside a user tap, so both are woken up here.
 */
export function unlockVoiceAudio() {
  try {
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (AC && !ctx) ctx = new AC();
    void ctx?.resume?.();
  } catch {
    ctx = null;
  }
  const s = synth();
  if (s && typeof SpeechSynthesisUtterance !== "undefined") {
    try {
      stopReadAloud();
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      s.speak(u);
    } catch {
      /* no voice support: speaking will report noVoice later */
    }
  }
}

// ---------- level meter / silence detection ----------
/** Tuning (RMS of the mic signal, 0..1). */
export const METER = {
  tickMs: 100,
  calibrateMs: 400,
  minThreshold: 0.02,
  maxThreshold: 0.08,
  floorFactor: 3,
  /** This much speech before we believe someone is talking. */
  speechMs: 250,
  /** This much quiet after speech ends the turn. */
  silenceMs: 1300,
} as const;

/**
 * Pure silence detector: feed it one RMS reading per tick. Learns the room's noise floor for the first ticks,
 * then reports speech start and end-of-turn silence. Exported for tests.
 */
export function createSilenceDetector(h: Pick<CaptureHandlers, "onSpeech" | "onSilence">, tickMs: number = METER.tickMs) {
  let elapsed = 0;
  let floor = Infinity;
  let threshold: number = METER.minThreshold;
  let voiced = 0;
  let quiet = 0;
  let speaking = false;
  let ended = false;
  return {
    feed(rms: number) {
      elapsed += tickMs;
      if (elapsed <= METER.calibrateMs) {
        // The quietest moment of the first ticks is the room's noise floor (talking straight away can't fool it,
        // speech always has tiny gaps). Capped so a noisy room can still hear you.
        floor = Math.min(floor, rms);
        threshold = Math.min(METER.maxThreshold, Math.max(METER.minThreshold, floor * METER.floorFactor));
      }
      if (rms >= threshold) {
        voiced += tickMs;
        quiet = 0;
        if (!speaking && voiced >= METER.speechMs) {
          speaking = true;
          h.onSpeech();
        }
      } else if (speaking && !ended) {
        quiet += tickMs;
        if (quiet >= METER.silenceMs) {
          ended = true;
          h.onSilence();
        }
      }
    },
    get voicedMs() {
      return speaking ? voiced : 0;
    },
    get threshold() {
      return threshold;
    },
  };
}

/** Mic for one turn at a time (opened in startCapture, fully released in stopCapture). */
export function createCapture() {
  let stream: MediaStream | null = null;
  let rec: MediaRecorder | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let timer: number | null = null;
  let chunks: Blob[] = [];
  let detector: ReturnType<typeof createSilenceDetector> | null = null;
  let type = "";

  const release = () => {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
    try {
      source?.disconnect();
    } catch {
      /* ignore */
    }
    source = null;
    stream?.getTracks().forEach((tr) => tr.stop());
    stream = null;
  };

  async function startCapture(h: CaptureHandlers): Promise<void> {
    release();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    type = pickAudioType();
    chunks = [];
    rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
    rec.start(500);
    detector = createSilenceDetector(h);
    try {
      if (ctx) {
        void ctx.resume?.();
        source = ctx.createMediaStreamSource(stream);
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        source.connect(an);
        const buf = new Float32Array(an.fftSize);
        timer = window.setInterval(() => {
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          detector?.feed(rms);
          h.onLevel?.(Math.min(1, rms / 0.25));
        }, METER.tickMs);
      }
    } catch {
      // No level meter on this browser: the user taps ✓ to send (the loop still works).
    }
    // Without a meter we can't tell speech from silence, so assume the user is talking.
    if (!timer) h.onSpeech();
  }

  async function stopCapture(): Promise<CaptureResult> {
    const r = rec;
    rec = null;
    const voicedMs = detector ? (timer ? detector.voicedMs : 1) : 0;
    detector = null;
    if (!r) {
      release();
      return { blob: null, voicedMs: 0 };
    }
    const blob = await new Promise<Blob | null>((resolve) => {
      const finish = () => resolve(chunks.length ? new Blob(chunks, { type: r.mimeType || type || "audio/webm" }) : null);
      if (r.state === "inactive") return finish();
      r.onstop = finish;
      try {
        r.stop();
      } catch {
        finish();
      }
    });
    release();
    return { blob, voicedMs };
  }

  return { startCapture, stopCapture };
}

// ---------- speaking ----------
let speakRun = 0;

export function cancelVoiceSpeech() {
  speakRun++;
  try {
    synth()?.cancel();
  } catch {
    /* ignore */
  }
}

/**
 * Says a reply with the device voice (same cleaning + voice choice as 🔊). Long replies: the first sentences,
 * then `restNote`. Resolves when finished; "cancelled" when Stop / barge-in cut it off.
 */
export function speakVoiceReply(reply: string, uiLang: string, restNote: string): Promise<SpeakOutcome> {
  const s = synth();
  if (!s || typeof SpeechSynthesisUtterance === "undefined") return Promise.resolve("noVoice");
  const plan = speechPlan(reply, uiLang);
  if (!plan.clean) return Promise.resolve("done");
  if (plan.lang === "other") return Promise.resolve("noVoice");
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = s.getVoices() || [];
  } catch {
    voices = [];
  }
  const voice = pickVoice(voices, plan.lang);
  if (!voice && voices.length) return Promise.resolve("noVoice");
  const chunks = splitForSpeech(voiceSpeakText(plan.clean, restNote));
  stopReadAloud();
  try {
    s.cancel();
  } catch {
    /* ignore */
  }
  const my = ++speakRun;
  return new Promise<SpeakOutcome>((resolve) => {
    let settled = false;
    let safety: ReturnType<typeof setTimeout> | null = null;
    const done = (o: SpeakOutcome) => {
      if (settled) return;
      settled = true;
      if (safety) clearTimeout(safety);
      resolve(my === speakRun ? o : "cancelled");
    };
    // Some browsers never fire `end` (Chrome after a long pause, iOS when the screen locks): don't hang the loop.
    const total = chunks.join(" ").length;
    safety = setTimeout(() => done("done"), total * 110 + 6000);
    chunks.forEach((text, i) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voice?.lang || SPEECH_BCP47[plan.lang as Exclude<SpeechLang, "other">];
      try {
        if (voice) u.voice = voice;
      } catch {
        /* odd voice object: let the browser pick by language */
      }
      u.rate = 1;
      if (i === chunks.length - 1) u.onend = () => done("done");
      u.onerror = (e: any) => {
        const err = String(e?.error || "");
        done(err === "interrupted" || err === "canceled" ? "cancelled" : "failed");
      };
      try {
        s.speak(u);
      } catch {
        done("failed");
      }
    });
    try {
      if (s.paused) s.resume();
    } catch {
      /* ignore */
    }
  });
}
