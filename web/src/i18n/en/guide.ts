import { p } from "../types";
void p;

const guide = {
  skip: "Skip",
  next: "Next",
  welcomeTitle: "Welcome to Росен",
  welcomeBody: "Ask me anything and I'll answer as I type. Your chats are saved in the sidebar, up to 12 at a time. Tap ⚙️ (top right) for language and light mode.",
  welcomeGuestBody: "Ask me anything and I'll answer as I type. Guest chats aren't saved, and you get 20 messages. Tap ⚙️ (top right) for language and light mode.",
  filesTitle: "Files, screenshots & pictures",
  filesBody: "Tap the paperclip, paste or drag in screenshots, PDFs or text files and ask about them. Say \"make an image of…\" and I'll draw it.",
  searchTitle: "Search, weather & voice",
  searchBody: "Turn on 🔎 for fresh answers from the web, with sources. Ask about the weather and allow your location. Tap the mic to talk instead of type.",
  searchGuestTitle: "Search & weather",
  searchGuestBody: "Turn on 🔎 for fresh answers from the web, with sources. Ask about the weather and allow your location.",
  interactiveTitle: "Interactive replies",
  interactiveBody: "Ask for a quiz, checklist, table or chart and you get a real one to tap, tick and sort. Try \"quiz me on…\".",
  fastaskTitle: "FastAsk",
  fastaskBody: "The buttons above the message box ask me a saved question in one tap. Tap ✏️ to make, edit, delete and reorder your own.",
  fastaskGuestBody: "The buttons above the message box ask me a question in one tap. Create an account to make your own.",
  tasksTitle: "Tasks & Calendar",
  tasksBody: "Your own tasks and calendar live in the sidebar, and I can see what's coming up. When I suggest something, tap Add as task or Add to calendar.",
  financesTitle: "Finances & Notes",
  financesBody: "Track money and keep notes, locked behind your own Hash Pass. I never see your finances or Private notes, and I only read Normal notes when you allow it.",
  moreTitle: "Want more?",
  moreBody: "Create a free account to save your chats and use the mic, Tasks, Calendar and Finances & Notes.",
} as const;

export default guide;
