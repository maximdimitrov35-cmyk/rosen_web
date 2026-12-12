import type { ChangelogEntry } from "./types";

// Translated from en.ts (not checked by a native speaker). A version missing here shows the English entry.
const FR_CHANGELOG: ChangelogEntry[] = [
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
