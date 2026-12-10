import { p } from "../types";
void p;

/** Shared Tasks/Calendar helpers (src/planner.ts). */
const planner = {
  prioNone: "No priority",
  prioLow: "Low",
  prioMedium: "Medium",
  prioHigh: "High",
  repeatNone: "Doesn't repeat",
  repeatDaily: "Every day",
  repeatWeekly: "Every week",
  repeatMonthly: "Every month",
  repeatYearly: "Every year",
  dueTodayOverdue: "Today{time} · overdue",
  daysOverdue: p({ one: "{n} day overdue", other: "{n} days overdue" }),
  dueToday: "Today{time}",
  dueTomorrow: "Tomorrow{time}",
  deleteFailed: "Couldn't delete that.",
} as const;

export default planner;
