import type { Shape } from "../types";
import type en from "../en/planner";

const planner: Shape<typeof en> = {
  prioNone: "Без приоритет",
  prioLow: "Нисък",
  prioMedium: "Среден",
  prioHigh: "Висок",
  repeatNone: "Не се повтаря",
  repeatDaily: "Всеки ден",
  repeatWeekly: "Всяка седмица",
  repeatMonthly: "Всеки месец",
  repeatYearly: "Всяка година",
  dueTodayOverdue: "Днес{time} · просрочено",
  daysOverdue: { one: "{n} ден просрочено", other: "{n} дни просрочено" },
  dueToday: "Днес{time}",
  dueTomorrow: "Утре{time}",
  deleteFailed: "Не успях да го изтрия.",
};

export default planner;
