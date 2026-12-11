import type { Shape } from "../types";
import type en from "../en/shares";

const shares: Shape<typeof en> = {
  sharedTab: "👥 Доступные мне",
  share: "👥 Поделиться",
  shareLabel: "Поделиться {name}",
  dialogTitle: "Поделиться «{name}»",
  dialogHint: "Добавленные люди открывают заметку в своих 🗒️ Заметках, введя свой Hash Pass. Их Росен не может её читать.",
  emailLabel: "Почта их аккаунта Rosen",
  emailPh: "name@example.com",
  permView: "Только просмотр",
  permEdit: "Может редактировать",
  add: "Добавить",
  remove: "Убрать",
  removeLabel: "Убрать {email}",
  permLabel: "Доступ для {email}",
  people: "{n}/{total} чел.",
  nobody: "Пока ни с кем не поделено.",
  locked: "Делиться заметками — функция Rosen Pro. Попроси доступ у Максима.",
  keptNote: "Без Rosen Pro доступы остаются как есть. Людей всё ещё можно убирать.",
  privateNever: "Личными заметками делиться нельзя.",
  explain: "Заметки, которыми с тобой поделились другие пользователи Rosen. ИИ Росена их не читает.",
  empty: "С тобой пока никто не поделился заметкой.",
  from: "От {email}",
  leave: "Выйти",
  leaveLabel: "Больше не видеть {name}",
  leaveConfirm: "Больше не видеть «{name}»? Владелец может поделиться снова.",
  loadFailed: "Не удалось загрузить общие заметки.",
  saveFailed: "Не удалось сохранить. Попробуй ещё раз.",
  close: "Закрыть",
  sharedMark: "Общая",
};

export default shares;
