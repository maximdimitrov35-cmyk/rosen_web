// 🎙️ Hands-free voice bar: replaces the composer while voice is on. Purely visual: the loop lives in
// src/voiceLoop.ts and ChatApp wires it up.
import { useT } from "./i18n";
import type { VoicePhase, VoiceState } from "./voiceLoop";

const ICON: Record<Exclude<VoicePhase, "off">, string> = {
  listening: "🎙️",
  transcribing: "✍️",
  thinking: "💭",
  speaking: "🔊",
};

export function VoiceBar({ state, onTap, onStop }: { state: VoiceState; onTap: () => void; onStop: () => void }) {
  const { t } = useT();
  const phase = state.phase === "off" ? "listening" : state.phase;
  const label = t(`voice.${phase}` as const);
  const hint = t(`voice.hint_${phase}` as const);
  const bars = [0.55, 0.85, 1, 0.85, 0.55];
  return (
    <div className={`voice-bar ${phase}`} role="region" aria-label={t("voice.barLabel")}>
      <div className="voice-main">
        <button
          type="button"
          className="voice-orb"
          onClick={onTap}
          disabled={phase === "transcribing" || phase === "thinking"}
          aria-label={phase === "listening" ? t("voice.sendNow") : phase === "speaking" ? t("voice.interrupt") : label}
          title={phase === "listening" ? t("voice.sendNow") : phase === "speaking" ? t("voice.interrupt") : label}
        >
          <span className="voice-orb-icon" aria-hidden="true">{ICON[phase]}</span>
          {phase === "listening" && (
            <span className="voice-meter" aria-hidden="true">
              {bars.map((b, i) => (
                <i key={i} style={{ height: `${Math.round(6 + Math.min(1, state.level * 2.2) * b * 22)}px` }} />
              ))}
            </span>
          )}
          {(phase === "transcribing" || phase === "thinking") && <span className="spinner tiny" aria-hidden="true" />}
        </button>
        <div className="voice-text">
          <div className="voice-status" role="status" aria-live="polite">{label}</div>
          <div className="voice-hint">{hint}</div>
          {state.heard && phase !== "listening" && (
            <div className="voice-heard" title={state.heard}>
              <span className="voice-heard-you">{t("voice.you")}</span> {state.heard}
            </div>
          )}
          {state.note && <div className="voice-note-line">{state.note.text && state.note.key === "voice.noteRate" ? state.note.text : t(state.note.key)}</div>}
        </div>
        <button type="button" className="voice-stop" onClick={onStop} aria-label={t("voice.stop")} title={t("voice.stop")}>
          <span className="stop-square" aria-hidden="true" />
          <span className="voice-stop-text">{t("voice.stopShort")}</span>
        </button>
      </div>
    </div>
  );
}

/** The big 🎙️ hands-free button in the composer (next to the normal mic). */
export function HandsFreeButton({ onStart, disabled }: { onStart: () => void; disabled?: boolean }) {
  const { t } = useT();
  return (
    <button type="button" className="handsfree-btn" onClick={onStart} disabled={disabled} aria-label={t("voice.start")} title={t("voice.startTitle")}>
      <span aria-hidden="true">🎙️</span>
      <span className="handsfree-text">{t("voice.talk")}</span>
    </button>
  );
}
