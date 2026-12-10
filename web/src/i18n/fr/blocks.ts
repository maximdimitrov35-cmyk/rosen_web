import type { Shape } from "../types";
import type en from "../en/blocks";

const blocks: Shape<typeof en> = {
  building: "Je prépare un truc interactif…",
  sortColumn: "Trier par cette colonne",
  progress: "Progression",
  checklist: "Checklist",
  allDone: " · tout est fait 🎉",
  checklistProgress: "Progression de la checklist",
  rightOf: "{score}/{answered} justes",
  questions: { one: "{n} question", other: "{n} questions" },
  quizProgress: "Progression du quiz",
  correct: "Correct !",
  notQuite: "Pas tout à fait — c'est {letter}.",
  score: "Score :",
  perfect: "🏆 Parfait !",
  niceWork: "💪 Bien joué !",
  anotherLook: "📚 Ça vaut le coup de revoir.",
  tryAgain: "↺ Réessayer",
  lineChart: "Graphique en courbes",
  pieChart: "Graphique circulaire",
  tapPoint: "Touche un point pour voir sa valeur",
  backToStep1: "↺ retour à l'étape 1",
  addFailed: "Impossible de l'ajouter. Réessaie.",
  added: "✓ Ajouté",
  signInTitle: "Crée un compte gratuit pour garder tes tâches et événements",
  signInToAdd: "Connecte-toi pour ajouter",
  adding: "Ajout…",
  noDeadline: "Sans échéance",
  priorityLow: "priorité basse",
  priorityMedium: "priorité moyenne",
  priorityHigh: "priorité haute",
  addTask: "＋ Ajouter en tâche",
  allDay: "toute la journée",
  addCalendar: "＋ Ajouter à l'agenda",
};

export default blocks;
