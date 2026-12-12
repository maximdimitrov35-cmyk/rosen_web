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
} as const;

export default stats;
