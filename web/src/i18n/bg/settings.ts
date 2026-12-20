import type { Shape } from "../types";
import type en from "../en/settings";

const settings: Shape<typeof en> = {
  title: "Настройки",
  open: "Настройки",
  language: "Език",
  languageHint: "Менюта, бутони и страници. Росен пак отговаря на езика, на който пишеш.",
  theme: "Тема",
  light: "Светла",
  dark: "Тъмна",
  device: "Устройство",
  deviceHint: "„Устройство“ следва настройката на телефона или компютъра ти.",
  savedAccount: "Запазено в профила ти.",
  savedDevice: "Запазено на това устройство.",
  saveFailed: "Не успях да запазя в профила ти. На това устройство пак работи.",
  // 🔀 AI provider mix (19 Dec 2026) — not native-checked
  aiPrivacy: "🔏 Отговорите се пишат от AI модели на Google (Gemini) и Groq. При безплатния план на Google, Google може да използва изпратеното от теб, за да подобрява продуктите си (извън ЕС/ЕИП, Обединеното кралство и Швейцария). Росен никога не изпраща твоите Финанси или Лични бележки.",
};

export default settings;
