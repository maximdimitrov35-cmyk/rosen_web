// 4.4w fixes: fixed texts the Worker writes (chat notices, errors) follow the app language.
// The browser sends its UI language in the `x-rosen-lang` header. Rosen's own AI replies are NOT
// affected here — they still follow the language the user writes in.

export type WLang = "en" | "bg" | "fr" | "ru";
export const isWLang = (v: unknown): v is WLang => v === "en" || v === "bg" || v === "fr" || v === "ru";

/** UI language of this request (header, then ?lang=, else English). */
export function reqLang(request: Request): WLang {
  const h = (request.headers.get("x-rosen-lang") || "").toLowerCase().slice(0, 2);
  return isWLang(h) ? h : "en";
}

type Tr = Record<Exclude<WLang, "en">, string>;

/** Fixed chat texts (streamed into the chat and, for location, saved like any other reply). */
const TEXTS = {
  locationNeeded: {
    en:
      "I do not have a location provided in order to respond to your question. " +
      "Please allow location permissions to continue.\n\n" +
      "Tap **Allow** on your browser's pop-up, then ask me again.",
    bg:
      "Нямам местоположение, за да отговоря на въпроса ти. " +
      "Моля, разреши достъпа до местоположението, за да продължим.\n\n" +
      "Натисни **Разреши** в изскачащия прозорец на браузъра, после ме попитай пак.",
    fr:
      "Je n'ai pas de position pour répondre à ta question. " +
      "Autorise l'accès à ta position pour continuer.\n\n" +
      "Appuie sur **Autoriser** dans la fenêtre du navigateur, puis repose-moi la question.",
    ru:
      "У меня нет твоего местоположения, чтобы ответить на вопрос. " +
      "Пожалуйста, разреши доступ к местоположению, чтобы продолжить.\n\n" +
      "Нажми **Разрешить** во всплывающем окне браузера, а потом спроси меня снова.",
  },
  locationBlocked: {
    en:
      "I do not have a location provided in order to respond to your question. " +
      "Please allow location permissions to continue.\n\n" +
      "Location is blocked for Rosen. Tap the 🔒 next to the address bar, turn **Location** on, " +
      "reload the page, then ask me again.",
    bg:
      "Нямам местоположение, за да отговоря на въпроса ти. " +
      "Моля, разреши достъпа до местоположението, за да продължим.\n\n" +
      "Местоположението е блокирано за Росен. Натисни 🔒 до адресната лента, включи **Местоположение**, " +
      "презареди страницата и ме попитай пак.",
    fr:
      "Je n'ai pas de position pour répondre à ta question. " +
      "Autorise l'accès à ta position pour continuer.\n\n" +
      "La position est bloquée pour Росен. Appuie sur le 🔒 à côté de la barre d'adresse, active **Position**, " +
      "recharge la page, puis repose-moi la question.",
    ru:
      "У меня нет твоего местоположения, чтобы ответить на вопрос. " +
      "Пожалуйста, разреши доступ к местоположению, чтобы продолжить.\n\n" +
      "Доступ к местоположению для Росена заблокирован. Нажми 🔒 рядом с адресной строкой, включи **Местоположение**, " +
      "перезагрузи страницу и спроси меня снова.",
  },
  searchFailed: {
    en: "🔎 Rosen couldn't search the web this time. Please try again in a moment.",
    bg: "🔎 Росен не успя да потърси в интернет този път. Опитай пак след малко.",
    fr: "🔎 Росен n'a pas pu chercher sur le web cette fois. Réessaie dans un instant.",
    ru: "🔎 Росен не смог поискать в интернете. Попробуй ещё раз чуть позже.",
  },
  details: { en: "Details", bg: "Подробности", fr: "Détails", ru: "Подробности" },
  cutOff: {
    en: "The reply was cut off. Please try again.",
    bg: "Отговорът прекъсна. Опитай пак.",
    fr: "La réponse a été coupée. Réessaie.",
    ru: "Ответ оборвался. Попробуй ещё раз.",
  },
  analyzeFiles: {
    en: "Please analyze the attached file(s).",
    bg: "Анализирай прикачените файлове.",
    fr: "Analyse le(s) fichier(s) joint(s).",
    ru: "Проанализируй прикреплённые файлы.",
  },
  docFailed: {
    en: "Росен could not analyze the uploaded files.",
    bg: "Росен не успя да анализира качените файлове.",
    fr: "Росен n'a pas pu analyser les fichiers envoyés.",
    ru: "Росен не смог проанализировать загруженные файлы.",
  },
  notesCard: {
    en: "🗒️ Rosen wants to read your Normal notes to answer this.",
    bg: "🗒️ Росен иска да прочете обикновените ти бележки, за да отговори.",
    fr: "🗒️ Росен veut lire tes notes normales pour répondre.",
    ru: "🗒️ Росен хочет прочитать твои обычные заметки, чтобы ответить.",
  },
} satisfies Record<string, Record<WLang, string>>;

export type TextKey = keyof typeof TEXTS;
export const wt = (lang: WLang, key: TextKey): string => TEXTS[key][lang] || TEXTS[key].en;

/** Every language's version of a text (e.g. to recognise an old saved "allow location" reply). */
export const allVersions = (key: TextKey): string[] => Object.values(TEXTS[key]);

/** True if `s` is one of the "allow location" replies, in any language. */
export function isLocationReply(s: string): boolean {
  const heads = [...allVersions("locationNeeded"), ...allVersions("locationBlocked")].map((x) => x.split(" ").slice(0, 5).join(" "));
  return heads.some((h) => s.startsWith(h));
}

/**
 * Server error / notice messages, matched against the English text. `$1`, `$2`… are the captured
 * numbers/names. Unknown messages stay English.
 */
