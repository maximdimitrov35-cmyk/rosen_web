import { p } from "../types";
void p;

/** 4.3w Rosen Pro Phase 2 — 🧩 Templates (button by the message box, fill-in dialog, manager). No prices. */
const templates = {
  button: "🧩",
  buttonLabel: "Templates",
  title: "🧩 Templates",
  intro: "Reusable prompts with blanks. Fill them in and Rosen answers straight away.",
  locked: "Templates are a Rosen Pro feature — ask Maxim for access.",
  keptLocked: "Your templates are saved and come back with Rosen Pro.",
  loading: "Loading your templates…",
  loadFailed: "Couldn't load your templates.",
  empty: "No templates yet.",
  use: "Use",
  useLabel: "Use {name}",
  edit: "Edit {name}",
  remove: "Delete {name}",
  add: "＋ New template",
  full: p({ one: "You have {n} template, the most you can have.", other: "You have {n} templates, the most you can have." }),
  // Fill-in
  fillTitle: "Fill in the blanks",
  fillHint: "Every blank needs a value.",
  preview: "Preview",
  send: "Send to Rosen",
  missing: "Fill in: {names}",
  valueTooLong: "Too long: {names} (300 characters max).",
  noBlanks: "This template has no blanks — it's sent as it is.",
  // Editor
  nameLabel: "Name",
  namePh: "e.g. 📚 Summarise a topic",
  textLabel: "Template",
  textPh: "e.g. Summarise [topic] for a [grade] student.",
  textHint: "Put blanks in curly braces, like {example}. Up to 8 different blanks.",
  exampleBlank: "topic",
  blanksFound: "Blanks: {names}",
  saveFailed: "Couldn't save that change. Try again.",
  deleted: "Deleted “{name}”",
  // Same checks as cleanTemplates() in templates.ts (shared with the Worker, which answers in English)
  errSave: "Something went wrong saving your templates.",
  errMax: p({ one: "You can have up to {n} templates.", other: "You can have up to {n} templates." }),
  errNoName: "Every template needs a name.",
  errNoText: "“{name}” needs some text.",
  errNameLong: p({ one: "Template names can be up to {n} characters.", other: "Template names can be up to {n} characters." }),
  errTextLong: p({ one: "A template can be up to {n} characters.", other: "A template can be up to {n} characters." }),
  errBlanks: p({ one: "A template can have up to {n} different blanks.", other: "A template can have up to {n} different blanks." }),
  // The 6 starter templates (shown translated only while untouched). [blank] here = {blank} in the app
  // (square brackets so each language can name its own blanks).
  starterSummaryName: "📚 Summarise a topic",
  starterSummaryText: "Summarise [topic] for a [grade] student in 5 short bullet points.",
  starterQuizName: "🧠 Quiz me",
  starterQuizText: "Make a short interactive quiz with [number] questions about [topic].",
  starterExplainName: "💡 Explain simply",
  starterExplainText: "Explain [concept] like I'm [age], with one everyday example.",
  starterPlanName: "📅 Study plan",
  starterPlanText: "Make a study plan for [subject] before [date], as a checklist I can tick.",
  starterEmailName: "✉️ Write an email",
  starterEmailText: "Write a [tone] email to [person] about [subject].",
  starterTranslateName: "🌍 Translate",
  starterTranslateText: "Translate this into [language]: [text]",
} as const;

export default templates;
