import { p } from "../types";
void p;

const settings = {
  title: "Settings",
  open: "Settings",
  language: "Language",
  languageHint: "Menus, buttons and pages. Росен still replies in whatever language you write in.",
  theme: "Theme",
  light: "Light",
  dark: "Dark",
  device: "Device",
  deviceHint: "Device follows your phone or computer setting.",
  savedAccount: "Saved to your account.",
  savedDevice: "Saved on this device.",
  saveFailed: "Couldn't save to your account. It still works on this device.",
  // 🔀 AI provider mix (19 Dec 2026)
  aiPrivacy: "🔏 Replies are written by AI models from Google (Gemini) and Groq. On Google's free tier, Google may use what you send to improve its products (outside the EU/EEA, UK and Switzerland). Росен never sends your Finances or Private notes.",
} as const;

export default settings;
