import { p } from "../types";
void p;

const app = {
  loadFailed: "Rosen couldn't load. Check your connection and refresh.",
  almostThere: "Almost there",
  notConfigured: "Rosen's settings aren't filled in on Cloudflare yet (Firebase + Groq keys).",
  guestName: "Guest",
  banned: "🚫 Account banned",
  suspended: "⏸️ Account suspended",
  reason: "Reason:",
  suspendedUntil: "Suspended until {until}",
  updateLogTitle: "📜 Update Log",
  updateLogSubtitle: "What's new in Rosen",
  pastUpdates: "🟢 ROSEN AI — PAST UPDATES",
} as const;

export default app;
