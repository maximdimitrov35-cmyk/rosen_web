import { p } from "../types";
void p;

/** 4.3w Rosen Pro Phase 2 — 📁 Project Spaces (sidebar, project page, chat menu). Never put a price in here. */
const projects = {
  section: "📁 Projects",
  newProject: "＋ New project",
  newProjectAria: "Make a new project",
  locked: "📁 Projects · 💎 Pro",
  readOnly: "This project is read-only without Rosen Pro. Its chats still work, with everything saved in it.",
  readOnlyShort: "Read-only without Rosen Pro",
  perks: "Projects keep chats, instructions, commands, notes, tasks and memory together.",
  empty: "No projects yet.",
  loadFailed: "Couldn't load your projects.",
  // Create / rename
  namePh: "Project name",
  nameLabel: "Project name",
  emojiLabel: "Emoji",
  create: "Create",
  rename: "Rename",
  deleteProject: "Delete project",
  confirmDelete: "Delete “{name}”? Its chats and tasks are kept and move out of the project. Its notes, commands and memory are deleted.",
  deleted: "Project deleted. Its chats and tasks are kept.",
  // Tabs
  tabChats: "Chats",
  tabInstructions: "Instructions",
  tabCommands: "Commands",
  tabNotes: "Notes",
  tabTasks: "Tasks",
  tabMemory: "Memory",
  tabsLabel: "Project sections",
  // Chats
  newChatIn: "＋ New chat in this project",
  noChats: "No chats in this project yet.",
  removeChat: "Remove from project",
  chatsCount: p({ one: "{n} chat", other: "{n} chats" }),
  newChatHero: "New chat in {project}",
  chipLabel: "Open project {name}",
  // Chat menu
  moveTo: "📁 Move to project",
  moveLocked: "📁 Move to project · 💎 Pro",
  moveOut: "📁 Remove from project",
  movePick: "Move to which project?",
  movedIn: "Moved to {name}.",
  movedOut: "Moved out of the project.",
  noProjectsYet: "Make a project first (📁 Projects in the sidebar).",
  // Instructions
  instructionsHint: "Tell Rosen how to help in every chat of this project — the goal, the format, the tone. Rosen's own rules still come first.",
  instructionsPh: "e.g. I'm studying for my biology final. Explain simply, then quiz me at the end.",
  instructionsSaved: "Instructions saved.",
  instructionsEmpty: "No instructions yet.",
  // Commands
  commandsHint: "Quick prompts that show as buttons in this project's chats.",
  commandsEmpty: "No commands yet.",
  addCommand: "＋ Add a command",
  commandName: "Button name",
  commandNamePh: "e.g. 🧪 Quiz me",
  commandPrompt: "What it asks Rosen",
  commandPromptPh: "e.g. Quiz me on what we covered.",
  commandTemplate: "Or open a template",
  commandNoTemplate: "No template",
  commandUsesTemplate: "🧩 {name}",
  commandMissingTemplate: "That template no longer exists.",
  commandsFull: p({ one: "You have {n} command, the most you can have.", other: "You have {n} commands, the most you can have." }),
  commandsToolbar: "Project commands",
  // Notes
  notesHint: "Notes Rosen reads in this project's chats (the newest ones, up to about 3,000 characters). Your Normal and Private notes stay separate.",
  notesEmpty: "No notes in this project yet.",
  addNote: "＋ Add a note",
  noteTitlePh: "Title",
  noteBodyPh: "Write your note…",
  notesFull: p({ one: "This project has {n} note, the most it can have.", other: "This project has {n} notes, the most it can have." }),
  // Tasks
  tasksHint: "Tasks in this project. They also show on your ✅ Tasks page.",
  tasksEmpty: "No tasks in this project yet.",
  addTaskPh: "Add a task to this project…",
  addTask: "Add",
  attachTask: "Add an existing task…",
  removeTask: "Remove from project",
  taskDone: "Done: {text}",
  // Memory
  memoryHint: "Things Rosen remembers only inside this project. In its chats Rosen uses your account memory plus these.",
  memoryEmpty: "Nothing saved in this project yet.",
  memoryAdd: "＋ Add a memory",
  memoryPh: "e.g. My exam is on 18 December.",
  memoryFull: p({ one: "This project has {n} memory, the most it can have.", other: "This project has {n} memories, the most it can have." }),
  memoryLocked: "Adding and editing project memories is a Rosen Pro feature — ask Maxim for access. You can still delete them.",
  // Errors (browser side)
  saveFailed: "Couldn't save that. Try again.",
  loadSectionFailed: "Couldn't load this. Try again.",
  tooLong: "That's too long ({n} characters max).",
} as const;

export default projects;
