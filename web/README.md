# Rosen AI 5.0w (Cloudflare)

React app + one Cloudflare Worker. Same Firebase and Groq as the Streamlit app, so accounts and chats carry over.

**Phase 1 (this folder today):** sign in (Google or email/password, existing accounts), saved chats (open, rename, delete, 8-chat limit), new chats with auto titles, streaming replies with Rosen's personality, memory, greeting rule and token limits, and moderation enforced on the server (banned/suspended screens, warning banner). Not here yet: sign-up, guest mode, voice, weather/search, images, files, tasks, calendar, Hash Pass, admin page.

## Cloudflare setup (Workers → Create → Import a repository)
- Repository: `rosen_cloud_test`, branch: `rosen-5`
- Project name: `rosen-ai`
- Root directory: `web`
- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`

## Settings (Worker → Settings → Variables and Secrets)
Text: `FIREBASE_PROJECT_ID`, `FIREBASE_API_KEY` (Firebase web API key), `ROSEN_ADMIN_EMAILS` (comma separated), optional `FIREBASE_AUTH_DOMAIN`.
Secret: `GROQ_API_KEY`, `FIREBASE_SERVICE_ACCOUNT` (the whole service-account JSON, same as Streamlit's secret).

## Firebase
Authentication → Settings → Authorized domains → add `rosen-ai.<subdomain>.workers.dev`.

## Local
`npm install`, put settings in `.dev.vars`, then `npm run build && npx wrangler dev`.


## Phase 2: accounts + guests

New secret (copy from Streamlit's `ROSEN_EMAIL_APP_PASSWORD`):

- `ROSEN_EMAIL_APP_PASSWORD` (Secret): the Gmail app password for rosen.ai.noreply@gmail.com
- optional `ROSEN_EMAIL_ADDRESS` (Text) if the sender ever changes

Sign-up, forgot password and add-a-password use the same codes and Firestore
`email_verifications` documents as Streamlit 3.7w (10 min, 5 tries, 60 s resend,
3 per 15 min). Guests get 20 messages per session (3 s cooldown), counted on the
server in `guest_sessions`; guest chats are never saved.

## 5.0w: images, files and screenshots (12 chats)

- **Make an image**: messages like "make a picture of…" use Workers AI `flux-1-schnell` through the existing `AI` binding (same Cloudflare account). No new setting.
- **Screenshots/photos** (PNG/JPG, max 3 per message): shrunk in the browser to JPEG ≤1600px, then read by Groq vision `qwen/qwen3.8-27b`.
- **Text/code files** (TXT/PY/CSV/JSON/MD): added to the prompt.
- **PDFs**: read by Google `gemma-4-26b-a4b-it`. Needs a new Cloudflare **Secret** `GOOGLE_API_KEY` (same value as Streamlit's).
- Saved like Streamlit (`type` image/screenshots, `image` bytes, `attachments` subcollection), so old pictures show in the new site and new ones show in the old site.
- Guests: 2 images + 3 uploads per session. Chat limit is now 12.

## Phase 3 — admin moderation page

- Admins (emails in `ROSEN_ADMIN_EMAILS`) see **🛡️ Moderation** in the sidebar. Every `/api/admin/*` call re-checks
  the admin email on the server and returns 403 for anyone else.
- Users tab: every Firebase Auth account (Identity Toolkit `accounts:batchGet`, up to 3,000) with status badge
  (Active / N warnings / Suspended until … / Banned), last sign-in, search by email/name/UID, filters.
- Actions per user, each with a reason and a confirm step: **Warn**, **Suspend** (1–365 days), **Ban**, **Unban / lift**.
  Admins can't moderate themselves or other admins.
- Same Firestore data as the Streamlit app's `apply_moderation_action()`: `user_moderation/{uid}` (merge-written:
  `status`, `reason`, `expires_at`, `warnings` (+1), `last_warning`, `last_warning_at`, `suspended_at`, `banned_at`,
  `unbanned_at`, `updated_at`, `uid`, `email`) and an audit entry in `user_moderation/{uid}/actions`
  (`action`, `reason`, `target_uid`, `target_email`, `admin_uid`, `admin_email`, `created_at`, `duration_days`).
- Log tab: latest 40 actions across the 25 most recently moderated users (no extra Firestore index needed).
- An expired suspension is lifted in Firestore on the user's next request, like Streamlit does.
- Nothing new to set up in Cloudflare or Firebase.

## Phase 4: Tasks + Calendar (fully custom, no Google sync)

Signed-in users get **✅ Tasks** and **📅 Calendar** buttons in the sidebar. Guests don't see them, and the Worker refuses guests anyway because every route needs a signed-in user.

**Data (Firestore, private per user, through the Worker's service account):**
- Tasks: `users/{uid}/tasks`, the **same collection and fields as the Streamlit app** (`text`, `done`, `deadline` timestamp or null, `created_at`), so tasks show up in both apps. New optional fields `priority` (`none|low|medium|high`) and `has_time` (false = date-only, stored at 23:59 local) are ignored by Streamlit.
- Events: `users/{uid}/calendar_events` (Streamlit reserved this collection name but never used it, because it read Google Calendar instead). Fields: `title`, `all_day`, `start`/`end` (timestamps, timed events), `start_date`/`end_date` (`YYYY-MM-DD`, inclusive, all-day events), `color`, `location`, `notes`, `repeat` (`none|daily|weekly|monthly|yearly`), `created_at`, `updated_at`.
- Only single-field ordering is used, so **no Firestore composite index is needed**.
- Limits: 500 tasks, 1,000 events per user.

**API:** `GET/POST /api/tasks`, `PATCH/DELETE /api/tasks/:id`, `GET/POST /api/events`, `PATCH/DELETE /api/events/:id`.

**Tasks page:** quick-add (Enter, Today/Tomorrow/Next week chips, optional date + time, priority), sections Overdue / Today / Upcoming / No deadline / Completed (collapsible), priority colour bars, animated tick, click a task to edit it inline, delete with a 5-second Undo, search and priority filters.

**Calendar page:** Month / Week / Day, weeks start on Sunday, Today and ‹ › buttons (keyboard: ← → T M W D, Esc). Click a day or time slot to create an event, click an event for its card (Edit / Delete with Undo). In week/day view, drag an event to move it (also across days) and drag its bottom edge to resize it (15-minute steps). Repeats are expanded in the browser; editing, dragging or deleting a repeating event changes the whole series. Tasks with due dates appear as tickable chips. On phones the month view shows dots plus an agenda for the selected day. All times use the browser's timezone.

**Rosen in chat:** each signed-in message adds a small read-only summary to Rosen's prompt: up to 8 open tasks plus events in the next 7 days, capped at about 1,400 characters to fit Groq's free-plan budget. The browser sends its timezone with each message. Rosen can't change tasks or events from chat yet.

Nothing to set up in Cloudflare or Firebase.

## Phase 5: Weather + Voice (5 Dec 2026)

Search is not part of this phase (dropped for now).

**Weather** (works for guests too, counts as one of their 20 messages)
- Location comes only from the browser's own location permission (low accuracy), rounded to ~1 km, kept in page memory, sent with weather questions only, never stored on the server.
- The page checks the permission silently on load. The browser pop-up only appears after a weather question when there's no location yet.
- No location: Rosen replies with Streamlit's exact message ("I do not have a location provided…"), or the 🔒 hint if location is blocked. If the user then taps Allow, the waiting question is answered automatically (not saved twice, not counted twice for guests).
- Forecast from Open-Meteo (free, no key), cached by Cloudflare for 10 minutes per rounded location. 3 days unless a week/weekend/weekday is named, then 7. °F/mph for US timezones, otherwise °C/km/h.
- Weather questions use a lean prompt: last 6 messages, no memory, no tasks/calendar.
- Typing label: "Checking the weather…".

**Voice** (signed-in only, hidden for guests)
- Mic button next to Send. Tap to record (red, pulsing, timer), tap again to stop; stops by itself at 2 minutes. Max 10 MB.
- `POST /api/transcribe` (sign-in + moderation checked) forwards the audio to Groq `whisper-large-v3`; the language is auto-detected, so Bulgarian stays Bulgarian.
- The transcript goes into the message box (not sent) with a ✕ to clear it.
- Friendly errors: mic blocked (🔒 hint), no words heard, too long, and Groq's rate limit ("catching its breath").

No new secrets or settings needed (uses `GROQ_API_KEY`).

## Phase 5b — Web search (6 Dec 2026)

- **Two ways to search:** the 🔎 button in the chat box (stays on, highlighted, until you tap it off — every message searches while it's on, and it wins over weather), or automatic detection of clearly "needs the web" messages (latest/news/who won/price of/stock price/release date/"search for…", or "what/who … right now/today" questions that aren't about *you*). Weather questions still go to weather; messages with files or picture requests never search.
- **Lean request:** Groq `openai/gpt-oss-20b` with the built-in `browser_search` tool, `tool_choice: "required"`, `reasoning_effort: "low"`, not streamed. Only a short Rosen prompt (with today's date), the last 2 messages (shortened to 600 chars) and the question — no memory, tasks or calendar — so it stays under Groq's free 8K tokens/minute.
- **No fallback chat call** (that's what produced Streamlit's "Tool choice is none, but model called a tool"). If the search fails, Rosen says so with a `Details:` line showing Groq's real error (keys masked). Groq 429/503 gets one automatic retry (honours `retry-after` up to 5 s, else 3 s), then the usual "catching its breath" message.
- **Sources:** citation marks like 【2†L6-L10】 are stripped; up to 6 deduped http(s) pages from `executed_tools` (or `annotations`) show as 🔗 site bubbles (title on hover, new tab) and are saved in the message's `sources` field as `[{url, title}]`, the same shape Streamlit uses — so they show on both sites.
- **Guests:** search works for guests and counts as 1 of their 20 messages.
- Code: `worker/search.ts` (request, retry, citation stripping, source extraction), `worker/detect.ts` (`isSearchQuestion`, shared with the browser for the "Searching the web…" label). No new secrets.
