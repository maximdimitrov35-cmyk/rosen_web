// Rosen AI 5.0w — Cloudflare Worker: serves the React app and the /api routes.
import { handleCalFeed, handlePublicFeed } from "./calfeed";
import { verifyUser, type User } from "./auth";
import { Bytes, Firestore, serverTime, toFields, type Env } from "./firestore";
import {
  STORE_LIMIT_B64,
  BusyError,
  analyzeWithGoogle,
  cleanUploads,
  generateImage,
  isImageRequest,
  imageEditPrompt,
  textPayload,
  BIG_TEXT_CHARS,
  BIG_TEXT_MODEL,
  DOC_MODEL,
  type Upload,
} from "./media";
import { applyAction, listUsers, recentLog, setUserPro, userHistory } from "./admin";
import { proState, readPro, type ProState } from "./pro";
import { handleMemory, memoryForChat, MEMORY_DOC } from "./memory";
import { saveMemoriesFrom } from "./memorysave";
import { PRO_FIELD_LIST, PRO_LIMITS, pinnedFirst, proInfo, limitsFor } from "../src/pro";
import { createTask, deleteTask, listTasks, plannerContext, updateTask } from "./planner";
import {
  blockOrganizer,
  createCalendar,
  createCalendarEvent,
  emailGuests,
  deleteAllCalendar,
  deleteCalendar,
  deleteCalendarEvent,
  freeBusy,
  handlePublicRsvp,
  leaveSharedCalendar,
  listAllEvents,
  listCalendarShares,
  listCalendars,
  listSharedCalendars,
  resolveShare,
  shareCalendarWith,
  unshareCalendar,
  removeInvite,
  rsvp,
  runDueCalendarReminders,
  updateCalendar,
  updateCalendarEvent,
  INVITES,
  type CalUser,
} from "./calendar";
import { guestsOut } from "../src/calendarExtras";
import { interactiveKinds, isNotesRequest, isSearchQuestion, isWeatherQuestion, shouldAskRouter } from "./detect";
import { askSearchRouter } from "./searchrouter"; // 12 Dec 2026: automatic search, second opinion
import { handleFinance } from "./finance";
import { handleNotes, normalNotesForChat } from "./notes";
import { handleFastAsk } from "./fastask";
import { handleProjects, projectContextFor, projectExists, PROJECT_DOC, type ProjectContext } from "./projects";
import { handleTemplates } from "./templates";
import { handleStudy } from "./study";
import { canvasPrompt, handleCanvas } from "./canvas"; // 🖼️ Canvas Phase 1
import { asksForCanvas, cleanCanvasContext, type CanvasContext } from "../src/canvas";
import { handleDeckShares } from "./deckshares"; // 📚 Study Hub Phase 4
import { handleStudyPlans, studyPlanChatFor } from "./studyplan"; // 📚 Study Hub Phase 3
import { deckQuizFor, handleStudyAi, namedNormalNotes, recordDeckQuiz, studyContextFor } from "./studygen"; // 📚 Study Hub Phase 2
import { mentionsNote, readNoteChip } from "../src/studygen";
import { handlePublicBooking, handleReservations } from "./reservations";
import { adminListShares, continueShare, deleteShare, handlePublicShare, handleShares as handleChatShares, onChatDeleted } from "./sharechat";
import { handleAutomations, runAutomationNow, runDueAutomations } from "./automations";
import { handleAgentRoutes } from "./agents"; // 🧠 Agents Phase 1: approvals, activity log, ↩️ undo
import { calendarEvent, raiseAgentEvents, taskEvents } from "./agentEvents"; // ⚡ Agents Phase 2: the owner's own adds wake agents
import { handleShares } from "./shares";
import { handleMessaging, handleTelegramWebhook, setupTelegram } from "./messaging"; // 📨 automations → Discord / Telegram
import { handleTgChat } from "./tgchat"; // 💬 talk to Rosen on Telegram
import { ACTIVE_FIELD, SIGNUP_FIELD, adminStats, count as countStat, countGroq, countMessage, checkSignup, groqTokens, withStatsCtx } from "./statsAdmin"; // 📊 admin stats
import { STRIPE_FIELDS, STRIPE_FIELD_LIST, StripeError, billingInfo, createCheckout, createPortal, handleWebhook, paymentsEnabled } from "./stripe";
import { PROJECT_LIMITS, isProjectId } from "../src/projects";
import { UI_KEY_RE, cleanUiValue, parseReply } from "../src/blocks";
import { SearchError, runSearch, searchHistory, type Source } from "./search";
import { isLocationReply, localizeResponse, reqLang, wt, type WLang } from "./i18n";
import { cachedEntry, titleFor, translateMessages, translateTitles } from "./translate";
import { AllFailed, OVERRIDES, OVERRIDE_FIELD, aiMeter, chainFor, completeText, isHardMessage, openChatStream, quickTitle, transcribeAudio, type Override, type Task as AiTask } from "./ai"; // 🔀 provider mix
import { LEAN_HISTORY_LIMIT, cleanGeo, maskSecrets, weatherContext, type Geo } from "./live";
import { guestStart, guestUse, resetFinish, resetStart, signupFinish, signupStart } from "./accounts";
import {
  hashPassCreate,
  hashPassRecoverFinish,
  hashPassRecoverStart,
  hashPassStatus,
  hashPassUnlock,
  requireUnlocked,
} from "./hashpass";
import {
  RATE_LIMIT_MESSAGE,
  searchSystemPrompt,
  systemPrompt,
  trimHistory as trimHistoryTo,
  HISTORY_LIMIT,
  type HistoryMessage,
  type NotesContext,
} from "./rosen";
import {
  ACCOUNT_FIELDS,
  CHAT_FIELD,
  CUSTOM_MAX,
  cleanCustom,
  isPersonalityId,
  isPresetId,
  resolvePersonality,
  type Personality,
} from "./personality";

/** Bump to show the first-time guide again to everyone (e.g. after a big update). */
const GUIDE_VERSION = 3; // keep in step with src/Guide.tsx (3 = 16 Dec 2026 📚 Study Hub step)
/** 📰 Bump (with a new entry in src/changelog/) to show the "What's new" pop-up once to everyone. */
const CHANGELOG_VERSION = 3; // keep in step with src/changelogVersion.ts

// 4.4w: allowed values for the app language and theme (anything else is rejected or ignored).
const UI_LANGS = ["en", "bg", "fr", "ru"];
const UI_THEMES = ["light", "dark", "device"];
function cleanSettings(v: { language?: unknown; theme?: unknown; personality?: unknown; personalityCustom?: unknown }) {
  const out: { language?: string; theme?: string; personality?: string; personalityCustom?: string } = {};
  if (typeof v.language === "string" && UI_LANGS.includes(v.language)) out.language = v.language;
  if (typeof v.theme === "string" && UI_THEMES.includes(v.theme)) out.theme = v.theme;
  // 4.2w Custom Personalities: the account default + the one saved custom text.
  if (isPersonalityId(v.personality)) out.personality = v.personality;
  const custom = cleanCustom(v.personalityCustom);
  if (custom) out.personalityCustom = custom;
  return out;
}

const json = (data: unknown, status = 200, cache = false, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...(cache ? { "cache-control": "private, max-age=86400" } : {}), ...extra },
  });

/** 🔗 /s/<id>: the app's own page (the SPA shows the shared chat), never indexed, no Referer with the link in it. */
async function sharedPage(request: Request, env: Env, url: URL): Promise<Response> {
  const res = await env.ASSETS.fetch(new Request(new URL("/", url).toString(), { headers: request.headers }));
  const out = new Response(res.body, res);
  out.headers.set("x-robots-tag", "noindex, nofollow");
  out.headers.set("referrer-policy", "no-referrer");
  return out;
}
/** 4.4w fixes: the cached translation of a message for the app language, as {tr} on the message. */
function trField(i18n: unknown, lang: WLang, content: string) {
  const e = cachedEntry(i18n, lang, content);
  return e ? { tr: e.same ? { same: true } : { t: e.t } } : {};
}

