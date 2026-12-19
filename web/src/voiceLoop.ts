// 🎙️ Hands-free voice (Canvas plan Phase 2): the talk → Rosen answers aloud → listen again loop.
//
// This file is the pure state machine. It knows nothing about the browser: the mic, Whisper, sending a chat
// message and the device voice are all handed in as `VoiceDeps`, so the same machine can be tested in Node and
// reused in Phase 3 (voice edits the open Canvas) with a different `send`.
//
//   off → listening → transcribing → thinking → speaking → listening → …
//
// - Stop works in every state (and cancels whatever is in flight: recording, Whisper, the reply, the voice).
// - The mic is only ever open in `listening`. It is released before Rosen speaks, so Rosen never hears itself.
// - Tap while listening = "I'm done, send it" (fallback when silence detection doesn't fire).
// - Tap while speaking = barge-in: stop talking and listen.
// - A turn with no speech (or only a Whisper silence hallucination like "Thank you.") is skipped, never sent.
//   Two empty turns in a row (about half a minute of nothing) turn voice off by itself.
// - Recordings are only kept in memory for the one Whisper call and never stored.

export type VoicePhase = "off" | "listening" | "transcribing" | "thinking" | "speaking";

/** Why the loop stopped by itself (shown once in the voice bar / composer). */
export type VoiceStopReason = "user" | "idle" | "rateLimited" | "micDenied" | "micMissing" | "error" | "turnCap" | "hidden";

export interface VoiceState {
  phase: VoicePhase;
  /** Last thing the user said (shown under the bar). */
  heard: string;
  /** Mic level 0..1 while listening (for the little meter). */
  level: number;
  /** A short note to show (i18n key + optional text from the server). */
  note: { key: VoiceNoteKey; text?: string } | null;
  stopReason: VoiceStopReason | null;
  /** Consecutive turns with nothing said. */
  emptyTurns: number;
  /** Turns sent this session. */
  turns: number;
}

export type VoiceNoteKey =
  | "voice.noteEmpty"
  | "voice.noteIdle"
  | "voice.noteRate"
  | "voice.noteMicDenied"
  | "voice.noteMicMissing"
  | "voice.noteError"
  | "voice.noteNoVoice"
  | "voice.noteTurnCap"
  | "voice.noteTooLong";

/** What one recorded turn gave back. */
export interface CaptureResult {
  blob: Blob | null;
  /** Milliseconds the level meter judged to be speech. 0 = nobody spoke. */
  voicedMs: number;
}

export interface CaptureHandlers {
  /** The user started talking (cancels the "nobody is talking" timer). */
  onSpeech: () => void;
  /** The user stopped talking for a moment: end the turn. */
  onSilence: () => void;
  onLevel?: (level: number) => void;
}

export interface SendResult {
  ok: boolean;
  /** Rosen's full reply (raw, with blocks/Markdown). Empty for picture replies. */
  text?: string;
  image?: boolean;
  /** The server said too many requests. */
  rateLimited?: boolean;
  /** The user/loop stopped the reply. */
  aborted?: boolean;
  /** 🎙️🖼️ Phase 3: say the reply, then turn voice off (e.g. "make flashcards from this" opens Study Hub). */
  endAfterSpeak?: boolean;
  /** The chat message id of Rosen's reply (so voice can mark its Canvas card as applied). */
  replyId?: string;
}

export type SpeakOutcome = "done" | "noVoice" | "failed" | "cancelled";

