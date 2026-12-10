import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from "react";
import en from "./en";
import type { Plural } from "./types";

export type Lang = "en" | "bg" | "fr" | "ru";
/** Language names are shown in their own language in the picker. */
export const LANGS: { code: Lang; name: string }[] = [
  { code: "en", name: "English" },
  { code: "bg", name: "Български" },
  { code: "fr", name: "Français" },
  { code: "ru", name: "Русский" },
];
export const isLang = (v: unknown): v is Lang => v === "en" || v === "bg" || v === "fr" || v === "ru";

type Dict = typeof en;
type NS = keyof Dict;
type StrKeys<T> = { [K in keyof T & string]: T[K] extends string ? K : never }[keyof T & string];
type PluralKeys<T> = { [K in keyof T & string]: T[K] extends Plural ? K : never }[keyof T & string];
/** "chat.newChat" style keys. A typo or missing English key fails `tsc`. */
export type TKey = { [N in NS]: `${N}.${StrKeys<Dict[N]>}` }[NS];
export type PKey = { [N in NS]: `${N}.${PluralKeys<Dict[N]>}` }[NS];
export type Params = Record<string, string | number>;

const loaders: Record<Exclude<Lang, "en">, () => Promise<{ default: unknown }>> = {
  bg: () => import("./bg"),
  fr: () => import("./fr"),
  ru: () => import("./ru"),
};
const dicts: Partial<Record<Lang, Dict>> = { en };

let current: Lang = "en";
const listeners = new Set<(l: Lang) => void>();

/** BCP 47 tag for Intl. English keeps the browser default (as before 4.4w). */
export const LOCALE_TAGS: Record<Lang, string | undefined> = { en: undefined, bg: "bg-BG", fr: "fr-FR", ru: "ru-RU" };
export const getLang = () => current;
/** Locale for dates/numbers in the chosen language (undefined = browser default for English). */
export const dateLocale = () => LOCALE_TAGS[current];

/** Browser preference: bg / fr / ru if the browser prefers one of those, else English. */
export function detectLang(langs?: readonly string[]): Lang {
  const list = langs ?? (typeof navigator !== "undefined" ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : []);
  for (const raw of list) {
    const base = String(raw || "").toLowerCase().split("-")[0];
    if (base === "en") return "en";
    if (isLang(base)) return base;
  }
  return "en";
}

export async function loadLang(lang: Lang): Promise<void> {
  if (dicts[lang]) return;
  if (lang === "en") return;
  const mod = await loaders[lang]();
  dicts[lang] = mod.default as Dict;
}

/** Switches language (loads its dictionary first). Falls back to English if loading fails. */
export async function setLang(lang: Lang): Promise<Lang> {
  try {
    await loadLang(lang);
  } catch {
    lang = "en";
  }
  current = lang;
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  listeners.forEach((f) => f(lang));
  return lang;
}

function lookup(key: string): unknown {
  const dot = key.indexOf(".");
  const ns = key.slice(0, dot), k = key.slice(dot + 1);
  const pick = (d: Dict | undefined) => (d as any)?.[ns]?.[k];
  const v = pick(dicts[current]);
  return v === undefined || v === "" ? pick(en) : v;
}

const fill = (s: string, params?: Params) =>
  params ? s.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m)) : s;

/** Translate a key in the current language, with {name} placeholders. */
export function t(key: TKey, params?: Params): string {
  const v = lookup(key as string);
  return typeof v === "string" ? fill(v, params) : (key as string);
}

const ruleCache = new Map<string, Intl.PluralRules>();
/** Plural: picks one/few/many/other via Intl.PluralRules for the current language. {n} is the count. */
export function tp(key: PKey, n: number, params?: Params): string {
  const k: string = key;
  const v = lookup(k) as Plural | undefined;
  if (!v || typeof v !== "object") return k;
  let rules = ruleCache.get(current);
  if (!rules) ruleCache.set(current, (rules = new Intl.PluralRules(current)));
  const cat = rules.select(n) as keyof Plural;
  const enV = (en as any)[k.split(".")[0]]?.[k.slice(k.indexOf(".") + 1)] as Plural | undefined;
  const form = v[cat] ?? v.other ?? enV?.other ?? k;
  return fill(form, { n: n.toLocaleString(dateLocale()), ...params });
}

const LangCtx = createContext<Lang>("en");

/** Re-renders everything under it when the language changes. */
export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setL] = useState<Lang>(current);
  useEffect(() => {
    const f = (l: Lang) => setL(l);
    listeners.add(f);
    setL(current);
    return () => void listeners.delete(f);
  }, []);
  return createElement(LangCtx.Provider, { value: lang }, children);
}

/** Use in components so they re-render on language change. Returns t/tp plus the language. */
export function useT() {
  const lang = useContext(LangCtx);
  return { t, tp, lang, locale: LOCALE_TAGS[lang] };
}
