// 🖼️ Canvas Phase 1: "✨ Make flashcards" in a Canvas hands its text to Study Hub's ✨ Make cards (text source).
// Kept in memory only (never saved); Study Hub takes it once when it opens.
import { GEN_TEXT_MAX } from "./studygen";

let pending: string | null = null;
export function setPendingMakeText(text: string) {
  const s = String(text || "").trim();
  pending = s ? s.slice(0, GEN_TEXT_MAX) : null;
}
export function takePendingMakeText(): string | null {
  const s = pending;
  pending = null;
  return s;
}
