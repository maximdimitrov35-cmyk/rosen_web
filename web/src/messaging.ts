// 📨 Messaging apps for 🤖 Automations (12 Dec 2026): Discord (channel webhook) + Telegram (one Rosen bot).
// Shared by the browser and the Worker. Automations, plus (23 Dec 2026) the 💬 Telegram chat: only messages sent TO the
// bot get replies there (saved in the 💬 Telegram chat); website chats are never sent anywhere.
// The Worker enforces every limit again (worker/messaging.ts).

export type MsgChannel = "discord" | "telegram";

export const MSG_LIMITS = {
  perChannelPerDay: 12, // messages Rosen sends to ONE app per user per UTC day (results + test messages)
  maxParts: 2, // a long result is split into at most this many messages per app (the rest says "open Rosen")
  discordChars: 2000, // Discord's limit per message
  telegramChars: 3500, // Telegram allows 4096 after formatting; we split the Markdown at 3500 to leave room for tags
  linkMinutes: 10, // the "Connect Telegram" link works for 10 minutes
  callsPerTick: 8, // Discord/Telegram requests one cron tick (or one ▶️ Run now) may make, retries included (50-subrequest Worker limit)
} as const;

/** Last delivery outcome saved on an automation (null = that app is off for it / never tried). */
export type MsgStatus = "sent" | "failed" | "cap" | "busy" | "disconnected" | "not_connected";

/** What GET /api/messaging returns. The Discord webhook address itself NEVER leaves the Worker. */
export interface MessagingState {
  pro: boolean;
  isAdmin: boolean;
  limits: { perChannelPerDay: number };
  discord: { connected: boolean; name: string; masked: string; broken: boolean; sentToday: number };
  telegram: { available: boolean; bot: string; connected: boolean; name: string; broken: boolean; sentToday: number; tz?: string }; // 💬 tz: saved for the Telegram chat
}

// Discord webhook links: discord.com / discordapp.com, also the ptb. and canary. clients, optional /v10.
const DISCORD_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d{1,2})?\/webhooks\/(\d{15,25})\/([A-Za-z0-9._-]{30,120})\/?(?:\?[^\s#]*)?(?:#.*)?$/;

/** A pasted webhook link → the clean address Rosen posts to (always discord.com), or null if it isn't one. */
export function cleanDiscordWebhook(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (s.length > 300) return null;
  const m = s.match(DISCORD_RE);
  return m ? `https://discord.com/api/webhooks/${m[1]}/${m[2]}` : null;
}

/** Safe to show: "discord.com/api/webhooks/1234…6789/••••" (the secret token part is never shown). */
export function maskDiscordWebhook(url: string): string {
  const m = String(url || "").match(/\/webhooks\/(\d+)\//);
  if (!m) return "";
  const id = m[1];
  return `discord.com/api/webhooks/${id.slice(0, 4)}…${id.slice(-4)}/••••`;
}