const fail = (message: string, status = 400, extra: Record<string, unknown> = {}) => json({ error: message, ...extra }, status);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // 🔗 Shared chat pages (/s/<id>): the normal app page, plus "don't index" and "don't leak the link as a referrer".
    if (/^\/s\/[A-Za-z0-9_-]{22,64}\/?$/.test(url.pathname)) return sharedPage(request, env, url);
    // 🗓️ Public booking pages (/b/<id>): same treatment as shared chats (the link is the key).
    if (/^\/b\/[A-Za-z0-9_-]{22,64}\/?$/.test(url.pathname)) return sharedPage(request, env, url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const lang = reqLang(request);
    try {
      return await localizeResponse(await withStatsCtx(ctx, () => handleApi(request, env, ctx, url, lang)), lang);
    } catch (err) {
      console.error("API error", err);
      return localizeResponse(fail("Something went wrong on Rosen's side. Please try again.", 500), lang);
    }
  },
  // 4.3w Rosen Pro Phase 3: 🤖 Automations. wrangler.jsonc "triggers.crons" runs this every 15 minutes (UTC).
  // Each run handles at most 3 due jobs (see worker/automations.ts for every limit).
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      Promise.all([
        runDueAutomations(env, Date.now()).then(
          (r) => r.picked && console.log("automations", JSON.stringify(r)),
          (err) => console.error("automations tick failed", String(err)),
        ),
        // 📅 Calendar email reminders ride the same 15-minute tick.
        runDueCalendarReminders(env, Date.now()).then(
          (r) => r.picked && console.log("calendar reminders", JSON.stringify(r)),
          (err) => console.error("calendar reminders tick failed", String(err)),
        ),
      ]),
    );
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, ctx: ExecutionContext, url: URL, lang: WLang = "en"): Promise<Response> {
  const { pathname } = url;
  const method = request.method;

  // Public: Firebase web config (these values are public by design).
  if (pathname === "/api/config" && method === "GET") {
    return json({
      apiKey: env.FIREBASE_API_KEY,
      authDomain: env.FIREBASE_AUTH_DOMAIN || (env.FIREBASE_PROJECT_ID ? `${env.FIREBASE_PROJECT_ID}.firebaseapp.com` : ""),
      projectId: env.FIREBASE_PROJECT_ID,
      configured: Boolean(env.FIREBASE_API_KEY && env.FIREBASE_PROJECT_ID && env.FIREBASE_SERVICE_ACCOUNT && env.GROQ_API_KEY),
      payments: paymentsEnabled(env), // 4.3w: Stripe is set up (guests see "sign in to get Rosen Pro")
    });
  }

  // 4.3w Rosen Pro payments: Stripe's webhook. Public — the Stripe-Signature check is the gate.
  if (pathname === "/api/stripe/webhook" && method === "POST") return handleWebhook(request, env);
  // 📨 Telegram bot webhook (automations → Telegram, 💬 + chatting with Rosen). Public — the X-Telegram-Bot-Api-Secret-Token
  // check is the gate. The AI reply runs in ctx.waitUntil, so Telegram gets its 200 straight away.
  if (pathname === "/api/telegram/webhook" && method === "POST") return handleTelegramWebhook(request, env, Date.now(), (db, m) => handleTgChat(env, ctx, db, m));
  // 📅 Public RSVP page for the Yes/No/Maybe links in invite emails. The random per-email token is the gate.
  if (pathname === "/api/calendar/rsvp" && (method === "GET" || method === "POST")) return handlePublicRsvp(request, env, url);
  // 📡 Private calendar feed (.ics). Public — the secret token in the link is the gate.
  if (pathname.startsWith("/api/cal/feed/")) return handlePublicFeed(request, env, url);

  // 🔗 Shared chats, public part (anyone with the link). "continue" needs an account → handled after sign-in below.
  const pubShare = pathname.match(/^\/api\/share\/([A-Za-z0-9_-]{1,64})(\/view|\/check|\/image\/\d{1,2})?$/);
  if (pubShare) {
    const db = new Firestore(env);
    let body: any = {};
    if (method === "POST") {
      const text = await request.text().catch(() => "");
      if (text.length > 500) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
    }
    // Signed-in viewers: only used to say "this is your own link" (no view counted, no Continue button).
    const viewer = request.headers.get("authorization") ? await verifyUser(request, env).catch(() => null) : null;
    const r = await handlePublicShare(db, pubShare[1], method, pubShare[2] || "", body, viewer?.uid || null);
    return json(r.body, r.status, false, { "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" });
  }

  // 🗓️ Reservations, public part: anyone with a booking link (no account) can read the menu and send
  // drop-off / pick-up requests. Rate limits, honeypot and duplicate protection live in worker/reservations.ts.
  const pubBook = pathname.match(/^\/api\/book\/([A-Za-z0-9_-]{1,64})(\/request|\/req\/[A-Za-z0-9]{1,40}\/(?:view|pickup|cancel))?$/);
  if (pubBook) {
    const db = new Firestore(env);
    let body: any = {};
    if (method === "POST") {
      const text = await request.text().catch(() => "");
      if (text.length > 8_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const viewer = method === "GET" && request.headers.get("authorization") ? await verifyUser(request, env).catch(() => null) : null;
    const r = await handlePublicBooking(db, env, {
      pageId: pubBook[1],
      rest: pubBook[2] || "",
      method,
      body,
      ip: request.headers.get("cf-connecting-ip") || "",
      lang,
      viewerUid: viewer?.uid || null,
      now: Date.now(),
      ctx,
    });
    return json(r.body, r.status, false, { "x-robots-tag": "noindex, nofollow", "cache-control": "no-store" });
  }

  // Public: account creation, password codes and guest mode (no sign-in needed).
  if (method === "POST" && /^\/api\/(signup|reset|guest)\//.test(pathname)) {
    const db = new Firestore(env);
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const email = String(body.email || "");
    const password = String(body.password || "");
    const code = String(body.code || "").replace(/\D/g, "");
    const reply = (r: { ok: boolean; message: string }) => json(r, r.ok ? 200 : 400);
    if (pathname === "/api/signup/start") return reply(await signupStart(db, env, email, password));
    if (pathname === "/api/signup/finish") return reply(await signupFinish(db, env, email, password, code));
    if (pathname === "/api/reset/start") return reply(await resetStart(db, env, email));
    if (pathname === "/api/reset/finish") return reply(await resetFinish(db, env, email, password, code));
    if (pathname === "/api/guest/start") {
      const started = await guestStart(db, env);
      countStat(env, { guest_sessions: 1 }, db); // 📊
      return json(started);
    }
    if (pathname === "/api/guest/send") return guestSend(db, env, ctx, body, lang);
    return fail("Not found", 404);
  }

  const user = await verifyUser(request, env);
  if (!user) return fail("Please sign in again.", 401);
  const db = new Firestore(env);

  // Moderation is enforced here, on the server, for every signed-in request.
  const moderation = await checkModeration(db, user);
  if (pathname === "/api/me" && method === "GET") {
    // First-time guide: only the guide_seen field is read (other fields on users/{uid} are never touched).
    // If the read fails, say "seen" so a Firestore hiccup never pops the guide up again.
    // 4.4w: the saved app language and theme are read in the same call (ui_language, ui_theme).
    let readFailed = false;
    // 4.2w: the personality default and custom text come along in the same read.
    const prof = await db
      .get(`users/${user.uid}`, ["guide_seen", "changelog_seen", "ui_language", "ui_theme", ACCOUNT_FIELDS.id, ACCOUNT_FIELDS.custom, ...PRO_FIELD_LIST, ...STRIPE_FIELD_LIST, SIGNUP_FIELD])
      .catch(() => ((readFailed = true), null));
    if (!readFailed && prof?.data?.[SIGNUP_FIELD] !== true) checkSignup(env, db, user.uid); // 📊 once per account, in the background
    const guideSeen = readFailed ? true : Number(prof?.data?.guide_seen || 0) >= GUIDE_VERSION;
    // 📰 Changelogs (same read, no extra cost). A failed read says "seen" so nobody gets nagged.
    const changelogSeen = readFailed ? true : Number(prof?.data?.changelog_seen || 0) >= CHANGELOG_VERSION;
    const firstVisit = !readFailed && !(Number(prof?.data?.guide_seen || 0) > 0);
    const settings = cleanSettings({
      language: prof?.data?.ui_language,
      theme: prof?.data?.ui_theme,
      personality: prof?.data?.[ACCOUNT_FIELDS.id],
      personalityCustom: prof?.data?.[ACCOUNT_FIELDS.custom],
    });
    // 4.3w Rosen Pro: the server's answer is the only one that counts (same read, no extra cost).
    const pro = proInfo(prof?.data);
    // Stripe billing summary (no ids, no prices) from the same read.
    const billing = billingInfo(env, prof?.data);
    return json({ uid: user.uid, email: user.email, name: user.name, isAdmin: user.isAdmin, guideSeen, changelogSeen, firstVisit, settings, moderation, pro, limits: limitsFor(pro.active), billing });
  }
  // POST /api/guide/seen — remember the first-time guide was closed. updateMask keeps every other field.
  if (pathname === "/api/guide/seen" && method === "POST") {
    await db.commit([
      {
        update: { name: db.docName(`users/${user.uid}`), fields: toFields({ guide_seen: GUIDE_VERSION }) },
        updateMask: { fieldPaths: ["guide_seen"] },
        updateTransforms: [serverTime("guide_seen_at")],
      },
    ]);
    return json({ ok: true });
  }
  // POST /api/changelog/seen — remember the "What's new" pop-up was closed (📰 Changelogs). updateMask keeps every other field.
  if (pathname === "/api/changelog/seen" && method === "POST") {
    await db.commit([
      {
        update: { name: db.docName(`users/${user.uid}`), fields: toFields({ changelog_seen: CHANGELOG_VERSION }) },
        updateMask: { fieldPaths: ["changelog_seen"] },
        updateTransforms: [serverTime("changelog_seen_at")],
      },
    ]);
    return json({ ok: true });
  }
  if (moderation.blocked) return fail(moderation.message, 403, { moderation });

  // 4.3w Rosen Pro payments: POST /api/stripe/checkout → Stripe Checkout URL; POST /api/stripe/portal → Customer Portal URL.
  // Signed-in, not banned/suspended (checked just above). Rosen never sends or shows a price.
  if ((pathname === "/api/stripe/checkout" || pathname === "/api/stripe/portal") && method === "POST") {
    if (!paymentsEnabled(env)) return fail("Payments aren't set up yet.", 503);
    const doc = await db.get(`users/${user.uid}`, [...PRO_FIELD_LIST, ...STRIPE_FIELD_LIST]).catch(() => null);
    const customer = doc?.data?.[STRIPE_FIELDS.customer] ? String(doc.data[STRIPE_FIELDS.customer]) : null;
    try {
      if (pathname === "/api/stripe/checkout") {
        if (proInfo(doc?.data).active) return fail("You already have Rosen Pro.", 409);
        return json({ url: await createCheckout(env, { uid: user.uid, email: user.email }, customer, lang) });
      }
      if (!customer) return fail("There's no subscription to manage yet.", 400);
      return json({ url: await createPortal(env, customer) });
    } catch (e) {
      if (e instanceof StripeError) return fail("Couldn't reach the payment page. Try again in a moment.", 502);
      throw e;
    }
  }

  // 4.4w Languages and Light Mode: PUT /api/settings {language?, theme?} — saved on users/{uid}
  // as ui_language / ui_theme. updateMask touches only the fields sent; every other field is kept.
  if (pathname === "/api/settings" && method === "PUT") {
    const text = await request.text();
    if (text.length > 2000) return fail("That's too much.", 413); // 4.2w: room for 500 characters of custom personality
    let body: any;
    try {
      body = JSON.parse(text || "{}");
    } catch {
      return fail("Couldn't read those settings.", 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Couldn't read those settings.", 400);
    const fields: Record<string, string> = {};
    if ("language" in body) {
      if (!UI_LANGS.includes(body.language)) return fail("Unknown language.", 400);
      fields.ui_language = body.language;
    }
    if ("theme" in body) {
      if (!UI_THEMES.includes(body.theme)) return fail("Unknown theme.", 400);
      fields.ui_theme = body.theme;
    }
    // 4.2w Custom Personalities: account default (personality) and the saved custom text (personalityCustom, "" clears it).
    if ("personality" in body) {
      if (!isPersonalityId(body.personality)) return fail("Unknown personality.", 400);
      fields[ACCOUNT_FIELDS.id] = body.personality;
    }
    const clearCustom = "personalityCustom" in body && typeof body.personalityCustom === "string" && !body.personalityCustom.trim();
    if ("personalityCustom" in body && !clearCustom) {
      if (typeof body.personalityCustom !== "string") return fail("Couldn't read those settings.", 400);
      if (body.personalityCustom.replace(/\s+/g, " ").trim().length > CUSTOM_MAX) return fail(`Keep your personality under ${CUSTOM_MAX} characters.`, 400);
      const custom = cleanCustom(body.personalityCustom);
      if (!custom) return fail("Write how Росен should talk first.", 400);
      fields[ACCOUNT_FIELDS.custom] = custom;
    }
    if (fields[ACCOUNT_FIELDS.id] === "custom" && !fields[ACCOUNT_FIELDS.custom] && clearCustom)
      return fail("Write how Росен should talk first.", 400);
    // 4.3w: ✍️ Custom is a Rosen Pro feature. Choosing it or saving new text needs Pro; clearing is always allowed.
    if ((fields[ACCOUNT_FIELDS.id] === "custom" || fields[ACCOUNT_FIELDS.custom]) && !(await readPro(db, user.uid)).pro)
      return fail("Custom personalities are a Rosen Pro feature.", 403, { pro: true });
    // A field listed in the mask but missing from `fields` is deleted (that's how the custom text is cleared).
    const paths = [...Object.keys(fields), ...(clearCustom ? [ACCOUNT_FIELDS.custom] : [])];
    if (!paths.length) return fail("Nothing to save.", 400);
    await db.commit([
      { update: { name: db.docName(`users/${user.uid}`), fields: toFields(fields) }, updateMask: { fieldPaths: paths } },
    ]);
    return json({
      ok: true,
      settings: cleanSettings({
        language: fields.ui_language,
        theme: fields.ui_theme,
        personality: fields[ACCOUNT_FIELDS.id],
        personalityCustom: fields[ACCOUNT_FIELDS.custom],
      }),
    });
  }

  // 3.5w Rosen Voice: speech-to-text for signed-in users (guests never reach this point).
  if (pathname === "/api/transcribe" && method === "POST") {
    // 🎙️ Hands-free voice sends one recording per turn: a per-user cap so a stuck loop can't drain Whisper.
    if (!transcribeAllowed(user.uid)) return fail(RATE_LIMIT_MESSAGE, 429);
    return transcribe(request, env);
  }

  // Hash Pass (3.9w on Streamlit): the separate passcode in front of 💰 Finances & Notes. Signed-in users only.
  if (pathname === "/api/hashpass" || pathname.startsWith("/api/hashpass/")) {
    if (pathname === "/api/hashpass" && method === "GET") {
      const r = await hashPassStatus(db, user.uid, user.email);
      return json(r.body, r.status);
    }
    if (method !== "POST") return fail("Not found", 404);
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const passcode = typeof body.passcode === "string" ? body.passcode : "";
    const confirm = typeof body.confirm === "string" ? body.confirm : "";
    let r: { status: number; body: Record<string, any> } | null = null;
    if (pathname === "/api/hashpass/create") r = await hashPassCreate(db, env, user.uid, passcode, confirm);
    else if (pathname === "/api/hashpass/unlock") r = await hashPassUnlock(db, env, user.uid, passcode);
    else if (pathname === "/api/hashpass/recover/start") r = await hashPassRecoverStart(db, env, user.email);
    else if (pathname === "/api/hashpass/recover/finish")
      r = await hashPassRecoverFinish(db, env, user.uid, user.email, String(body.code || "").replace(/\D/g, ""), passcode, confirm);
    else if (pathname === "/api/hashpass/refresh") {
      const fresh = await requireUnlocked(db, env, user.uid, String(body.token || ""));
      return fresh ? json({ ok: true, ...fresh }) : fail("Hash Pass locked. Enter it again.", 401, { locked: true });
    }
    if (!r) return fail("Not found", 404);
    return json(r.body, r.status);
  }

  // 4.0w Finances & Notes pages: every call needs an unlocked Hash Pass (x-hash-pass header). Each call also
  // hands back a fresh token (restarting the 15-minute idle timer). Rosen's AI never sees finance data.
  const vault = pathname.match(/^\/api\/(finance|notes)(\/.*)?$/);
  if (vault) {
    const fresh = await requireUnlocked(db, env, user.uid, request.headers.get("x-hash-pass") || "");
    if (!fresh) return fail("Hash Pass locked. Enter it again.", 401, { locked: true });
    const body = method === "GET" || method === "DELETE" ? {} : ((await request.json().catch(() => ({}))) as Record<string, any>);
    const sharing = vault[1] === "notes" && /^\/(shares|shared)(\/|$)/.test(vault[2] || "");
    const r = vault[1] === "finance"
      ? await handleFinance(db, user.uid, method, vault[2] || "", url, body)
      : sharing
      ? await handleShares(db, env, { uid: user.uid, email: user.email }, method, vault[2] || "", body) // 4.3w Phase 3: 👥 Shared Notes
      : await handleNotes(db, user.uid, method, vault[2] || "", url, body, method === "POST" || method === "PATCH" ? (await readPro(db, user.uid)).limits : undefined);
    return new Response(JSON.stringify(r.body), {
      status: r.status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-hash-pass-token": fresh.token,
        "x-hash-pass-expires": String(fresh.expires_at),
      },
    });
  }

  // Admin moderation (Phase 3). The admin check happens here on the server, for every call.
  if (pathname.startsWith("/api/admin/")) {
    if (!user.isAdmin) return fail("You do not have permission to access User Management.", 403);
    if (pathname === "/api/admin/users" && method === "GET") return json({ users: await listUsers(db, env) });
    if (pathname === "/api/admin/log" && method === "GET") return json({ log: await recentLog(db) });
    if (pathname === "/api/admin/stats" && method === "GET") {
      // 📊 today's numbers + 🔀 AI meter (2 more reads) + this admin's provider override (1 small read)
      const [stats, ai, me] = await Promise.all([
        adminStats(db),
        aiMeter(db).catch(() => []),
        db.get(`users/${user.uid}`, [OVERRIDE_FIELD]).catch(() => null),
      ]);
      return json({ ...stats, ai, aiOverride: readOverride(me?.data?.[OVERRIDE_FIELD], true) });
    }
    // 🔀 POST /api/admin/ai-override {mode: "auto"|"gemini"|"groq"} — Max's A/B switch, stored on his own account only.
    if (pathname === "/api/admin/ai-override" && method === "POST") {
      const body = (await request.json().catch(() => ({}))) as Record<string, any>;
      const mode = String(body.mode || "");
      if (!(OVERRIDES as string[]).includes(mode)) return fail("Pick Auto, Gemini or Groq.", 400);
      await db.commit([
        {
          update: { name: db.docName(`users/${user.uid}`), fields: toFields({ [OVERRIDE_FIELD]: mode }) },
          updateMask: { fieldPaths: [OVERRIDE_FIELD] },
        },
      ]);
      return json({ aiOverride: mode });
    }
    // 📨 One-time Telegram setup: checks the bot token (getMe) and registers Rosen's webhook (setWebhook).
    if (pathname === "/api/admin/telegram/setup" && method === "POST") {
      const r = await setupTelegram(env);
      return json(r.body, r.status);
    }
    // 🔗 Shared chats of one user: list / remove (Moderation page).
    const asl = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]{1,128})\/shares$/);
    if (asl && method === "GET") return json({ links: await adminListShares(db, asl[1]) });
    const asd = pathname.match(/^\/api\/admin\/shares\/([A-Za-z0-9_-]{22,64})$/);
    if (asd && method === "DELETE") {
      if (!(await db.get(`shared_chats/${asd[1]}`, ["owner_uid"]))) return fail("That link no longer exists.", 404);
      await deleteShare(db, asd[1]);
      return json({ ok: true });
    }
    const am = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]{1,128})\/(actions|action|pro)$/);
    // 4.3w: POST /api/admin/users/:uid/pro {pro: true|false, reason?} — grant / remove Rosen Pro (logged).
    if (am && am[2] === "pro" && method === "POST") {
      const body = (await request.json().catch(() => ({}))) as Record<string, any>;
      const r = await setUserPro(db, env, user, am[1], body);
      return r.ok ? json({ user: r.user }) : fail(r.message, r.status);
    }
    if (am && am[2] === "actions" && method === "GET") return json({ log: await userHistory(db, am[1]) });
    if (am && am[2] === "action" && method === "POST") {
      const body = (await request.json().catch(() => ({}))) as Record<string, any>;
      const r = await applyAction(db, env, user, am[1], body);
      return r.ok ? json({ user: r.user }) : fail(r.message, r.status);
    }
    return fail("Not found", 404);
  }

  // 4.1w FastAsk: the user's own quick-ask buttons (GET the list, PUT the whole new list). Signed-in only.
  if (pathname === "/api/fastask") {
    if (method !== "GET" && method !== "PUT") return fail("Not found", 404);
    let body: Record<string, any> = {};
    if (method === "PUT") {
      const text = await request.text().catch(() => "");
      if (text.length > 16_000) return fail("That's too much for FastAsk buttons.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("Something went wrong saving your buttons.");
      }
    }
    const r = await handleFastAsk(db, user.uid, method, body, (await readPro(db, user.uid)).limits.fastask);
    return json(r.body, r.status);
  }

  // 4.3w Rosen Pro: 🧠 Memory Manager (list + delete + pause for everyone; add/edit = Pro).
  const mem = pathname.match(/^\/api\/memory(\/delete|\/paused)?$/);
  if (mem) {
    let body: any = {};
    if (method !== "GET") {
      const text = await request.text().catch(() => "");
      if (text.length > 40_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
    }
    const r = await handleMemory(db, user.uid, method, mem[1] || "", body, await readPro(db, user.uid));
    return json(r.body, r.status);
  }

  // 4.3w Rosen Pro Phase 2: 📁 Project Spaces (list/delete for everyone; create/edit = Pro). See worker/projects.ts.
  const proj = pathname.match(/^\/api\/projects(\/.*)?$/);
  if (proj) {
    let body: any = {};
    if (method !== "GET" && method !== "DELETE") {
      const text = await request.text().catch(() => "");
      if (text.length > 40_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
    }
    const r = await handleProjects(db, user.uid, method, proj[1] || "", body, (await readPro(db, user.uid)).pro);
    return json(r.body, r.status);
  }

  // 4.3w Rosen Pro Phase 2: 🧩 Templates (GET for everyone signed in; saving = Pro). See worker/templates.ts.
  if (pathname === "/api/templates") {
    if (method !== "GET" && method !== "PUT") return fail("Not found", 404);
    let body: any = {};
    if (method === "PUT") {
      const text = await request.text().catch(() => "");
      if (text.length > 60_000) return fail("That's too much for templates.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("Something went wrong saving your templates.");
      }
    }
    const r = await handleTemplates(db, user.uid, method, body, (await readPro(db, user.uid)).pro);
    return json(r.body, r.status);
  }

  // 🔗 Share chats: my links (create / update / delete) and "Continue this chat" from someone's link. See worker/sharechat.ts.
  const contShare = pathname.match(/^\/api\/share\/([A-Za-z0-9_-]{1,64})\/continue$/);
  if (contShare && method === "POST") {
    const r = await continueShare(db, user.uid, contShare[1]);
    return json(r.body, r.status);
  }
  const sharesRoute = pathname.match(/^\/api\/shares(\/[A-Za-z0-9_-]{1,64})?$/);
  if (sharesRoute) {
    let body: any = {};
    if (method === "POST" || method === "PATCH") {
      const text = await request.text().catch(() => "");
      if (text.length > 1_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
    }
    const r = await handleChatShares(db, { uid: user.uid, name: user.name }, method, sharesRoute[1] || "", body, url.searchParams, (await readPro(db, user.uid)).pro);
    return json(r.body, r.status);
  }

  // 🗓️ Reservations, owner part: settings + 🧾 Menu, the requests inbox and its actions. Open to every account.
  const resvRoute = pathname.match(/^\/api\/reservations(\/page|\/requests\/[A-Za-z0-9]{1,40})?$/);
  if (resvRoute) {
    let body: any = {};
    if (method === "POST" || method === "PUT") {
      const text = await request.text().catch(() => "");
      if (text.length > 30_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const r = await handleReservations(db, env, { uid: user.uid, email: user.email, name: user.name }, method, resvRoute[1] || "", body, lang);
    return json(r.body, r.status, false, { "cache-control": "no-store" });
  }

  // 🖼️ Canvas (Phase 1): documents and code next to the chat. Signed-in only, no AI calls (edits come through chat). See worker/canvas.ts.
  const canvasRoute = pathname.match(/^\/api\/canvas(\/.*)?$/);
  if (canvasRoute) {
    let body: any = {};
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const text = await request.text().catch(() => "");
      if (text.length > 1_200_000) return fail("That's too much at once.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const r = await handleCanvas(db, user.uid, method, canvasRoute[1] || "", body, (await readPro(db, user.uid)).pro);
    return json(r.body, r.status);
  }

  // 📚 Study Hub (Phase 1): decks, cards, spaced repetition. Signed-in only, not behind the Hash Pass. See worker/study.ts.
  const studyRoute = pathname.match(/^\/api\/study(\/.*)?$/);
  if (studyRoute) {
    let body: any = {};
    if (method === "POST" || method === "PATCH") {
      const text = await request.text().catch(() => "");
      if (text.length > (studyRoute[1] === "/generate" ? 15_000_000 : 1_500_000)) return fail("That's too much at once.", 413); // ✨ PDFs up to 10 MB
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const pro = (await readPro(db, user.uid)).pro;
    // Phase 2: ✨ Make cards / regenerate one / 🤔 Explain / the note picker (worker/studygen.ts). Daily caps live there.
    const ai = await handleStudyAi(db, env, user.uid, method, studyRoute[1] || "", body, url, pro);
    if (ai) return json(ai.body, ai.status);
    // Phase 3: 📝 Test links + 📅 study plans (worker/studyplan.ts). Free 5 new plans a day, Pro unlimited.
    const plans = await handleStudyPlans(db, { uid: user.uid, email: user.email, name: user.name }, method, studyRoute[1] || "", body, pro);
    if (plans) return json(plans.body, plans.status);
    // Phase 4: 👥 deck sharing (worker/deckshares.ts). Free 2 / Pro 20 shared decks; recipients may be free.
    const shared = await handleDeckShares(db, env, { uid: user.uid, email: user.email }, method, studyRoute[1] || "", body, pro);
    if (shared) return json(shared.body, shared.status);
    const r = await handleStudy(db, user.uid, method, studyRoute[1] || "", body, pro);
    return json(r.body, r.status);
  }

  // 📨 Messaging apps for automations (Discord webhook / Telegram bot). Connecting and testing = Pro; disconnecting = everyone.
  const msgRoute = pathname.match(/^\/api\/messaging(\/(?:discord|telegram)(?:\/(?:test|link|sync))?)?$/);
  if (msgRoute) {
    let body: any = {};
    if (method === "PUT" || method === "POST") {
      const text = await request.text().catch(() => "");
      if (text.length > 2_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const r = await handleMessaging(db, env, { uid: user.uid, isAdmin: user.isAdmin, email: user.email }, method, msgRoute[1] || "", body, (await readPro(db, user.uid)).pro);
    return json(r.body, r.status);
  }

  // 4.3w Rosen Pro Phase 3: 🤖 Automations (list/pause/delete for everyone; create/edit/resume = Pro). See worker/automations.ts.
  // ▶️ Run now (Pro; counts toward the daily runs; 60 s cooldown). See runAutomationNow in worker/automations.ts.
  const autoRun = pathname.match(/^\/api\/automations\/([^/]{1,64})\/run$/);
  if (autoRun && method === "POST") {
    const r = await runAutomationNow(db, env, { uid: user.uid, email: user.email }, autoRun[1], (await readPro(db, user.uid)).pro, ctx);
    return json(r.body, r.status);
  }
  const auto = pathname.match(/^\/api\/automations(\/[^/]*)?$/);
  if (auto) {
    let body: any = {};
    if (method === "POST" || method === "PATCH") {
      const text = await request.text().catch(() => "");
      if (text.length > 8_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const r = await handleAutomations(db, { uid: user.uid, email: user.email }, method, auto[1] || "", body, (await readPro(db, user.uid)).pro, lang, undefined, agentHost(env));
    return json(r.body, r.status);
  }
  // 🧠 Agents Phase 1: ✋ approvals (Approve = Pro), activity log, ↩️ undo. See worker/agents.ts.
  const agentRoute = pathname.match(/^\/api\/agents(\/[A-Za-z0-9_/-]{1,140})$/);
  if (agentRoute) {
    let body: any = {};
    if (method === "POST") {
      const text = await request.text().catch(() => "");
      if (text.length > 2_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail("That doesn't look right.");
    }
    const r = await handleAgentRoutes(db, env, { uid: user.uid, email: user.email }, method, agentRoute[1], body, (await readPro(db, user.uid)).pro, lang);
    return json(r.body, r.status);
  }

  // Danger Zone: delete ALL of the signed-in user's calendar events (their own only).
  if (pathname === "/api/events/all" && method === "DELETE") {
    return json({ ok: true, deleted: await deleteAllCalendar(db, { uid: user.uid, email: user.email, name: user.name }) });
  }

  // 📡 Private calendar feed link (create / reset / copy / turn off). Free and Pro.
  const feedMatch = pathname.match(/^\/api\/calendar\/feed(\/reset|\/copy)?$/);
  if (feedMatch) {
    let body: any = {};
    if (method === "POST") {
      const text = await request.text().catch(() => "");
      if (text.length > 1_000) return fail("That's too much.", 413);
      try {
        body = JSON.parse(text || "{}");
      } catch {
        return fail("That doesn't look right.");
      }
    }
    const r = await handleCalFeed(db, env, user.uid, method, feedMatch[1] || "", body);
    return json(r.body, r.status);
  }

  // 📅 Calendars (Google-style "My calendars": name, colour, show/hide).
  if (pathname === "/api/calendars/shared" && method === "GET") {
    return json({ calendars: await listSharedCalendars(db, { uid: user.uid, email: user.email, name: user.name }) });
  }
  const leaveMatch = pathname.match(/^\/api\/calendars\/shared\/([A-Za-z0-9_-]{1,200})$/);
  if (leaveMatch && method === "DELETE") {
    const r = await leaveSharedCalendar(db, { uid: user.uid, email: user.email, name: user.name }, leaveMatch[1]);
    return r.ok ? json(r.data) : fail(r.message, r.status);
  }
  const shareMatch = pathname.match(/^\/api\/calendars\/([A-Za-z0-9_-]{1,64})\/shares(?:\/([A-Za-z0-9_-]{1,128}))?$/);
  if (shareMatch) {
    const meCal: CalUser = { uid: user.uid, email: user.email, name: user.name };
    if (!shareMatch[2] && method === "GET") {
      const r = await listCalendarShares(db, meCal, shareMatch[1]);
      return r.ok ? json({ recipients: r.data }) : fail(r.message, r.status);
    }
    if (!shareMatch[2] && method === "POST") {
      const body = (await request.json().catch(() => ({}))) as Record<string, any>;
      const r = await shareCalendarWith(db, env, meCal, shareMatch[1], body.email, body.perm);
      return r.ok ? json({ recipients: r.data }) : fail(r.message, r.status);
    }
    if (shareMatch[2] && method === "DELETE") {
      const r = await unshareCalendar(db, meCal, shareMatch[1], shareMatch[2]);
      return r.ok ? json({ recipients: r.data }) : fail(r.message, r.status);
    }
    return fail("Not found", 404);
  }
  const calm = pathname.match(/^\/api\/calendars(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (calm) {
    const body = method === "POST" || method === "PATCH" ? ((await request.json().catch(() => ({}))) as Record<string, any>) : {};
    if (!calm[1] && method === "GET") return json({ calendars: await listCalendars(db, user.uid) });
    if (!calm[1] && method === "POST") {
      const r = await createCalendar(db, user.uid, body);
      return r.ok ? json({ calendar: r.data }) : fail(r.message, r.status);
    }
    if (calm[1] && method === "PATCH") {
      const r = await updateCalendar(db, user.uid, calm[1], body);
      return r.ok ? json({ calendar: r.data }) : fail(r.message, r.status);
    }
    if (calm[1] && method === "DELETE") {
      const r = await deleteCalendar(db, user.uid, calm[1]);
      return r.ok ? json(r.data) : fail(r.message, r.status);
    }
    return fail("Not found", 404);
  }

  // Tasks + Calendar (Phase 4): private to the signed-in user, fully custom, no Google sync.
  // Calendar events can also be shared with guests (worker/calendar.ts).
  const me: CalUser = { uid: user.uid, email: user.email, name: user.name };
  if (pathname === "/api/events/freebusy" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const start = Date.parse(String(body.start || ""));
    const end = Date.parse(String(body.end || ""));
    if (!Array.isArray(body.emails) || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 31 * 86400000)
      return fail("Pick a time range of up to 31 days.");
    return json({ results: await freeBusy(db, env, body.emails.map(String), start, end) });
  }
  const rsvpMatch = pathname.match(/^\/api\/events\/([A-Za-z0-9_-]{1,64})\/rsvp$/);
  if (rsvpMatch && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const status = ["accepted", "declined", "tentative"].includes(body.status) ? body.status : null;
    if (!status || typeof body.invite_id !== "string") return fail("Pick Yes, No or Maybe.");
    const r = await rsvp(db, env, me, body.invite_id, status, String(body.comment || ""), lang);
    return r.ok ? json({ event: r.data, mail: r.mail }) : fail(r.message, r.status);
  }
  if (pathname === "/api/events/block" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    const r = await blockOrganizer(db, me, String(body.organizer_uid || ""));
    return r.ok ? json(r.data) : fail(r.message, r.status);
  }
  const emailGuestsMatch = pathname.match(/^\/api\/events\/([A-Za-z0-9_-]{1,64})\/email-guests$/);
  if (emailGuestsMatch && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, any>;
    let owner = me;
    if (typeof body.invite_id === "string" && body.invite_id) {
      const invite = await db.get(`${INVITES}/${body.invite_id}`).catch(() => null);
      if (!invite || !guestsOut(invite.data.guests).some((g) => g.uid === user.uid)) return fail("That invitation isn't for you.", 403);
      owner = { uid: String(invite.data.owner_uid), email: String(invite.data.owner_email || ""), name: String(invite.data.owner_name || "") };
    }
    const r = await emailGuests(db, env, me, owner, emailGuestsMatch[1], String(body.message || ""), lang);
    return r.ok ? json({ ok: true, mail: r.mail }) : fail(r.message, r.status);
  }
  const pm = pathname.match(/^\/api\/(tasks|events)(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (pm) {
    const [, kind, id] = pm;
    const reply = (r: { ok: true; data: any; mail?: unknown } | { ok: false; status: number; message: string }) =>
      r.ok ? json({ [kind === "tasks" ? "task" : "event"]: r.data, ...(r.mail ? { mail: r.mail } : {}) }) : fail(r.message, r.status);
    const body = method === "POST" || method === "PATCH" ? ((await request.json().catch(() => ({}))) as Record<string, any>) : {};
    // 4.3w Pro Phase 2: putting a task INTO a project needs Pro and an existing project; taking it out always works.
    if (kind === "tasks" && body.project_id) {
      if (!(await readPro(db, user.uid)).pro) return fail("Projects are a Rosen Pro feature.", 403, { pro: true });
      if (!(await projectExists(db, user.uid, body.project_id))) return fail("That project no longer exists.", 404);
    }
    if (kind === "tasks") {
      if (!id && method === "GET") return json({ tasks: await listTasks(db, user.uid) });
      if (!id && method === "POST") {
        const r = await createTask(db, user.uid, body);
        if (r.ok) ctx.waitUntil(raiseAgentEvents(db, env, user.uid, taskEvents(r.data, true, Date.now()), { source: "owner", now: Date.now(), ctx }));
        return reply(r);
      }
      if (id && method === "PATCH") {
        const r = await updateTask(db, user.uid, id, body);
        if (r.ok && "deadline" in body) ctx.waitUntil(raiseAgentEvents(db, env, user.uid, taskEvents(r.data, false, Date.now()), { source: "owner", now: Date.now(), ctx }));
        return reply(r);
      }
      if (id && method === "DELETE") {
        await deleteTask(db, user.uid, id);
        return json({ ok: true });
      }
    } else {
      if (!id && method === "GET") return json({ events: await listAllEvents(db, me) });
      if (!id && method === "POST") {
        if (typeof body.share_id === "string" && body.share_id) {
          const share = await resolveShare(db, me, body.share_id);
          if (!share || (share.perm !== "edit" && share.perm !== "manage"))
            return fail("You don't have permission to add events to that calendar.", 403);
          const { share_id: _s, ...rest } = body;
          return reply(await createCalendarEvent(db, env, share.owner, { ...rest, calendar_id: share.calendarId }, lang));
        }
        const r = await createCalendarEvent(db, env, me, body, lang);
        if (r.ok) ctx.waitUntil(raiseAgentEvents(db, env, user.uid, [calendarEvent(r.data)], { source: "owner", now: Date.now(), ctx }));
        return reply(r);
      }
      if (id && method === "PATCH") {
        // Editing an event on a calendar shared with you (edit/manage permission).
        if (typeof body.share_id === "string" && body.share_id) {
          const share = await resolveShare(db, me, body.share_id);
          if (!share || (share.perm !== "edit" && share.perm !== "manage"))
            return fail("You don't have permission to change events on that calendar.", 403);
          const { share_id: _s, ...rest } = body;
          return reply(await updateCalendarEvent(db, env, share.owner, id, { ...rest, calendar_id: share.calendarId }, lang));
        }
        // Editing an event someone invited you to: only with the organizer's guest permissions.
        if (typeof body.invite_id === "string" && body.invite_id) {
          const invite = await db.get(`${INVITES}/${body.invite_id}`).catch(() => null);
          const guests = invite ? guestsOut(invite.data.guests) : [];
          if (!invite || String(invite.data.event_id) !== id || !guests.some((g) => g.uid === user.uid))
            return fail("That invitation isn't for you.", 403);
          const owner: CalUser = {
            uid: String(invite.data.owner_uid),
            email: String(invite.data.owner_email || ""),
            name: String(invite.data.owner_name || ""),
          };
          const evDoc = await db.get(`users/${owner.uid}/calendar_events/${id}`).catch(() => null);
          if (!evDoc) return fail("That event no longer exists.", 404);
          const perms = (evDoc.data.guest_permissions || {}) as Record<string, unknown>;
          const { invite_id: _drop, ...rest } = body;
          if (perms.modify === true) {
            // Guests who can modify still can't change permissions, the calendar, or remove the organizer's guests.
            delete rest.guest_permissions;
            delete rest.calendar_id;
            return reply(await updateCalendarEvent(db, env, owner, id, rest, lang));
          }
          if (perms.invite_others !== false && Array.isArray(rest.guests)) {
            // Invite-others only: the event itself is untouched, new guests are added.
            const current = { ...evDoc.data, guests: rest.guests, send_updates: rest.send_updates };
            return reply(await updateCalendarEvent(db, env, owner, id, current, lang));
          }
          return fail("The organizer hasn't given guests permission to change this event.", 403);
        }
        return reply(await updateCalendarEvent(db, env, me, id, body, lang));
      }
      if (id && method === "DELETE") {
        const inviteId = url.searchParams.get("invite");
        const shareId = url.searchParams.get("share");
        if (shareId) {
          const share = await resolveShare(db, me, shareId);
          if (!share || (share.perm !== "edit" && share.perm !== "manage"))
            return fail("You don't have permission to delete events on that calendar.", 403);
          const r = await deleteCalendarEvent(db, env, share.owner, id, false, lang);
          return json({ ok: true, ...(r.mail ? { mail: r.mail } : {}) });
        }
        if (inviteId) {
          const r = await removeInvite(db, me, inviteId);
          return r.ok ? json({ ok: true }) : fail(r.message, r.status);
        }
        const r = await deleteCalendarEvent(db, env, me, id, url.searchParams.get("send") === "1", lang);
        return json({ ok: true, ...(r.mail ? { mail: r.mail } : {}) });
      }
    }
    return fail("Not found", 404);
  }

  const chatsPath = `users/${user.uid}`;
  const media = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]+)\/messages\/([A-Za-z0-9_-]+)\/(image|attachments)$/);
  if (media && method === "GET") {
    const msgPath = `${chatsPath}/chats/${media[1]}/messages/${media[2]}`;
    if (media[3] === "image") {
      const doc = await db.get(msgPath, ["image"]);
      const img = doc?.data.image;
      if (!(img instanceof Bytes)) return fail("No image", 404);
      return json({ data: img.base64 }, 200, true);
    }
    const atts = await db.query(msgPath, "attachments", { limit: 20 });
    return json(
      {
        attachments: atts
          .map((a) => ({ name: String(a.data.name || "attachment"), index: Number(a.data.index || 0), data: a.data.data instanceof Bytes ? a.data.data.base64 : null }))
          .sort((a, b) => a.index - b.index),
      },
      200,
      true,
    );
  }

  // PATCH /api/chats/:id/messages/:mid/ui — interactive chats: save one block's ticks / quiz answers / "added"
  const uiMatch = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]+)\/messages\/([A-Za-z0-9_-]+)\/ui$/);
  if (uiMatch && method === "PATCH") {
    const body = (await request.json().catch(() => ({}))) as { key?: unknown; value?: unknown };
    const key = String(body.key || "");
    const value = cleanUiValue(body.value);
    if (!UI_KEY_RE.test(key) || value === null) return fail("That doesn't look right.");
    const msgPath = `${chatsPath}/chats/${uiMatch[1]}/messages/${uiMatch[2]}`;
    try {
      await db.commit([
        {
          update: { name: db.docName(msgPath), fields: toFields({ ui_state: { [key]: value } }) },
          updateMask: { fieldPaths: [`ui_state.${key}`] },
          currentDocument: { exists: true },
        },
      ]);
    } catch {
      return fail("That message no longer exists.", 404);
    }
    // 📚 "Quiz me on <deck>": answers go into that deck's schedule (right = Good, wrong = Again), each question once.
    let recorded = 0;
    if (key === "b0" && Array.isArray(value) && value.some((v) => typeof v === "number" && v >= 0)) {
      const tz = typeof (body as any).tz === "string" ? String((body as any).tz).slice(0, 64) : undefined;
      recorded = await recordDeckQuiz(
        db,
        user.uid,
        msgPath,
        key,
        value as number[],
        async (deckId, results) => {
          const r = await handleStudy(db, user.uid, "POST", `/decks/${deckId}/session`, { mode: "review", results, seconds: 0, tz }, (await readPro(db, user.uid)).pro);
          if (r.status !== 200) throw new Error(`study ${r.status}`);
        },
        (content) => {
          const quiz = parseReply(content).find((x) => x.type === "block" && x.index === 0);
          return quiz && quiz.type === "block" && quiz.block.kind === "quiz" ? quiz.block.questions.map((q) => q.answer) : null;
        },
      ).catch(() => 0);
    }
    return json({ ok: true, ...(recorded ? { recorded } : {}) });
  }


  // POST /api/chats/:id/notes-access — the answer to "Rosen wants to read your Normal notes".
  // Checked here on the server: the card must be the chat's open request, and it can only be answered once.
  const na = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]+)\/notes-access$/);
  if (na && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { messageId?: unknown; choice?: unknown; tz?: string };
    const choice = body.choice === "once" || body.choice === "chat" || body.choice === "deny" ? body.choice : null;
    if (!choice) return fail("Pick Allow this once, Allow for the whole chat or Deny.");
    const chatPath = `${chatsPath}/chats/${na[1]}`;
    const chat = await db.get(chatPath);
    if (!chat) return fail("That chat no longer exists.", 404);
    const pending = chat.data.notes_pending;
    if (!pending || typeof pending !== "object" || pending.message_id !== body.messageId || !pending.question) {
      return fail("This request was already answered. Ask Rosen about your notes again.", 409, { answered: true });
    }
    try {
      await db.commit([
        {
          update: { name: db.docName(`${chatPath}/messages/${pending.message_id}`), fields: toFields({ ui_state: { notes: choice } }) },
          updateMask: { fieldPaths: ["ui_state.notes"] },
          currentDocument: { exists: true },
        },
        {
          update: { name: chat.name, fields: toFields(choice === "chat" ? { notes_pending: null, notes_access: "chat" } : { notes_pending: null }) },
          updateMask: { fieldPaths: choice === "chat" ? ["notes_pending", "notes_access"] : ["notes_pending"] },
          currentDocument: { updateTime: chat.updateTime },
        },
      ]);
    } catch {
      return fail("This request was already answered. Ask Rosen about your notes again.", 409, { answered: true });
    }
    const question = String(pending.question);
    const notes: NotesContext = choice === "deny" ? { allowed: false } : { allowed: true, ...(await normalNotesForChat(db, user.uid, question)) };
    return sendMessage(db, env, ctx, user, chatPath, question, [], body.tz, { geo: null, geoState: "", resume: false, notes, answeringPending: true, lang });
  }

  // QoL 12 Dec — ✏️ edit your own message: POST /api/chats/:id/messages/:mid/edit {content, tz, geo, geoState, search}
  // Deletes that message and everything after it (incl. their attachments and any regenerated reply versions),
  // then sends the new text like a normal message. Messages with attachments can't be edited.
  const ed = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]+)\/messages\/([A-Za-z0-9_-]+)\/edit$/);
  if (ed && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { content?: string; tz?: string; geo?: unknown; geoState?: string; search?: boolean };
    const content = String(body.content || "").trim();
    if (!content) return fail("Type a message first.");
    if (content.length > 20000) return fail("That message is too long.");
    const editPath = `${chatsPath}/chats/${ed[1]}`;
    const cut = await rewindChat(db, editPath, ed[2]);
    if (cut.error) return fail(cut.error, cut.status);
    return sendMessage(db, env, ctx, user, editPath, content, [], body.tz, {
      geo: cleanGeo(body.geo),
      geoState: String(body.geoState || ""),
      resume: false,
      search: body.search === true,
      editing: true,
      lang,
    });
  }

  // 4.3w Rosen Pro — conversation branching.
  // POST /api/chats/:id/messages/:mid/regenerate (Pro) · PATCH /api/chats/:id/messages/:mid/version {index} (anyone with versions)
  const br = pathname.match(/^\/api\/chats\/([A-Za-z0-9_-]+)\/messages\/([A-Za-z0-9_-]+)\/(regenerate|version)$/);
  if (br && br[3] === "regenerate" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { tz?: string };
    const pro = await readPro(db, user.uid);
    if (!pro.pro) return fail("Regenerate is a Rosen Pro feature.", 403, { pro: true });
    return regenerate(db, env, ctx, user, `${chatsPath}/chats/${br[1]}`, br[2], body.tz, pro, lang);
  }
  if (br && br[3] === "version" && method === "PATCH") {
    const body = (await request.json().catch(() => ({}))) as { index?: unknown };
    return pickVersion(db, `${chatsPath}/chats/${br[1]}/messages/${br[2]}`, body.index);
  }

  const m = pathname.match(/^\/api\/chats(?:\/([A-Za-z0-9_-]+))?(?:\/(messages|send|translate|personality|pin|project|read))?$/);
  if (!m) return fail("Not found", 404);
  const chatId = m[1];
  const sub = m[2];

  // GET /api/chats — saved chats, newest first
  if (!chatId && method === "GET") {
    const docs = await db.query(chatsPath, "chats", { orderBy: [{ field: "updated_at", direction: "DESCENDING" }], limit: 50 });
    return json({
      chats: docs.map((d) => {
        const title = d.data.title || "New Chat";
        const title_tr = titleFor(title, d.data.title_i18n, lang); // 4.4w fixes: cached title in the app language
        const personality = isPersonalityId(d.data[CHAT_FIELD]) ? d.data[CHAT_FIELD] : undefined; // 4.2w per-chat override
        const pinned = d.data.pinned === true; // 4.3w Rosen Pro: pinned chats
        const project_id = isProjectId(d.data.project_id) ? d.data.project_id : undefined; // 4.3w Pro Phase 2: 📁 project
        const unread = d.data.unread === true; // 4.3w Pro Phase 3: a new 🤖 automation result arrived
        const automations = d.data.automations === true; // the 🤖 Automations chat
        return {
          id: d.id,
          title,
          updated_at: d.data.updated_at || null,
          ...(title_tr ? { title_tr } : {}),
          ...(personality ? { personality } : {}),
          ...(pinned ? { pinned: true, pinned_at: d.data.pinned_at || null } : {}),
          ...(project_id ? { project_id } : {}),
          ...(unread ? { unread: true } : {}),
          ...(automations ? { automations: true } : {}),
        };
      }).sort(pinnedFirst),
    });
  }

  // 4.4w fixes: POST /api/chats/translate-titles — chat titles in the app language (one batched AI call, cached).
  if (chatId === "translate-titles" && !sub) {
    if (method !== "POST") return fail("Not found", 404);
    return json(await translateTitles(db, env, chatsPath, lang));
  }

  // POST /api/chats — new chat (8-chat limit, same as Streamlit)
  if (!chatId && method === "POST") {
    // 4.3w Pro Phase 2: {project_id} starts the chat inside a project (Pro + the project must exist).
    const body = (await request.json().catch(() => ({}))) as { project_id?: unknown };
    const projectId = body && body.project_id ? body.project_id : null;
    if (projectId !== null && !isProjectId(projectId)) return fail("That project no longer exists.", 404);
    // 4.3w: 25 chats with Rosen Pro, 12 without. After Pro ends, chats over 12 are kept; new ones wait until under 12.
    const [count, pro] = await Promise.all([db.count(chatsPath, "chats"), readPro(db, user.uid)]);
    if (projectId && !pro.pro) return fail("Projects are a Rosen Pro feature.", 403, { pro: true });
    if (projectId && !(await projectExists(db, user.uid, projectId))) return fail("That project no longer exists.", 404);
    const maxChats = pro.limits.chats;
    if (count >= maxChats) {
      return fail(
        `⚠️ Uncle Росен says: You have reached the maximum limit of ${maxChats} active chats! Please delete an old or unused conversation before starting a new one.`,
        409,
        { limit: maxChats, pro: pro.pro },
      );
    }
    const id = db.newId();
    await db.commit([
      {
        update: {
          name: db.docName(`${chatsPath}/chats/${id}`),
          fields: toFields({ title: "New Chat", next_sequence: 0, ...(projectId ? { project_id: projectId as string } : {}) }),
        },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    return json({ id, title: "New Chat", ...(projectId ? { project_id: projectId } : {}) });
  }

  if (!chatId) return fail("Not found", 404);
  const chatPath = `${chatsPath}/chats/${chatId}`;

  // PATCH /api/chats/:id — rename
  if (!sub && method === "PATCH") {
    const body = (await request.json().catch(() => ({}))) as { title?: string };
    const title = String(body.title || "").trim().slice(0, 80);
    if (!title) return fail("Give the chat a name.");
    await db.commit([
      {
        // A name typed while using a language is that language's title too (no AI call needed for it).
        update: { name: db.docName(chatPath), fields: toFields({ title, title_i18n: { src: title, [lang]: title } }) },
        updateMask: { fieldPaths: ["title", "title_i18n"] },
        currentDocument: { exists: true },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
    return json({ ok: true });
  }

  // 4.2w: PUT /api/chats/:id/personality {personality: id | null} — this chat's own personality (null = account default).
  if (sub === "personality" && method === "PUT") {
    const raw = await request.text();
    if (raw.length > 200) return fail("That's too much.", 413);
    let body: any;
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      return fail("Couldn't read those settings.", 400);
    }
    const value = body?.personality ?? null;
    if (value !== null && !isPersonalityId(value)) return fail("Unknown personality.", 400);
    if (value === "custom" && !(await readPro(db, user.uid)).pro) return fail("Custom personalities are a Rosen Pro feature.", 403, { pro: true });
    try {
      await db.commit([
        {
          // In the mask but not in fields → the override is removed (back to the account default).
          update: { name: db.docName(chatPath), fields: toFields(value ? { [CHAT_FIELD]: value } : {}) },
          updateMask: { fieldPaths: [CHAT_FIELD] },
          currentDocument: { exists: true },
        },
      ]);
    } catch {
      return fail("That chat no longer exists.", 404);
    }
    return json({ ok: true, personality: value });
  }

  // 4.3w Rosen Pro: PUT /api/chats/:id/pin {pinned} — pinning needs Pro (max 5); unpinning always works.
  // After Pro ends, pins stay (and stay on top) but no new ones can be added.
  if (sub === "pin" && method === "PUT") {
    const body = (await request.json().catch(() => ({}))) as { pinned?: unknown };
    if (typeof body.pinned !== "boolean") return fail("That doesn't look right.");
    if (body.pinned) {
      const pro = await readPro(db, user.uid);
      if (!pro.pro) return fail("Pinned chats are a Rosen Pro feature.", 403, { pro: true });
      const pins = await db.query(chatsPath, "chats", { where: { field: "pinned", equals: true }, select: ["pinned"], limit: 50 });
      if (!pins.some((d) => d.id === chatId) && pins.length >= pro.limits.pins) return fail(`You can pin up to ${pro.limits.pins} chats.`, 409);
    }
    try {
      await db.commit([
        {
          // Unpin: both fields in the mask, none in fields → removed.
          update: { name: db.docName(chatPath), fields: toFields(body.pinned ? { pinned: true } : {}) },
          updateMask: { fieldPaths: ["pinned", "pinned_at"] },
          currentDocument: { exists: true },
          updateTransforms: body.pinned ? [serverTime("pinned_at")] : [],
        },
      ]);
    } catch {
      return fail("That chat no longer exists.", 404);
    }
    return json({ ok: true, pinned: body.pinned });
  }

  // 4.3w Pro Phase 2: PUT /api/chats/:id/project {project_id: pid | null} — move a chat into a project (Pro, project
  // must exist) or out of it (always allowed, also after Pro ends). The chat keeps its messages either way.
  if (sub === "project" && method === "PUT") {
    const raw = await request.text();
    if (raw.length > 300) return fail("That's too much.", 413);
    let body: any;
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      return fail("That doesn't look right.");
    }
    const value = body?.project_id ?? null;
    if (value !== null && !isProjectId(value)) return fail("That project no longer exists.", 404);
    if (value) {
      if (!(await readPro(db, user.uid)).pro) return fail("Projects are a Rosen Pro feature.", 403, { pro: true });
      if (!(await projectExists(db, user.uid, value))) return fail("That project no longer exists.", 404);
    }
    try {
      await db.commit([
        {
          update: { name: db.docName(chatPath), fields: toFields(value ? { project_id: value } : {}) },
          updateMask: { fieldPaths: ["project_id"] },
          currentDocument: { exists: true },
        },
      ]);
    } catch {
      return fail("That chat no longer exists.", 404);
    }
    return json({ ok: true, project_id: value });
  }

  // 4.3w Pro Phase 3: PUT /api/chats/:id/read — the user opened a chat with a new 🤖 automation result (clears the dot).
  if (sub === "read" && method === "PUT") {
    try {
      await db.commit([
        { update: { name: db.docName(chatPath), fields: toFields({}) }, updateMask: { fieldPaths: ["unread"] }, currentDocument: { exists: true } },
      ]);
    } catch {
      return fail("That chat no longer exists.", 404);
    }
    return json({ ok: true });
  }

  // DELETE /api/chats/:id — delete chat, its messages and their attachments
  if (!sub && method === "DELETE") {
    const messages = await db.query(chatPath, "messages", { limit: 300 });
    for (const msg of messages) {
      if (Number(msg.data.attachment_count || 0) > 0) {
        const atts = await db.query(`${chatPath}/messages/${msg.id}`, "attachments", { limit: 50 });
        if (atts.length) await db.commit(atts.map((a) => ({ delete: a.name })));
      }
    }
    await db.deleteRecursive(chatPath, ["messages"]);
    await onChatDeleted(db, user.uid, chatId).catch((err) => console.error("Could not delete the chat's shared link", err)); // 🔗
    return json({ ok: true });
  }

  // GET /api/chats/:id/messages
  if (sub === "messages" && method === "GET") {
    const docs = await db.query(chatPath, "messages", {
      orderBy: [{ field: "sequence", direction: "ASCENDING" }],
      limit: 500,
      select: ["role", "content", "type", "sequence", "sources", "attachment_count", "ui_state", "i18n", "versions", "version", "agent_run"], // image bytes load separately
    });
    return json({
      messages: docs.map((d) => ({
        ...trField(d.data.i18n, lang, String(d.data.content || "")),
        id: d.id,
        role: d.data.role,
        content: d.data.content || "",
        type: d.data.type || "text",
        hasImage: d.data.type === "image",
        attachments: Number(d.data.attachment_count || 0),
        sources: Array.isArray(d.data.sources) ? d.data.sources : [],
        ui_state: d.data.ui_state && typeof d.data.ui_state === "object" && !Array.isArray(d.data.ui_state) ? d.data.ui_state : {},
        ...versionInfo(d.data), // 4.3w: ‹ 1/2 › when Rosen's reply has regenerated versions
        // 🧠 an agent's run report: ↩️ Undo under it while the run can still be undone
        ...(d.data.agent_run && typeof d.data.agent_run === "object" && d.data.agent_run.undo === true
          ? { agent_run: { agent_id: String(d.data.agent_run.agent_id || ""), log_id: String(d.data.agent_run.log_id || "") } }
          : {}),
      })),
    });
  }

  // 4.4w fixes: POST /api/chats/:id/translate {ids} — translate these messages into the app language (cached per message).
  if (sub === "translate" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { ids?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    if (!ids.length) return json({ translations: {}, left: [] });
    if (!(await db.get(chatPath, ["title"]))) return fail("That chat no longer exists.", 404);
    return json(await translateMessages(db, env, chatPath, lang, ids));
  }

  // POST /api/chats/:id/send — save the user message, stream Rosen's reply, save it
  if (sub === "send" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      content?: string;
      files?: unknown;
      tz?: string;
      geo?: unknown;
      geoState?: string;
      resume?: boolean;
      search?: boolean;
      canvas?: unknown; // 🖼️ the open Canvas (whole text or outline + selection), only while the panel is open
      voice?: boolean; // 🎙️ Canvas plan Phase 3: sent from hands-free voice (reply is read aloud; Canvas edits apply at once)
    };
    const uploads = cleanUploads(body.files);
    if (uploads.error) return fail(uploads.error);
    let content = String(body.content || "").trim();
    if (!content && uploads.files.length) content = wt(lang, "analyzeFiles");
    if (!content) return fail("Type a message first.");
    if (content.length > 20000) return fail("That message is too long.");
    return sendMessage(db, env, ctx, user, chatPath, content, uploads.files, body.tz, {
      geo: cleanGeo(body.geo),
      geoState: String(body.geoState || ""),
      resume: body.resume === true,
      search: body.search === true,
      lang,
      canvas: cleanCanvasContext(body.canvas),
      voice: body.voice === true,
    });
  }

  return fail("Not found", 404);
}

// ---------------------------------------------------------------------------

async function checkModeration(db: Firestore, user: User) {
  const doc = await db.get(`user_moderation/${user.uid}`);
  const d = doc?.data || {};
  const status = String(d.status || "active").toLowerCase();
  const warnings = Number(d.warnings || 0);
  if (status === "banned") {
    return { blocked: true, status, reason: d.reason || "", message: "Your Rosen account has been banned.", warnings };
  }
  if (status === "suspended") {
    const expires = d.expires_at ? new Date(d.expires_at) : null;
    if (expires && expires.getTime() <= Date.now()) {
      // Suspension is over: lift it in Firestore, exactly like Streamlit's enforce_account_moderation().
      await db
        .commit([
          {
            update: { name: db.docName(`user_moderation/${user.uid}`), fields: toFields({ status: "active", reason: null, expires_at: null }) },
            updateMask: { fieldPaths: ["status", "reason", "expires_at"] },
            updateTransforms: [serverTime("updated_at")],
          },
        ])
        .catch((err) => console.error("Could not lift expired suspension", err));
    } else {
      return {
        blocked: true,
        status,
        reason: d.reason || "",
        expires_at: d.expires_at || null,
        message: "Your Rosen account is suspended.",
        warnings,
      };
    }
  }
  return { blocked: false, status: "active", warnings, last_warning: d.last_warning || null, message: "" };
}

/**
 * QoL 12 Dec: removes a user message and every later message of the chat (their attachments too), so an edited
 * message can be sent again from that point. A waiting notes card that was removed is cleared as well.
 */
export async function rewindChat(db: Firestore, chatPath: string, messageId: string): Promise<{ error?: string; status?: number; removed?: number }> {
  const [chat, msg] = await Promise.all([db.get(chatPath, ["notes_pending"]), db.get(`${chatPath}/messages/${messageId}`, ["role", "sequence", "attachment_count", "type"])]);
  if (!chat) return { error: "That chat no longer exists.", status: 404 };
  if (!msg) return { error: "That message no longer exists.", status: 404 };
  if (msg.data.role !== "user") return { error: "Only your own messages can be edited.", status: 400 };
  if (Number(msg.data.attachment_count || 0) > 0) return { error: "Messages with files can't be edited.", status: 400 };
  const seq = Number(msg.data.sequence);
  if (!Number.isInteger(seq)) return { error: "That message can't be edited.", status: 400 };
  const later = await db.query(chatPath, "messages", {
    orderBy: [{ field: "sequence", direction: "ASCENDING" }],
    startAfter: [{ integerValue: String(seq - 1) }],
    limit: 300,
    select: ["sequence", "attachment_count"],
  });
  const writes: any[] = [];
  for (const d of later) {
    if (Number(d.data.attachment_count || 0) > 0) {
      const atts = await db.query(`${chatPath}/messages/${d.id}`, "attachments", { limit: 50, select: ["index"] });
      for (const a of atts) writes.push({ delete: a.name });
    }
    writes.push({ delete: d.name });
  }
  if (!later.some((d) => d.id === messageId)) writes.push({ delete: db.docName(`${chatPath}/messages/${messageId}`) });
  const pendingId = chat.data.notes_pending?.message_id;
  if (pendingId && later.some((d) => d.id === pendingId))
    writes.push({ update: { name: db.docName(chatPath), fields: toFields({}) }, updateMask: { fieldPaths: ["notes_pending"] }, currentDocument: { exists: true } });
  for (let i = 0; i < writes.length; i += 400) await db.commit(writes.slice(i, i + 400));
  return { removed: later.length };
}

interface SaveExtra {
  timing?: number | null;
  image?: string; // base64 JPEG (generated image)
  files?: Upload[]; // user attachments
  sources?: Source[]; // web search pages, same {url, title} shape as Streamlit
  type?: string; // 4.0w: "notes_permission" for the Allow / Deny card
  study_quiz?: { deck_id: string; items: { card_id: string; dir: 0 | 1 }[]; recorded: number[] }; // 📚 "quiz me on <deck>"
}

function utf8ToB64(s: string) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function saveMessage(db: Firestore, chatPath: string, role: string, content: string, extra: SaveExtra = {}) {
  // Same shape as Streamlit's save_message(): sequence from the chat's next_sequence.
  for (let attempt = 0; attempt < 3; attempt++) {
    const chat = await db.get(chatPath);
    if (!chat) throw new Error("Chat not found");
    const sequence = Number(chat.data.next_sequence || 0);
    const msgId = db.newId();
    const files = extra.files || [];
    const type = extra.type || (files.length ? "screenshots" : extra.image ? "image" : "text");
    // Same shape as Streamlit: attachments subcollection with data/name/index.
    const attachmentWrites = files.map((f, index) => {
      const b64 = f.kind === "text" ? utf8ToB64(f.data) : f.data;
      return {
        update: {
          name: db.docName(`${chatPath}/messages/${msgId}/attachments/${db.newId()}`),
          fields: toFields({ data: b64.length <= STORE_LIMIT_B64 ? new Bytes(b64) : null, name: f.name, index }),
        },
        updateTransforms: [serverTime("created_at")],
      };
    });
    try {
      await db.commit([
        {
          update: {
            name: db.docName(`${chatPath}/messages/${msgId}`),
            fields: toFields({
              role,
              content,
              sequence,
              type,
              image: extra.image && extra.image.length <= STORE_LIMIT_B64 ? new Bytes(extra.image) : null,
              timing: extra.timing ?? null,
              sources: (extra.sources || []).map((s) => ({ url: s.url, title: s.title })),
              attachment_count: files.length,
              ...(extra.study_quiz ? { study_quiz: extra.study_quiz } : {}),
            }),
          },
          currentDocument: { exists: false },
          updateTransforms: [serverTime("created_at")],
        },
        ...attachmentWrites,
        {
          update: { name: chat.name, fields: toFields({ next_sequence: sequence + 1 }) },
          updateMask: { fieldPaths: ["next_sequence"] },
          currentDocument: { updateTime: chat.updateTime },
          updateTransforms: [serverTime("updated_at")],
        },
      ]);
      return msgId;
    } catch (err) {
      if (attempt === 2) throw err; // someone else wrote at the same moment; retry
    }
  }
  return "";
}

async function sendMessage(
  db: Firestore,
  env: Env,
  ctx: ExecutionContext,
  user: User,
  chatPath: string,
  content: string,
  files: Upload[] = [],
  tz?: string,
  live: LiveOpts = { geo: null, geoState: "", resume: false },
) {
  // Weather questions get a lean prompt: live forecast, last 6 messages, no memory/tasks/calendar.
  // The 🔎 Search button wins over weather; searches are even leaner (last 2 messages, nothing else).
  // 4.0w: an explicit "check my notes…" beats weather and search. Rosen doesn't get the notes until the user allows it.
  // 📚 Phase 2 (Max, 16 Dec): Normal notes the user names by title are read straight away — no Allow card. Only titles they
  // actually wrote count (never notes Rosen guesses are relevant); Private notes are never read. Costs reads only when the
  // message talks about a note.
  const named =
    !live.notes && !live.resume && !live.answeringPending && !files.length && mentionsNote(content) ? await namedNormalNotes(db, user.uid, content).catch(() => null) : null;
  const liveNotes: NotesContext | undefined = live.notes || (named ? { allowed: true, text: named.text, used: named.titles.length, total: named.total, named: named.titles } : undefined);
  const chipLine = named ? readNoteChip(named.titles, live.lang || "en") : "";
  let lead = chipLine; // 📚 Phase 3: + the study-plan card when a named note makes Rosen add tips under it
  let planHint = "";
  const notesAsk = !liveNotes && !live.resume && !files.length && isNotesRequest(content);
  const weather = !notesAsk && !liveNotes && !live.search && isWeatherQuestion(content, files.length > 0);
  const patternSearch = !notesAsk && !liveNotes && !weather && !files.length && !isImageRequest(content) && (live.search === true || isSearchQuestion(content, false));
  const lean = weather || patternSearch;
  if (live.resume && !(weather && live.geo)) return fail("Ask Росен about the weather again.");
  const historyP = db.query(chatPath, "messages", {
    orderBy: [{ field: "sequence", direction: "DESCENDING" }],
    limit: HISTORY_LIMIT,
    select: ["role", "content", "sequence", "type"],
  });
  // 12 Dec 2026: the patterns said no → a tiny model gets a second opinion (≤1.5 s, in parallel with the reads below).
  // It sees Rosen's last reply too, for follow-ups. Any failure = no search.
  const routerP: Promise<boolean> =
    !lean && !notesAsk && !liveNotes && !live.resume && !live.answeringPending && !live.canvas && !asksForCanvas(content) && shouldAskRouter(content, files.length > 0)
      ? historyP
          .then((h) => askSearchRouter(env, content, String(h.find((d) => d.data.role === "assistant")?.data.content || "")))
          .catch(() => false)
      : Promise.resolve(false);
  const [chat, history, memoryDoc, planner, account, routed, study] = await Promise.all([
    db.get(chatPath),
    historyP,
    lean ? Promise.resolve(null) : db.get(MEMORY_DOC(user.uid), ["items", "paused"]),
    lean ? Promise.resolve("") : plannerContext(db, user.uid, tz).catch(() => ""),
    // 4.2w: account personality (two small fields). A failed read just means Classic.
    // 4.3w: the Pro fields come along in the same read (a failed read = free, Classic).
    db.get(`users/${user.uid}`, [ACCOUNT_FIELDS.id, ACCOUNT_FIELDS.custom, ...PRO_FIELD_LIST, ACTIVE_FIELD, ...(user.isAdmin ? [OVERRIDE_FIELD] : [])]).catch(() => null),
    routerP,
    // 📚 Phase 2: deck names + due/new counts + exam dates, only when the message is about studying (≤ 50 deck reads).
    lean ? Promise.resolve("") : studyContextFor(db, user.uid, content, tz),
  ]);
  const searching = patternSearch || routed;
  if (!chat) return fail("That chat no longer exists.", 404);
  // 📊 a new message from the user (not the weather resume or the question behind the notes card)
  if (!live.resume && !live.answeringPending) countMessage(env, db, user.uid, account ? account.data : undefined);
  const pro = proState(account?.data);
  const lim = pro.limits;
  if (!lean && !routed && lim.history > HISTORY_LIMIT && history.length === HISTORY_LIMIT) {
    // 4.3w Rosen Pro: longer chats — read the next older messages too (free users never pay for these reads).
    const lastSeq = Number(history[history.length - 1].data.sequence);
    if (Number.isInteger(lastSeq)) {
      const older = await db
        .query(chatPath, "messages", {
          orderBy: [{ field: "sequence", direction: "DESCENDING" }],
          startAfter: [{ integerValue: String(lastSeq) }],
          limit: lim.history - HISTORY_LIMIT,
          select: ["role", "content", "sequence", "type"],
        })
        .catch(() => []);
      history.push(...older);
    }
  }
  const personality: Personality = resolvePersonality(
    { id: account?.data?.[ACCOUNT_FIELDS.id], custom: account?.data?.[ACCOUNT_FIELDS.custom] },
    chat.data[CHAT_FIELD],
    pro.pro,
  );

  // QoL 12 Dec: the saved user message's id goes back in "done" so the browser can offer ✏️ Edit on it.
  let userMessageId = "";
  let past: HistoryMessage[] = history
    .reverse()
    .filter((d) => (d.data.role === "user" || d.data.role === "assistant") && d.data.type !== "notes_permission")
    .map((d) => ({ role: d.data.role, content: String(d.data.content || "") }));
  // 4.3w: 30 memories (60 with Pro); none while memory is paused in the Memory Manager.
  const memory = memoryForChat(memoryDoc?.data, lim.memory);

  if (live.resume) past = dropLocationReply(past, content);
  else if (live.answeringPending) {
    // The question was saved when the card was shown; don't send it twice.
    const last = past[past.length - 1];
    if (last?.role === "user" && last.content.trim() === content.trim()) past = past.slice(0, -1);
  } else userMessageId = await saveMessage(db, chatPath, "user", content, { files });
  let notes = liveNotes;
  // 📚 Phase 3: "make a study plan for my Bio test" → the calendar's planner as a preview card with Accept (no AI call,
  // nothing written until Accept). With a named Normal note, the card leads and Rosen adds focus tips from the note.
  if (!live.resume && !live.answeringPending && !files.length) {
    const sp = await studyPlanChatFor(db, user.uid, content, live.lang || "en", tz).catch(() => null);
    if (sp && (!named || !sp.block)) {
      if (isFirstMessageOf(past) && !live.editing) ctx.waitUntil(generateTitle(db, env, chatPath, content));
      const text = chipLine + sp.text;
      const messageId = await saveMessage(db, chatPath, "assistant", text, { timing: 0 });
      return ndjson([{ t: text }, { done: true, seconds: 0, messageId, studyPlan: true, ...(userMessageId ? { userMessageId } : {}) }]);
    }
    if (sp) {
      lead = chipLine + sp.text + "\n\n";
      planHint = sp.hint;
    }
  }
  // 📚 "Quiz me on <deck>": a quiz built from that deck's real cards (no AI call); answers update the deck's schedule.
  if (!live.resume && !live.answeringPending && !files.length && !named) {
    const dq = await deckQuizFor(db, user.uid, content, live.lang || "en").catch(() => null);
    if (dq) {
      if (isFirstMessageOf(past) && !live.editing) ctx.waitUntil(generateTitle(db, env, chatPath, content));
      const messageId = await saveMessage(db, chatPath, "assistant", dq.text, { timing: 0, study_quiz: dq.study_quiz });
      return ndjson([{ t: dq.text }, { done: true, seconds: 0, messageId, deckQuiz: true, ...(userMessageId ? { userMessageId } : {}) }]);
    }
  }
  if (notesAsk) {
    if (chat.data.notes_access === "chat") {
      notes = { allowed: true, ...(await normalNotesForChat(db, user.uid, content)) };
    } else {
      // Ask first. No model call: the reply is the Allow / Deny card, and the question waits on the chat doc.
      const text = wt(live.lang || "en", "notesCard");
      if (isFirstMessageOf(past) && !live.resume && !live.editing) ctx.waitUntil(generateTitle(db, env, chatPath, content));
      const messageId = await saveMessage(db, chatPath, "assistant", text, { type: "notes_permission" });
      await db.commit([
        {
          update: { name: db.docName(chatPath), fields: toFields({ notes_pending: { message_id: messageId, question: content.slice(0, 4000) } }) },
          updateMask: { fieldPaths: ["notes_pending"] },
          currentDocument: { exists: true },
        },
      ]);
      return ndjson([{ t: text }, { done: true, seconds: 0, messageId, notesPermission: true, ...(userMessageId ? { userMessageId } : {}) }]);
    }
  }
  // 4.3w Pro Phase 2: a chat inside a 📁 project gets the project's instructions (+ memory, open tasks and notes on
  // normal replies; instructions only on weather; nothing on web searches). Kept after Pro ends (read-only project).
  const project: ProjectContext | null =
    !searching && isProjectId(chat.data.project_id)
      ? await projectContextFor(db, user.uid, chat.data.project_id, { lean: weather, memoryPaused: memoryDoc?.data?.paused === true })
      : null;
  const isFirstMessage = isFirstMessageOf(past);
  // An edited first message keeps the chat's name (it may have been renamed by hand).
  const after = isFirstMessage && !live.resume && !live.answeringPending && !live.editing ? () => generateTitle(db, env, chatPath, content) : undefined;
  // The saved reply's id goes back in the final "done" line, so the browser can save ticks / quiz answers on it.
  const doneExtra: Record<string, unknown> = userMessageId ? { userMessageId } : {};
  // 4.3w: automatic memory saving after a normal text reply (not weather/search/files/pictures/notes paths).
  const memoryEligible = !lean && !routed && !files.length && !notes && !live.resume && !live.answeringPending && !isImageRequest(content);
  const save = async (full: string, seconds: number | null, image?: string, sources?: Source[]) => {
    if (lead && full.trim()) full = lead + full; // 📝 Read note: <title> (+ 📅 plan card) stays on the saved reply too
    if (full.trim() || image) doneExtra.messageId = await saveMessage(db, chatPath, "assistant", full, { timing: seconds, image, sources });
    // 4.3w Pro Phase 2: in a project chat (with Pro) new memories go to the project's own memory list.
    const target = project && pro.pro ? { projectPath: PROJECT_DOC(user.uid, project.id), limit: PROJECT_LIMITS.memory } : undefined;
    // seconds === null: the reply was cut off (⏹ Stop or an error) — a half answer isn't worth remembering.
    if (memoryEligible && seconds !== null && full.trim() && !image) ctx.waitUntil(saveMemoriesFrom(db, env, user.uid, content, lim.memory, target));
  };
  if (weather && !live.geo) {
    // Same reply as Streamlit; it's saved like any other answer.
    const blocked = live.geoState === "denied";
    const text = wt(live.lang || "en", blocked ? "locationBlocked" : "locationNeeded");
    if (after) ctx.waitUntil(after());
    await save(text, 0);
    return ndjson([{ t: text }, { done: true, seconds: 0, needLocation: true, blocked, ...(userMessageId ? { userMessageId } : {}) }]);
  }
  const alreadyChatting = past.some((p) => p.role === "assistant");
  if (searching) {
    const system = searchSystemPrompt({ isAdmin: user.isAdmin, alreadyChatting, tz, personality });
    const res = await answer(env, ctx, system, past, content, files, save, after, doneExtra, { search: true, lang: live.lang });
    return routed ? withSearchingLine(res) : res;
  }
  const system = systemPrompt({
    isAdmin: user.isAdmin,
    alreadyChatting,
    memory,
    planner,
    live: weather ? await weatherContext(live.geo!, content) : undefined,
    interactive: weather ? undefined : { canPlan: true, kinds: interactiveKinds(content, true), tz },
    notes,
    study: [study, planHint].filter(Boolean).join("\n\n") || undefined,
    personality,
    project,
    // 🖼️ Canvas Phase 1: the open Canvas (or "make this in Canvas") — never on weather replies
    canvas: !weather && (live.canvas || asksForCanvas(content)) ? canvasPrompt(live.canvas || null, !live.canvas && asksForCanvas(content), live.voice === true) : undefined,
    voice: live.voice === true, // 🎙️ hands-free: keep it short and speakable
  });
  const res = await answer(env, ctx, system, weather ? past.slice(-LEAN_HISTORY_LIMIT) : past, content, files, save, after, doneExtra, {
    lang: live.lang,
    hist: lim,
    route: chatRoute(content, { canvasKind: weather ? null : live.canvas?.kind, isAdmin: user.isAdmin, override: account?.data?.[OVERRIDE_FIELD] }),
  });
  return lead ? withLeadingText(res, lead) : res;
}

/** 📝 Phase 2: streams a short line (the "Read note" chip) before the reply. */
function withLeadingText(res: Response, text: string): Response {
  if (!res.ok || !res.body || !/ndjson/.test(res.headers.get("content-type") || "")) return res;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const pump = async () => {
    try {
      await writer.write(new TextEncoder().encode(JSON.stringify({ t: text }) + "\n"));
      const reader = res.body!.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
      }
    } catch {
      /* the browser went away */
    } finally {
      await writer.close().catch(() => {});
    }
  };
  void pump();
  return new Response(readable, { status: res.status, headers: res.headers });
}

interface LiveOpts {
  geo: Geo | null;
  geoState: string;
  resume: boolean; // answering a waiting weather question now that the location arrived
  search?: boolean; // the 🔎 Search button was on
  notes?: NotesContext; // 4.0w: the user just answered the notes card (Normal notes or "denied")
  answeringPending?: boolean; // answering the question that was waiting behind the notes card
  editing?: boolean; // QoL 12 Dec: re-sending an edited message (no new chat title)
  lang?: WLang; // 4.4w: UI language for fixed texts (Rosen's AI replies still follow the user's language)
  canvas?: CanvasContext | null; // 🖼️ Canvas Phase 1: the open Canvas, sent by the browser with this message
  voice?: boolean; // 🎙️ Phase 3: the message came from hands-free voice
}

export const NOTES_CARD_TEXT = "🗒️ Rosen wants to read your Normal notes to answer this.";
const isFirstMessageOf = (past: HistoryMessage[]) => past.length === 0;

/** Drops the "allow location" reply (and the question before it) from the history when resuming. */
function dropLocationReply(past: HistoryMessage[], question: string): HistoryMessage[] {
  const out = [...past];
  const last = out[out.length - 1];
  if (last?.role === "assistant" && isLocationReply(last.content)) out.pop();
  const prev = out[out.length - 1];
  if (prev?.role === "user" && prev.content.trim() === question.trim()) out.pop();
  return out;
}

const AUDIO_EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
};
const VOICE_MAX_BYTES = 10 * 1024 * 1024;

/** Per-user Whisper cap (best effort, per Worker isolate; the providers' own limits still apply on top). */
export const TRANSCRIBE_PER_MINUTE = 8; // 🔀 was 20 — Groq Whisper is ~10/min for the whole app now
const transcribeHits = new Map<string, number[]>();
export function transcribeAllowed(uid: string, now: number = Date.now()): boolean {
  const recent = (transcribeHits.get(uid) || []).filter((t) => now - t < 60_000);
  if (recent.length >= TRANSCRIBE_PER_MINUTE) {
    transcribeHits.set(uid, recent);
    return false;
  }
  recent.push(now);
  transcribeHits.set(uid, recent);
  if (transcribeHits.size > 5000) transcribeHits.clear(); // keep memory bounded
  return true;
}

/** Transcribes a recording (language auto-detected) and returns the text. */
async function transcribe(request: Request, env: Env): Promise<Response> {
  const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const ext = AUDIO_EXT[type];
  if (!ext) return fail("Rosen couldn't hear that one. Please try recording again.", 415);
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > VOICE_MAX_BYTES) return fail("That recording is too long. Try a shorter one.", 413);
  const audio = await request.arrayBuffer();
  if (audio.byteLength > VOICE_MAX_BYTES) return fail("That recording is too long. Try a shorter one.", 413);
  if (audio.byteLength < 200) return fail("Rosen didn't catch any words. Please try recording again.");
  // 🔀 Workers AI Whisper turbo first, then Groq whisper-large-v3 / -turbo (see worker/ai.ts).
  const r = await transcribeAudio(env, audio, type, ext);
  if ("error" in r) {
    if (r.error === "empty") return fail("Rosen didn't catch any words. Please try recording again.");
    console.error("Transcription failed", r.tried.join(", "));
    return r.error === "busy" ? fail(RATE_LIMIT_MESSAGE, 429) : fail("Rosen couldn't hear that one. Please try recording again.", 502);
  }
  if (r.model.provider === "groq") countGroq(env); // 📊 whisper: calls only (audio isn't billed in tokens)
  const text = r.text;
  return json({ text });
}

/** Picks the right route for a message: files → vision/docs, "make an image" → Workers AI, else chat. */
async function answer(
  env: Env,
  ctx: ExecutionContext,
  system: string,
  past: HistoryMessage[],
  content: string,
  files: Upload[],
  save: (full: string, seconds: number | null, image?: string, sources?: Source[]) => Promise<void>,
  after?: () => Promise<void>,
  extraDone: Record<string, unknown> = {},
  opts: { search?: boolean; lang?: WLang; hist?: { history: number; historyChars: number }; route?: AiRoute } = {},
): Promise<Response> {
  const lang = opts.lang || "en";
  // 4.3w: Rosen Pro sends a longer history (30 messages / 12,000 characters instead of 15 / 6,000).
  const trimHistory = (m: HistoryMessage[]) => trimHistoryTo(m, opts.hist?.history, opts.hist?.historyChars);
  if (after) ctx.waitUntil(after());
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;

  if (files.length) {
    const userText = content + textPayload(files);
    const images = files.filter((f) => f.kind === "image");
    const docs = files.filter((f) => f.kind === "doc");
    const bigText = textPayload(files).length > BIG_TEXT_CHARS;
    if (docs.length || bigText) {
      // PDFs: Google's model (like Streamlit). Huge text/code files: Google's Flash-Lite,
      // because they're far too big for Groq's free plan. One full answer, no streaming.
      try {
        const prompt = system + "\n\n" + trimHistory(past).map((m) => `${m.role}: ${m.content}`).join("\n") + "\n\nuser: " + userText;
        const text = (await analyzeWithGoogle(env, prompt, files, bigText ? BIG_TEXT_MODEL : DOC_MODEL)) || wt(lang, "docFailed");
        await save(text, seconds());
        return ndjson([{ t: text }, { done: true, seconds: seconds(), ...extraDone }]);
      } catch (err) {
        console.error("Document analysis failed", String(err));
        if (err instanceof BusyError)
          return fail("😮‍💨 Google's file reader is really busy right now. Give it a minute and try again.", 503);
        const why = String(err instanceof Error ? err.message : err).replace(/key=[^&\s]+/gi, "key=…").slice(0, 160);
        return fail(`Rosen couldn't read that file this time. Please try again. (Details: ${why})`, 502);
      }
    }
    const userContent = images.length
      ? [{ type: "text", text: userText }, ...images.map((f) => ({ type: "image_url", image_url: { url: `data:${f.mime};base64,${f.data}` } }))]
      : userText;
    const messages = [{ role: "system", content: system }, ...trimHistory(past), { role: "user", content: userContent }];
    return streamReply(env, ctx, messages, (full, s) => save(full, s), undefined, extraDone, images.length
      ? { extra: { temperature: 0.2, max_completion_tokens: 2048 }, lang, route: { ...opts.route, task: "vision" } }
      : { lang, route: opts.route });
  }

  // The latest picture Rosen made within its last 3 replies (so "can you make it green?" works
  // even after a bit of chatting about the picture).
  const lastAssistant = [...past]
    .reverse()
    .filter((m) => m.role === "assistant")
    .slice(0, 3)
    .find((m) => String(m.content).startsWith("Generated image:"))?.content;
  const editPrompt = isImageRequest(content) ? null : imageEditPrompt(content, lastAssistant);
  if (isImageRequest(content) || editPrompt) {
    try {
      const image = await generateImage(env, editPrompt || content);
      countStat(env, { images: 1 }); // 📊
      const caption = `Generated image: ${editPrompt || content}`;
      await save(caption, seconds(), image);
      return ndjson([{ img: image, t: "" }, { done: true, seconds: seconds(), caption, ...extraDone }]);
    } catch (err) {
      console.error("Image generation failed", String(err));
      return fail("Росен could not generate the image. Please try again.", 502);
    }
  }

  if (opts.search) {
    // One lean, non-streamed browser_search call. No fallback chat call: if it fails, say so.
    const messages = [{ role: "system", content: system }, ...searchHistory(past), { role: "user", content }];
    try {
      const { text, sources } = await runSearch(env, messages);
      countStat(env, { searches: 1 }); // 📊 (its Groq call is counted inside runSearch)
      await save(text, seconds(), undefined, sources);
      return ndjson([{ t: text }, { done: true, seconds: seconds(), sources, ...extraDone }]);
    } catch (err) {
      if (err instanceof SearchError && err.rateLimited) return fail(RATE_LIMIT_MESSAGE, 429, extraDone);
      const detail = (err instanceof SearchError ? err.detail : maskSecrets(String(err))).replace(/`/g, "'");
      console.error("Search failed", detail);
      const text = wt(lang, "searchFailed") + "\n\n" + wt(lang, "details") + ": `" + detail + "`";
      return ndjson([{ t: text }, { done: true, seconds: seconds(), searchFailed: true, ...extraDone }]); // not saved
    }
  }

  const messages = [{ role: "system", content: system }, ...trimHistory([...past, { role: "user", content }])];
  return streamReply(env, ctx, messages, (full, s) => save(full, s), undefined, extraDone, { lang, route: opts.route });
}

function ndjson(lines: unknown[]) {
  return new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n", {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}

/** 🔀 Which chain a reply uses (worker/ai.ts). `admin` adds the tiny "answered by" model id to the done line. */
export interface AiRoute {
  task?: AiTask;
  override?: Override;
  admin?: boolean;
}
export function readOverride(v: unknown, isAdmin: boolean): Override {
  return isAdmin && (OVERRIDES as unknown[]).includes(v) ? (v as Override) : "auto";
}
/** Normal chat or "hard" (maths / code / code Canvas / long) for this message. */
export function chatRoute(content: string, opts: { canvasKind?: string | null; isAdmin: boolean; override?: unknown }): AiRoute {
  return {
    task: isHardMessage(content, { canvasKind: opts.canvasKind }) ? "chat_hard" : "chat",
    override: readOverride(opts.override, opts.isAdmin),
    admin: opts.isAdmin,
  };
}

/** Streams a reply (first provider in the chain that answers) as NDJSON text deltas, then calls onDone with the full text. */
async function streamReply(
  env: Env,
  ctx: ExecutionContext,
  messages: { role: string; content: unknown }[],
  onDone: (full: string, seconds: number | null) => Promise<void>,
  after?: () => Promise<void>,
  extraDone: Record<string, unknown> = {},
  opts: { extra?: Record<string, unknown>; lang?: WLang; route?: AiRoute } = {},
): Promise<Response> {
  const started = Date.now();
  // 🔀 Gemini Flash-Lite first, Groq as overflow (or Groq first for hard messages / vision). include_usage makes the
  // provider send a final usage chunk (choices: []), so 📊 still counts Groq chat tokens.
  const route = opts.route || {};
  let pick: Awaited<ReturnType<typeof openChatStream>>;
  try {
    pick = await openChatStream(env, chainFor(route.task || "chat", route.override || "auto"), messages, opts.extra || {});
  } catch (err) {
    const status = err instanceof AllFailed ? err.status : 502;
    console.error("All AI providers failed", err instanceof AllFailed ? err.tried.join(", ") : String(err).slice(0, 200));
    return fail(status === 429 ? RATE_LIMIT_MESSAGE : "Rosen couldn't answer this time. Please try again.", status === 429 ? 429 : 502);
  }
  const isGroq = pick.model.provider === "groq";
  if (route.admin) extraDone = { ...extraDone, ai: pick.model.id }; // 🛠️ admins only: "answered by"

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const pump = async () => {
    let full = "";
    let buffer = "";
    let tokens = 0; // 📊 Groq puts usage (x_groq.usage / usage with include_usage) in the last chunk
    let counted = false;
    let saved = false; // onDone runs once, even if the browser leaves while the last line is written
    const reader = pick.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const chunk = JSON.parse(data);
            tokens = groqTokens(chunk) || tokens;
            const delta = chunk.choices?.[0]?.delta?.content;
            if (delta) {
              full += delta;
              await writer.write(encoder.encode(JSON.stringify({ t: delta }) + "\n"));
            }
          } catch {
            /* ignore partial lines */
          }
        }
      }
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      counted = true;
      if (isGroq) countGroq(env, { usage: { total_tokens: tokens } }); // 📊
      saved = true;
      await onDone(full, seconds);
      await writer.write(encoder.encode(JSON.stringify({ done: true, seconds, ...extraDone }) + "\n"));
    } catch (err) {
      // Also lands here when the user taps ⏹ Stop (the browser closes the connection, so writes fail):
      // stop Groq generating, count what was used, and keep the part of the reply written so far.
      reader.cancel().catch(() => {});
      if (!counted && isGroq) countGroq(env, { usage: { total_tokens: tokens || Math.ceil(full.length / 4) } }); // 📊 estimate when cut short
      if (!/abort|cancel|disconnect|closed/i.test(String(err))) console.error("Stream error", err);
      if (!saved) await onDone(full, null).catch(() => {});
      await writer.write(encoder.encode(JSON.stringify({ error: wt(opts.lang || "en", "cutOff") }) + "\n")).catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  };

  ctx.waitUntil(pump());
  if (after) ctx.waitUntil(after());
  return new Response(readable, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * 12 Dec 2026: the router (not the patterns) chose a web search, so the browser couldn't know. A first
 * {"searching":true} line switches its typing label to "Searching the web…". Errors pass through unchanged.
 */
function withSearchingLine(res: Response): Response {
  if (!res.ok || !res.body || !/ndjson/.test(res.headers.get("content-type") || "")) return res;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const pump = async () => {
    try {
      await writer.write(new TextEncoder().encode(JSON.stringify({ searching: true }) + "\n"));
      const reader = res.body!.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
      }
    } catch {
      /* the browser went away (⏹ Stop): the original stream notices on its own */
    } finally {
      await writer.close().catch(() => {});
    }
  };
  void pump();
  return new Response(readable, { status: res.status, headers: res.headers });
}

/** Guest chat: nothing is saved; the browser sends the recent turns. */
async function guestSend(db: Firestore, env: Env, ctx: ExecutionContext, body: Record<string, any>, lang: WLang = "en") {
  const uploads = cleanUploads(body.files);
  if (uploads.error) return fail(uploads.error);
  let content = String(body.content || "").trim();
  if (!content && uploads.files.length) content = wt(lang, "analyzeFiles");
  if (!content) return fail("Type a message first.");
  if (content.length > 8000) return fail("That message is too long.");
  const wantsImage = !uploads.files.length && isImageRequest(content);
  const forceSearch = body.search === true;
  const weather = !forceSearch && isWeatherQuestion(content, uploads.files.length > 0);
  const patternSearch = !weather && !uploads.files.length && !wantsImage && (forceSearch || isSearchQuestion(content, false));
  const geo = cleanGeo(body.geo);
  const resume = body.resume === true;
  if (resume && !(weather && geo)) return fail("Ask Росен about the weather again.");
  // Weather counts as one of the 20 messages; answering it once the location arrives doesn't count again.
  const use = await guestUse(db, env, String(body.token || ""), {
    files: uploads.files.length,
    images: wantsImage ? 1 : 0,
    weatherWait: weather && !geo,
    resume,
  });
  if (use.error) return fail(use.error, use.status || 400, { usage: use.usage });
  if (!resume) countMessage(env, db, null); // 📊
  if (weather && !geo) {
    const blocked = String(body.geoState || "") === "denied";
    return ndjson([{ t: wt(lang, blocked ? "locationBlocked" : "locationNeeded") }, { done: true, seconds: 0, needLocation: true, blocked, usage: use.usage }]);
  }
  let past: HistoryMessage[] = (Array.isArray(body.history) ? body.history : [])
    .slice(-15)
    .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 8000) }));
  if (resume) past = dropLocationReply(past, content);
  if (weather) past = past.slice(-LEAN_HISTORY_LIMIT);
  // 12 Dec 2026: same second opinion as signed-in chats (guests' small talk and short messages never get here).
  const routed =
    !patternSearch && !weather && !resume && !wantsImage && shouldAskRouter(content, uploads.files.length > 0)
      ? await askSearchRouter(env, content, [...past].reverse().find((m) => m.role === "assistant")?.content || "").catch(() => false)
      : false;
  const searching = patternSearch || routed;
  // 4.2w: guests pick presets only (no custom text); anything else is Classic.
  const personality: Personality = { id: isPresetId(body.personality) ? body.personality : "classic" };
  if (searching) {
    const system = searchSystemPrompt({
      isAdmin: false,
      alreadyChatting: past.some((p) => p.role === "assistant"),
      tz: typeof body.tz === "string" ? body.tz : undefined,
      personality,
    });
    const res = await answer(env, ctx, system, past, content, uploads.files, async () => {}, undefined, { usage: use.usage }, { search: true, lang });
    return routed ? withSearchingLine(res) : res;
  }
  const system = systemPrompt({
    isAdmin: false,
    alreadyChatting: past.some((p) => p.role === "assistant"),
    memory: [],
    live: weather ? await weatherContext(geo!, content) : undefined,
    interactive: weather
      ? undefined
      : { canPlan: false, kinds: interactiveKinds(content, false), tz: typeof body.tz === "string" ? body.tz : undefined },
    personality,
  });
  return answer(env, ctx, system, past, content, uploads.files, async () => {}, undefined, { usage: use.usage }, { lang, route: chatRoute(content, { isAdmin: false }) });
}

async function generateTitle(db: Firestore, env: Env, chatPath: string, firstMessage: string) {
  try {
    // 🔀 Short, clean first messages name the chat themselves (no AI call); the rest use the background chain.
    let title = quickTitle(firstMessage) || "";
    if (!title) {
      const r = await completeText(
        env,
        chainFor("background"),
        [
          {
            role: "system",
            content: "Generate a concise title of 2-6 words based only on the user's first message. Return only the title, without quotes.",
          },
          { role: "user", content: firstMessage.slice(0, 2000) },
        ],
        { maxTokens: 100, temperature: 0.3 },
      );
      if (r.model.provider === "groq") countGroq(env, r.data); // 📊
      title = r.text.split("\n")[0].trim().replace(/^[\"'*#]+|[\"'*]+$/g, "").slice(0, 80);
    }
    if (!title) return;
    await db.commit([
      {
        update: { name: db.docName(chatPath), fields: toFields({ title }) },
        updateMask: { fieldPaths: ["title"] },
        currentDocument: { exists: true },
      },
    ]);
  } catch (err) {
    console.error("Title error", err);
  }
}

// ---------------------------------------------------------------------------
// 4.3w Rosen Pro helpers



interface Version {
  content: string;
  timing: number | null;
}
function readVersions(v: unknown): Version[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x && typeof x === "object" && typeof (x as any).content === "string")
    .map((x: any) => ({ content: String(x.content), timing: x.timing == null ? null : Number(x.timing) }))
    .slice(0, PRO_LIMITS.versions);
}
/** {versions: n, version: i} for a message with regenerated versions (nothing for normal messages). */
function versionInfo(d: Record<string, any>) {
  const list = readVersions(d.versions);
  if (list.length < 2) return {};
  const i = Number(d.version);
  return { versions: list.length, version: Number.isInteger(i) && i >= 0 && i < list.length ? i : list.length - 1 };
}

/**
 * POST /api/chats/:id/messages/:mid/regenerate — Rosen Pro. Only Rosen's latest plain-text reply
 * (not pictures, file answers, web searches, weather or the notes card). Asks again with the same
 * history and question, streams the new answer, and stores it as another version on the same message
 * (max 5). The new version becomes the chosen one (content), so it's what Rosen sees from now on.
 */
async function regenerate(
  db: Firestore,
  env: Env,
  ctx: ExecutionContext,
  user: User,
  chatPath: string,
  messageId: string,
  tz: string | undefined,
  pro: ProState,
  lang: WLang,
) {
  const lim = pro.limits;
  const [chat, recent, memoryDoc, planner, account] = await Promise.all([
    db.get(chatPath),
    db.query(chatPath, "messages", {
      orderBy: [{ field: "sequence", direction: "DESCENDING" }],
      limit: lim.history + 2,
      select: ["role", "content", "sequence", "type", "sources", "attachment_count", "versions", "version", "timing"],
    }),
    db.get(MEMORY_DOC(user.uid), ["items", "paused"]).catch(() => null),
    plannerContext(db, user.uid, tz).catch(() => ""),
    db.get(`users/${user.uid}`, [ACCOUNT_FIELDS.id, ACCOUNT_FIELDS.custom, ...(user.isAdmin ? [OVERRIDE_FIELD] : [])]).catch(() => null),
  ]);
  if (!chat) return fail("That chat no longer exists.", 404);
  const [latest, question, ...older] = recent;
  const plainUser = (d: typeof latest | undefined) =>
    !!d && d.data.role === "user" && (d.data.type || "text") === "text" && !Number(d.data.attachment_count || 0);
  const q = String(question?.data.content || "");
  const reply = String(latest?.data.content || "");
  const ok =
    latest &&
    latest.id === messageId &&
    latest.data.role === "assistant" &&
    (latest.data.type || "text") === "text" &&
    !(Array.isArray(latest.data.sources) && latest.data.sources.length) &&
    !reply.startsWith("Generated image:") &&
    !isLocationReply(reply) &&
    plainUser(question) &&
    older[0]?.data.type !== "notes_permission" && // answered after the notes card: the notes aren't re-read
    !isNotesRequest(q) &&
    !isWeatherQuestion(q, false) &&
    !isSearchQuestion(q, false) &&
    !isImageRequest(q) &&
    !imageEditPrompt(q, undefined);
  if (!ok) return fail("Only Rosen's latest reply can be regenerated.", 409);
  const versions = readVersions(latest.data.versions);
  if (!versions.length) versions.push({ content: reply, timing: latest.data.timing == null ? null : Number(latest.data.timing) });
  if (versions.length >= lim.versions) return fail(`This reply already has ${lim.versions} versions.`, 409);

  const past: HistoryMessage[] = older
    .reverse()
    .filter((d) => (d.data.role === "user" || d.data.role === "assistant") && d.data.type !== "notes_permission")
    .map((d) => ({ role: d.data.role, content: String(d.data.content || "") }));
  const personality = resolvePersonality(
    { id: account?.data?.[ACCOUNT_FIELDS.id], custom: account?.data?.[ACCOUNT_FIELDS.custom] },
    chat.data[CHAT_FIELD],
    pro.pro,
  );
  const project = isProjectId(chat.data.project_id)
    ? await projectContextFor(db, user.uid, chat.data.project_id, { memoryPaused: memoryDoc?.data?.paused === true })
    : null; // 4.3w Pro Phase 2: same project context as the original reply
  const system = systemPrompt({
    isAdmin: user.isAdmin,
    alreadyChatting: past.some((p) => p.role === "assistant"),
    memory: memoryForChat(memoryDoc?.data, lim.memory),
    planner,
    interactive: { canPlan: true, kinds: interactiveKinds(q, true), tz },
    personality,
    project,
  });
  const messages = [{ role: "system", content: system }, ...trimHistoryTo([...past, { role: "user", content: q }], lim.history, lim.historyChars)];
  const doneExtra: Record<string, unknown> = { messageId };
  const onDone = async (full: string, seconds: number | null) => {
    if (!full.trim()) return; // a failed / empty answer is not kept as a version
    const list = [...versions, { content: full, timing: seconds }].slice(0, lim.versions);
    await db.commit([
      {
        update: {
          name: db.docName(`${chatPath}/messages/${messageId}`),
          fields: toFields({ content: full, timing: seconds, versions: list as any, version: list.length - 1, ui_state: {} }),
        },
        // i18n in the mask but not in fields → the old cached translation is dropped.
        updateMask: { fieldPaths: ["content", "timing", "versions", "version", "ui_state", "i18n"] },
        currentDocument: { exists: true },
      },
    ]);
    doneExtra.versions = list.length;
    doneExtra.version = list.length - 1;
  };
  return streamReply(env, ctx, messages, onDone, undefined, doneExtra, {
    lang,
    route: chatRoute(q, { isAdmin: user.isAdmin, override: account?.data?.[OVERRIDE_FIELD] }),
  });
}

/**
 * PATCH /api/chats/:id/messages/:mid/version {index} — pick which version of a reply is the real one
 * (it becomes `content`, so Rosen sees it in the history). Works without Pro too: flipping between
 * versions that already exist costs nothing. Interactive state (ticks, quiz answers) starts fresh.
 */
async function pickVersion(db: Firestore, msgPath: string, index: unknown) {
  const msg = await db.get(msgPath, ["versions", "version"]);
  if (!msg) return fail("That message no longer exists.", 404);
  const list = readVersions(msg.data.versions);
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= list.length) return fail("That version doesn't exist.");
  try {
    await db.commit([
      {
        update: { name: msg.name, fields: toFields({ content: list[i].content, timing: list[i].timing, version: i, ui_state: {} }) },
        updateMask: { fieldPaths: ["content", "timing", "version", "ui_state", "i18n"] },
        currentDocument: { updateTime: msg.updateTime },
      },
    ]);
  } catch {
    return fail("That message no longer exists.", 404);
  }
  return json({ ok: true, version: i, versions: list.length, content: list[i].content });
}

/** 🧠 Rosen's own host — agents may never call or watch it. */
function agentHost(env: Env): string {
  try {
    return new URL(env.APP_URL || "https://app.rosen-ai.workers.dev").hostname;
  } catch {
    return "app.rosen-ai.workers.dev";
  }
}
