import type { Shape } from "../types";
import type en from "../en/personality";

const personality: Shape<typeof en> = {
  title: "Личността на Росен",
  hint: "Как ти говори Росен във всеки чат. Всеки чат може да има своя: натисни бутончето горе в чата.",
  classic: "Класическият Росен",
  classicDesc: "Уверен, практичен и малко забавен. Обичайният Росен.",
  friendly: "Приятелски",
  friendlyDesc: "Топъл, позитивен и окуражаващ.",
  professional: "Професионален",
  professionalDesc: "Учтив и ясен. Без шеги и емоджита.",
  funny: "Забавен и саркастичен",
  funnyDesc: "Остроумен, закачлив, малко саркастичен.",
  tutor: "Учител",
  tutorDesc: "Обяснява стъпка по стъпка и проверява дали си разбрал.",
  short: "Кратко и ясно",
  shortDesc: "Направо към отговора, възможно най-кратко.",
  custom: "Моя",
  customDesc: "Сам описваш как да говори Росен.",
  customLabel: "Твоята собствена личност",
  customPlaceholder: "напр. Говори като пират и ме наричай капитане.",
  customCount: "{n}/{max}",
  customSaved: "Запазено.",
  customHint: "Това променя само стила на Росен. Основните му правила остават същите.",
  guestCustom: "Създай акаунт, за да напишеш своя личност.",
  writeFirst: "Първо напиши как да говори Росен.",
  chipLabel: "Личност за този чат",
  menuTitle: "Личност в този чат",
  useDefault: "По подразбиране ({name})",
  customMissing: "Първо напиши своя личност в ⚙️ Настройки.",
  saveFailed: "Не успях да запазя. Опитай пак.",
};

export default personality;
