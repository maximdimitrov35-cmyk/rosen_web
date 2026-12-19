// Not native-checked (written by Мармаладчо).
import type { Shape } from "../types";
import type en from "../en/voice";

const voice: Shape<typeof en> = {
  talk: "Parler",
  start: "Parler mains libres",
  startTitle: "Mains libres : tu parles, Rosen répond à voix haute, puis écoute à nouveau",
  barLabel: "Voix mains libres",
  listening: "J'écoute…",
  transcribing: "Je note tes mots…",
  thinking: "Rosen réfléchit…",
  speaking: "Rosen parle…",
  hint_listening: "Parle, puis fais une pause. Ou touche le micro pour envoyer.",
  hint_transcribing: "Un instant.",
  hint_thinking: "La réponse sera lue à voix haute.",
  hint_speaking: "Touche pour interrompre et parler.",
  sendNow: "Envoyer ce que j'ai dit",
  interrupt: "Interrompre et parler",
  stop: "Désactiver la voix mains libres",
  stopShort: "Stop",
  you: "Toi :",
  restOnScreen: "La suite est à l'écran.",
  noteEmpty: "Je n'ai rien entendu. J'écoute toujours.",
  noteIdle: "Voix désactivée après un moment de silence. Touche 🎙️ pour reparler.",
  noteRate: "😮‍💨 Rosen reprend son souffle. Voix désactivée pour l'instant ; réessaie dans une minute.",
  noteMicDenied: "Rosen ne peut pas utiliser le micro. Autorise-le dans les réglages du navigateur et réessaie.",
  noteMicMissing: "Aucun micro trouvé sur cet appareil.",
  noteError: "Un problème est survenu, la voix est désactivée. Touche 🎙️ pour réessayer.",
  noteNoVoice: "Ton appareil n'a pas de voix pour cette langue : la réponse est seulement à l'écran.",
  noteTurnCap: "Longue conversation ! Voix désactivée. Touche 🎙️ pour continuer.",
  noteTooLong: "C'était trop long à écouter. Touche 🎙️ et parle par petits morceaux.",
};
export default voice;
