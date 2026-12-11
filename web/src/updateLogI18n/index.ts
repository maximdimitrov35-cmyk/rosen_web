// Translated Update Log (4.4w). English in ../updateLog.ts is the source of truth.
// Each translation records the hash of the English text it was made from; if Max edits the
// English log, the hash no longer matches and that language shows English until re-translated.
import { PAST_UPDATES, UPDATE_LOG } from "../updateLog";
import { textHash } from "../textHash";
import type { Lang } from "../i18n";

export type UpdateLogText = { pastLabel: string; PAST_UPDATES: string; UPDATE_LOG: string };
export type LoadedUpdateLog = UpdateLogText & { translated: boolean };
export type UpdateLogTranslation = UpdateLogText & { sourceHash: string };

export const EN_UPDATE_LOG: UpdateLogText = { pastLabel: "🟢 ROSEN AI — PAST UPDATES", PAST_UPDATES, UPDATE_LOG };
export const englishLogHash = () => textHash(PAST_UPDATES + "\u0000" + UPDATE_LOG);

/** Uses the translation only if it was made from the current English text. */
export function pickLog(en: UpdateLogText, tr: UpdateLogTranslation | null | undefined, currentHash: string): LoadedUpdateLog {
  if (tr && tr.sourceHash === currentHash && tr.PAST_UPDATES && tr.UPDATE_LOG && tr.pastLabel) {
    return { pastLabel: tr.pastLabel, PAST_UPDATES: tr.PAST_UPDATES, UPDATE_LOG: tr.UPDATE_LOG, translated: true };
  }
  return { ...en, translated: false };
}

const loaders: Record<Exclude<Lang, "en">, () => Promise<{ default: UpdateLogTranslation }>> = {
  bg: () => import("./bg"),
  fr: () => import("./fr"),
  ru: () => import("./ru"),
};

export async function loadUpdateLog(lang: Lang): Promise<LoadedUpdateLog> {
  if (lang === "en" || !(lang in loaders)) return { ...EN_UPDATE_LOG, translated: false };
  try {
    const mod = await loaders[lang as Exclude<Lang, "en">]();
    return pickLog(EN_UPDATE_LOG, mod.default, englishLogHash());
  } catch {
    return { ...EN_UPDATE_LOG, translated: false };
  }
}
