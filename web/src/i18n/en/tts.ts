// 🔊 Rosen talks back (read aloud with the device's own voice).
const tts = {
  listen: "Read aloud",
  stop: "Stop reading",
  noEn: "Your device has no English voice",
  noBg: "Your device has no Bulgarian voice",
  noRu: "Your device has no Russian voice",
  noFr: "Your device has no French voice",
  noOther: "Read aloud isn't available in this language",
  noBrowser: "This browser can't read aloud",
  failed: "Couldn't read this reply aloud. Try again.",
} as const;
export default tts;
