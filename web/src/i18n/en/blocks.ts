import { p } from "../types";
void p;

/** App chrome of Rosen's interactive reply blocks (never the block content itself). */
const blocks = {
  building: "Building something interactive…",
  sortColumn: "Sort by this column",
  progress: "Progress",
  checklist: "Checklist",
  allDone: " · all done 🎉",
  checklistProgress: "Checklist progress",
  rightOf: "{score}/{answered} right",
  questions: p({ one: "{n} question", other: "{n} questions" }),
  quizProgress: "Quiz progress",
  correct: "Correct!",
  notQuite: "Not quite — it's {letter}.",
  score: "Score:",
  perfect: "🏆 Perfect!",
  niceWork: "💪 Nice work!",
  anotherLook: "📚 Worth another look.",
  tryAgain: "↺ Try again",
  lineChart: "Line chart",
  pieChart: "Pie chart",
  tapPoint: "Tap a point to see its value",
  backToStep1: "↺ back to step 1",
  addFailed: "Couldn't add it. Try again.",
  added: "✓ Added",
  signInTitle: "Create a free account to save tasks and events",
  signInToAdd: "Sign in to add",
  adding: "Adding…",
  noDeadline: "No deadline",
  priorityLow: "low priority",
  priorityMedium: "medium priority",
  priorityHigh: "high priority",
  addTask: "＋ Add as task",
  allDay: "all day",
  addCalendar: "＋ Add to calendar",
  broken: "This interactive part couldn't be shown.",
  brokenShow: "Show what Rosen wrote",
} as const;

export default blocks;
