import type { Shape } from "../types";
import type en from "../en/stats";

const stats: Shape<typeof en> = {
  open: "Stats du jour",
  button: "Stats",
  title: "Stats du jour",
  day: "{date} · heure de New York",
  refresh: "↻ Actualiser",
  refreshing: "Actualisation…",
  loadFailed: "Impossible de charger les stats du jour. Essaie ↻ Actualiser.",
  messages: "Messages envoyés",
  groqTokens: "Jetons Groq utilisés",
  groqCalls: { one: "{n} appel Groq", other: "{n} appels Groq" },
  groqShare: "{pct} % d'environ {allowance} par jour",
  activeUsers: "Utilisateurs actifs",
  signups: "Nouvelles inscriptions",
  guestSessions: "Sessions invité lancées",
  searches: "Recherches web",
  images: "Images générées",
  automationRuns: "Automatisations lancées",
  emails: "E-mails envoyés",
  appMessages: "Envoyés vers Discord / Telegram",
  routerChecks: "Vérifications de recherche auto",
  routerSub: "{yes} envoyées en recherche · {tokens} jetons (~200K par jour à part)",
  proUsers: "Utilisateurs Pro en ce moment",
  proSplit: "💳 Stripe {stripe} · 🛡️ Admin {admin}",
  proExpired: { one: "+{n} encore marqué Pro mais expiré", other: "+{n} encore marqués Pro mais expirés" },
  proCapped: "Seuls les {n} premiers utilisateurs Pro ont été vérifiés.",
  since: "Le comptage a commencé le {date} ; certains chiffres ne comptent que l'activité depuis.",
};

export default stats;
