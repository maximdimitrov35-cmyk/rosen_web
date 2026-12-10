import type { Shape } from "../types";
import type en from "../en/app";

const app: Shape<typeof en> = {
  loadFailed: "Rosen не можа да се зареди. Провери връзката и презареди.",
  almostThere: "Почти готово",
  notConfigured: "Настройките на Rosen още не са попълнени в Cloudflare (ключове за Firebase + Groq).",
  guestName: "Гост",
  banned: "🚫 Профилът е блокиран",
  suspended: "⏸️ Профилът е спрян",
  reason: "Причина:",
  suspendedUntil: "Спрян до {until}",
  updateLogTitle: "📜 Обновления",
  updateLogSubtitle: "Какво ново в Rosen",
  pastUpdates: "🟢 ROSEN AI — МИНАЛИ ОБНОВЛЕНИЯ",
};

export default app;
