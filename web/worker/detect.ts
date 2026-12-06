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
