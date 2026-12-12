// 🔊 Rosen talks back (read aloud) — text rules for the browser's own voice (window.speechSynthesis).
//
// Why the browser voice: Max chose it on 11 Dec 2026 over Cloudflare Workers AI. The Workers AI voices left
// (Deepgram Aura) speak English/Spanish only and the free plan allowed ~6–10 plays a day for all of Rosen.
// The device's voice is free, unlimited, works for guests too and speaks French, Bulgarian or Russian when the
// phone/PC has that voice installed. Nothing is sent to the Worker.

import { normalizeTags } from "./blocks";

export type SpeechLang = "en" | "fr" | "bg" | "ru" | "other";
/** BCP-47 language prefixes the browser voices are matched against. */
export const SPEECH_BCP47: Record<Exclude<SpeechLang, "other">, string> = { en: "en", fr: "fr", bg: "bg", ru: "ru" };
/** Longest piece handed to the voice at once (iPhone Safari and Chrome cut off very long utterances). */
export const SPEECH_CHUNK = 220;

const BLOCK_RE = /\[\[(?:ROSEN_)?([A-Z_]+)\]\][\s\S]*?\[\[\/(?:ROSEN_)?\1\]\]/g;
const OPEN_BLOCK_TAIL_RE = /\[\[(?:ROSEN_)?[A-Z_]+\]\][\s\S]*$/;
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]/gu;

/**
 * Turns a Rosen reply into plain sentences for the voice: drops interactive [[ROSEN_X]] blocks, code blocks,
 * LaTeX, HTML, links' addresses, bare URLs, emoji and Markdown symbols. Table rows become comma lists.
 */
