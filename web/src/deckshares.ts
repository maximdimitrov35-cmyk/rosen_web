// 📚 Study Hub Phase 4 (16 Dec 2026) — 👥 deck sharing, shared by the browser and the Worker.
// Share a deck by email (like Shared Notes). The recipient sees it under "Shared with me" in Study Hub and can look at
// the cards or "Copy to my decks" (their own copy, their own progress — the owner's progress is never shared).
// The owner can revoke anyone (or stop sharing) at any time. Free and Pro can share; recipients may be free users.
export const DECK_SHARE_LIMITS = {
  freeDecks: 2, // decks a Free account can have shared at once
  proDecks: 20, // … a Pro account
  recipients: 10, // people per deck
  sharedList: 30, // "Shared with me" shows up to 30 decks
} as const;
export const deckShareLimit = (pro: boolean) => (pro ? DECK_SHARE_LIMITS.proDecks : DECK_SHARE_LIMITS.freeDecks);
export const DECK_SHARES = "deck_shares";
/** One doc per shared deck: deck_shares/{ownerUid}_{deckId}. */
export const deckShareId = (ownerUid: string, deckId: string) => `${ownerUid}_${deckId}`;

export interface DeckShareRecipient {
  uid: string;
  email: string;
}
export interface SharedDeck {
  share_id: string;
  owner_email: string;
  name: string;
  emoji: string;
  color: string;
  card_count: number;
}
export interface DeckSharesState {
  recipients: DeckShareRecipient[];
  used: number; // decks this account shares right now
  limit: number;
  pro: boolean;
}
