import { p } from "../types";
void p;

// 📊 Admin stats for today (admins only).
const stats = {
  open: "Today's stats",
  button: "Stats",
  title: "Today's stats",
  day: "{date} · New York time",
  refresh: "↻ Refresh",
  refreshing: "Refreshing…",
  loadFailed: "Couldn't load today's stats. Try ↻ Refresh.",
  messages: "Messages sent",
  groqTokens: "Groq tokens used",
  groqCalls: p({ one: "{n} Groq call", other: "{n} Groq calls" }),
  groqShare: "{pct}% of ~{allowance} a day",
  activeUsers: "Active users",
  signups: "New sign-ups",
  guestSessions: "Guest sessions started",
  searches: "Web searches",
  images: "Images generated",
  automationRuns: "Automation runs",
  emails: "Emails sent",
  appMessages: "Sent to Discord / Telegram",
  routerChecks: "Auto-search checks",
  routerSub: "{yes} sent to search · {tokens} tokens (own ~200K a day)",
  proUsers: "Pro users right now",
  proSplit: "💳 Stripe {stripe} · 🛡️ Admin {admin}",
  proExpired: p({ one: "+{n} still marked Pro but expired", other: "+{n} still marked Pro but expired" }),
  proCapped: "Only the first {n} Pro users were checked.",
  since: "Counting started on {date}; some numbers only include activity since then.",
  // 🔀 AI provider mix (19 Dec 2026)
  aiTitle: "🔀 AI providers today",
  aiUsed: "{used} / ~{limit} {unit}",
  aiReq: "requests",
  aiMin: "min",
  aiReset: "resets {time}",
  aiCooling: "Paused for now after hitting a limit",
  aiNote: "Limits are approximate free-tier numbers (Google and Groq can change them). Google and Groq reset at midnight Pacific, Cloudflare at 00:00 UTC.",
  override: "Who answers your replies (only you)",
  overrideAuto: "Auto",
  overrideGemini: "Force Gemini",
  overrideGroq: "Force Groq",
  overrideHint: "For A/B tests. Only your own chats change; everyone else stays on Auto.",
  overrideFailed: "Couldn't change it. Try again.",
} as const;

export default stats;
