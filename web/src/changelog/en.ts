import type { ChangelogEntry } from "./types";

// English is the source of truth. Newest entry first. No prices, ever.
const EN_CHANGELOG: ChangelogEntry[] = [
  // v3 (Canvas, Voice & Sketch, 5.2w): approved by Max 20 Dec 2026.
  {
    version: 3,
    date: "December 19th, 2026",
    title: "Canvas, voice & sketch",
    items: [
      { icon: "🖼️", title: "Canvas", body: "Docs and code open next to the chat. Ask Rosen to write or change something, see the exact change, and Accept or Undo. Versions, Preview, downloads, Save to Notes and Make flashcards are included." },
      { icon: "🎙️", title: "Hands-free voice", body: "Tap Talk and just speak. Rosen listens, answers out loud, and listens again. Tap to interrupt any time." },
      { icon: "⚡", title: "Voice + Canvas", body: "With a canvas open, spoken edits apply straight away. Say \"undo that\", \"read it back\", \"save this to Notes\" or \"make flashcards from this\"." },
      { icon: "🎨", title: "Sketch", body: "Draw with your finger, mouse or stylus, using pens, highlighter, shapes, text, eraser and zoom. Download it as a picture." },
      { icon: "💬", title: "Ask about your drawing", body: "Tap Ask Rosen or ask \"what's wrong with my drawing?\" and Rosen looks at your sketch. It can even turn it into flashcards." },
    ],
  },
  // DRAFT (16 Dec 2026, Study Hub P1–P4 + Share chats): hidden until CHANGELOG_VERSION is bumped to 2 — Max approves the text first.
  {
    version: 2,
    date: "December 16th, 2026",
    title: "Study Hub is here",
    items: [
      { icon: "📚", title: "Study Hub", body: "Flashcard decks with 5 card types and spaced repetition. Learn, Review, Cram, Test and Match modes, stats and CSV import/export." },
      { icon: "✨", title: "Make cards & quiz me", body: "Turn notes, PDFs or text into cards, say \"quiz me on <deck>\" in chat, and tap 🤔 Explain on any card." },
      { icon: "📅", title: "Study plans", body: "Link a 📝 Test and Rosen plans study blocks in your free calendar time. You see a preview first, and school hours are skipped only on days you have classes." },
      { icon: "🤖", title: "Study automations", body: "With Pro: a daily study reminder with a mini quiz (tap to answer in Telegram), an exam countdown and a weekly study report. Your morning briefing now has a Study line too." },
      { icon: "👥", title: "Share decks", body: "Share a deck by email. Friends see it under Shared with me and can copy it to their own decks with their own progress." },
      { icon: "🔗", title: "Share chats", body: "Make a snapshot link of any chat. Anyone with the link can read it and tap Continue this chat." },
    ],
  },
  {
    version: 1,
    date: "December 12th, 2026",
    title: "What's new in Rosen",
    items: [
      { icon: "🔊", title: "Rosen reads aloud", body: "Tap the speaker on any reply. It uses your device's voice, free and unlimited." },
      { icon: "🔎", title: "Smarter auto-search", body: "Ask about today's news, scores or releases and Rosen checks the web by itself, with sources." },
      {
        icon: "⚡",
        title: "Faster and tidier",
        body: "Pages load only when opened, a compact sidebar, search your chats, edit & resend, copy buttons, ⏹ stop, drafts that survive refreshes, an offline notice and keyboard shortcuts (Ctrl+K, Esc, ↑).",
      },
      { icon: "📱", title: "Better on phones", body: "The new + menu holds Search, Attach, Voice and Templates, so the message box has room to breathe." },
      { icon: "🤖", title: "Automations grow up", body: "▶️ Run now, and results can be emailed to you." },
      { icon: "🛠️", title: "Fixes", body: "Project tabs no longer blank the screen, and checklists and diagrams never show as raw code again." },
    ],
  },
];

export default EN_CHANGELOG;
