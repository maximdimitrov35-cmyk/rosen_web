# Rosen AI 5.0w

**Rosen** (Росен) is a personal AI chat assistant with its own personality and memory. It also has tasks, a calendar, web search, weather, voice input, image generation and file reading. Version 5.0w is a rebuild of Rosen as a **React app plus one Cloudflare Worker**. It uses the same Firebase project (accounts, chats, tasks, moderation) and the same Groq models as before, so every existing account and chat carried over.

> **The Streamlit version (rosenai.streamlit.app) is retired.** It was deleted in December 2026, and this Cloudflare app is now the only Rosen. Firestore field names still match what Streamlit used, which is why old chats, pictures, tasks and moderation records all show up here.

Live at **rosen-ai.maximdimitrov35.workers.dev**.

---

## Features

| Area | What it does |
|---|---|
| **Sign-in** | Google, or email + password, using existing Firebase accounts. Sign-up uses an emailed 6-digit code. *Forgot password* and *add a password* to a Google-only account also work by code. |
| **Guest mode** | No account needed. Guests get 20 messages, 2 images and 3 uploads per session, with a 3 s cooldown, all counted on the server. Nothing is saved. |
| **Chats** | Up to 12 saved chats per user (open, rename, delete), auto titles, and replies that stream word by word. Rosen's memory is extracted in the background. It greets only on the first reply of a chat. |
| **Interactive chats** | Replies can include tickable checklists, quizzes, progress bars, cards, sortable tables, bar/line/pie charts, step diagrams, and **Add as task / Add to calendar** buttons. Ticks and answers are saved per message. See [below](#interactive-chats). |
| **Images & files** | Attach, paste or drop PNG/JPG/PDF/TXT/PY/CSV/JSON/MD. Screenshots are read by Groq vision. PDFs are read by Google Gemma. Text or code over 20K characters (up to 600K) is read by Gemini Flash-Lite. "Make an image…" uses Workers AI flux, and a follow-up like "make it green" redraws the latest picture. |
| **Web search** | A 🔎 toggle plus auto-detection of questions that need the web. Shows up to 6 source bubbles and the real error in *Details* if it fails. |
| **Weather** | Uses the browser's own location permission, which is never stored, with forecasts from Open-Meteo. Available to guests too. |
| **Voice** | A mic button transcribes speech with Groq Whisper and auto-detects the language. The transcript goes into the message box and isn't sent automatically. Signed-in users only. |
| **Tasks & Calendar** | A fully custom planner with no Google sync: tasks with due dates and priority, and a Month/Week/Day calendar with drag/resize and repeats. Rosen sees upcoming items when it answers. |
| **Moderation** | Warnings, suspensions and bans are enforced on the server for every request. Admins get a 🛡️ Moderation page to warn, suspend, ban or unban, with a log. |
| **Update Log** | 📜 The version history, word for word. |
| **Chat comforts** | 🔍 search chats (titles + chats already opened), ✏️ edit your message and resend, 📋 copy replies and code blocks, ⏹ stop generating (the part written so far is kept), drafts kept per chat, ↓ jump to latest, offline notice, and PC shortcuts: Ctrl/⌘+K new chat, Esc stop, ↑ edit last message. |

## Stack

- **Frontend:** Vite + React 19 + TypeScript (`src/`). Markdown goes through `marked` + `DOMPurify`. The only client SDK is Firebase Auth.
- **Backend:** one Cloudflare Worker (`worker/`). It serves the built app from `dist/` and handles everything under `/api/*`. It talks to Firestore and Identity Toolkit over REST with a service account, and verifies Firebase ID tokens with `jose`.
- **AI:**
  - Groq: `openai/gpt-oss-120b` for chat, `openai/gpt-oss-20b` for search and titles, `qwen/qwen3.8-27b` for vision, `whisper-large-v3` for voice.
  - Google: `gemma-4-26b-a4b-it` for PDFs and `gemini-3.1-flash-lite` for big files.
  - Cloudflare Workers AI: `flux-1-schnell` for images.
- **Email:** Gmail SMTP from the Worker (`cloudflare:sockets`), sending from rosen.ai.noreply@gmail.com.

```
web/
  src/        React app (ChatApp, TasksPage, CalendarPage, AdminPage, UpdateLogPage, Login …)
    blocks.ts      interactive block parser/validator (shared with the Worker)
    RichReply.tsx  renders a reply: Markdown + interactive blocks
  worker/     Cloudflare Worker (index.ts routes, rosen.ts prompts, search, media, planner, admin, mail …)
  wrangler.jsonc
```

## Local development

```bash
npm install
# create .dev.vars with the variables/secrets listed below (never commit it)
npm run build && npx wrangler dev     # full app + API on http://localhost:8787
npm run typecheck                     # tsc -b
```

`npm run dev` runs only the Vite frontend, which has no API. Use `wrangler dev` to get the API.

## Deploy

- Cloudflare Worker **`rosen-ai`** is connected to this GitHub repo. It **auto-deploys on every push to the `rosen-5` branch** (root directory `web`, build `npm run build`, deploy `npx wrangler deploy`).
- Manual deploy: `npm run deploy`.
- In Firebase, go to Authentication → Settings → Authorized domains, and make sure the `workers.dev` address is listed (needed for Google sign-in).
- `wrangler.jsonc` has `keep_vars: true`, so a deploy never wipes the settings in the dashboard.

## Variables and secrets

Set these in Cloudflare → Worker → Settings → Variables and Secrets, or in `.dev.vars` locally. **Names only. Values never go in the repo.**

| Name | Type | Used for |
|---|---|---|
| `FIREBASE_PROJECT_ID` | Text | Firebase project (Auth + Firestore) |
| `FIREBASE_API_KEY` | Text | Firebase web API key (public by design, sent to the browser) |
| `ROSEN_ADMIN_EMAILS` | Text | Admin emails, comma separated |
| `GROQ_API_KEY` | Secret | Chat, search, vision, voice, titles, memory |
| `FIREBASE_SERVICE_ACCOUNT` | Secret | Service-account JSON for Firestore / Identity Toolkit |
| `ROSEN_EMAIL_APP_PASSWORD` | Secret | Gmail app password for sign-up / reset codes |
| `GOOGLE_API_KEY` | Secret | PDFs (Gemma) and big files (Gemini Flash-Lite) |

Optional: `FIREBASE_AUTH_DOMAIN` (Text, defaults to `<project>.firebaseapp.com`) and `ROSEN_EMAIL_ADDRESS` (Text, defaults to the noreply Gmail). The `AI` binding (Workers AI) is in `wrangler.jsonc`.

## Firestore layout

| Path | What |
|---|---|
| `users/{uid}/chats/{chatId}` | Chat (`title`, `updated_at`, …) |
| `…/messages/{msgId}` | `role`, `content`, `type`, `sequence`, `sources`, `image`, `timing`, `ui_state` (interactive state) |
| `…/messages/{msgId}/attachments` | Screenshot bytes for a message |
| `users/{uid}/memory/profile` | Rosen's memory items |
| `users/{uid}/tasks` | `text`, `done`, `deadline`, `created_at`, `priority`, `has_time` |
| `users/{uid}/calendar_events` | `title`, `all_day`, `start`/`end` or `start_date`/`end_date`, `color`, `location`, `notes`, `repeat` |
| `user_moderation/{uid}` (+ `/actions`) | Moderation status and audit log |
| `email_verifications`, `guest_sessions` | Sign-up/reset codes, and guest counters |

Only single-field ordering is used, so no composite indexes are needed.

## Interactive chats

Rosen writes a block on its own lines as `[[ROSEN_NAME]]{JSON}[[/ROSEN_NAME]]`. The browser turns it into UI using plain React components: everything is shown as text, and the model's output is never inserted as HTML. A block that is malformed, unknown or invalid is **shown as normal text**, so nothing breaks. While a reply is still streaming, an unfinished block shows a small "Building something interactive…" placeholder instead of raw JSON.

| Block | JSON | UI |
|---|---|---|
| `CHECKLIST` | `{"title","items":["…"]}` | Tickable list with a done count and bar |
| `QUIZ` | `{"title","questions":[{"question","options":[…],"answer":"option text, letter or index","explanation"}]}` | Clickable answers, instant ✓/✗ with the explanation, score, *Try again* |
| `PROGRESS` | `{"label","value","max"}` | Progress bar |
| `CARD` | `{"title","body","metrics":[{"label","value"}]}` | Card with metric tiles |
| `TABLE` | `{"headers":[…],"rows":[[…]]}` | Table that sorts when you tap a header and scrolls sideways on phones |
| `CHART` | `{"type":"bar\|line\|pie","title","labels":[…],"series":[{"name","values":[…]}],"unit"}` | Horizontal bars, SVG line chart (tap for values), donut pie |
| `DIAGRAM` | `{"title","steps":[{"label","note"}],"cycle"}` | Numbered flow with arrows; tap a step for its note |
| `TASK` | `{"text","due":"YYYY-MM-DD[THH:MM]","priority"}` | **Add as task** button that writes to `users/{uid}/tasks` |
| `EVENT` | `{"title","start","end","location","notes"}` (all-day: `"start":"YYYY-MM-DD"`) | **Add to calendar** button that writes to `users/{uid}/calendar_events` |

The old Streamlit `CALENDAR_ACTION` (create) and `TASK` (`action:"create"`) markers are also accepted.

- **Limits:** at most 3 blocks per reply (prompt rule); tables up to 12 × 60; quizzes up to 10 questions with 2–6 options; checklists up to 30 items; charts up to 24 labels and 4 series.
- **Task/calendar buttons** do nothing until the user taps them, and they only work when signed in. Guests see a disabled "Sign in to add" button. Rosen is told never to claim it added something.
- **Saved state:** ticks, quiz answers and "added" are stored on the message as `ui_state.b<blockIndex>`. The browser saves them with `PATCH /api/chats/:id/messages/:mid/ui` (debounced, and the server validates the key and value). For guests, the state stays in page memory only.
- **Prompt cost:** the block spec adds about 1,400 characters (~350 tokens) to normal chat requests. It isn't sent with weather or search requests. A *quiz mode* note is added only when the message asks to be quizzed.
- Code: `src/blocks.ts` (parser + validation, also used by the Worker), `src/RichReply.tsx` (components), `worker/rosen.ts` (`interactivePrompt`), `worker/detect.ts` (`isQuizRequest`).

## Notes

- Moderation is enforced in the Worker for every signed-in request, not just in the UI.
- Weather location is rounded to about 1 km, kept in page memory and sent only with weather questions. If location is missing, Rosen asks for permission and then waits for the user to ask again.
- Groq rate limits (429) show a friendly "Rosen is catching its breath…" message.

## 🔊 Read aloud (Rosen talks back)

A 🔊 button under each finished Rosen reply reads it aloud with the **device's own voice** (`window.speechSynthesis`). It's free and unlimited, works for guests too, and nothing is sent to the Worker (no Groq tokens, no Workers AI neurons). Code: `src/speech.ts` (text rules, language detection, voice choice) and `src/Speak.tsx` (button + player).

- **What's spoken:** the whole reply with interactive blocks, code, LaTeX, HTML, URLs, emoji and Markdown symbols removed, split into pieces of up to 220 characters at sentence ends so iPhone Safari and Chrome don't cut off long replies. All pieces are queued inside the tap, which iPhone Safari requires.
- **Languages:** the reply's language comes from a quick script check (mostly Cyrillic → Bulgarian, or Russian if it has ы/э/ё or the app is in Russian; French little words/accents → French). Rosen then picks the best matching voice on the device (natural/enhanced voices first, novelty voices never). If the device has no voice for that language, the 🔊 is dimmed and says "Your device has no Bulgarian voice" (etc.). Voices that load late are picked up via `voiceschanged`.
- **Playback:** one reply at a time; ⏹ stops; switching chats stops it. Voice quality depends on the device (iPhone and Windows usually have English, French and Russian; Bulgarian depends on the device).

## 📰 Changelogs ("What's new")

A one-time pop-up whenever a big update drops, for anyone who missed the newsletter email. It can be reopened any time from **📰 What's New** in the sidebar (under ❓ Guide). Its **📜 Full Update Log** button opens the Update Log page.

- Text is bundled in `src/changelog/` (`en.ts` is the source of truth; `bg.ts`, `fr.ts`, `ru.ts` are translations). No Firestore reads to load it and no Groq tokens. The pop-up is lazy-loaded.
- Signed-in users: remembered on `users/{uid}.changelog_seen` (read in the same `/api/me` call as `guide_seen`; `POST /api/changelog/seen` saves it). Guests: `localStorage` key `rosen_changelog_seen_v<N>`.
- Never on top of the guide. Brand-new accounts (and first-time guests) get the guide only, and the current changelog is marked seen when they close it. Existing users who get a guide refresh see the changelog right after closing the guide.

**Publishing a new changelog**
1. Add the new entry at the **top** of `src/changelog/en.ts`, with `version` = current `CHANGELOG_VERSION` + 1.
2. Add the same entry to `bg.ts`, `fr.ts` and `ru.ts`. If a translation is missing, that language shows the English entry.
3. Bump `CHANGELOG_VERSION` in `src/changelogVersion.ts` **and** in `worker/index.ts` (a test checks they match).
4. Push. The push is the release: everyone sees the pop-up once.
