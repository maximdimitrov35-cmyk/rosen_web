import type { Shape } from "../types";
import type en from "../en/calfeed";
// 📡 Private calendar feed link — fr wording by Мармаладчо, not native-checked.
const calfeed: Shape<typeof en> = {
  title: "📡 Lien d'abonnement privé (lecture seule)",
  about: "Abonne-toi à ton calendrier Rosen depuis une autre appli (Google, Apple, Outlook) ou un assistant. Tes événements et les invitations acceptées ou « peut-être », d'il y a 30 jours à un an. Mise à jour en une heure environ.",
  warning: "⚠️ Toute personne qui a ce lien peut voir les détails de ton calendrier, y compris les événements privés. Ne le partage pas. S'il fuite, réinitialise-le.",
  off: "Désactivé",
  create: "Créer le lien",
  reset: "Réinitialiser le lien",
  turnOff: "Désactiver",
  copy: "Copier",
  copied: "Copié ✓",
  newLink: "Ton nouveau lien (copie-le maintenant, il n'est affiché en entier qu'une fois) :",
  resetConfirm: "Réinitialiser le lien ? L'ancien cesse de fonctionner tout de suite ; tout ce qui y est abonné aura besoin du nouveau.",
  offConfirm: "Désactiver le lien ? Il cesse de fonctionner tout de suite.",
  since: "Activé depuis le {date}",
  failed: "Impossible de modifier le lien. Réessaie.",
};
export default calfeed;
