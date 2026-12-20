// 📰 Changelogs: a one-time "What's new" pop-up whenever a big update drops (for people who miss the newsletter).
// This file stays tiny on purpose — it's in the main bundle. The pop-up and its text load only when opened.
//
// Publishing a new changelog:
//   1. Add the new entry at the TOP of src/changelog/en.ts (version = CHANGELOG_VERSION + 1).
//   2. Add the same entry to bg.ts / fr.ts / ru.ts (a missing translation shows the English entry).
//   3. Bump CHANGELOG_VERSION here AND in worker/index.ts, then push. The push is the release.
export const CHANGELOG_VERSION = 3; // 3 = Canvas, Voice & Sketch (5.2w, 20 Dec 2026); 2 = Study Hub + Share chats (released 18 Dec 2026); 1 = 12 Dec 2026 (read aloud, auto-search, speed + QoL, + menu, automations, fixes)
export const GUEST_CHANGELOG_KEY = `rosen_changelog_seen_v${CHANGELOG_VERSION}`;
/** Guests who saw any earlier guide in this browser aren't brand-new visitors. */
const OLD_GUEST_GUIDE_KEYS = ["rosen_guide_seen_v1"];

export function guestChangelogSeen(): boolean {
  try {
    return localStorage.getItem(GUEST_CHANGELOG_KEY) === "1";
  } catch {
    return true; // storage blocked: don't nag every visit
  }
}

export function markGuestChangelogSeen() {
  try {
    localStorage.setItem(GUEST_CHANGELOG_KEY, "1");
  } catch {
    /* storage blocked */
  }
}

/** True when this browser has never seen any Rosen guide before (a first-time guest). */
export function guestFirstVisit(): boolean {
  try {
    return !OLD_GUEST_GUIDE_KEYS.some((k) => localStorage.getItem(k) === "1");
  } catch {
    return true;
  }
}
