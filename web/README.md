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
