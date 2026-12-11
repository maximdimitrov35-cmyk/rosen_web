import type { Shape } from "../types";
import type en from "../en/personality";

const personality: Shape<typeof en> = {
  title: "Personnalité de Росен",
  hint: "Comment Росен te parle dans chaque chat. Un chat peut avoir la sienne : appuie sur la pastille en haut du chat.",
  classic: "Росен classique",
  classicDesc: "Sûr de lui, pratique, un peu drôle. Le Росен habituel.",
  friendly: "Amical",
  friendlyDesc: "Chaleureux, positif et encourageant.",
  professional: "Professionnel",
  professionalDesc: "Poli et clair. Pas de blagues, pas d'emoji.",
  funny: "Drôle et sarcastique",
  funnyDesc: "Plein d'esprit, joueur, un peu sarcastique.",
  tutor: "Prof",
  tutorDesc: "Explique étape par étape et vérifie que tu as compris.",
  short: "Court et direct",
  shortDesc: "Droit au but, le plus court possible.",
  custom: "Perso",
  customDesc: "Tu décris toi-même comment Росен doit parler.",
  customLabel: "Ta propre personnalité",
  customPlaceholder: "ex. Parle comme un pirate et appelle-moi capitaine.",
  customCount: "{n}/{max}",
  customSaved: "Enregistré.",
  customHint: "Ça change seulement le style de Росен. Ses règles de base restent les mêmes.",
  guestCustom: "Crée un compte pour écrire ta propre personnalité.",
  writeFirst: "Écris d'abord comment Росен doit parler.",
  chipLabel: "Personnalité pour ce chat",
  menuTitle: "Personnalité dans ce chat",
  useDefault: "Par défaut ({name})",
  customMissing: "Écris d'abord ta personnalité dans ⚙️ Réglages.",
  saveFailed: "Impossible d'enregistrer. Réessaie.",
};

export default personality;
