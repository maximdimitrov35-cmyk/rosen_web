import { p } from "../types";

/** 4.3w Rosen Pro. Never put a price in here: Rosen doesn't state what Pro costs. */
const pro = {
  badge: "Pro",
  badgeLabel: "Rosen Pro",
  lockLabel: "Rosen Pro feature",
  askShort: "Ask Maxim for access.",
  askMaxim: "Rosen Pro feature — ask Maxim for access.",
  settingsTitle: "💎 Rosen Pro",
  statusOn: "You have Rosen Pro.",
  statusUntil: "Pro until {date}.",
  statusOff: "You're on the free plan.",
  perks: "Rosen Pro: 25 chats, 16 FastAsk buttons, longer chats, pinned chats, new versions of replies, bigger notes, the full Memory Manager and your own custom personality.",
  // Chats
  chatsFull: "Rosen Pro gives you up to {n} chats — ask Maxim for access.",
  overLimit: "Your chats are all kept. To start a new one, get under the free limit of {n} first.",
  pin: "📌 Pin",
  unpin: "Unpin",
  pinned: "Pinned",
  pinLocked: "📌 Pin · 💎 Pro",
  pinsKept: "Your pins are kept, but pinning more needs Rosen Pro.",
  // Branching
  regenerate: "↻ New version",
  regenerateLabel: "Ask Росен for another version of this reply",
  regenLocked: "↻ New version · 💎 Pro",
  prevVersion: "Previous version",
  nextVersion: "Next version",
  versionOf: "{i}/{n}",
  versionPicked: "Version {i} of {n} — this is the one Росен remembers.",
  versionFailed: "Couldn't switch versions. Try again.",
  // FastAsk
  fastaskMore: "Rosen Pro gives you {n} buttons — ask Maxim for access.",
  fastaskHidden: p({ one: "{n} more button is saved and comes back with Rosen Pro.", other: "{n} more buttons are saved and come back with Rosen Pro." }),
  // Custom personality
  customLocked: "Custom personalities are a Rosen Pro feature.",
  customKept: "Your custom personality is saved. It comes back with Rosen Pro; until then Росен uses Classic.",
  // Memory Manager
  memOpen: "🧠 Memory Manager",
  memOpenHint: "See and manage what Росен remembers about you.",
  memTitle: "🧠 Memory Manager",
  memHint: "Things Росен remembers about you and uses in your chats.",
  memEmpty: "Росен hasn't saved anything about you yet.",
  memUsed: "Росен uses the first {n}. The rest are kept.",
  memPause: "Pause memory",
  memPausedNote: "Memory is paused: Росен doesn't use any of these right now.",
  memAdd: "+ Add a memory",
  memAddPh: "e.g. I'm learning French.",
  memDeleteLabel: "Delete “{text}”",
  memEditLabel: "Edit “{text}”",
  memLocked: "Adding and editing memories is a Rosen Pro feature — ask Maxim for access. You can still delete them.",
  memFull: "Rosen can remember up to {n} things.",
  memTooLong: "Each memory can be up to {n} characters.",
  memLoadFailed: "Couldn't load your memories.",
  memSaveFailed: "Couldn't save that. Try again.",
  memStale: "That memory changed. Refresh and try again.",
  // Admin (🛡️ Moderation)
  adminGrant: "💎 Give Pro",
  adminRevoke: "Remove Pro",
  adminGranted: "Rosen Pro is on for {who}.",
  adminRevoked: "Rosen Pro is off for {who}.",
  adminSelf: "You can give your own account Pro (for testing).",
  logGranted: "💎 Pro given",
  logRemoved: "Pro removed",
  filterPro: "💎 Pro",
} as const;

export default pro;
