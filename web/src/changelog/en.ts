import type { ChangelogEntry } from "./types";

// English is the source of truth. Newest entry first. No prices, ever.
const EN_CHANGELOG: ChangelogEntry[] = [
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
