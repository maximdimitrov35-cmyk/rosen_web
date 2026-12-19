// 🎙️🖼️ Canvas plan Phase 3 — Interconnect: hands-free voice works on the open Canvas. Pure code (no React/DOM),
// shared by ChatApp and the tests.
//
// - Spoken edit requests go to Rosen as usual; Rosen's [[ROSEN_CANVAS]] edit is applied INSTANTLY (no Accept tap),
//   highlighted, with ↩️ Undo one tap (or "undo that") away. If the text Rosen wanted to change isn't there any more,
//   nothing changes and Rosen SAYS so. Typed edits stay preview-first.
// - Rosen speaks one line about the change, never the document.
// - A few short commands are handled right here, without asking the AI (cheap, instant, and they work offline from
//   Groq's limits): "undo that", "read it back", "save this to Notes", "make flashcards from this" — en/bg/fr/ru.
//   They only count while a Canvas is open and the whole utterance is the command (so "how do I undo that in git?"
//   still goes to Rosen).
import { parseReply, type CanvasBlock } from "./blocks";
import type { Range } from "./canvas";
import { normalizeHeard } from "./voiceLoop";

export type VoiceCommand = "undo" | "readBack" | "saveNotes" | "flashcards";

// Each pattern must match the WHOLE normalised utterance (lower-case, punctuation removed — "relis-le" → "relisle").
const POLITE_EN = "(?:please |ok |okay |hey rosen |rosen |can you |could you )*";
const END_EN = "(?: please| now| for me| rosen)*";
const PATTERNS: Record<VoiceCommand, RegExp[]> = {
  undo: [
    new RegExp(`^${POLITE_EN}(?:undo(?: that| it| this| the last (?:change|edit)| your (?:change|edit))?|take (?:that|it) back|put it back|revert(?: that| it)?|go back(?: to how it was)?)${END_EN}$`),
    /^(?:моля )?(?:върни(?: го| това)?(?: обратно| както беше)?|отмени(?: това| промяната| последната промяна)?)(?: моля)?$/,
    /^(?:sil te plaît |stp )?(?:annule(?: ça| ca| cela| la dernière modification| le dernier changement)?|annuler(?: ça| ca)?|reviens en arrière|remets comme avant)(?: sil te plaît| stp)?$/,
    /^(?:пожалуйста )?(?:отмени(?:те)?(?: это| последнее| последнее изменение| изменение)?|верни(?: как было| обратно| назад)?)(?: пожалуйста)?$/,
  ],
  readBack: [
    new RegExp(`^${POLITE_EN}(?:read (?:it|that|this|the (?:part|section|selection|change)) (?:back|out|aloud|out loud)(?: to me)?|read (?:it|that|this)(?: to me)?|read back(?: the (?:part|section|selection|change))?|read me (?:it|that|this|the (?:part|section|selection|change))(?: back)?)${END_EN}$`),
    /^(?:моля )?(?:прочети(?: ми)?(?: го| това| частта| промяната)?(?: обратно| на глас)?)(?: моля)?$/,
    /^(?:sil te plaît )?(?:re)?lis(?:moi|le|la)?(?: le| la| moi| ça| ca| cela| à voix haute| le passage| la partie)*(?: sil te plaît)?$/,
    /^(?:пожалуйста )?(?:прочитай|прочти)(?: мне)?(?: это| вслух| обратно)*(?: пожалуйста)?$/,
  ],
  saveNotes: [
    new RegExp(`^${POLITE_EN}(?:save|put|add) (?:this|it|that|the canvas|this canvas)(?: canvas)? (?:to|in|into) (?:my )?notes${END_EN}$`),
    /^(?:моля )?(?:запази|сложи|добави) (?:това|го|канваса|платното) в (?:бележки|бележките|моите бележки)(?: моля)?$/,
    /^(?:sil te plaît )?(?:enregistre|sauvegarde|mets|ajoute) (?:ça|ca|cela|le|la|ce canvas) dans (?:mes |les )?notes(?: sil te plaît)?$/,
    /^(?:пожалуйста )?(?:сохрани(?:те)?|добавь) (?:это|его|холст) в (?:мои )?заметки(?: пожалуйста)?$/,
  ],
  flashcards: [
    new RegExp(`^${POLITE_EN}(?:make|create|turn (?:this|it|that) into)(?: some| me some| me)? (?:flash ?cards|flash cards|cards)(?: (?:from|out of|of|with) (?:this|it|that|the canvas|this canvas|my (?:sketch|drawing|canvas|notes)))?${END_EN}$`),
    /^(?:моля )?(?:направи|създай)(?: ми)? (?:флашкарти|флаш карти|карти|карточки)(?: от (?:това|него|нея|канваса|скицата|рисунката))?(?: моля)?$/,
    /^(?:sil te plaît )?(?:fais|crée|cree|faire)(?: ?moi)? des (?:flashcards|cartes|fiches)(?: (?:à partir de|a partir de|avec|de) (?:ça|ca|cela|mon dessin|mon croquis|ce canvas))?(?: sil te plaît)?$/,
    /^(?:пожалуйста )?(?:сделай|создай)(?: мне)? (?:карточки|флешкарты|флеш карточки)(?: из (?:этого|него|рисунка|наброска|холста))?(?: пожалуйста)?$/,
  ],
};

