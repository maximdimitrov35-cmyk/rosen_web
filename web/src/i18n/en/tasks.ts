import { p } from "../types";
void p;

const tasks = {
  title: "✅ Tasks",
  openCount: p({ one: "{n} open", other: "{n} open" }),
  doneCount: p({ one: "{n} done", other: "{n} done" }),
  priority: "Priority",
  prioLowShort: "L",
  prioMediumShort: "M",
  prioHighShort: "H",
  filterAll: "All",
  filterHigh: "High",
  filterMedium: "Medium",
  filterLow: "Low",
  filterDated: "Has a due date",
  addPlaceholder: "Add a task… (Enter to save)",
  today: "Today",
  tomorrow: "Tomorrow",
  nextWeek: "Next week",
  dueDate: "Due date",
  dueTime: "Due time",
  clear: "clear",
  tzHint: "Times use your timezone: {tz}. No time = due by the end of that day.",
  searchPlaceholder: "Search tasks…",
  noMatch: "No tasks match that.",
  emptyAll: "Nothing on your plate. Add your first task above.",
  sectionOverdue: "Overdue",
  sectionToday: "Today",
  sectionUpcoming: "Upcoming",
  sectionNoDate: "No deadline",
  sectionCompleted: "Completed",
  noDeadline: "no deadline",
  markDone: "Mark as done",
  markNotDone: "Mark as not done",
  clickToEdit: "Click to edit",
  deleteTask: "Delete task",
  /** Undo toast. {noun} is what was deleted (other pages pass their own). */
  toastDeleted: "{noun} deleted:",
  taskDeleted: "Task deleted:",
} as const;

export default tasks;
