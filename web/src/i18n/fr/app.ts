import type { Shape } from "../types";
import type en from "../en/app";

const app: Shape<typeof en> = {
  loadFailed: "Rosen n'a pas pu se charger. Vérifie ta connexion et actualise.",
  almostThere: "Presque prêt",
  notConfigured: "Les réglages de Rosen ne sont pas encore remplis sur Cloudflare (clés Firebase + Groq).",
  guestName: "Invité",
  banned: "🚫 Compte banni",
  suspended: "⏸️ Compte suspendu",
  reason: "Raison :",
  suspendedUntil: "Suspendu jusqu'au {until}",
  updateLogTitle: "📜 Mises à jour",
  updateLogSubtitle: "Les nouveautés de Rosen",
  pastUpdates: "🟢 ROSEN AI — MISES À JOUR PASSÉES",
};

export default app;
