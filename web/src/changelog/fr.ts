import type { ChangelogEntry } from "./types";

// Translated from en.ts (not checked by a native speaker). A version missing here shows the English entry.
const FR_CHANGELOG: ChangelogEntry[] = [
  // v3 (Canvas, Voice & Sketch, 5.2w): approved by Max 20 Dec 2026. Not native-checked.
  {
    version: 3,
    date: "19 décembre 2026",
    title: "Canvas, voix et croquis",
    items: [
      { icon: "🖼️", title: "Canvas", body: "Docs et code à côté du chat. Demande une modif, vois le changement exact, puis Accepter ou Annuler." },
      { icon: "🎙️", title: "Voix mains libres", body: "Touche Parler et parle. Росен écoute, répond à voix haute et réécoute." },
      { icon: "⚡", title: "Voix + Canvas", body: "Canvas ouvert, les modifs dites à voix haute s'appliquent tout de suite. Dis « annule ça », « relis-le », « enregistre dans mes notes » ou « fais des flashcards »." },
      { icon: "🎨", title: "Croquis", body: "Dessine au doigt, à la souris ou au stylet. Télécharge-le en image." },
      { icon: "💬", title: "Demande à propos du dessin", body: "Росен regarde ton croquis et peut en faire des flashcards." },
    ],
  },
  // DRAFT (16 Dec 2026, Study Hub P1–P4 + Share chats): hidden until CHANGELOG_VERSION is bumped to 2 — Max approves the text first. Not native-checked.
  {
    version: 2,
    date: "16 décembre 2026",
    title: "Voici Révisions",
    items: [
      { icon: "📚", title: "Révisions", body: "Des paquets de cartes avec 5 types de cartes et la répétition espacée. Modes Apprendre, Réviser, Bachoter, Test et Match, statistiques et import/export CSV." },
      { icon: "✨", title: "Créer des cartes & m'interroger", body: "Transforme notes, PDF ou texte en cartes, dis « interroge-moi sur <paquet> » dans le chat et touche 🤔 Expliquer sur une carte." },
      { icon: "📅", title: "Plans de révision", body: "Lie un 📝 Test et Rosen place des séances dans ton temps libre. Tu vois un aperçu d'abord, et les heures de cours ne sont évitées que les jours où tu as cours." },
      { icon: "🤖", title: "Automatisations de révision", body: "Avec Pro : un rappel quotidien avec un mini quiz (réponds avec des boutons dans Telegram), un compte à rebours d'examen et un bilan hebdo. Ton brief du matin a aussi une ligne Révisions." },
      { icon: "👥", title: "Partager des paquets", body: "Partage un paquet par e-mail. Tes amis le voient dans Partagés avec moi et peuvent le copier dans leurs paquets avec leur propre progression." },
      { icon: "🔗", title: "Partager des chats", body: "Crée un lien instantané de n'importe quel chat. Toute personne avec le lien peut le lire et toucher Continuer ce chat." },
    ],
  },
  {
    version: 1,
    date: "12 décembre 2026",
    title: "Quoi de neuf dans Rosen",
    items: [
      { icon: "🔊", title: "Rosen lit à voix haute", body: "Touche le haut-parleur sous une réponse. Rosen utilise la voix de ton appareil, gratuitement et sans limite." },
      { icon: "🔎", title: "Recherche automatique plus intelligente", body: "Pose une question sur l'actualité, les scores ou les sorties du jour et Rosen vérifie sur le web tout seul, avec les sources." },
      {
        icon: "⚡",
        title: "Plus rapide et plus net",
        body: "Les pages se chargent seulement quand tu les ouvres, une barre latérale compacte, la recherche dans tes chats, modifier et renvoyer, des boutons Copier, ⏹ arrêter, des brouillons qui survivent à l'actualisation, un avis hors ligne et des raccourcis clavier (Ctrl+K, Échap, ↑).",
      },
      { icon: "📱", title: "Mieux sur téléphone", body: "Le nouveau menu + regroupe Recherche, Joindre, Voix et Modèles, pour laisser de la place à la zone de message." },
      { icon: "🤖", title: "Les automatisations grandissent", body: "▶️ Lancer tout de suite, et les résultats peuvent t'être envoyés par e-mail." },
      { icon: "🛠️", title: "Corrections", body: "Les onglets des projets ne rendent plus l'écran vide, et les listes et diagrammes ne s'affichent plus jamais en code brut." },
    ],
  },
];

export default FR_CHANGELOG;
