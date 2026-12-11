import { p } from "../types";
void p;

const personality = {
  title: "Росен's personality",
  hint: "How Росен talks to you in every chat. A chat can have its own: tap the chip at the top of the chat.",
  classic: "Classic Росен",
  classicDesc: "Confident, practical, a bit funny. The usual Росен.",
  friendly: "Friendly",
  friendlyDesc: "Warm, upbeat and encouraging.",
  professional: "Professional",
  professionalDesc: "Polite and clear. No jokes, no emoji.",
  funny: "Funny & sarcastic",
  funnyDesc: "Witty, playful, a little sarcastic.",
  tutor: "Tutor",
  tutorDesc: "Explains step by step and checks you got it.",
  short: "Short & direct",
  shortDesc: "Straight to the answer, as short as possible.",
  custom: "Custom",
  customDesc: "Your own description of how Росен should talk.",
  customLabel: "Your own personality",
  customPlaceholder: "e.g. Talk like a pirate and call me captain.",
  customCount: "{n}/{max}",
  customSaved: "Saved.",
  customHint: "This only changes Росен's style. His core rules always stay the same.",
  guestCustom: "Create an account to write your own personality.",
  writeFirst: "Write how Росен should talk first.",
  chipLabel: "Personality for this chat",
  menuTitle: "Personality in this chat",
  useDefault: "Account default ({name})",
  customMissing: "Write your own personality in ⚙️ Settings first.",
  saveFailed: "Couldn't save that. Try again.",
} as const;

export default personality;
