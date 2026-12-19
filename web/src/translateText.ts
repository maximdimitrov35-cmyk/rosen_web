// 4.4w fixes: shared by the browser and the Worker for automatic chat / chat-title translation.
// Pure functions, no imports: cheap language guessing (to skip messages that are already in the
// app language without asking the AI), a content hash (so a cached translation is only used while
// the text is unchanged), and protecting code / interactive blocks so they're never translated.

export type TLang = "en" | "bg" | "fr" | "ru";

/** FNV-1a 32-bit over UTF-16 code units, 8 hex chars. */
export function contentHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const EN = new Set("the and is are you your to of what it my in that this for with have do not was be can how i me we they he she at on".split(" "));
const FR = new Set("le la les et est un une des je tu pas que pour avec ça c'est il elle nous vous ils du de au aux mon ma mes ton ta ce qui dans sur".split(" "));
const BG = new Set("съм си е са ще във това какво как той тя ние вие те на за от с и не да ли ми ти го я му й беше бих".split(" "));
const RU = new Set("это что как ты я вы он она мы они не на в и с по но так меня тебя его её был была есть уже очень".split(" "));

/**
 * Best guess at the language of `s` among en / bg / fr / ru, or null when unsure
 * (too short, numbers/emoji only, or mixed).
 */
export function guessLang(s: string): TLang | null {
  const text = stripForGuess(s);
  const letters = text.match(/\p{L}/gu) || [];
  if (letters.length < 4) return null;
  const cyr = letters.filter((c) => /[\u0400-\u04FF]/.test(c)).length;
  const share = cyr / letters.length;
  const words = text.toLowerCase().match(/[\p{L}']+/gu) || [];
  if (share >= 0.6) {
    let bg = 0, ru = 0;
    if (/[ыэё]/i.test(text)) ru += 3;
    if (/[\p{L}]ъ[\p{L}]/iu.test(text)) bg += 2; // Bulgarian uses ъ inside words a lot (съм, във, къде)
    if (/(^|[^\p{L}])(ще|съм|във|това|какво|който|която|които|нещо)([^\p{L}]|$)/iu.test(text)) bg += 2;
    for (const w of words) {
      if (BG.has(w)) bg++;
      if (RU.has(w)) ru++;
    }
    if (bg > ru) return "bg";
    if (ru > bg) return "ru";
    return null;
  }
  if (share <= 0.1) {
    let en = 0, fr = 0;
    if (/[éèêàçùûôîœ]/i.test(text)) fr += 2;
    for (const w of words) {
      if (EN.has(w)) en++;
      if (FR.has(w)) fr++;
    }
    if (en === 0 && fr === 0) return null;
    if (en >= fr * 2 && en >= 1) return "en";
    if (fr >= en * 2 && fr >= 1) return "fr";
    return null;
  }
  return null;
}

/** Text without code, links and interactive blocks, for guessing only. */
function stripForGuess(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\[\[(?:ROSEN_)?([A-Z_]+)\]\][\s\S]*?\[\[\/(?:ROSEN_)?\1\]\]/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
}

/**
 * Should this text be sent for translation into `target`?
 * false when it's clearly already in `target`, or there is nothing to translate.
 */
export function needsTranslation(s: string, target: TLang): boolean {
  const text = stripForGuess(s);
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (letters < 2) return false; // numbers, emoji, code only
  const g = guessLang(s);
  if (g) return g !== target;
  const cyr = (text.match(/[\u0400-\u04FF]/g) || []).length;
  // Unsure: if the alphabet clearly differs from the target's, translate; otherwise let the AI decide
  // (it returns the text unchanged when it's already in the target language).
  if ((target === "bg" || target === "ru") && cyr === 0) return true;
  if ((target === "en" || target === "fr") && cyr > letters / 2) return true;
  return letters >= 12; // short and unsure (e.g. "ok", "lol") → leave it
}

const BLOCK_RE = /```[\s\S]*?```|\[\[(?:ROSEN_)?(CARD|TABLE|PROGRESS|QUIZ|CHECKLIST|CHART|DIAGRAM|TASK|EVENT|CALENDAR_ACTION|FLASHCARDS|STUDYPLAN|CANVAS)\]\][\s\S]*?\[\[\/(?:ROSEN_)?\1\]\]|`[^`\n]+`|https?:\/\/[^\s)>\]]+/g;

/** Replaces code blocks, inline code, links and interactive blocks with ⟦0⟧, ⟦1⟧… so they stay exactly as they are. */
export function protect(s: string): { text: string; pieces: string[] } {
  const pieces: string[] = [];
  const text = s.replace(BLOCK_RE, (m) => {
    pieces.push(m);
    return `⟦${pieces.length - 1}⟧`;
  });
  return { text, pieces };
}

/** Puts the protected pieces back. null if the translation lost or duplicated a placeholder (then the original is kept). */
export function restore(translated: string, pieces: string[]): string | null {
  for (let i = 0; i < pieces.length; i++) {
    const n = translated.split(`⟦${i}⟧`).length - 1;
    if (n !== 1) return null;
  }
  return translated.replace(/⟦(\d+)⟧/g, (m, i) => (Number(i) < pieces.length ? pieces[Number(i)] : m));
}

/** Messages that are never translated: generated-image captions, the notes card, empty text. */
export function translatable(m: { role?: string; type?: string; content?: string }): boolean {
  if (m.role !== "user" && m.role !== "assistant") return false;
  if (m.type === "notes_permission" || m.type === "image") return false;
  const c = String(m.content || "");
  if (!c.trim() || c.startsWith("Generated image:")) return false;
  return true;
}

export const LANG_NAMES: Record<TLang, string> = { en: "English", bg: "Bulgarian", fr: "French", ru: "Russian" };