const ERRORS: [RegExp, Tr][] = [
  [/^Something went wrong on Rosen's side\. Please try again\.$/, { bg: "Нещо се обърка при Росен. Опитай пак.", fr: "Un problème est survenu chez Росен. Réessaie.", ru: "У Росен что-то пошло не так. Попробуй ещё раз." }],
  [/^Please sign in again\.$/, { bg: "Влез отново.", fr: "Reconnecte-toi.", ru: "Войди снова." }],
  [/^Not found$/, { bg: "Не е намерено", fr: "Introuvable", ru: "Не найдено" }],
  [/^That's too much\.$/, { bg: "Това е твърде много.", fr: "C'est trop.", ru: "Это слишком много." }],
  [/^Couldn't read those settings\.$/, { bg: "Не успях да прочета тези настройки.", fr: "Impossible de lire ces réglages.", ru: "Не удалось прочитать эти настройки." }],
  [/^Unknown language\.$/, { bg: "Непознат език.", fr: "Langue inconnue.", ru: "Неизвестный язык." }],
  [/^Unknown theme\.$/, { bg: "Непозната тема.", fr: "Thème inconnu.", ru: "Неизвестная тема." }],
  [/^Unknown personality\.$/, { bg: "Непозната личност.", fr: "Personnalité inconnue.", ru: "Неизвестная личность." }],
  [/^Keep your personality under (\d+) characters\.$/, { bg: "Личността трябва да е под $1 знака.", fr: "Ta personnalité doit faire moins de $1 caractères.", ru: "Личность должна быть короче $1 символов." }],
  [/^Write how Росен should talk first\.$/, { bg: "Първо напиши как да говори Росен.", fr: "Écris d'abord comment Росен doit parler.", ru: "Сначала напиши, как должен говорить Росен." }],
  [/^Nothing to save\.$/, { bg: "Няма нищо за запазване.", fr: "Rien à enregistrer.", ru: "Нечего сохранять." }],
  [/^Hash Pass locked\. Enter it again\.$/, { bg: "Hash Pass е заключен. Въведи го отново.", fr: "Hash Pass verrouillé. Saisis-le à nouveau.", ru: "Hash Pass заблокирован. Введи его снова." }],
  [/^You do not have permission to access User Management\.$/, { bg: "Нямаш достъп до управлението на потребители.", fr: "Tu n'as pas accès à la gestion des utilisateurs.", ru: "У тебя нет доступа к управлению пользователями." }],
  [/^That's too much for FastAsk buttons\.$/, { bg: "Това е твърде много за бутоните FastAsk.", fr: "C'est trop pour les boutons FastAsk.", ru: "Это слишком много для кнопок FastAsk." }],
  [/^Something went wrong saving your buttons\.$/, { bg: "Нещо се обърка при запазването на бутоните ти.", fr: "Un problème est survenu en enregistrant tes boutons.", ru: "Не удалось сохранить твои кнопки." }],
  [/^No image$/, { bg: "Няма изображение", fr: "Pas d'image", ru: "Нет изображения" }],
  [/^That doesn't look right\.$/, { bg: "Това не изглежда наред.", fr: "Ça ne semble pas correct.", ru: "Что-то здесь не так." }],
  [/^That message no longer exists\.$/, { bg: "Това съобщение вече не съществува.", fr: "Ce message n'existe plus.", ru: "Этого сообщения больше нет." }],
  [/^Pick Allow this once, Allow for the whole chat or Deny\.$/, { bg: "Избери „Разреши веднъж“, „Разреши за целия чат“ или „Откажи“.", fr: "Choisis « Autoriser une fois », « Autoriser pour tout le chat » ou « Refuser ».", ru: "Выбери «Разрешить один раз», «Разрешить для всего чата» или «Запретить»." }],
  [/^That chat no longer exists\.$/, { bg: "Този чат вече не съществува.", fr: "Ce chat n'existe plus.", ru: "Этого чата больше нет." }],
  [/^This request was already answered\. Ask Rosen about your notes again\.$/, { bg: "На тази заявка вече е отговорено. Попитай Росен за бележките си отново.", fr: "Cette demande a déjà reçu une réponse. Redemande à Росен pour tes notes.", ru: "На этот запрос уже ответили. Спроси Росен о заметках ещё раз." }],
  [/^Give the chat a name\.$/, { bg: "Дай име на чата.", fr: "Donne un nom au chat.", ru: "Дай чату название." }],
  [/^Type a message first\.$/, { bg: "Първо напиши съобщение.", fr: "Écris d'abord un message.", ru: "Сначала напиши сообщение." }],
  [/^That message is too long\.$/, { bg: "Съобщението е твърде дълго.", fr: "Ce message est trop long.", ru: "Сообщение слишком длинное." }],
  [/^Ask Росен about the weather again\.$/, { bg: "Попитай Росен за времето отново.", fr: "Redemande la météo à Росен.", ru: "Спроси Росен о погоде ещё раз." }],
  [/^Rosen couldn't hear that one\. Please try recording again\.$/, { bg: "Росен не успя да го чуе. Опитай да запишеш пак.", fr: "Росен n'a pas pu l'entendre. Réessaie l'enregistrement.", ru: "Росен не расслышал. Попробуй записать ещё раз." }],
  [/^That recording is too long\. Try a shorter one\.$/, { bg: "Записът е твърде дълъг. Опитай с по-кратък.", fr: "L'enregistrement est trop long. Essaie plus court.", ru: "Запись слишком длинная. Попробуй покороче." }],
  [/^Rosen didn't catch any words\. Please try recording again\.$/, { bg: "Росен не долови думи. Опитай да запишеш пак.", fr: "Росен n'a capté aucun mot. Réessaie l'enregistrement.", ru: "Росен не разобрал ни слова. Попробуй записать ещё раз." }],
  [/^😮‍💨 Google's file reader is really busy right now\. Give it a minute and try again\.$/, { bg: "😮‍💨 Четецът на файлове на Google е много зает в момента. Изчакай минутка и опитай пак.", fr: "😮‍💨 Le lecteur de fichiers de Google est très occupé. Attends une minute et réessaie.", ru: "😮‍💨 Сервис чтения файлов Google сейчас очень занят. Подожди минутку и попробуй снова." }],
  [/^Rosen couldn't read that file this time\. Please try again\. \(Details: ([\s\S]*)\)$/, { bg: "Росен не успя да прочете файла този път. Опитай пак. (Подробности: $1)", fr: "Росен n'a pas pu lire ce fichier cette fois. Réessaie. (Détails : $1)", ru: "Росен не смог прочитать этот файл. Попробуй ещё раз. (Подробности: $1)" }],
  [/^Росен could not generate the image\. Please try again\.$/, { bg: "Росен не успя да създаде изображението. Опитай пак.", fr: "Росен n'a pas pu créer l'image. Réessaie.", ru: "Росен не смог создать изображение. Попробуй ещё раз." }],
  [/^Rosen couldn't answer this time\. Please try again\.$/, { bg: "Росен не успя да отговори този път. Опитай пак.", fr: "Росен n'a pas pu répondre cette fois. Réessaie.", ru: "Росен не смог ответить. Попробуй ещё раз." }],
  [/^😮‍💨 Rosen is catching its breath — too many messages in the last minute\. Try again in about a minute\.$/, { bg: "😮‍💨 Росен си поема дъх — твърде много съобщения за последната минута. Опитай пак след около минута.", fr: "😮‍💨 Росен reprend son souffle — trop de messages dans la dernière minute. Réessaie dans une minute environ.", ru: "😮‍💨 Росен переводит дух — слишком много сообщений за последнюю минуту. Попробуй примерно через минуту." }],
  [/^⚠️ Uncle Росен says: You have reached the maximum limit of (\d+) active chats! Please delete an old or unused conversation before starting a new one\.$/, { bg: "⚠️ Чичо Росен казва: Стигна максимума от $1 активни чата! Изтрий стар или ненужен разговор, преди да започнеш нов.", fr: "⚠️ Oncle Росен dit : tu as atteint la limite de $1 chats actifs ! Supprime une ancienne conversation avant d'en commencer une nouvelle.", ru: "⚠️ Дядя Росен говорит: достигнут максимум активных чатов ($1)! Удали старый или ненужный разговор, прежде чем начать новый." }],
  // 4.3w Rosen Pro
  // 4.3w Rosen Pro payments (Stripe)
  [/^Payments aren't set up yet\.$/, { bg: "Плащанията още не са настроени.", fr: "Les paiements ne sont pas encore prêts.", ru: "Оплата ещё не настроена." }],
  [/^You already have Rosen Pro\.$/, { bg: "Вече имаш Rosen Pro.", fr: "Tu as déjà Rosen Pro.", ru: "У тебя уже есть Rosen Pro." }],
  [/^There's no subscription to manage yet\.$/, { bg: "Още няма абонамент за управление.", fr: "Il n'y a pas encore d'abonnement à gérer.", ru: "Пока нет подписки, которой можно управлять." }],
  [/^Couldn't reach the payment page\. Try again in a moment\.$/, { bg: "Страницата за плащане не се отвори. Опитай пак след малко.", fr: "La page de paiement ne répond pas. Réessaie dans un instant.", ru: "Не удалось открыть страницу оплаты. Попробуй чуть позже." }],
  [/^Custom personalities are a Rosen Pro feature\.$/, { bg: "Собствените личности са функция на Rosen Pro.", fr: "Les personnalités personnalisées sont une fonction Rosen Pro.", ru: "Свои личности — функция Rosen Pro." }],
  [/^Pinned chats are a Rosen Pro feature\.$/, { bg: "Закачените чатове са функция на Rosen Pro.", fr: "Les chats épinglés sont une fonction Rosen Pro.", ru: "Закреплённые чаты — функция Rosen Pro." }],
  [/^You can pin up to (\d+) chats\.$/, { bg: "Можеш да закачиш до $1 чата.", fr: "Tu peux épingler jusqu'à $1 chats.", ru: "Можно закрепить не больше $1 чатов." }],
  [/^Regenerate is a Rosen Pro feature\.$/, { bg: "Новият отговор е функция на Rosen Pro.", fr: "Régénérer est une fonction Rosen Pro.", ru: "Новый вариант ответа — функция Rosen Pro." }],
  [/^Only Rosen's latest reply can be regenerated\.$/, { bg: "Само последният отговор на Росен може да се генерира наново.", fr: "Seule la dernière réponse de Росен peut être régénérée.", ru: "Заново можно создать только последний ответ Росена." }],
  [/^This reply already has (\d+) versions\.$/, { bg: "Този отговор вече има $1 версии.", fr: "Cette réponse a déjà $1 versions.", ru: "У этого ответа уже есть версий: $1." }],
  [/^That version doesn't exist\.$/, { bg: "Тази версия не съществува.", fr: "Cette version n'existe pas.", ru: "Такой версии нет." }],
  [/^Editing memories is a Rosen Pro feature\.$/, { bg: "Редактирането на спомените е функция на Rosen Pro.", fr: "Modifier les souvenirs est une fonction Rosen Pro.", ru: "Редактирование воспоминаний — функция Rosen Pro." }],
  [/^Rosen can remember up to (\d+) things\.$/, { bg: "Росен може да помни до $1 неща.", fr: "Росен peut retenir jusqu'à $1 choses.", ru: "Росен может запомнить не больше $1 вещей." }],
  // 4.3w Rosen Pro Phase 2: 📁 Projects + 🧩 Templates
  [/^Projects are a Rosen Pro feature\.$/, { bg: "Проектите са функция на Rosen Pro.", fr: "Les projets sont une fonction Rosen Pro.", ru: "Проекты — функция Rosen Pro." }],
  [/^That project no longer exists\.$/, { bg: "Този проект вече не съществува.", fr: "Ce projet n'existe plus.", ru: "Этого проекта больше нет." }],
  [/^Unknown project\.$/, { bg: "Непознат проект.", fr: "Projet inconnu.", ru: "Неизвестный проект." }],
  [/^Give the project a name\.$/, { bg: "Дай име на проекта.", fr: "Donne un nom au projet.", ru: "Дай проекту название." }],
  [/^Project names can be up to (\d+) characters\.$/, { bg: "Името на проекта може да е до $1 знака.", fr: "Le nom d'un projet peut faire jusqu'à $1 caractères.", ru: "Название проекта — не длиннее $1 символов." }],
  [/^You can have up to (\d+) projects\.$/, { bg: "Можеш да имаш до $1 проекта.", fr: "Tu peux avoir jusqu'à $1 projets.", ru: "Можно иметь не больше $1 проектов." }],
  [/^Keep project instructions under (\d+) characters\.$/, { bg: "Инструкциите на проекта трябва да са под $1 знака.", fr: "Les instructions du projet doivent faire moins de $1 caractères.", ru: "Инструкции проекта должны быть короче $1 символов." }],
  [/^Something went wrong saving the commands\.$/, { bg: "Нещо се обърка при запазването на командите.", fr: "Un problème est survenu en enregistrant les commandes.", ru: "Не удалось сохранить команды." }],
  [/^A project can have up to (\d+) commands\.$/, { bg: "Един проект може да има до $1 команди.", fr: "Un projet peut avoir jusqu'à $1 commandes.", ru: "В проекте может быть не больше $1 команд." }],
  [/^Every command needs a name\.$/, { bg: "Всяка команда трябва да има име.", fr: "Chaque commande a besoin d'un nom.", ru: "У каждой команды должно быть название." }],
  [/^“(.+)” needs something to ask Rosen\.$/, { bg: "„$1“ трябва да пита Росен нещо.", fr: "« $1 » doit demander quelque chose à Росен.", ru: "«$1» должна что-то спрашивать у Росена." }],
  [/^Command names can be up to (\d+) characters\.$/, { bg: "Името на командата може да е до $1 знака.", fr: "Le nom d'une commande peut faire jusqu'à $1 caractères.", ru: "Название команды — не длиннее $1 символов." }],
  [/^What a command asks can be up to (\d+) characters\.$/, { bg: "Въпросът на командата може да е до $1 знака.", fr: "La demande d'une commande peut faire jusqu'à $1 caractères.", ru: "Запрос команды — не длиннее $1 символов." }],
  [/^A project can remember up to (\d+) things\.$/, { bg: "Един проект може да помни до $1 неща.", fr: "Un projet peut retenir jusqu'à $1 choses.", ru: "Проект может запомнить не больше $1 вещей." }],
  [/^Write something in the note first\.$/, { bg: "Първо напиши нещо в бележката.", fr: "Écris d'abord quelque chose dans la note.", ru: "Сначала напиши что-нибудь в заметке." }],
  [/^Note titles can be up to (\d+) characters\.$/, { bg: "Заглавието на бележката може да е до $1 знака.", fr: "Le titre d'une note peut faire jusqu'à $1 caractères.", ru: "Заголовок заметки — не длиннее $1 символов." }],
  [/^Project notes can be up to ([\d,]+) characters\.$/, { bg: "Бележките в проект могат да са до $1 знака.", fr: "Les notes de projet peuvent faire jusqu'à $1 caractères.", ru: "Заметки проекта — не длиннее $1 символов." }],
  [/^A project can have up to (\d+) notes\.$/, { bg: "Един проект може да има до $1 бележки.", fr: "Un projet peut avoir jusqu'à $1 notes.", ru: "В проекте может быть не больше $1 заметок." }],
  [/^That note no longer exists\.$/, { bg: "Тази бележка вече не съществува.", fr: "Cette note n'existe plus.", ru: "Этой заметки больше нет." }],
  [/^Templates are a Rosen Pro feature\.$/, { bg: "Шаблоните са функция на Rosen Pro.", fr: "Les modèles sont une fonction Rosen Pro.", ru: "Шаблоны — функция Rosen Pro." }],
  [/^Something went wrong saving your templates\.$/, { bg: "Нещо се обърка при запазването на шаблоните.", fr: "Un problème est survenu en enregistrant tes modèles.", ru: "Не удалось сохранить шаблоны." }],
  [/^That's too much for templates\.$/, { bg: "Това е твърде много за шаблони.", fr: "C'est trop pour les modèles.", ru: "Это слишком много для шаблонов." }],
  [/^You can have up to (\d+) templates\.$/, { bg: "Можеш да имаш до $1 шаблона.", fr: "Tu peux avoir jusqu'à $1 modèles.", ru: "Можно иметь не больше $1 шаблонов." }],
  [/^Every template needs a name\.$/, { bg: "Всеки шаблон трябва да има име.", fr: "Chaque modèle a besoin d'un nom.", ru: "У каждого шаблона должно быть название." }],
  [/^“(.+)” needs some text\.$/, { bg: "„$1“ трябва да има текст.", fr: "« $1 » a besoin de texte.", ru: "В «$1» нужен текст." }],
  [/^Template names can be up to (\d+) characters\.$/, { bg: "Името на шаблона може да е до $1 знака.", fr: "Le nom d'un modèle peut faire jusqu'à $1 caractères.", ru: "Название шаблона — не длиннее $1 символов." }],
  [/^A template can be up to (\d+) characters\.$/, { bg: "Шаблонът може да е до $1 знака.", fr: "Un modèle peut faire jusqu'à $1 caractères.", ru: "Шаблон — не длиннее $1 символов." }],
  [/^A template can have up to (\d+) different \{blanks\}\.$/, { bg: "Шаблонът може да има до $1 различни {празни места}.", fr: "Un modèle peut avoir jusqu'à $1 {trous} différents.", ru: "В шаблоне может быть не больше $1 разных {пропусков}." }],
  [/^Each memory can be up to (\d+) characters\.$/, { bg: "Всеки спомен може да е до $1 знака.", fr: "Chaque souvenir peut faire jusqu'à $1 caractères.", ru: "Каждое воспоминание — не длиннее $1 символов." }],
  [/^That memory changed\. Refresh and try again\.$/, { bg: "Този спомен се промени. Опресни и опитай пак.", fr: "Ce souvenir a changé. Actualise et réessaie.", ru: "Это воспоминание изменилось. Обнови страницу и попробуй снова." }],
  [/^Choose Pro on or off\.$/, { bg: "Избери Pro включен или изключен.", fr: "Choisis Pro activé ou désactivé.", ru: "Выбери: Pro включён или выключен." }],
  [/^That account no longer exists\.$/, { bg: "Този акаунт вече не съществува.", fr: "Ce compte n'existe plus.", ru: "Этого аккаунта больше нет." }],
  // Guests
  [/^Your guest session ended\. Start a new one\.$/, { bg: "Гост сесията ти приключи. Започни нова.", fr: "Ta session invité est terminée. Commence-en une nouvelle.", ru: "Гостевая сессия закончилась. Начни новую." }],
  [/^You've used all (\d+) guest messages for this session\. Create a free account to keep chatting with Росен\.$/, { bg: "Използва всичките $1 гост съобщения за тази сесия. Създай безплатен акаунт, за да продължиш да си пишеш с Росен.", fr: "Tu as utilisé tes $1 messages invité de cette session. Crée un compte gratuit pour continuer à discuter avec Росен.", ru: "Ты использовал все гостевые сообщения ($1) в этой сессии. Создай бесплатный аккаунт, чтобы продолжить общение с Росен." }],
  [/^Please wait (\d+) second\(s\) before sending another message\.$/, { bg: "Изчакай $1 сек., преди да изпратиш ново съобщение.", fr: "Attends $1 s avant d'envoyer un autre message.", ru: "Подожди $1 сек., прежде чем отправить ещё одно сообщение." }],
  [/^Guests can upload (\d+) files per session \((\d+) left\)\. Create a free account for unlimited uploads\.$/, { bg: "Гостите могат да качат $1 файла на сесия (остават $2). Създай безплатен акаунт за неограничено качване.", fr: "Les invités peuvent envoyer $1 fichiers par session (il en reste $2). Crée un compte gratuit pour des envois illimités.", ru: "Гости могут загрузить файлов за сессию: $1 (осталось: $2). Создай бесплатный аккаунт для неограниченных загрузок." }],
  [/^Guests can create (\d+) images per session\. Create a free account to make more\.$/, { bg: "Гостите могат да създадат $1 изображения на сесия. Създай безплатен акаунт за повече.", fr: "Les invités peuvent créer $1 images par session. Crée un compte gratuit pour en faire plus.", ru: "Гости могут создать изображений за сессию: $1. Создай бесплатный аккаунт, чтобы делать больше." }],
  [/^Please wait a moment and try again\.$/, { bg: "Изчакай малко и опитай пак.", fr: "Attends un instant et réessaie.", ru: "Подожди немного и попробуй снова." }],
  // Uploads
  [/^You can attach up to (\d+) files at a time\.$/, { bg: "Можеш да прикачиш до $1 файла наведнъж.", fr: "Tu peux joindre jusqu'à $1 fichiers à la fois.", ru: "Можно прикрепить не больше $1 файлов за раз." }],
  [/^Rosen can't read (.+) yet\. Try PNG, JPG, PDF, TXT, PY, CSV, JSON or MD\.$/, { bg: "Росен още не може да чете $1. Опитай PNG, JPG, PDF, TXT, PY, CSV, JSON или MD.", fr: "Росен ne sait pas encore lire $1. Essaie PNG, JPG, PDF, TXT, PY, CSV, JSON ou MD.", ru: "Росен пока не умеет читать $1. Попробуй PNG, JPG, PDF, TXT, PY, CSV, JSON или MD." }],
  [/^(.+) didn't upload properly\. Try again\.$/, { bg: "$1 не се качи правилно. Опитай пак.", fr: "$1 ne s'est pas bien envoyé. Réessaie.", ru: "$1 не загрузился как надо. Попробуй ещё раз." }],
  [/^(.+) is too big \(10 MB max\)\.$/, { bg: "$1 е твърде голям (до 10 MB).", fr: "$1 est trop gros (10 Mo max).", ru: "$1 слишком большой (максимум 10 МБ)." }],
  [/^Please attach 3 or fewer screenshots at a time\.$/, { bg: "Прикачи до 3 екранни снимки наведнъж.", fr: "Joins au maximum 3 captures d'écran à la fois.", ru: "Прикрепляй не больше 3 скриншотов за раз." }],
  // Account codes / passwords
  [/^Please wait (\d+) seconds before requesting another code\.$/, { bg: "Изчакай $1 сек., преди да поискаш нов код.", fr: "Attends $1 s avant de demander un autre code.", ru: "Подожди $1 сек., прежде чем запросить новый код." }],
  [/^Too many codes requested\. Please wait 15 minutes and try again\.$/, { bg: "Поискани са твърде много кодове. Изчакай 15 минути и опитай пак.", fr: "Trop de codes demandés. Attends 15 minutes et réessaie.", ru: "Запрошено слишком много кодов. Подожди 15 минут и попробуй снова." }],
  [/^We couldn't send the verification email\. Please try again in a moment\.$/, { bg: "Не успяхме да изпратим имейла за потвърждение. Опитай пак след малко.", fr: "Impossible d'envoyer l'e-mail de vérification. Réessaie dans un instant.", ru: "Не удалось отправить письмо с подтверждением. Попробуй чуть позже." }],
  [/^We sent a 6-digit code to (.+)\.$/, { bg: "Изпратихме 6-цифрен код на $1.", fr: "Nous avons envoyé un code à 6 chiffres à $1.", ru: "Мы отправили 6-значный код на $1." }],
  [/^This code is no longer valid\. Please request a new one\.$/, { bg: "Този код вече не е валиден. Поискай нов.", fr: "Ce code n'est plus valide. Demandes-en un nouveau.", ru: "Этот код больше не действует. Запроси новый." }],
  [/^This code has expired\. Please request a new one\.$/, { bg: "Кодът е изтекъл. Поискай нов.", fr: "Ce code a expiré. Demandes-en un nouveau.", ru: "Срок действия кода истёк. Запроси новый." }],
  [/^Too many incorrect attempts\. Please request a new code\.$/, { bg: "Твърде много грешни опити. Поискай нов код.", fr: "Trop de tentatives incorrectes. Demande un nouveau code.", ru: "Слишком много неверных попыток. Запроси новый код." }],
  [/^Incorrect code\. (\d+) attempts? left\.$/, { bg: "Грешен код. Остават опити: $1.", fr: "Code incorrect. Tentatives restantes : $1.", ru: "Неверный код. Осталось попыток: $1." }],
  [/^Please enter a password\.$/, { bg: "Въведи парола.", fr: "Saisis un mot de passe.", ru: "Введи пароль." }],
  [/^Password must be at least 6 characters\.$/, { bg: "Паролата трябва да е поне 6 знака.", fr: "Le mot de passe doit faire au moins 6 caractères.", ru: "Пароль должен быть не короче 6 символов." }],
  [/^That password is too long\.$/, { bg: "Паролата е твърде дълга.", fr: "Ce mot de passe est trop long.", ru: "Пароль слишком длинный." }],
  [/^Please enter a valid email address\.$/, { bg: "Въведи валиден имейл адрес.", fr: "Saisis une adresse e-mail valide.", ru: "Введи корректный адрес эл. почты." }],
  [/^An account with this email already exists\. Try logging in instead\.$/, { bg: "Вече има акаунт с този имейл. Опитай да влезеш.", fr: "Un compte existe déjà avec cet e-mail. Essaie de te connecter.", ru: "Аккаунт с этой почтой уже есть. Попробуй войти." }],
  [/^Account created\.$/, { bg: "Акаунтът е създаден.", fr: "Compte créé.", ru: "Аккаунт создан." }],
  [/^If (.+) has a Rosen account, a code is on its way\.$/, { bg: "Ако $1 има акаунт в Росен, кодът е на път.", fr: "Si $1 a un compte Росен, un code est en route.", ru: "Если у $1 есть аккаунт Росен, код уже в пути." }],
  [/^Password saved\.$/, { bg: "Паролата е запазена.", fr: "Mot de passe enregistré.", ru: "Пароль сохранён." }],
  // Hash Pass
  [/^Your Hash Pass must be at least (\d+) characters\.$/, { bg: "Hash Pass трябва да е поне $1 знака.", fr: "Ton Hash Pass doit faire au moins $1 caractères.", ru: "Hash Pass должен быть не короче $1 символов." }],
  [/^That Hash Pass is too long\.$/, { bg: "Този Hash Pass е твърде дълъг.", fr: "Ce Hash Pass est trop long.", ru: "Этот Hash Pass слишком длинный." }],
  [/^Your Hash Pass must include at least one letter\.$/, { bg: "Hash Pass трябва да има поне една буква.", fr: "Ton Hash Pass doit contenir au moins une lettre.", ru: "В Hash Pass должна быть хотя бы одна буква." }],
  [/^Your Hash Pass must include at least one number\.$/, { bg: "Hash Pass трябва да има поне една цифра.", fr: "Ton Hash Pass doit contenir au moins un chiffre.", ru: "В Hash Pass должна быть хотя бы одна цифра." }],
  [/^The two Hash Passes don't match\.$/, { bg: "Двата Hash Pass не съвпадат.", fr: "Les deux Hash Pass ne correspondent pas.", ru: "Два Hash Pass не совпадают." }],
  [/^You already have a Hash Pass\. Enter it, or reset it with an email code\.$/, { bg: "Вече имаш Hash Pass. Въведи го или го нулирай с код по имейл.", fr: "Tu as déjà un Hash Pass. Saisis-le ou réinitialise-le avec un code par e-mail.", ru: "У тебя уже есть Hash Pass. Введи его или сбрось с помощью кода из письма." }],
  [/^Your Hash Pass is set\.$/, { bg: "Hash Pass е зададен.", fr: "Ton Hash Pass est défini.", ru: "Hash Pass установлен." }],
  [/^You haven't set a Hash Pass yet\.$/, { bg: "Още нямаш Hash Pass.", fr: "Tu n'as pas encore de Hash Pass.", ru: "Ты ещё не задал Hash Pass." }],
  [/^Too many wrong tries\. Hash Pass is locked for (\d+) more minute\(s\)\.$/, { bg: "Твърде много грешни опити. Hash Pass е заключен още $1 мин.", fr: "Trop d'essais ratés. Hash Pass verrouillé encore $1 min.", ru: "Слишком много неверных попыток. Hash Pass заблокирован ещё на $1 мин." }],
  [/^Too many wrong tries\. Hash Pass is locked for 15 minutes\.$/, { bg: "Твърде много грешни опити. Hash Pass е заключен за 15 минути.", fr: "Trop d'essais ratés. Hash Pass verrouillé pendant 15 minutes.", ru: "Слишком много неверных попыток. Hash Pass заблокирован на 15 минут." }],
  [/^Enter your Hash Pass\.$/, { bg: "Въведи своя Hash Pass.", fr: "Saisis ton Hash Pass.", ru: "Введи свой Hash Pass." }],
  [/^Your Hash Pass record looks damaged\. Reset it with an email code\.$/, { bg: "Записът на Hash Pass изглежда повреден. Нулирай го с код по имейл.", fr: "Ton Hash Pass semble endommagé. Réinitialise-le avec un code par e-mail.", ru: "Запись Hash Pass похоже повреждена. Сбрось его кодом из письма." }],
  [/^Your Hash Pass just changed\. Please try again\.$/, { bg: "Hash Pass току-що се смени. Опитай пак.", fr: "Ton Hash Pass vient de changer. Réessaie.", ru: "Hash Pass только что изменился. Попробуй ещё раз." }],
  [/^Wrong Hash Pass\. (\d+) attempts? left\.$/, { bg: "Грешен Hash Pass. Остават опити: $1.", fr: "Hash Pass incorrect. Tentatives restantes : $1.", ru: "Неверный Hash Pass. Осталось попыток: $1." }],
  [/^Your account has no email address, so a recovery code can't be sent\.$/, { bg: "Акаунтът ти няма имейл адрес, затова не може да се изпрати код за възстановяване.", fr: "Ton compte n'a pas d'adresse e-mail, donc impossible d'envoyer un code.", ru: "У аккаунта нет адреса почты, поэтому код восстановления отправить нельзя." }],
  [/^Your new Hash Pass is set\.$/, { bg: "Новият ти Hash Pass е зададен.", fr: "Ton nouveau Hash Pass est défini.", ru: "Новый Hash Pass установлен." }],
  // 4.4w fixes: chat translation
  [/^Translation is busy right now\. Showing the original for now\.$/, { bg: "Преводът е зает в момента. Засега показваме оригинала.", fr: "La traduction est occupée. On affiche l'original pour l'instant.", ru: "Перевод сейчас занят. Пока показываем оригинал." }],
  // 4.3w Rosen Pro Phase 3: 🤖 Automations + 👥 Shared Notes
  [/^Agents are a Rosen Pro feature\.$/, { bg: "Агентите са функция на Rosen Pro.", fr: "Les agents sont une fonction Rosen Pro.", ru: "Агенты — функция Rosen Pro." }],
  [/^Automations are a Rosen Pro feature\.$/, { bg: "Автоматизациите са функция на Rosen Pro.", fr: "Les automatisations sont une fonction Rosen Pro.", ru: "Автоматизации — функция Rosen Pro." }],
  [/^You can have up to (\d+) agents\.$/, { bg: "Можеш да имаш до $1 агента.", fr: "Tu peux avoir jusqu'à $1 agents.", ru: "Можно иметь до $1 агентов." }],
  [/^You can have up to (\d+) goal agents \(🧠\)\.$/, { bg: "Можеш да имаш до $1 агента с цел (🧠).", fr: "Tu peux avoir jusqu'à $1 agents avec objectif (🧠).", ru: "Можно иметь до $1 агентов с целью (🧠)." }],
  [/^You can have up to (\d+) automations\.$/, { bg: "Можеш да имаш до $1 автоматизации.", fr: "Tu peux avoir jusqu'à $1 automatisations.", ru: "Можно иметь до $1 автоматизаций." }],
  [/^That time has already passed\.$/, { bg: "Това време вече е минало.", fr: "Cette heure est déjà passée.", ru: "Это время уже прошло." }],
  [/^Couldn't find that city\. Try another spelling\.$/, { bg: "Не намерих този град. Опитай друго изписване.", fr: "Ville introuvable. Essaie une autre orthographe.", ru: "Не удалось найти этот город. Попробуй другое написание." }],
  [/^That automation no longer exists\.$/, { bg: "Тази автоматизация вече не съществува.", fr: "Cette automatisation n'existe plus.", ru: "Этой автоматизации больше нет." }],
  [/^That calendar item no longer exists\.$/, { bg: "Този елемент от календара вече не съществува.", fr: "Cet élément du calendrier n'existe plus.", ru: "Этого элемента календаря больше нет." }],
  [/^A calendar automation runs once\.$/, { bg: "Автоматизация от календара се изпълнява веднъж.", fr: "Une automatisation du calendrier s'exécute une seule fois.", ru: "Автоматизация из календаря выполняется один раз." }],
  // ▶️ Run now (automations)
  [/^Rosen is busy right now — try again in a minute\.$/, { bg: "Росен е зает в момента — опитай пак след минута.", fr: "Росен est occupé en ce moment — réessaie dans une minute.", ru: "Росен сейчас занят — попробуй через минуту." }],
  [/^You've used all (\d+) automation runs for today\. Try again tomorrow\.$/, { bg: "Използва всичките $1 изпълнения на автоматизации за днес. Опитай пак утре.", fr: "Tu as utilisé les $1 exécutions d'automatisations du jour. Réessaie demain.", ru: "Ты использовал все $1 запусков автоматизаций на сегодня. Попробуй завтра." }],
  [/^You just ran this one\. Wait a minute and try again\.$/, { bg: "Току-що я пусна. Изчакай минута и опитай пак.", fr: "Tu viens de la lancer. Attends une minute et réessaie.", ru: "Ты только что её запустил. Подожди минуту и попробуй снова." }],
  [/^This automation is running right now\. Try again in a minute\.$/, { bg: "Тази автоматизация върви в момента. Опитай пак след минута.", fr: "Cette automatisation est en cours. Réessaie dans une minute.", ru: "Эта автоматизация сейчас выполняется. Попробуй через минуту." }],
  [/^Something went wrong running this automation\. Try again later\.$/, { bg: "Нещо се обърка при изпълнението на тази автоматизация. Опитай пак по-късно.", fr: "Un problème est survenu pendant l'exécution de cette automatisation. Réessaie plus tard.", ru: "Что-то пошло не так при запуске этой автоматизации. Попробуй позже." }],
  [/^A one-time automation has one time\.$/, { bg: "Еднократната автоматизация има един час.", fr: "Une automatisation unique a une seule heure.", ru: "У разовой автоматизации одно время." }],
  [/^A weekly report runs on one day of the week\.$/, { bg: "Седмичният отчет се изпълнява в един ден от седмицата.", fr: "Le rapport hebdo s'exécute un seul jour de la semaine.", ru: "Недельный отчёт выполняется в один день недели." }],
  [/^Briefings and reports run once a day\.$/, { bg: "Брифингите и отчетите се изпълняват веднъж на ден.", fr: "Les briefings et rapports s'exécutent une fois par jour.", ru: "Брифинги и отчёты выполняются раз в день." }],
  [/^Give the automation a name\.$/, { bg: "Дай име на автоматизацията.", fr: "Donne un nom à l'automatisation.", ru: "Дай название автоматизации." }],
  [/^Leave at least 1 hour between two times\.$/, { bg: "Остави поне 1 час между два часа.", fr: "Laisse au moins 1 heure entre deux heures.", ru: "Оставь хотя бы 1 час между двумя временами." }],
  [/^Pick a date\.$/, { bg: "Избери дата.", fr: "Choisis une date.", ru: "Выбери дату." }],
  [/^Pick a time\.$/, { bg: "Избери час.", fr: "Choisis une heure.", ru: "Выбери время." }],
  [/^Pick at least one day\.$/, { bg: "Избери поне един ден.", fr: "Choisis au moins un jour.", ru: "Выбери хотя бы один день." }],
  [/^Pick when it should run\.$/, { bg: "Избери кога да се изпълнява.", fr: "Choisis quand elle doit s'exécuter.", ru: "Выбери, когда запускать." }],
  [/^An automation can run at most (\d+) times a day\.$/, { bg: "Автоматизацията може да се изпълнява най-много $1 пъти на ден.", fr: "Une automatisation peut s'exécuter au plus $1 fois par jour.", ru: "Автоматизация может выполняться не больше $1 раз в день." }],
  [/^Keep the name under (\d+) characters\.$/, { bg: "Името трябва да е под $1 знака.", fr: "Garde le nom sous $1 caractères.", ru: "Название должно быть короче $1 символов." }],
  [/^Keep the prompt under ([\d,]+) characters\.$/, { bg: "Заданието трябва да е под $1 знака.", fr: "Garde la consigne sous $1 caractères.", ru: "Задание должно быть короче $1 символов." }],
  [/^Write what Rosen should do\.$/, { bg: "Напиши какво да направи Rosen.", fr: "Écris ce que Rosen doit faire.", ru: "Напиши, что должен сделать Rosen." }],
  [/^Unknown automation type\.$/, { bg: "Непознат вид автоматизация.", fr: "Type d'automatisation inconnu.", ru: "Неизвестный тип автоматизации." }],
  [/^Unknown timezone\.$/, { bg: "Непозната часова зона.", fr: "Fuseau horaire inconnu.", ru: "Неизвестный часовой пояс." }],
  [/^That city name is too long\.$/, { bg: "Името на града е твърде дълго.", fr: "Ce nom de ville est trop long.", ru: "Название города слишком длинное." }],
  [/^Private notes can never be shared\.$/, { bg: "Личните бележки никога не могат да се споделят.", fr: "Les notes privées ne peuvent jamais être partagées.", ru: "Личными заметками делиться нельзя." }],
  [/^Sharing just changed\. Please try again\.$/, { bg: "Споделянето току-що се промени. Опитай пак.", fr: "Le partage vient de changer. Réessaie.", ru: "Доступ только что изменился. Попробуй ещё раз." }],
  [/^Sharing notes is a Rosen Pro feature\.$/, { bg: "Споделянето на бележки е функция на Rosen Pro.", fr: "Le partage de notes est une fonction Rosen Pro.", ru: "Делиться заметками — функция Rosen Pro." }],
  [/^Pick View only or Can edit\.$/, { bg: "Избери „Само преглед“ или „Може да редактира“.", fr: "Choisis Lecture seule ou Peut modifier.", ru: "Выбери «Только просмотр» или «Может редактировать»." }],
  [/^That's your own email\.$/, { bg: "Това е твоят собствен имейл.", fr: "C'est ton propre e-mail.", ru: "Это твоя собственная почта." }],
  [/^Couldn't check that email right now\. Please try again\.$/, { bg: "Не можах да проверя този имейл сега. Опитай пак.", fr: "Impossible de vérifier cet e-mail pour l'instant. Réessaie.", ru: "Не удалось проверить эту почту сейчас. Попробуй ещё раз." }],
  [/^No Rosen account uses that email\.$/, { bg: "Няма акаунт в Rosen с този имейл.", fr: "Aucun compte Rosen n'utilise cet e-mail.", ru: "Нет аккаунта Rosen с этой почтой." }],
  [/^A note can be shared with up to (\d+) people\.$/, { bg: "Бележка може да се сподели с до $1 души.", fr: "Une note peut être partagée avec $1 personnes au maximum.", ru: "Заметкой можно поделиться максимум с $1 людьми." }],
  [/^That person no longer has access\.$/, { bg: "Този човек вече няма достъп.", fr: "Cette personne n'a plus accès.", ru: "У этого человека больше нет доступа." }],
  [/^That note isn't shared with you any more\.$/, { bg: "Тази бележка вече не е споделена с теб.", fr: "Cette note n'est plus partagée avec toi.", ru: "Этой заметкой с тобой больше не делятся." }],
  [/^You can only view this note\.$/, { bg: "Можеш само да преглеждаш тази бележка.", fr: "Tu peux seulement lire cette note.", ru: "Эту заметку можно только просматривать." }],
  // 📨 Messaging apps (automations → Discord / Telegram), 12 Dec 2026
  [/^Sending automations to messaging apps is a Rosen Pro feature\.$/, { bg: "Изпращането на автоматизации към приложения за съобщения е функция на Rosen Pro.", fr: "L'envoi des automatisations vers les messageries est une fonction Rosen Pro.", ru: "Отправка автоматизаций в мессенджеры — функция Rosen Pro." }],
  [/^That isn't a Discord webhook link\. It starts with https:\/\/discord\.com\/api\/webhooks\/$/, { bg: "Това не е линк за Discord webhook. Започва с https://discord.com/api/webhooks/", fr: "Ce n'est pas un lien de webhook Discord. Il commence par https://discord.com/api/webhooks/", ru: "Это не ссылка на вебхук Discord. Она начинается с https://discord.com/api/webhooks/" }],
  [/^You've reached today's limit of (\d+) messages to (Discord|Telegram)\. Try again tomorrow\.$/, { bg: "Достигна дневния лимит от $1 съобщения към $2. Опитай пак утре.", fr: "Tu as atteint la limite du jour de $1 messages vers $2. Réessaie demain.", ru: "Ты достиг дневного лимита в $1 сообщений в $2. Попробуй завтра." }],
  [/^Discord says that webhook doesn't exist\. Copy the link again from Discord\.$/, { bg: "Discord казва, че този webhook не съществува. Копирай линка пак от Discord.", fr: "Discord dit que ce webhook n'existe pas. Recopie le lien depuis Discord.", ru: "Discord говорит, что такого вебхука нет. Скопируй ссылку из Discord ещё раз." }],
  [/^Discord is busy right now\. Try again in a minute\.$/, { bg: "Discord е зает в момента. Опитай пак след минута.", fr: "Discord est occupé en ce moment. Réessaie dans une minute.", ru: "Discord сейчас занят. Попробуй через минуту." }],
  [/^Couldn't reach Discord\. Try again in a minute\.$/, { bg: "Не успях да се свържа с Discord. Опитай пак след минута.", fr: "Impossible de joindre Discord. Réessaie dans une minute.", ru: "Не удалось связаться с Discord. Попробуй через минуту." }],
  [/^Discord isn't connected\.$/, { bg: "Discord не е свързан.", fr: "Discord n'est pas connecté.", ru: "Discord не подключён." }],
  [/^Telegram isn't connected\.$/, { bg: "Telegram не е свързан.", fr: "Telegram n'est pas connecté.", ru: "Telegram не подключён." }],
  [/^Discord stopped accepting Rosen's messages\. Connect it again\.$/, { bg: "Discord спря да приема съобщенията на Rosen. Свържи го отново.", fr: "Discord n'accepte plus les messages de Rosen. Reconnecte-le.", ru: "Discord перестал принимать сообщения Rosen. Подключи его заново." }],
  [/^Telegram stopped accepting Rosen's messages \(the bot may be blocked\)\. Connect it again\.$/, { bg: "Telegram спря да приема съобщенията на Rosen (може ботът да е блокиран). Свържи го отново.", fr: "Telegram n'accepte plus les messages de Rosen (le bot est peut-être bloqué). Reconnecte-le.", ru: "Telegram перестал принимать сообщения Rosen (возможно, бот заблокирован). Подключи его заново." }],
  [/^Couldn't send the test message\. Try again in a minute\.$/, { bg: "Не успях да изпратя тестовото съобщение. Опитай пак след минута.", fr: "Impossible d'envoyer le message de test. Réessaie dans une minute.", ru: "Не удалось отправить тестовое сообщение. Попробуй через минуту." }],
  [/^Telegram isn't set up on this Rosen yet\.$/, { bg: "Telegram още не е настроен в този Rosen.", fr: "Telegram n'est pas encore configuré sur ce Rosen.", ru: "Telegram в этом Rosen ещё не настроен." }],
  [/^This note just changed\. Reload it and try again\.$/, { bg: "Бележката току-що се промени. Презареди и опитай пак.", fr: "Cette note vient de changer. Recharge-la et réessaie.", ru: "Заметка только что изменилась. Обнови и попробуй ещё раз." }],
];

/** Localises a known English server message; unknown text is returned unchanged. */
export function localize(msg: string, lang: WLang): string {
  if (lang === "en" || typeof msg !== "string" || !msg) return msg;
  for (const [re, tr] of ERRORS) {
    const m = msg.match(re);
    if (m) return tr[lang].replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? "");
  }
  return msg;
}

/** Number of known server messages (for tests). */
export const KNOWN_MESSAGES = ERRORS.length;

/**
 * Rewrites the `error` / `message` fields of a JSON response into the request's language.
 * Streams (NDJSON) and non-JSON responses are passed through untouched.
 */
export async function localizeResponse(res: Response, lang: WLang): Promise<Response> {
  if (lang === "en") return res;
  const type = res.headers.get("content-type") || "";
  if (!type.startsWith("application/json")) return res;
  let data: any;
  try {
    data = await res.clone().json();
  } catch {
    return res;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return res;
  let changed = false;
  for (const k of ["error", "message"]) {
    if (typeof data[k] === "string") {
      const v = localize(data[k], lang);
      if (v !== data[k]) {
        data[k] = v;
        changed = true;
      }
    }
  }
  if (!changed) return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(data), { status: res.status, headers });
}
