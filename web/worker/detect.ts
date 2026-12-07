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
