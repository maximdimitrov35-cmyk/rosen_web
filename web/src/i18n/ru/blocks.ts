import type { Shape } from "../types";
import type en from "../en/blocks";

const blocks: Shape<typeof en> = {
  building: "Делаю что-то интерактивное…",
  sortColumn: "Сортировать по этому столбцу",
  progress: "Прогресс",
  checklist: "Чек-лист",
  allDone: " · всё готово 🎉",
  checklistProgress: "Прогресс чек-листа",
  rightOf: "{score}/{answered} верно",
  questions: { one: "{n} вопрос", few: "{n} вопроса", many: "{n} вопросов", other: "{n} вопроса" },
  quizProgress: "Прогресс теста",
  correct: "Верно!",
  notQuite: "Не совсем — правильно {letter}.",
  score: "Счёт:",
  perfect: "🏆 Идеально!",
  niceWork: "💪 Отлично!",
  anotherLook: "📚 Стоит повторить.",
  tryAgain: "↺ Ещё раз",
  lineChart: "Линейный график",
  pieChart: "Круговая диаграмма",
  tapPoint: "Нажми на точку, чтобы увидеть значение",
  backToStep1: "↺ назад к шагу 1",
  addFailed: "Не получилось добавить. Попробуй ещё раз.",
  added: "✓ Добавлено",
  signInTitle: "Создай бесплатный аккаунт, чтобы сохранять задачи и события",
  signInToAdd: "Войди, чтобы добавить",
  adding: "Добавляю…",
  noDeadline: "Без срока",
  priorityLow: "низкий приоритет",
  priorityMedium: "средний приоритет",
  priorityHigh: "высокий приоритет",
  addTask: "＋ Добавить задачу",
  allDay: "весь день",
  addCalendar: "＋ В календарь",
};

export default blocks;
