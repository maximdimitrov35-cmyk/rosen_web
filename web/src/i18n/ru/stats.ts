import type { Shape } from "../types";
import type en from "../en/stats";

const stats: Shape<typeof en> = {
  open: "Статистика за сегодня",
  button: "Статистика",
  title: "Статистика за сегодня",
  day: "{date} · время Нью-Йорка",
  refresh: "↻ Обновить",
  refreshing: "Обновляю…",
  loadFailed: "Не удалось загрузить статистику. Попробуй ↻ Обновить.",
  messages: "Отправлено сообщений",
  groqTokens: "Использовано токенов Groq",
  groqCalls: { one: "{n} запрос к Groq", few: "{n} запроса к Groq", many: "{n} запросов к Groq", other: "{n} запроса к Groq" },
  groqShare: "{pct}% из ~{allowance} в день",
  activeUsers: "Активные пользователи",
  signups: "Новые регистрации",
  guestSessions: "Начато гостевых сессий",
  searches: "Поиски в интернете",
  images: "Создано картинок",
  automationRuns: "Запуски автоматизаций",
  emails: "Отправлено писем",
  appMessages: "Отправлено в Discord / Telegram",
  routerChecks: "Проверки автопоиска",
  routerSub: "{yes} отправлено в поиск · {tokens} токенов (отдельно ~200K в день)",
  proUsers: "Pro-пользователи сейчас",
  proSplit: "💳 Stripe {stripe} · 🛡️ Админ {admin}",
  proExpired: { one: "+{n} ещё отмечен как Pro, но истёк", few: "+{n} ещё отмечены как Pro, но истекли", many: "+{n} ещё отмечены как Pro, но истекли", other: "+{n} ещё отмечены как Pro, но истекли" },
  proCapped: "Проверены только первые {n} Pro-пользователей.",
  since: "Подсчёт начался {date}; некоторые числа включают только активность с этого дня.",
};

export default stats;
