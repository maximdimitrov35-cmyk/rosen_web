import type { Shape } from "../types";
import type en from "../en/blocks";

const blocks: Shape<typeof en> = {
  building: "Правя нещо интерактивно…",
  sortColumn: "Сортирай по тази колона",
  progress: "Напредък",
  checklist: "Списък",
  allDone: " · всичко е готово 🎉",
  checklistProgress: "Напредък по списъка",
  rightOf: "{score}/{answered} верни",
  questions: { one: "{n} въпрос", other: "{n} въпроса" },
  quizProgress: "Напредък в теста",
  correct: "Вярно!",
  notQuite: "Не съвсем — отговорът е {letter}.",
  score: "Резултат:",
  perfect: "🏆 Перфектно!",
  niceWork: "💪 Браво!",
  anotherLook: "📚 Струва си да погледнеш пак.",
  tryAgain: "↺ Пробвай пак",
  lineChart: "Линейна диаграма",
  pieChart: "Кръгова диаграма",
  tapPoint: "Докосни точка, за да видиш стойността",
  backToStep1: "↺ обратно към стъпка 1",
  addFailed: "Не успях да го добавя. Пробвай пак.",
  added: "✓ Добавено",
  signInTitle: "Направи си безплатен профил, за да пазиш задачи и събития",
  signInToAdd: "Влез, за да добавиш",
  adding: "Добавям…",
  noDeadline: "Без краен срок",
  priorityLow: "нисък приоритет",
  priorityMedium: "среден приоритет",
  priorityHigh: "висок приоритет",
  addTask: "＋ Добави като задача",
  allDay: "цял ден",
  addCalendar: "＋ Добави в календара",
};

export default blocks;
