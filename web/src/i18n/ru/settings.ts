import type { Shape } from "../types";
import type en from "../en/settings";

const settings: Shape<typeof en> = {
  title: "Настройки",
  open: "Настройки",
  language: "Язык",
  languageHint: "Меню, кнопки и страницы. Росен всё равно отвечает на том языке, на котором ты пишешь.",
  theme: "Тема",
  light: "Светлая",
  dark: "Тёмная",
  device: "Устройство",
  deviceHint: "«Устройство» повторяет настройку твоего телефона или компьютера.",
  savedAccount: "Сохранено в твоём аккаунте.",
  savedDevice: "Сохранено на этом устройстве.",
  saveFailed: "Не удалось сохранить в аккаунте. На этом устройстве всё равно работает.",
  // 🔀 AI provider mix (19 Dec 2026) — not native-checked
  aiPrivacy: "🔏 Ответы пишут ИИ-модели Google (Gemini) и Groq. На бесплатном тарифе Google может использовать то, что ты отправляешь, для улучшения своих продуктов (за пределами ЕС/ЕЭЗ, Великобритании и Швейцарии). Росен никогда не отправляет твои Финансы и Личные заметки.",
};

export default settings;
