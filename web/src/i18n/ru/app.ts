import type { Shape } from "../types";
import type en from "../en/app";

const app: Shape<typeof en> = {
  loadFailed: "Rosen не загрузился. Проверь подключение и обнови страницу.",
  almostThere: "Почти готово",
  notConfigured: "Настройки Rosen ещё не заполнены в Cloudflare (ключи Firebase + Groq).",
  guestName: "Гость",
  banned: "🚫 Аккаунт заблокирован",
  suspended: "⏸️ Аккаунт приостановлен",
  reason: "Причина:",
  suspendedUntil: "Приостановлен до {until}",
  updateLogTitle: "📜 Обновления",
  updateLogSubtitle: "Что нового в Rosen",
  pastUpdates: "🟢 ROSEN AI — ПРОШЛЫЕ ОБНОВЛЕНИЯ",
};

export default app;
