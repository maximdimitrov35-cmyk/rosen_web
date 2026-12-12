import type { Shape } from "../types";
import type en from "../en/tts";

const tts: Shape<typeof en> = {
  listen: "Lire à voix haute",
  stop: "Arrêter la lecture",
  noEn: "Ton appareil n'a pas de voix anglaise",
  noBg: "Ton appareil n'a pas de voix bulgare",
  noRu: "Ton appareil n'a pas de voix russe",
  noFr: "Ton appareil n'a pas de voix française",
  noOther: "La lecture à voix haute n'est pas disponible dans cette langue",
  noBrowser: "Ce navigateur ne peut pas lire à voix haute",
  failed: "Impossible de lire cette réponse à voix haute. Réessaie.",
};
export default tts;
