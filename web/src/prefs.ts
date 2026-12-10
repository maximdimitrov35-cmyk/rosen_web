import { detectLang, getLang, isLang, setLang, type Lang } from "./i18n";

/** 4.4w Languages and Light Mode. Choices are cached in localStorage (so the theme is
 *  applied before first paint by the little script in index.html) and, when signed in,
 *  saved on the account through PUT /api/settings. */
export type ThemeChoice = "light" | "dark" | "device";
export interface Prefs {
  language: Lang;
  theme: ThemeChoice;
}
export const PREFS_KEY = "rosen_prefs";
export const isTheme = (v: unknown): v is ThemeChoice => v === "light" || v === "dark" || v === "device";

/** Bar colours for <meta name="theme-color">, matching --bg in each theme. */
export const THEME_COLORS = { dark: "#0f0f12", light: "#f7f6fb" } as const;

export function readCachedPrefs(): Prefs {
  let raw: any = null;
  try {
    raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
  } catch {
    raw = null;
  }
  return {
    language: isLang(raw?.language) ? raw.language : detectLang(),
    theme: isTheme(raw?.theme) ? raw.theme : "device",
  };
}

function cache(p: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private mode etc. — the choice still applies for this visit */
  }
}

const deviceDark = () => {
  try {
    // Same rule as index.html: light only when the device asks for light; otherwise dark (as before 4.4w).
    return !window.matchMedia("(prefers-color-scheme: light)").matches;
  } catch {
    return true;
  }
};
export const resolveTheme = (choice: ThemeChoice): "light" | "dark" =>
  choice === "device" ? (deviceDark() ? "dark" : "light") : choice;

let themeChoice: ThemeChoice = "device";
let mql: MediaQueryList | null = null;
const onDeviceChange = () => themeChoice === "device" && paint();
const themeListeners = new Set<(t: ThemeChoice) => void>();

function paint() {
  const resolved = resolveTheme(themeChoice);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = THEME_COLORS[resolved];
}

/** Applies a theme choice now; "device" keeps following the phone/computer setting live. */
export function applyTheme(choice: ThemeChoice) {
  themeChoice = choice;
  if (!mql && typeof window !== "undefined" && window.matchMedia) {
    try {
      mql = window.matchMedia("(prefers-color-scheme: light)");
      mql.addEventListener?.("change", onDeviceChange);
    } catch {
      mql = null;
    }
  }
  paint();
  themeListeners.forEach((f) => f(choice));
}
export const getTheme = () => themeChoice;
export function onThemeChange(f: (t: ThemeChoice) => void) {
  themeListeners.add(f);
  return () => void themeListeners.delete(f);
}

export const currentPrefs = (): Prefs => ({ language: getLang(), theme: themeChoice });

/** Runs once before the first render: cached/browser language + cached/device theme. */
export async function initPrefs(): Promise<Prefs> {
  const p = readCachedPrefs();
  applyTheme(p.theme);
  await setLang(p.language);
  return currentPrefs();
}

type Saver = (p: Partial<Prefs>) => Promise<unknown>;
let saver: Saver | null = null;
/** Signed in: ChatApp/App registers the account saver. Signed out/guest: null = this browser only. */
export function setPrefsSaver(f: Saver | null) {
  saver = f;
}

/** User changed something in Settings or on the login page. Applies now, caches, then saves to the account. */
export async function updatePrefs(change: Partial<Prefs>): Promise<{ saved: boolean }> {
  if (change.theme && isTheme(change.theme)) applyTheme(change.theme);
  if (change.language && isLang(change.language)) await setLang(change.language);
  cache(currentPrefs());
  if (!saver) return { saved: false };
  await saver(change);
  return { saved: true };
}

/** Signed in: the account's saved choices win over this browser's cache. Missing ones are left alone. */
export async function adoptAccountPrefs(s: { language?: string; theme?: string } | undefined | null) {
  if (!s) return;
  if (isTheme(s.theme)) applyTheme(s.theme);
  if (isLang(s.language) && s.language !== getLang()) await setLang(s.language);
  cache(currentPrefs());
}