export interface VoiceDeps {
  /** Opens the mic and starts recording one turn. Throws {name:"NotAllowedError"} etc. when the mic can't open. */
  startCapture(h: CaptureHandlers): Promise<void>;
  /** Stops recording and closes the mic. Safe to call when nothing is recording (returns an empty result). */
  stopCapture(): Promise<CaptureResult>;
  transcribe(audio: Blob): Promise<string>;
  send(text: string): Promise<SendResult>;
  /** Speaks a reply; resolves when it finished or was cancelled. */
  speak(reply: string): Promise<SpeakOutcome>;
  cancelSpeech(): void;
  /** Stops the reply that is streaming (Stop pressed while thinking). */
  abortSend(): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export const VOICE_LIMITS = {
  /** Nobody spoke for this long after listening started → empty turn. */
  noSpeechMs: 15_000,
  /** Two empty turns in a row → voice turns itself off. */
  maxEmptyTurns: 2,
  /** A single turn can't be longer than this (then it's sent anyway). */
  maxTurnMs: 60_000,
  /** Never call Whisper more often than this, whatever the timers do. */
  minTranscribeGapMs: 1_500,
  /** Hard stop after this many turns in one session (tap 🎙️ again to carry on). */
  maxTurns: 60,
  /** Less voiced audio than this and a "Thank you."-style transcript is treated as silence. */
  hallucinationVoicedMs: 900,
} as const;

// Whisper's well-known inventions on silence/noise (lower-case, punctuation stripped), en/bg/fr/ru.
const HALLUCINATIONS = new Set(
  [
    "thank you",
    "thank you so much",
    "thanks for watching",
    "thank you for watching",
    "thanks for watching and see you next time",
    "please subscribe",
    "subscribe",
    "you",
    "bye",
    "bye bye",
    "okay",
    "so",
    "the end",
    "uh",
    "um",
    "hmm",
    "music",
    "applause",
    "silence",
    "merci",
    "merci beaucoup",
    "merci davoir regardé",
    "sous titrage st 501",
    "sous titres réalisés par la communauté damaraorg",
    "благодаря",
    "благодаря за гледането",
    "абонирайте се",
    "спасибо",
    "спасибо за просмотр",
    "продолжение следует",
    "субтитры сделал dimatorzok",
    "субтитры создавал dimatorzok",
    "редактор субтитров асемкин корректор аегоров",
  ].map((s) => s.normalize("NFC")),
);

/** Lower-case, no punctuation, single spaces. */
export function normalizeHeard(text: string): string {
  return String(text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when a transcript should not be sent: no letters at all, or a known Whisper silence invention that came
 * from very little actual speech (so a real "thank you" said clearly still goes through).
 */
export function isEmptyTranscript(text: string, voicedMs: number): boolean {
  const n = normalizeHeard(text);
  if (!n || !/\p{L}/u.test(n)) return true;
  if (/^(\[.*\]|\(.*\))$/.test(String(text).trim())) return true; // "[Music]", "(silence)"
  return HALLUCINATIONS.has(n) && voicedMs < VOICE_LIMITS.hallucinationVoicedMs;
}

const initial = (): VoiceState => ({ phase: "off", heard: "", level: 0, note: null, stopReason: null, emptyTurns: 0, turns: 0 });

export class VoiceLoop {
  private s: VoiceState = initial();
  private listeners = new Set<() => void>();
  /** Bumps on every stop / phase change that must invalidate in-flight async work. */
  private gen = 0;
  private noSpeechTimer: unknown = null;
  private maxTurnTimer: unknown = null;
  private heardSpeech = false;
  private lastTranscribeAt = -Infinity;
  private finishing = false;

  constructor(private deps: VoiceDeps) {}

  get state(): VoiceState {
    return this.s;
  }
  get active(): boolean {
    return this.s.phase !== "off";
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getState = () => this.s;

  private set(patch: Partial<VoiceState>) {
    this.s = { ...this.s, ...patch };
    this.listeners.forEach((l) => l());
  }

  private clearTimers() {
    if (this.noSpeechTimer !== null) this.deps.clearTimer(this.noSpeechTimer);
    if (this.maxTurnTimer !== null) this.deps.clearTimer(this.maxTurnTimer);
    this.noSpeechTimer = this.maxTurnTimer = null;
  }

  /** Turns voice on. Call from the user's tap (the caller unlocks the device voice inside the same tap). */
  async start(): Promise<void> {
    if (this.active) return;
    this.s = { ...initial() };
    await this.listen();
  }

  /** Turns voice off from any state. `reason` other than "user" leaves a note explaining why. */
  stop(reason: VoiceStopReason = "user", note: VoiceState["note"] = null): void {
    if (!this.active) return;
    const was = this.s.phase;
    this.gen++;
    this.clearTimers();
    this.finishing = false;
    if (was === "listening") void this.deps.stopCapture().catch(() => undefined);
    if (was === "thinking") this.deps.abortSend();
    if (was === "speaking") this.deps.cancelSpeech();
    this.set({ phase: "off", level: 0, stopReason: reason, note });
  }

  /**
   * The big button in the bar: listening → send this turn now; speaking → interrupt and listen;
   * other states do nothing (Stop is the way out of those).
   */
  tap(): void {
    if (this.s.phase === "listening") void this.finishTurn();
    else if (this.s.phase === "speaking") this.bargeIn();
  }

  /** Tap while Rosen is talking: stop the voice and listen straight away. */
  bargeIn(): void {
    if (this.s.phase !== "speaking") return;
    this.gen++;
    this.deps.cancelSpeech();
    void this.listen();
  }

  private async listen(): Promise<void> {
    const my = ++this.gen;
    this.heardSpeech = false;
    this.finishing = false;
    this.set({ phase: "listening", level: 0 });
    try {
      await this.deps.startCapture({
        onSpeech: () => {
          if (my !== this.gen) return;
          this.heardSpeech = true;
          if (this.noSpeechTimer !== null) this.deps.clearTimer(this.noSpeechTimer);
          this.noSpeechTimer = null;
        },
        onSilence: () => {
          if (my === this.gen && this.heardSpeech) void this.finishTurn();
        },
        onLevel: (level) => {
          if (my === this.gen && this.s.phase === "listening") this.set({ level });
        },
      });
    } catch (e: any) {
      if (my !== this.gen) return;
      const denied = e?.name === "NotAllowedError" || e?.name === "SecurityError";
      this.stop(denied ? "micDenied" : "micMissing", { key: denied ? "voice.noteMicDenied" : "voice.noteMicMissing" });
      return;
    }
    if (my !== this.gen) {
      // Stopped while the mic was opening: close it again.
      void this.deps.stopCapture().catch(() => undefined);
      return;
    }
    this.clearTimers();
    this.noSpeechTimer = this.deps.setTimer(() => {
      if (my === this.gen && !this.heardSpeech) void this.finishTurn();
    }, VOICE_LIMITS.noSpeechMs);
    this.maxTurnTimer = this.deps.setTimer(() => {
      if (my === this.gen) void this.finishTurn();
    }, VOICE_LIMITS.maxTurnMs);
  }

  /** Ends the current listening turn: transcribe → send → speak (or skip an empty turn). */
  async finishTurn(): Promise<void> {
    if (this.s.phase !== "listening" || this.finishing) return;
    this.finishing = true;
    this.clearTimers();
    const my = ++this.gen;
    let cap: CaptureResult;
    try {
      cap = await this.deps.stopCapture();
    } catch {
      cap = { blob: null, voicedMs: 0 };
    }
    if (my !== this.gen) return;
    this.finishing = false;
    if (!cap.blob || cap.voicedMs <= 0 || cap.blob.size < 200) return this.emptyTurn(my);

    // Never hammer Whisper: wait out the minimum gap (only matters if turns end very fast).
    const wait = this.lastTranscribeAt + VOICE_LIMITS.minTranscribeGapMs - this.deps.now();
    this.set({ phase: "transcribing", level: 0 });
    if (wait > 0) {
      await new Promise<void>((r) => this.deps.setTimer(r, wait));
      if (my !== this.gen) return;
    }
    this.lastTranscribeAt = this.deps.now();
    let heard: string;
    try {
      heard = (await this.deps.transcribe(cap.blob)).trim();
    } catch (e: any) {
      if (my !== this.gen) return;
      if (e?.status === 429) return this.stop("rateLimited", { key: "voice.noteRate", text: e?.message });
      if (e?.status === 413) return this.stop("error", { key: "voice.noteTooLong" });
      // "Rosen didn't catch any words" (400) is just another empty turn.
      if (e?.status === 400) return this.emptyTurn(my);
      return this.stop("error", { key: "voice.noteError", text: e?.message });
    }
    if (my !== this.gen) return;
    if (isEmptyTranscript(heard, cap.voicedMs)) return this.emptyTurn(my);

    const turns = this.s.turns + 1;
    this.set({ phase: "thinking", heard, emptyTurns: 0, turns, note: null });
    let res: SendResult;
    try {
      res = await this.deps.send(heard);
    } catch {
      res = { ok: false };
    }
    if (my !== this.gen) return;
    if (!res.ok) {
      if (res.aborted) return this.stop("user");
      if (res.rateLimited) return this.stop("rateLimited", { key: "voice.noteRate" });
      return this.stop("error", { key: "voice.noteError" });
    }

    this.set({ phase: "speaking" });
    let outcome: SpeakOutcome = "done";
    if (res.text && !res.image) {
      try {
        outcome = await this.deps.speak(res.text);
      } catch {
        outcome = "failed";
      }
    }
    if (my !== this.gen) return; // stopped or barged in meanwhile
    if (outcome === "noVoice" || outcome === "failed") this.set({ note: { key: "voice.noteNoVoice" } });
    if (res.endAfterSpeak) return this.stop("user");
    if (turns >= VOICE_LIMITS.maxTurns) return this.stop("turnCap", { key: "voice.noteTurnCap" });
    await this.listen();
  }

  private async emptyTurn(my: number): Promise<void> {
    if (my !== this.gen) return;
    const emptyTurns = this.s.emptyTurns + 1;
    if (emptyTurns >= VOICE_LIMITS.maxEmptyTurns) return this.stop("idle", { key: "voice.noteIdle" });
    this.set({ emptyTurns, note: { key: "voice.noteEmpty" } });
    await this.listen();
  }
}

// ---------- what gets spoken ----------

/** Replies longer than this (after cleaning) are spoken only up to the first sentences that fit. */
export const VOICE_SPEAK_MAX = 450;

/**
 * Picks the part of a cleaned reply to say out loud: everything when it is short, otherwise whole sentences up to
 * `max` characters, followed by `restNote` ("The rest is on screen.").
 */
export function voiceSpeakText(clean: string, restNote: string, max: number = VOICE_SPEAK_MAX): string {
  const text = String(clean || "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const sentences = text.match(/[^.!?…]+[.!?…]+["')\]»“”]*\s*|[^.!?…]+$/g) || [text];
  let out = "";
  for (const s of sentences) {
    if (out && (out + s).length > max) break;
    out += s;
  }
  if (out.length > max) {
    const cut = out.slice(0, max);
    const sp = cut.lastIndexOf(" ");
    out = (sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, "") + "…";
  }
  return `${out.trim()} ${restNote}`.trim();
}
