// Phase 5: live weather (Open-Meteo), ported from Streamlit.
import type { Env } from "./firestore";
import { WEATHER_WEEK_PATTERN } from "./detect";

export const LEAN_HISTORY_LIMIT = 6;

export const LOCATION_NEEDED_TEXT =
  "I do not have a location provided in order to respond to your question. " +
  "Please allow location permissions to continue.\n\n" +
  "Tap **Allow** on your browser's pop-up, then ask me again.";
export const LOCATION_BLOCKED_TEXT =
  "I do not have a location provided in order to respond to your question. " +
  "Please allow location permissions to continue.\n\n" +
  "Location is blocked for Rosen. Tap the 🔒 next to the address bar, turn **Location** on, " +
  "reload the page, then ask me again.";

export interface Geo {
  lat: number;
  lon: number;
}

/** Accepts {lat, lon} from the browser, rounded to ~1 km. Never stored. */
export function cleanGeo(raw: unknown): Geo | null {
  const g = raw as { lat?: unknown; lon?: unknown } | null;
  const lat = Number(g?.lat);
  const lon = Number(g?.lon);
  if (!g || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };
}

const WMO: Record<number, string> = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
  45: "fog", 48: "freezing fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
  56: "light freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain",
  66: "light freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
  80: "light rain showers", 81: "rain showers", 82: "violent rain showers",
  85: "light snow showers", 86: "heavy snow showers",
  95: "thunderstorm", 96: "thunderstorm with light hail", 99: "thunderstorm with heavy hail",
};

const cAndF = (c: unknown) => {
  const n = typeof c === "number" ? c : NaN;
  return Number.isFinite(n) ? `${Math.round(n)}°C / ${Math.round((n * 9) / 5 + 32)}°F` : "unknown";
};

/** Open-Meteo forecast (free, no key). Cloudflare caches it 10 minutes per rounded location. */
export async function fetchWeather(geo: Geo): Promise<any> {
  const params = new URLSearchParams({
    latitude: String(geo.lat),
    longitude: String(geo.lon),
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "7",
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
    cf: { cacheTtl: 600, cacheEverything: true },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  return res.json();
}

/** Same text block as Streamlit's build_weather_context (3 days unless a week/day is named). */
export async function weatherContext(geo: Geo, question: string): Promise<string> {
  const days = WEATHER_WEEK_PATTERN.test(question || "") ? 7 : 3;
  let data: any;
  try {
    data = await fetchWeather(geo);
  } catch (err) {
    console.error("Open-Meteo weather lookup failed", String(err));
    return (
      "LIVE WEATHER: The weather service could not be reached just now. " +
      "Tell the user you couldn't get the weather right now and to try again in a minute."
    );
  }
  const current = data.current || {};
  const daily = data.daily || {};
  const wind = current.wind_speed_10m;
  const lines = [
    "LIVE WEATHER for the user's approximate location (from their browser), via Open-Meteo:",
    `- Timezone: ${data.timezone || "unknown"} (local time of reading: ${current.time || "unknown"})`,
    `- Now: ${WMO[current.weather_code] || "unknown conditions"}, ${cAndF(current.temperature_2m)} ` +
      `(feels like ${cAndF(current.apparent_temperature)}), humidity ${current.relative_humidity_2m ?? "?"}%, ` +
      `wind ${wind ?? "?"} km/h (${Math.round((wind || 0) * 0.621)} mph), precipitation ${current.precipitation ?? 0} mm`,
    "- Next days:",
  ];
  (daily.time || []).slice(0, days).forEach((day: string, i: number) => {
    try {
      lines.push(
        `  ${day}: ${WMO[daily.weather_code[i]] || "unknown"}, high ${cAndF(daily.temperature_2m_max[i])}, ` +
          `low ${cAndF(daily.temperature_2m_min[i])}, chance of rain ${daily.precipitation_probability_max[i]}%`,
      );
    } catch {
      /* skip a broken day */
    }
  });
  lines.push(
    "Answer the user's weather question from this data only. Use °F and mph if the timezone is in the " +
      "United States, otherwise °C and km/h, unless the user asks otherwise. Don't mention coordinates.",
  );
  return lines.join("\n");
}

/** Hide API keys if they ever show up in an error. */
export function maskSecrets(text: string): string {
  return String(text || "")
    .replace(/gsk_[A-Za-z0-9]+/g, "gsk_…")
    .replace(/(key=|Bearer\s+)[^&\s"']+/gi, "$1…")
    .slice(0, 300);
}

// ---------------------------------------------------------------------------------------------------
// 4.3w Pro Phase 3 (🤖 Automations): weather for a city the user TYPED into an automation.
// Browser location is never saved, so scheduled jobs only get weather from a typed city, turned into
// coordinates once (when the job is saved) with Open-Meteo's free geocoding API (no key).

/** "Sofia" → {name: "Sofia, Bulgaria", lat, lon}, or null when nothing matches / the service is down. */
export async function geocodeCity(name: string, lang = "en"): Promise<{ name: string; lat: number; lon: number } | null> {
  const q = String(name || "").trim().slice(0, 80);
  if (!q) return null;
  const params = new URLSearchParams({ name: q, count: "1", language: lang, format: "json" });
  try {
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const r = data?.results?.[0];
    const geo = cleanGeo({ lat: r?.latitude, lon: r?.longitude });
    if (!r || !geo) return null;
    const label = [r.name, r.admin1 && r.admin1 !== r.name ? r.admin1 : "", r.country].filter(Boolean).join(", ").slice(0, 120);
    return { name: label || q, ...geo };
  } catch {
    return null;
  }
}

/** One short line for a briefing: "Sofia: partly cloudy, high 8°C / 46°F, low 1°C / 34°F, rain 20%". Null when it fails. */
export async function weatherLine(city: { name: string; lat: number; lon: number }): Promise<string | null> {
  try {
    const d = await fetchWeather({ lat: city.lat, lon: city.lon });
    const day = d?.daily || {};
    if (!Array.isArray(day.time) || !day.time.length) return null;
    return (
      `${city.name}: ${WMO[day.weather_code?.[0]] || "unknown"}, high ${cAndF(day.temperature_2m_max?.[0])}, ` +
      `low ${cAndF(day.temperature_2m_min?.[0])}, rain ${day.precipitation_probability_max?.[0] ?? "?"}%`
    );
  } catch {
    return null;
  }
}