/** The command an utterance is, or null when it should go to Rosen. */
export function matchVoiceCommand(heard: string): VoiceCommand | null {
  const n = normalizeHeard(heard);
  if (!n || n.split(" ").length > 9) return null;
  for (const cmd of Object.keys(PATTERNS) as VoiceCommand[]) if (PATTERNS[cmd].some((re) => re.test(n))) return cmd;
  return null;
}

export const READ_BACK_MAX = 440; // the device voice reads ~450 characters

/**
 * What "read it back" reads: the selection if there is one; otherwise Rosen's last change (the highlight);
 * otherwise the section (heading to next heading) around the cursor, or the start of the Canvas. Capped.
 */
export function readBackText(content: string, kind: "doc" | "code", opts: { selection?: Range | null; highlight?: Range[] } = {}): string {
  const text = String(content || "");
  if (!text.trim()) return "";
  const cut = (s: string) => (s.length > READ_BACK_MAX ? s.slice(0, READ_BACK_MAX).replace(/\s+\S*$/, "") + "…" : s).trim();
  const sel = opts.selection && opts.selection.end > opts.selection.start ? opts.selection : null;
  if (sel) return cut(text.slice(sel.start, sel.end));
  const hl = opts.highlight?.length ? opts.highlight : null;
  if (hl) return cut(hl.map((r) => text.slice(r.start, r.end)).join("\n"));
  if (kind === "doc") {
    // the first section with real text
    const lines = text.split("\n");
    const out: string[] = [];
    let started = false;
    for (const l of lines) {
      if (/^#{1,6}\s/.test(l)) {
        if (started && out.some((x) => x.trim() && !/^#{1,6}\s/.test(x))) break;
        started = true;
      }
      out.push(l);
    }
    return cut(out.join("\n"));
  }
  return cut(text);
}

/** Rosen's Canvas blocks in a finished reply, with the ui key the chat card uses (`b<index>`). */
export function canvasBlocksIn(reply: string): { block: CanvasBlock; key: string }[] {
  const out: { block: CanvasBlock; key: string }[] = [];
  for (const s of parseReply(reply)) if (s.type === "block" && s.block.kind === "canvas") out.push({ block: s.block, key: `b${s.index}` });
  return out;
}

/** The words of a reply outside its blocks (what Rosen "said" about the change), first sentence or two, short. */
export function spokenLine(reply: string, max = 220): string {
  const text = parseReply(reply)
    .filter((s) => s.type === "text")
    .map((s) => (s as { text: string }).text)
    .join(" ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const m = text.slice(0, max).match(/^[\s\S]*[.!?…](?=\s|$)/);
  return (m ? m[0] : text.slice(0, max).replace(/\s+\S*$/, "") + "…").trim();
}

/** The ui value a voice-applied edit card stores: [2] = "applied by voice" (shown like Accepted, with a 🎙️). */
export const VOICE_APPLIED: number[] = [2];
