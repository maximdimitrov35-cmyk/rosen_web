// Weather detection, ported from the Streamlit app (WEATHER_PATTERN, WEATHER_WEEK_PATTERN). Pure code: used by both the Worker and the browser (for the typing label).
// Python's \b understands Cyrillic letters; JavaScript's doesn't, so word edges are spelled out.

const L = "[\\p{L}\\p{N}_]";
const words = (body: string) => new RegExp(`(?<!${L})(?:${body})(?!${L})`, "iu");

export const WEATHER_PATTERN = words(
"weather|forecast|rain|raining|rainy|snow|snowing|snowy|umbrella|humid|humidity|sunny|windy|" +
"thunderstorms?|how (?:hot|cold|warm) is it|temperature (?:outside|today|tomorrow)|" +
"времето|прогноза(?:та)?|дъжд|вали|сняг|погода|météo|quel temps|clima|pronóstico|lluvia|" +
"wetter|chuva|previsão",
);

export const WEATHER_WEEK_PATTERN = words(
"week|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|" +
"next few days|7[-]day|седмица(?:та)?|уикенд(?:а)?|понеделник|вторник|сряда|четвъртък|петък|събота|неделя|" +
"semana|fin de semana|semaine|week-end|woche|wochenende|выходные",
);

/** Same as Streamlit's is_image_request (an image word plus an action word). */
export function looksLikeImageRequest(message: string): boolean {
const m = (message || "").toLowerCase();
const image = ["image", "picture", "photo", "illustration", "artwork", "drawing", "wallpaper", "poster", "logo"];
const action = ["create", "generate", "make", "draw", "render", "design", "paint"];
return image.some((w) => m.includes(w)) && action.some((w) => m.includes(w));
}

export function isWeatherRequest(message: string): boolean {
return Boolean(message) && WEATHER_PATTERN.test(message);
}

/** True when a text-only message is a weather question (not a picture request), like Streamlit. */
export function isWeatherQuestion(message: string, hasFiles = false): boolean {
  return !hasFiles && !looksLikeImageRequest(message) && isWeatherRequest(message);
}

// ---- Web search detection (based on Streamlit's SEARCH_PATTERN, tightened to avoid false hits) ----
// Dropped on purpose: bare "right now", "currently", "this week", "recent(ly)" and "online" — they fire on
// everyday chat ("I'm tired right now", "I have exams this week", "what's on my calendar this week").
// Those time words only count when they're part of a question about the world (see SEARCH_TIME_QUESTION).
export const SEARCH_PATTERN = words(
"(?<!binary |linear |depth-first |breadth-first |word |image )search(?: for| up| the web| online| it)?|" +
"look (?:it )?up|google it|on the internet|on the web|latest|(?<!good |bad |great |some |sad |happy )news|headlines|" +
"price of|stock price|how much (?:is|are|does|do) .{1,40}(?:cost|worth)|exchange rate|" +
"who won|who is winning|who's winning|final score|live score|score of|scores? (?:of|in|for) the|" +
"election results?|release date|" +
"търси|потърси|новини|последни(?:те)? новини|актуалн[\\p{L}]*|busca|buscar|noticias|cherche|actualités",
);
const SEARCH_TIME_QUESTION = new RegExp(
  `(?<!${L})(?:what|who|which|when|where|how|is|are|was|did|does)(?!${L}).{0,60}(?<!${L})(?:right now|currently|today|this week|these days|recently|at the moment)(?!${L})`,
  "iu",
);
/** Personal/planner questions stay with Rosen's own planner, not the web. */
const PERSONAL = new RegExp(`(?<!${L})(?:my|i|i'm|me|our)(?!${L})`, "iu");

export function isSearchRequest(message: string): boolean {
  if (!message) return false;
  if (SEARCH_PATTERN.test(message)) return true;
  return SEARCH_TIME_QUESTION.test(message) && !PERSONAL.test(message);
}

/** A text-only, non-picture, non-weather message that sounds like it needs the web. */
export function isSearchQuestion(message: string, hasFiles = false): boolean {
  return !hasFiles && !looksLikeImageRequest(message) && !isWeatherRequest(message) && isSearchRequest(message);
}

// Same phrases as Streamlit's QUIZ_REQUEST_PATTERNS: "quiz me", "test me", "practice questions"…
const QUIZ_PATTERN = new RegExp(
  "\\b(?:quiz me|test me|test my (?:knowledge|understanding)|quiz my knowledge|examine me|assess my knowledge|" +
    "evaluate my knowledge|assess me on|give me (?:a )?(?:quiz|test)|make me (?:a )?(?:quiz|test)|ask me questions|" +
    "give me questions? (?:about|on)|question me on|challenge me on|drill me on|put me to the test|practice questions?|" +
    "check what i know|see what i know)\\b",
  "i",
);

/** The user asked to be quizzed (adds Rosen's "quiz mode" instruction for that one message). */
export function isQuizRequest(message: string): boolean {
  return QUIZ_PATTERN.test(message || "");
}

// ---- 5.0w: "make me a checklist / table / chart…" → force the matching interactive block ----
// A thing-word only counts when the message asks for it (a make/show/give verb nearby, or "as/in/into a …"),
// so "my kitchen table" or "I saw a chart yesterday" stay normal chat. English + Bulgarian.
export type InteractiveKind = "quiz" | "checklist" | "progress" | "table" | "chart" | "diagram" | "task" | "event";

const ASK =
  "make|create|build|give|show|draw|generate|put|turn|organi[sz]e|format|display|plot|write|prepare|do|set up|" +
  "need|want|can (?:i|you)|could you|would you|please|lay (?:it|this|that|them) out|break (?:it|this|that) down|" +
  "направи|създай|дай|покажи|нарисувай|начертай|изготви|подреди|сложи|напиши|искам|трябва ми|може ли|моля";
