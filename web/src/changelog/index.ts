// 📰 Changelog text, bundled like the Update Log (no Firestore reads, no Groq tokens).
// English is the source of truth; for any version a translation is missing, the English entry is shown.
import EN_CHANGELOG from "./en";
import type { ChangelogEntry } from "./types";
import type { Lang } from "../i18n";
import { CHANGELOG_VERSION } from "../changelogVersion";

export type { ChangelogEntry, ChangelogItem } from "./types";
export { EN_CHANGELOG };

const loaders: Record<Exclude<Lang, "en">, () => Promise<{ default: ChangelogEntry[] }>> = {
  bg: () => import("./bg"),
  fr: () => import("./fr"),
  ru: () => import("./ru"),
};

/** English entries (newest first), each swapped for its translation when one exists for that version. */
export function mergeChangelog(en: ChangelogEntry[], tr: ChangelogEntry[] | null | undefined): ChangelogEntry[] {
  const byVersion = new Map((tr || []).filter((e) => e && e.items?.length).map((e) => [e.version, e]));
  return [...en].sort((a, b) => b.version - a.version).map((e) => byVersion.get(e.version) || e);
}

/** Only released entries are shown: a drafted entry (version > CHANGELOG_VERSION) stays hidden until the bump. */
export const releasedOnly = (list: ChangelogEntry[], current: number = CHANGELOG_VERSION) => list.filter((e) => e.version <= current);

export async function loadChangelog(lang: Lang): Promise<ChangelogEntry[]> {
  if (lang === "en" || !(lang in loaders)) return releasedOnly(mergeChangelog(EN_CHANGELOG, null));
  try {
    const mod = await loaders[lang as Exclude<Lang, "en">]();
    return releasedOnly(mergeChangelog(EN_CHANGELOG, mod.default));
  } catch {
    return releasedOnly(mergeChangelog(EN_CHANGELOG, null));
  }
}
