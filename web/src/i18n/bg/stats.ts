import type { Shape } from "../types";
import type en from "../en/stats";

const stats: Shape<typeof en> = {
  open: "Статистика за днес",
  button: "Статистика",
  title: "Статистика за днес",
  day: "{date} · нюйоркско време",
  refresh: "↻ Обнови",
  refreshing: "Обновяване…",
  loadFailed: "Статистиката за днес не се зареди. Пробвай ↻ Обнови.",
  messages: "Изпратени съобщения",
  groqTokens: "Използвани Groq токени",
  groqCalls: { one: "{n} заявка към Groq", other: "{n} заявки към Groq" },
  groqShare: "{pct}% от ~{allowance} на ден",
  activeUsers: "Активни потребители",
  signups: "Нови регистрации",
  guestSessions: "Започнати сесии като гост",
  searches: "Търсения в мрежата",
  images: "Създадени картинки",
  automationRuns: "Пуснати автоматизации",
  emails: "Изпратени имейли",
  appMessages: "Изпратени към Discord / Telegram",
  routerChecks: "Проверки за автоматично търсене",
  routerSub: "{yes} пратени към търсене · {tokens} токена (отделни ~200K на ден)",
  proUsers: "Pro потребители в момента",
  proSplit: "💳 Stripe {stripe} · 🛡️ Админ {admin}",
  proExpired: { one: "+{n} още е с Pro, но е изтекъл", other: "+{n} още са с Pro, но им е изтекъл" },
  proCapped: "Проверени са само първите {n} Pro потребители.",
  since: "Броенето започна на {date}; някои числа включват само активност оттогава.",
};

export default stats;
