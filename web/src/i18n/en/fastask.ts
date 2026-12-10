import { p } from "../types";
void p;

/** 4.1w FastAsk chips and the manager dialog. */
const fastask = {
  toolbar: "FastAsk buttons",
  edit: "Edit FastAsk buttons",
  editTitle: "Make your own FastAsk buttons",
  addButtons: "Add FastAsk buttons",
  title: "⚡ FastAsk",
  intro: "Tap a button above the message box and Rosen answers straight away.",
  guestHint: "Sign in to make your own buttons. They're saved to your account and follow you to every device.",
  loading: "Loading your buttons…",
  loadFailed: "Couldn't load your buttons.",
  moveUp: "Move {label} up",
  moveDown: "Move {label} down",
  editOne: "Edit {label}",
  deleteOne: "Delete {label}",
  empty: "No buttons yet. Add one below.",
  full: p({ one: "You have {n}, the most you can have", other: "You have {n}, the most you can have" }),
  add: "＋ Add a button",
  saveFailed: "Couldn't save that change. Check your connection and try again.",
  deleted: "Deleted “{label}”",
  nameLabel: "Button name",
  namePlaceholder: "e.g. ☀️ Weather today",
  promptLabel: "What it asks Rosen",
  promptPlaceholder: "e.g. What's the weather like today?",
  // Same checks as cleanButtons() in fastask.ts (shared with the Worker, which stays English)
  errSave: "Something went wrong saving your buttons.",
  errMax: p({ one: "You can have up to {n} FastAsk buttons.", other: "You can have up to {n} FastAsk buttons." }),
  errNoName: "Every button needs a name.",
  errNoPrompt: "“{label}” needs something to ask Rosen.",
  errNameLong: p({ one: "Button names can be up to {n} characters.", other: "Button names can be up to {n} characters." }),
  errPromptLong: p({ one: "What a button asks can be up to {n} characters.", other: "What a button asks can be up to {n} characters." }),
  // The 3 starter buttons (shown translated only while untouched)
  starterWeatherLabel: "🌦️ Weather today",
  starterWeatherPrompt: "What's the weather like today?",
  starterDayLabel: "📅 What's my day like?",
  starterDayPrompt: "What's my day like? Go through my tasks and calendar for today.",
  starterQuizLabel: "🧠 Quiz me on something",
  starterQuizPrompt: "Quiz me on something interesting with a short interactive quiz.",
} as const;

export default fastask;
