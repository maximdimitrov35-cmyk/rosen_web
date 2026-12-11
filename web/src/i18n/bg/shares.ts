import type { Shape } from "../types";
import type en from "../en/shares";

const shares: Shape<typeof en> = {
  sharedTab: "👥 Споделени с мен",
  share: "👥 Сподели",
  shareLabel: "Сподели {name}",
  dialogTitle: "Сподели „{name}“",
  dialogHint: "Хората, които добавиш, отварят бележката в своите 🗒️ Бележки, след като въведат своя Hash Pass. Техният Росен не може да я чете.",
  emailLabel: "Имейлът на акаунта им в Росен",
  emailPh: "name@example.com",
  permView: "Само преглед",
  permEdit: "Може да редактира",
  add: "Добави",
  remove: "Махни",
  removeLabel: "Махни {email}",
  permLabel: "Достъп за {email}",
  people: "{n}/{total} души",
  nobody: "Още не е споделена с никого.",
  locked: "Споделянето на бележки е функция на Rosen Pro — поискай достъп от Максим.",
  keptNote: "Без Rosen Pro споделянията ти остават както са. Пак можеш да махаш хора.",
  privateNever: "Личните бележки никога не могат да се споделят.",
  explain: "Бележки, които други потребители на Росен са споделили с теб. AI на Росен не може да ги чете.",
  empty: "Още никой не е споделил бележка с теб.",
  from: "От {email}",
  leave: "Напусни",
  leaveLabel: "Спри да виждаш {name}",
  leaveConfirm: "Да спреш ли да виждаш „{name}“? Собственикът може да я сподели пак.",
  loadFailed: "Не успях да заредя споделените бележки.",
  saveFailed: "Не успях да запазя промяната. Опитай пак.",
  close: "Затвори",
  sharedMark: "Споделена",
};

export default shares;
