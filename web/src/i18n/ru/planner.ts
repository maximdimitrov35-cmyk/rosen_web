import type { Shape } from "../types";
import type en from "../en/planner";

const planner: Shape<typeof en> = {
  prioNone: "Без приоритета",
  prioLow: "Низкий",
  prioMedium: "Средний",
  prioHigh: "Высокий",
  repeatNone: "Не повторяется",
  repeatDaily: "Каждый день",
  repeatWeekly: "Каждую неделю",
  repeatMonthly: "Каждый месяц",
  repeatYearly: "Каждый год",
  dueTodayOverdue: "Сегодня{time} · просрочено",
  daysOverdue: { one: "Просрочено на {n} день", few: "Просрочено на {n} дня", many: "Просрочено на {n} дней", other: "Просрочено на {n} дня" },
  dueToday: "Сегодня{time}",
  dueTomorrow: "Завтра{time}",
  deleteFailed: "Не получилось удалить.",
};

export default planner;
