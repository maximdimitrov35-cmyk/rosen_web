import type { Shape } from "../types";
import type en from "../en/settings";

const settings: Shape<typeof en> = {
  title: "Paramètres",
  open: "Paramètres",
  language: "Langue",
  languageHint: "Menus, boutons et pages. Росен répond toujours dans la langue dans laquelle tu écris.",
  theme: "Thème",
  light: "Clair",
  dark: "Sombre",
  device: "Appareil",
  deviceHint: "« Appareil » suit le réglage de ton téléphone ou ordinateur.",
  savedAccount: "Enregistré dans ton compte.",
  savedDevice: "Enregistré sur cet appareil.",
  saveFailed: "Impossible d'enregistrer dans ton compte. Ça marche quand même sur cet appareil.",
};

export default settings;
