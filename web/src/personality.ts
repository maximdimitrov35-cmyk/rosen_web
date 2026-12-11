import { t } from "./i18n";
import { getPro } from "./pro";

/** 4.2w Custom Personalities (browser side). The server re-checks everything. */
export const PERSONALITY_IDS = ["classic", "friendly", "professional", "funny", "tutor", "short", "custom"] as const;
export type PersonalityId = (typeof PERSONALITY_IDS)[number];
export type PresetId = Exclude<PersonalityId, "custom">;
export const CUSTOM_MAX = 500;
export const isPersonalityId = (v: unknown): v is PersonalityId =>
  typeof v === "string" && (PERSONALITY_IDS as readonly string[]).includes(v);
export const isPresetId = (v: unknown): v is PresetId => isPersonalityId(v) && v !== "custom";

export const PERSONALITY_ICONS: Record<PersonalityId, string> = {
  classic: "😊",
  friendly: "🤝",
  professional: "💼",
  funny: "😏",
  tutor: "🎓",
  short: "⚡",
  custom: "✍️",
};
/** Translated name / one-line description (call at render time, never at module top level). */
export const personalityName = (id: PersonalityId) => t(`personality.${id}`);
export const personalityDesc = (id: PersonalityId) => t(`personality.${id}Desc`);

export interface PersonalityState {
  id: PersonalityId;
  custom: string;
}
export const GUEST_PERSONALITY_KEY = "rosen_personality";

let state: PersonalityState = { id: "classic", custom: "" };
const listeners = new Set<(s: PersonalityState) => void>();
const emit = () => listeners.forEach((f) => f(state));

export const getPersonality = () => state;
export function onPersonalityChange(f: (s: PersonalityState) => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

type Saver = (change: { personality?: PersonalityId; personalityCustom?: string }) => Promise<unknown>;
let saver: Saver | null = null;
/** Signed in: App registers the account saver. null = guest/signed out (this browser only, presets only). */
export function setPersonalitySaver(f: Saver | null) {
  saver = f;
}
export const canUseCustom = () => saver !== null;
/** 4.3w: ✍️ Custom works only with Rosen Pro (the saved text is kept either way). */
export const customActive = () => saver !== null && getPro();

/** Guests / signed out: the preset saved in this browser (custom isn't available without an account). */
export function readGuestPersonality(): PresetId {
  try {
    const v = localStorage.getItem(GUEST_PERSONALITY_KEY);
    return isPresetId(v) ? v : "classic";
  } catch {
    return "classic";
  }
}
export function loadGuestPersonality() {
  state = { id: readGuestPersonality(), custom: "" };
  emit();
}

/** Signed in: the account's saved default + custom text (from /api/me). */
export function adoptAccountPersonality(s: { personality?: string; personalityCustom?: string } | undefined | null) {
  const custom = typeof s?.personalityCustom === "string" ? s.personalityCustom : "";
  let id: PersonalityId = isPersonalityId(s?.personality) ? s!.personality as PersonalityId : "classic";
  if (id === "custom" && !custom) id = "classic";
  state = { id, custom };
  emit();
}

/** Settings changed the account default and/or the custom text. Applies now, then saves. */
export async function updatePersonality(change: { id?: PersonalityId; custom?: string }): Promise<{ saved: boolean }> {
  const prev = state;
  const next: PersonalityState = { ...state };
  if (change.custom !== undefined) next.custom = change.custom.replace(/\s+/g, " ").trim().slice(0, CUSTOM_MAX);
  if (change.id && isPersonalityId(change.id)) next.id = change.id;
  if (!saver) {
    // Guests: presets only, kept in this browser.
    if (!isPresetId(next.id)) return { saved: false };
    state = { id: next.id, custom: "" };
    emit();
    try {
      localStorage.setItem(GUEST_PERSONALITY_KEY, next.id);
    } catch {
      /* private mode: still applies for this visit */
    }
    return { saved: false };
  }
  state = next;
  emit();
  const body: { personality?: PersonalityId; personalityCustom?: string } = {};
  if (change.id) body.personality = next.id;
  if (change.custom !== undefined) body.personalityCustom = next.custom;
  try {
    await saver(body);
  } catch (e) {
    state = prev;
    emit();
    throw e;
  }
  return { saved: true };
}

/** What a chat actually uses: its own choice, else the account default ("custom" without text → classic). */
export function effectivePersonality(chatOverride: unknown, s: PersonalityState = state, pro = getPro()): PersonalityId {
  const pick = isPersonalityId(chatOverride) ? chatOverride : s.id;
  // 4.3w: without Rosen Pro a saved custom personality is kept but not used (Classic instead), like the server.
  return pick === "custom" && (!s.custom || !pro) ? "classic" : pick;
}