export function cleanForSpeech(input: string): string {
  let s = normalizeTags(String(input || "")).replace(/\r\n?/g, "\n");
  s = s.replace(BLOCK_RE, "\n").replace(OPEN_BLOCK_TAIL_RE, "\n").replace(/\[\[\/?[A-Z_]+\]\]/g, " ");
  s = s.replace(/```[\s\S]*?```/g, "\n").replace(/```[\s\S]*$/, "\n").replace(/~~~[\s\S]*?~~~/g, "\n");
  s = s
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/\\\[[\s\S]*?\\\]/g, " ")
    .replace(/\\\([\s\S]*?\\\)/g, " ")
    .replace(/\$(?:\S[^$\n]{0,198}?\S|\S)\$(?!\d)/g, " "); // inline $x^2$ (no lookbehind: older iPhones)
  s = s.replace(/<[^>\n]{1,200}>/g, " ");
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[([^\]]+)\]\((?:[^()\s]|\([^)]*\))*\)/g, "$1");
  s = s.replace(/\b(?:https?:\/\/|www\.)[^\s)]+/gi, " ");
  s = s.replace(/`([^`\n]*)`/g, "$1").replace(/`/g, "");
  const lines: string[] = [];
  for (let line of s.split("\n")) {
    line = line.trim();
    if (!line) continue;
    if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line)) continue; // table separator
    if (/^([-*_]\s*){3,}$/.test(line)) continue; // horizontal rule
    if (line.includes("|")) line = line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()).filter(Boolean).join(", ");
    line = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^>\s?/, "")
      .replace(/^[-*+•]\s+/, "")
      .replace(/\*\*|__|~~/g, "")
      .replace(/(^|[^\p{L}\p{N}])[*_]([^*_\n]+?)[*_](?=[^\p{L}\p{N}]|$)/gu, "$1$2")
      .replace(/[*#]/g, "")
      .replace(EMOJI_RE, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line || !/[\p{L}\p{N}]/u.test(line)) continue;
    if (!/[.!?…:;,]["')\]»“”]?$/.test(line)) line += ".";
    lines.push(line);
  }
  return lines.join(" ").replace(/\s+([.,!?;:])/g, "$1").replace(/\s+/g, " ").trim();
}

/** Splits text into pieces of at most `max` characters at sentence ends (then commas, then spaces). */
export function splitForSpeech(text: string, max: number = SPEECH_CHUNK): string[] {
  const sentences = text.match(/[^.!?…]+[.!?…]+["')\]»“”]*\s*|[^.!?…]+$/g) || [];
  const out: string[] = [];
  let cur = "";
  const push = (piece: string) => {
    piece = piece.trim();
    if (!piece) return;
    if (piece.length > max) {
      if (cur) out.push(cur), (cur = "");
      let rest = piece;
      while (rest.length > max) {
        const head = rest.slice(0, max);
        let cut = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "));
        if (cut < max * 0.4) cut = head.lastIndexOf(" ");
        if (cut < max * 0.4) cut = max;
        out.push(rest.slice(0, cut + (rest[cut] === " " ? 0 : 1)).trim());
        rest = rest.slice(cut + 1).trim();
      }
      cur = rest;
      return;
    }
    if (cur && cur.length + 1 + piece.length > max) out.push(cur), (cur = piece);
    else cur = cur ? `${cur} ${piece}` : piece;
  };
  for (const s of sentences) push(s);
  if (cur) out.push(cur);
  return out.filter(Boolean);
}

/** Minimal shape of a browser SpeechSynthesisVoice (so tests can fake it). */
export interface VoiceLike {
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

/**
 * Best device voice for a language, or null when the device has none. Prefers natural/enhanced voices,
 * then voices on the device (localService), then the default one. English prefers en-US/en-GB.
 */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], lang: SpeechLang): V | null {
  if (lang === "other") return null;
  const want = SPEECH_BCP47[lang];
  const matches = voices.filter((v) => String(v.lang || "").toLowerCase().replace("_", "-").split("-")[0] === want);
  if (!matches.length) return null;
  const score = (v: V) =>
    (/natural|neural|enhanced|premium|online/i.test(v.name) ? 8 : 0) +
    (/google|microsoft|siri|samantha|daniel|amélie|thomas|milena|yuri|daria/i.test(v.name) ? 2 : 0) +
    (v.localService ? 2 : 0) +
    (v.default ? 1 : 0) +
    (lang === "en" && /en[-_](us|gb)/i.test(v.lang) ? 3 : 0) +
    (/novelty|whisper|bells|bad news|bahh|boing|bubbles|cellos|jester|organ|superstar|trinoids|wobble|zarvox|albert|fred|junior|ralph|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i.test(v.name) ? -20 : 0);
  return [...matches].sort((a, b) => score(b) - score(a))[0];
}

const FR_WORDS = new Set(
  "le la les des un une du de est et je tu il elle nous vous ils elles ce cette ces pas que qui pour avec dans sur mais très c'est j'ai tu es oui non être avoir faire comme aussi plus ton ta tes mon ma mes ton votre leur au aux où ça voici voilà bonjour merci".split(" "),
);
const EN_WORDS = new Set(
  "the and is are you to of it that this with for not what be can your i we they have has was were will would do does an in on at my me if or so but just here there how why when".split(" "),
);

/**
 * Language of a reply, cheaply: mostly Cyrillic → Russian if it has ы/э/ё, else Bulgarian (or Russian when
 * the app is in Russian). Latin text → French when French little words/accents beat English ones (the app
 * language breaks a tie). Anything else (Greek, CJK, Spanish ñ¿¡ …) → "other".
 */
export function detectSpeechLang(text: string, uiLang: string = "en"): SpeechLang {
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (!letters) return "en";
  const cyr = (text.match(/[\u0400-\u04FF]/g) || []).length;
  const latin = (text.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;
  if (cyr > latin) {
    if (/[ыэёЫЭЁ]/.test(text)) return "ru";
    return uiLang === "ru" ? "ru" : "bg";
  }
  if (latin < letters * 0.6) return "other";
  if (/[ñ¿¡]/i.test(text)) return "other";
  let fr = 0;
  let en = 0;
  for (const w of text.toLowerCase().match(/[a-zà-ÿœæ']+/g) || []) {
    if (FR_WORDS.has(w)) fr++;
    if (EN_WORDS.has(w)) en++;
  }
  fr += (text.match(/[éèêëàâçùûüôîïœæ]/gi) || []).length * 0.5;
  if (fr > en && fr >= 2) return "fr";
  if (uiLang === "fr" && fr > 0 && fr >= en) return "fr";
  return "en";
}

/** Everything the button needs to decide about one reply. */
export function speechPlan(content: string, uiLang: string = "en") {
  const clean = cleanForSpeech(content);
  return { clean, lang: detectSpeechLang(clean, uiLang), chunks: splitForSpeech(clean) };
}
