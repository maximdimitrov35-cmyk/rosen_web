import type { Shape } from "../types";
import type en from "../en/shares";

const shares: Shape<typeof en> = {
  sharedTab: "👥 Partagées avec moi",
  share: "👥 Partager",
  shareLabel: "Partager {name}",
  dialogTitle: "Partager « {name} »",
  dialogHint: "Les personnes ajoutées ouvrent cette note dans leurs 🗒️ Notes, après leur propre Hash Pass. Leur Rosen ne peut pas la lire.",
  emailLabel: "L'e-mail de son compte Rosen",
  emailPh: "nom@exemple.com",
  permView: "Lecture seule",
  permEdit: "Peut modifier",
  add: "Ajouter",
  remove: "Retirer",
  removeLabel: "Retirer {email}",
  permLabel: "Accès pour {email}",
  people: "{n}/{total} personnes",
  nobody: "Partagée avec personne pour l'instant.",
  locked: "Le partage de notes est une fonction Rosen Pro — demande l'accès à Maxim.",
  keptNote: "Sans Rosen Pro, tes partages restent tels quels. Tu peux toujours retirer des personnes.",
  privateNever: "Les notes privées ne peuvent jamais être partagées.",
  explain: "Des notes que d'autres utilisateurs de Rosen ont partagées avec toi. L'IA de Rosen ne peut pas les lire.",
  empty: "Personne n'a encore partagé de note avec toi.",
  from: "De {email}",
  leave: "Quitter",
  leaveLabel: "Ne plus voir {name}",
  leaveConfirm: "Ne plus voir « {name} » ? Le propriétaire pourra la repartager.",
  loadFailed: "Impossible de charger les notes partagées.",
  saveFailed: "Impossible d'enregistrer. Réessaie.",
  close: "Fermer",
  sharedMark: "Partagée",
};

export default shares;
