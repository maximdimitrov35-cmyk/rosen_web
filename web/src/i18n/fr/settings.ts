import type { Shape } from "../types";
import type en from "../en/settings";

const settings: Shape<typeof en> = {
  title: "Paramètres",
  open: "Paramètres",
  language: "Langue",
  languageHint: "Menus, boutons et pages. Росен répond toujours dans la langue dans laquelle tu écris.",
  theme: "Thème",
  light: "Clair",
  dark: "Sombre",
  device: "Appareil",
  deviceHint: "« Appareil » suit le réglage de ton téléphone ou ordinateur.",
  savedAccount: "Enregistré dans ton compte.",
  savedDevice: "Enregistré sur cet appareil.",
  saveFailed: "Impossible d'enregistrer dans ton compte. Ça marche quand même sur cet appareil.",
  // 🔀 AI provider mix (19 Dec 2026) — not native-checked
  aiPrivacy: "🔏 Les réponses sont écrites par des modèles d'IA de Google (Gemini) et de Groq. Avec l'offre gratuite de Google, Google peut utiliser ce que tu envoies pour améliorer ses produits (hors UE/EEE, Royaume-Uni et Suisse). Росен n'envoie jamais tes Finances ni tes notes privées.",
};

export default settings;
