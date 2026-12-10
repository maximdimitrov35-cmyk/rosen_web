import type { Shape } from "../types";
import type en from "../en/planner";

const planner: Shape<typeof en> = {
  prioNone: "Sans priorité",
  prioLow: "Basse",
  prioMedium: "Moyenne",
  prioHigh: "Haute",
  repeatNone: "Ne se répète pas",
  repeatDaily: "Tous les jours",
  repeatWeekly: "Toutes les semaines",
  repeatMonthly: "Tous les mois",
  repeatYearly: "Tous les ans",
  dueTodayOverdue: "Aujourd’hui{time} · en retard",
  daysOverdue: { one: "{n} jour de retard", other: "{n} jours de retard" },
  dueToday: "Aujourd’hui{time}",
  dueTomorrow: "Demain{time}",
  deleteFailed: "Impossible de supprimer ça.",
};

export default planner;