const AS = "as|in|into|in the form of|като|във? (?:вид на|форма на)?|под формата на";
const near = (thing: string) =>
  new RegExp(
    `(?<!${L})(?:(?:${ASK})(?!${L})[^.!?\\n]{0,40}?|(?:${AS})\\s+(?:an?\\s+|the\\s+|една?\\s+)?)(?<!${L})(?:${thing})(?!${L})`,
    "iu",
  );

const KIND_PATTERNS: [InteractiveKind, RegExp][] = [
  ["quiz", near("quiz(?:zes)?|(?:practice |mock )?tests? (?:on|about|for (?:my|the) (?:exam|final|test))|practice tests?|mock tests?|practice questions?|multiple[- ]choice(?: questions?)?|flashcards?|тест(?:ове|а)?|викторин[аи]|куиз|въпроси с отговори")],
  ["quiz", words("изпитай ме|тествай ме|питай ме|провери (?:ме|знанията ми)|направи ми тест")],
  ["checklist", near("check ?-?lists?|to-?do(?: lists?)?|todo(?: lists?)?|tick ?lists?|packing lists?|shopping lists?|steps? (?:i|I) can tick|чек-?лист[аи]?|списък(?:а|ът)? (?:със задачи|за пазаруване|за багаж|за отмятане)|списъци")],
  ["checklist", words("checklist|to-?do list|чек-?лист")],
  ["progress", near("progress bars?|progress meters?|прогрес(?: бар)?|лента за напредък")],
  ["table", near("tables?|spreadsheet|comparison table|таблиц[аи]")],
  ["chart", near("charts?|graphs?|bar charts?|pie charts?|line charts?|график[аи]?|диаграм[аи]|кръгова диаграма|стълбовидна диаграма")],
  ["diagram", near("diagrams?|flow ?charts?|flow diagram|process map|mind ?map|timeline|step[- ]by[- ]step diagram|схем[аи]|блок-?схем[аи]")],
  ["task", words("add (?:it|this|that|them)? ?(?:as an? |to my |into my )tasks?|(?:make|create|set) (?:it|this|that|them)? ?(?:an? |as an? )?(?:task|reminder)s?|remind me(?: to| about| on| at)?|добави (?:го |я |ги |това )?(?:като |в )?задач[аи]|напомни ми|направи (?:го |това )?задача")],
  ["event", words("(?:add|put|schedule|book|save) (?:it|this|that|them)?.{0,30}(?:my |the )?calendar|calendar event|(?:add|create|make) (?:an? )?event|добави (?:го |това )?(?:в|към) календара|сложи (?:го |това )?в календара|събитие в календара|насрочи")],
];

const CODE_WORDS = words("html|css|sql|python|javascript|typescript|js|react|code|coding|latex|matplotlib|markdown|excel formula|c\\+\\+|java");

/** Which interactive blocks the user explicitly asked for (empty = normal chat). Planner kinds only when canPlan. */
export function interactiveKinds(message: string, canPlan = true): InteractiveKind[] {
  const m = message || "";
  if (!m.trim()) return [];
  const found = new Set<InteractiveKind>();
  if (isQuizRequest(m)) found.add("quiz");
  for (const [kind, re] of KIND_PATTERNS) if (re.test(m)) found.add(kind);
  // "chart" from "flow chart" belongs to diagram only.
  if (found.has("chart") && found.has("diagram") && /flow ?charts?/i.test(m) && !/(?<![\p{L}])(?:bar|pie|line) (?:chart|graph)|graph/iu.test(m)) found.delete("chart");
  // "make a table in HTML", "plot a chart in Python": they want code, not app UI.
  if (CODE_WORDS.test(m)) for (const kind of [...found]) if (kind !== "quiz" && kind !== "task" && kind !== "event") found.delete(kind);
  if (!canPlan) {
    found.delete("task");
    found.delete("event");
  }
  return [...found];
}

// ---- 4.0w: "check my notes…" → Rosen must ask first (card: Allow this once / Allow for the whole chat / Deny) ----
// Only an explicit ask about the user's own notes counts; "I lost my notes in class" stays normal chat.
const NOTE_VERB =
  "check|read|look(?: at| in| through| into)?|search|scan|go through|use|see|open|find|pull up|summari[sz]e|review|quiz me on|based on|according to|from|what(?:'s| is| does| do)";
const NOTES_PATTERN = new RegExp(
  `(?<!${L})(?:(?:${NOTE_VERB})(?!${L})[^.!?\\n]{0,30}?(?<!${L})(?:my|my own|the) notes?(?!${L})|my notes? (?:say|says|said|about|on|for)(?!${L})|` +
    `what (?:did|have) i (?:write|written|wrote|note|noted|jot|jotted)(?: down)?(?!${L})|notes? (?:i|I) (?:wrote|made|took|saved)(?!${L}))`,
  "iu",
);
const NOTES_PATTERN_BG = new RegExp(
  `(?<!${L})(?:(?:провери|виж|прочети|погледни|потърси|използвай|отвори|намери|прегледай|обобщи|какво пише|според|от|в)(?!${L})[^.!?\\n]{0,30}?(?<!${L})(?:бележките ми|моите бележки|бележката ми|моята бележка|записките ми|моите записки|бележките)(?!${L})|` +
    `какво (?:съм )?(?:написал|написала|записал|записала|писал|писала)(?!${L}))`,
  "iu",
);

/** The user explicitly asked Rosen to look at their notes (signed-in chats only). */
export function isNotesRequest(message: string): boolean {
  const m = message || "";
  if (!m.trim() || m.length > 2000) return false;
  return NOTES_PATTERN.test(m) || NOTES_PATTERN_BG.test(m);
}
