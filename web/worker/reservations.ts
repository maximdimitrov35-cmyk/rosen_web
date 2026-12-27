// 🗓️ Reservations (26 Dec 2026) — see src/resvCore.ts for the data model, limits and validation.
//
// Public (no account; the page id / the request's private key is the gate):
//   GET  /api/book/:pageId                         → PublicPage (title, intro, availability, menu, options, busy)
//   POST /api/book/:pageId/request {form…}         → new DROP-OFF request → { id, key }  (rate-limited, honeypot)
//   POST /api/book/:pageId/req/:reqId/view {k}     → CustomerView of the customer's own request
//   POST /api/book/:pageId/req/:reqId/pickup {k,…} → PICK-UP request (only after the owner marked the job done)
//   POST /api/book/:pageId/req/:reqId/cancel {k}   → the customer cancels a request that's still pending
// Signed in (the owner):
//   GET    /api/reservations                       → { page, requests, limits, telegram, emailsLeft }
//   PUT    /api/reservations/page {settings}        → create (one per account) or update the page + 🧾 Menu
//   DELETE /api/reservations/page                   → turn Reservations off: deletes the page and every request
//   POST   /api/reservations/requests/:id {action,…} → approve / decline / start / done / pickup_approve / pickup_decline / picked_up / cancel
//   DELETE /api/reservations/requests/:id           → delete one request
// Telegram: owners with a linked chat get every new drop-off / pick-up request with ✅ Approve / ❌ Decline buttons
// (callback_data "rv:a|d:<pageId>:<reqId>", handled by handleResvCallback via worker/messaging.ts).
//
// Emails to customers only ever go out on an OWNER action (approve / ready / decline…), never on a public submit,
// so a stranger can't use the form to make Rosen email someone. They share the app-wide automation mail counter.
import { raiseAgentEvents, reservationEvent } from "./agentEvents"; // ⚡ Agents Phase 2
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import { readPro } from "./pro";
import { ownerBlocked } from "./sharechat";
import { createEvent } from "./planner";
import { sendMailHtml } from "./mail";
import { appUrl, mailCounterPath, mailDay } from "./automail";
import { escHtml, tgCall, telegramReady } from "./messaging";
import { AUTOMATION_LIMITS } from "../src/automations";
import {
  ACTIVE,
  CLOSED,
  DEFAULT_SETTINGS,
  RESV_LIMITS,
  RESV_PAGES,
  RESV_PAGE_RE,
  RESV_REQ_RE,
  RESV_KEY_RE,
  TEXT_MAX,
  cleanDropoff,
  cleanPickup,
  cleanSettings,
  cleanTz,
  findDuplicate,
  fmtTime,
  normEmail,
  samePickup,
  isActive,
  isClosed,
  parseResvCallback,
  randomId,
  requestUrl,
  resvCallback,
  type CustomerView,
  type DupCandidate,
  type PublicPage,
  type ResvPageSettings,
  type ResvRequest,
  type ResvStatus,
} from "../src/resvCore";

type Reply = { status: number; body: unknown };
type RLang = "en" | "bg" | "fr" | "ru";
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400, code = ""): Reply => ({ status, body: { error: message, ...(code ? { code } : {}) } });
const GONE = "This booking page isn't available.";
const pagePath = (id: string) => `${RESV_PAGES}/${id}`;
const reqPath = (pageId: string, id: string) => `${RESV_PAGES}/${pageId}/requests/${id}`;
const isRLang = (v: unknown): v is RLang => v === "en" || v === "bg" || v === "fr" || v === "ru";
export const limitsFor = (pro: boolean) => (pro ? RESV_LIMITS.pro : RESV_LIMITS.free);

/** Test hook: swap the mailer (the tests can't open SMTP sockets). */
export const resvMailer = { send: sendMailHtml };

// ---------------------------------------------------------------------------------------------------
// Server texts (emails, Telegram, calendar). bg/fr/ru are not checked by a native speaker yet.
const S = {
  calDrop: { en: "🔧 Drop-off: {name} — {service}", bg: "🔧 Оставяне: {name} — {service}", fr: "🔧 Dépôt : {name} — {service}", ru: "🔧 Сдача: {name} — {service}" },
  calPick: { en: "📦 Pick-up: {name} — {service}", bg: "📦 Вземане: {name} — {service}", fr: "📦 Retrait : {name} — {service}", ru: "📦 Выдача: {name} — {service}" },
  calNotes: {
    en: "From your Rosen booking page. Details: Rosen → 🗓️ Reservations.",
    bg: "От страницата ти за резервации в Rosen. Подробности: Rosen → 🗓️ Резервации.",
    fr: "Depuis ta page de réservation Rosen. Détails : Rosen → 🗓️ Réservations.",
    ru: "С твоей страницы бронирования в Rosen. Подробности: Rosen → 🗓️ Бронирования.",
  },
  subjApproved: { en: "{title}: your drop-off is approved", bg: "{title}: оставянето е одобрено", fr: "{title} : ton dépôt est accepté", ru: "{title}: сдача подтверждена" },
  subjDeclined: { en: "{title}: about your request", bg: "{title}: относно заявката ти", fr: "{title} : à propos de ta demande", ru: "{title}: о твоей заявке" },
  subjDone: { en: "{title}: it's ready — pick a pick-up time", bg: "{title}: готово е — избери час за вземане", fr: "{title} : c'est prêt — choisis un créneau de retrait", ru: "{title}: готово — выбери время выдачи" },
  subjPickup: { en: "{title}: your pick-up is approved", bg: "{title}: вземането е одобрено", fr: "{title} : ton retrait est accepté", ru: "{title}: выдача подтверждена" },
  subjCancelled: { en: "{title}: your request was cancelled", bg: "{title}: заявката ти е отменена", fr: "{title} : ta demande a été annulée", ru: "{title}: заявка отменена" },
  subjLinkAgain: { en: "{title}: your request link", bg: "{title}: линкът към заявката ти", fr: "{title} : le lien de ta demande", ru: "{title}: ссылка на твою заявку" },
  linkAgain: {
    en: "Someone (hopefully you) tried to send the same request again, so it wasn't sent twice. Here's the link to the request you already have in:",
    bg: "Някой (надяваме се ти) опита да изпрати същата заявка отново, затова тя не беше изпратена два пъти. Ето линка към заявката, която вече имаш:",
    fr: "Quelqu'un (toi, sans doute) a essayé d'envoyer la même demande une deuxième fois, elle n'a donc pas été envoyée en double. Voici le lien vers ta demande existante :",
    ru: "Кто-то (наверное, ты) попытался отправить ту же заявку ещё раз, поэтому второй раз она не отправлена. Вот ссылка на твою заявку:",
  },
  placeLine: {
    en: "Meetup spot: {place}",
    bg: "Място за среща: {place}",
    fr: "Lieu du rendez-vous : {place}",
    ru: "Место встречи: {place}",
  },
  placeTbd: {
    en: "The owner will confirm a meetup spot with you — a public place, not their home.",
    bg: "Собственикът ще потвърди място за среща с теб — обществено място, не дома си.",
    fr: "Le propriétaire te confirmera un lieu de rendez-vous — un endroit public, pas chez lui.",
    ru: "Владелец согласует с тобой место встречи — общественное место, не у себя дома.",
  },
  hi: { en: "Hi {name},", bg: "Здравей, {name},", fr: "Salut {name},", ru: "Привет, {name}!" },
  approvedAt: {
    en: "Your drop-off request for “{service}” is approved for {time}.",
    bg: "Заявката ти за оставяне за „{service}“ е одобрена за {time}.",
    fr: "Ta demande de dépôt pour « {service} » est acceptée pour {time}.",
    ru: "Твоя заявка на сдачу («{service}») подтверждена на {time}.",
  },
  approvedShip: {
    en: "Your request for “{service}” is approved. You chose shipping — the owner will share where to send it.",
    bg: "Заявката ти за „{service}“ е одобрена. Избра изпращане — собственикът ще сподели къде да го изпратиш.",
    fr: "Ta demande pour « {service} » est acceptée. Tu as choisi l'envoi — le propriétaire t'indiquera où l'envoyer.",
    ru: "Твоя заявка («{service}») подтверждена. Ты выбрал(а) отправку — владелец сообщит, куда отправить.",
  },
  declined: {
    en: "Sorry — your request for “{service}” can't be taken right now.",
    bg: "Съжаляваме — заявката ти за „{service}“ не може да бъде приета в момента.",
    fr: "Désolé — ta demande pour « {service} » ne peut pas être acceptée pour le moment.",
    ru: "Извини — заявку («{service}») сейчас принять не получится.",
  },
  done: {
    en: "Good news: “{service}” is done! Please request a pick-up time on the same page:",
    bg: "Добри новини: „{service}“ е готово! Моля, заяви час за вземане на същата страница:",
    fr: "Bonne nouvelle : « {service} » est terminé ! Demande un créneau de retrait sur la même page :",
    ru: "Хорошие новости: «{service}» готово! Запроси время выдачи на той же странице:",
  },
  pickupAt: { en: "Your pick-up is approved for {time}.", bg: "Вземането е одобрено за {time}.", fr: "Ton retrait est accepté pour {time}.", ru: "Выдача подтверждена на {time}." },
  pickupDeclined: {
    en: "That pick-up time doesn't work. Please request another time on the same page:",
    bg: "Този час за вземане не става. Моля, заяви друг час на същата страница:",
    fr: "Ce créneau de retrait ne convient pas. Demande un autre créneau sur la même page :",
    ru: "Это время выдачи не подходит. Запроси другое время на той же странице:",
  },
  cancelled: { en: "Your request for “{service}” was cancelled.", bg: "Заявката ти за „{service}“ е отменена.", fr: "Ta demande pour « {service} » a été annulée.", ru: "Заявка («{service}») отменена." },
  noteFrom: { en: "Message from {title}:", bg: "Съобщение от {title}:", fr: "Message de {title} :", ru: "Сообщение от {title}:" },
  statusLink: { en: "Your request (keep this link private):", bg: "Твоята заявка (пази линка за себе си):", fr: "Ta demande (garde ce lien pour toi) :", ru: "Твоя заявка (не делись этой ссылкой):" },
  footerAuto: {
    en: "Sent by Rosen for “{title}”. This is an automatic email — please don't reply.",
    bg: "Изпратено от Rosen за „{title}“. Това е автоматичен имейл — моля, не отговаряй.",
    fr: "Envoyé par Rosen pour « {title} ». E-mail automatique — merci de ne pas répondre.",
    ru: "Отправлено Rosen для «{title}». Это автоматическое письмо — не отвечай на него.",
  },
  footerReply: {
    en: "Sent by Rosen for “{title}”. You can reply to this email to reach the owner.",
    bg: "Изпратено от Rosen за „{title}“. Можеш да отговориш на този имейл, за да пишеш на собственика.",
    fr: "Envoyé par Rosen pour « {title} ». Tu peux répondre à cet e-mail pour joindre le propriétaire.",
    ru: "Отправлено Rosen для «{title}». Можно ответить на это письмо, чтобы связаться с владельцем.",
  },
  // Telegram (owner)
  tgNewDrop: { en: "🗓️ New drop-off request", bg: "🗓️ Нова заявка за оставяне", fr: "🗓️ Nouvelle demande de dépôt", ru: "🗓️ Новая заявка на сдачу" },
  tgNewPick: { en: "📦 Pick-up request", bg: "📦 Заявка за вземане", fr: "📦 Demande de retrait", ru: "📦 Заявка на выдачу" },
  tgComputer: { en: "Computer", bg: "Компютър", fr: "Ordinateur", ru: "Компьютер" },
  tgLaptop: { en: "Laptop", bg: "Лаптоп", fr: "Portable", ru: "Ноутбук" },
  tgShipping: { en: "Shipping to you", bg: "Изпращане до теб", fr: "Envoi chez toi", ru: "Отправка тебе" },
  tgMeetup: { en: "Meetup", bg: "Среща", fr: "Rencontre", ru: "Встреча" },
  tgTimes: { en: "Times:", bg: "Часове:", fr: "Créneaux :", ru: "Время:" },
  tgApprove: { en: "✅ Approve", bg: "✅ Одобри", fr: "✅ Accepter", ru: "✅ Принять" },
  tgApproveFirst: { en: "✅ Approve 1st time", bg: "✅ Одобри 1-вия час", fr: "✅ Accepter le 1er créneau", ru: "✅ Принять 1-е время" },
  tgDecline: { en: "❌ Decline", bg: "❌ Откажи", fr: "❌ Refuser", ru: "❌ Отклонить" },
  tgOpen: { en: "Open in Rosen", bg: "Отвори в Rosen", fr: "Ouvrir dans Rosen", ru: "Открыть в Rosen" },
  tgDoneApproved: { en: "✅ Approved", bg: "✅ Одобрено", fr: "✅ Accepté", ru: "✅ Принято" },
  tgDoneDeclined: { en: "❌ Declined", bg: "❌ Отказано", fr: "❌ Refusé", ru: "❌ Отклонено" },
  tgExpired: { en: "This request was already handled.", bg: "Тази заявка вече е обработена.", fr: "Cette demande a déjà été traitée.", ru: "Эта заявка уже обработана." },
  tgBusy: {
    en: "You already have a job in progress (one at a time). Finish it in Rosen first.",
    bg: "Вече имаш задача в процес (една по една). Първо я приключи в Rosen.",
    fr: "Tu as déjà un travail en cours (un à la fois). Termine-le d'abord dans Rosen.",
    ru: "У тебя уже есть работа в процессе (по одной). Сначала заверши её в Rosen.",
  },
  tgEmailed: { en: "Customer emailed.", bg: "Клиентът получи имейл.", fr: "Client prévenu par e-mail.", ru: "Клиенту отправлено письмо." },
} as const;
type SKey = keyof typeof S;
const s = (lang: RLang, k: SKey, vars: Record<string, string> = {}) => (S[k][lang] || S[k].en).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
const escAttr = (x: string) => escHtml(x).replace(/"/g, "&quot;");

// ---------------------------------------------------------------------------------------------------
// Reading

function settingsOf(d: Record<string, any> | undefined): ResvPageSettings {
  const base = { ...DEFAULT_SETTINGS };
  if (!d) return base;
  return {
    title: String(d.title || ""),
    intro: String(d.intro || ""),
    availability: String(d.availability || ""),
    menu: Array.isArray(d.menu)
      ? d.menu.filter((m: any) => m && m.id && m.name).map((m: any) => ({ id: String(m.id), name: String(m.name), price: String(m.price || ""), desc: String(m.desc || "") }))
      : [],
    shipping: d.shipping !== false,
    meetup: d.meetup !== false,
    one_at_a_time: d.one_at_a_time !== false,
    open: d.open !== false,
    reply_to_me: d.reply_to_me === true,
  };
}

/** A live page doc (owner not banned/suspended), or null. */
async function livePage(db: Firestore, id: string): Promise<Doc | null> {
  if (!RESV_PAGE_RE.test(id)) return null;
  const doc = await db.get(pagePath(id)).catch(() => null);
  if (!doc || !doc.data.owner_uid) return null;
  if (await ownerBlocked(db, String(doc.data.owner_uid))) return null;
  return doc;
}

const activeCount = (doc: Doc) => Number(doc.data.active_n || 0);

function requestOut(d: Doc): ResvRequest {
  const x = d.data;
  const p = x.pickup && typeof x.pickup === "object" ? x.pickup : null;
  return {
    id: d.id,
    status: String(x.status || "pending") as ResvStatus,
    name: String(x.name || ""),
    device: x.device === "laptop" ? "laptop" : "computer",
    specs: String(x.specs || ""),
    issue: String(x.issue || ""),
    service_id: String(x.service_id || ""),
    service_name: String(x.service_name || ""),
    service_price: String(x.service_price || ""),
    email: String(x.email || ""),
    phone: String(x.phone || ""),
    transport: x.transport === "shipping" ? "shipping" : "meetup",
    times: Array.isArray(x.times) ? x.times.map(String) : [],
    tz: String(x.tz || "UTC"),
    notes: String(x.notes || ""),
    time: x.time ? String(x.time) : null,
    message: String(x.message || ""),
    pickup: p
      ? { times: Array.isArray(p.times) ? p.times.map(String) : [], tz: String(p.tz || "UTC"), note: String(p.note || ""), requested_at: p.requested_at || null, time: p.time || null, place: String(p.place || "") }
      : null,
    spot: String(x.spot || ""),
    place: String(x.place || ""),
    created_at: x.created_at || null,
    updated_at: x.updated_at || null,
  };
}

function customerOut(d: Doc, pageTitle: string): CustomerView {
  const r = requestOut(d);
  return { id: r.id, status: r.status, name: r.name, service_name: r.service_name, transport: r.transport, time: r.time, message: r.message, pickup: r.pickup, place: r.place, page_title: pageTitle };
}

function publicOut(doc: Doc, mine = false): PublicPage {
  const st = settingsOf(doc.data);
  return {
    title: st.title,
    intro: st.intro,
    availability: st.availability,
    menu: st.menu,
    shipping: st.shipping,
    meetup: st.meetup,
    open: st.open,
    busy: st.one_at_a_time && activeCount(doc) > 0,
    ...(mine ? { mine: true } : {}),
  };
}

/** Constant-time compare of the customer's key. */
function sameKey(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** Hashed (salted with a server secret) IP for the per-page counters. Raw IPs are never stored. */
async function ipHash(env: Env, ip: string): Promise<string> {
  let salt = "";
  try {
    salt = String(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT).private_key || "").slice(-64);
  } catch {
    salt = String(env.FIREBASE_PROJECT_ID || "");
  }
  return (await sha(`resv:${salt}:${ip}`)).slice(0, 24);
}

// ---------------------------------------------------------------------------------------------------
// Public routes

export async function handlePublicBooking(
  db: Firestore,
  env: Env,
  o: { pageId: string; rest: string; method: string; body: any; ip: string; lang: string; viewerUid: string | null; now: number; ctx?: { waitUntil(p: Promise<unknown>): void } },
): Promise<Reply> {
  const page = await livePage(db, o.pageId);
  if (!page) return no(GONE, 404, "gone");
  const st = settingsOf(page.data);
  const ownerUid = String(page.data.owner_uid);
  const lang: RLang = isRLang(o.lang) ? o.lang : "en";

  if (o.method === "GET" && !o.rest) return ok(publicOut(page, o.viewerUid === ownerUid));
  if (o.method !== "POST") return no("Not found", 404);

  // ---- new drop-off request ----
  if (o.rest === "/request") {
    if (String(o.body?.website || "")) return ok({ id: "x", key: "x", ignored: true }); // honeypot: bots get a fake OK
    if (!st.open) return no("This page isn't taking new requests right now.", 409, "closed");
    if (st.one_at_a_time && activeCount(page) > 0) return no("Fully booked right now — please check back soon.", 409, "busy");
    const form = cleanDropoff(o.body, st, o.now);
    if ("error" in form) return no(form.error, 400, form.code);
    const pro = (await readPro(db, ownerUid)).pro;
    const lim = limitsFor(pro);
    const open = await db.query(pagePath(o.pageId), "requests", {
      where: { field: "open", equals: true },
      select: ["email", "status", "name", "phone", "device", "service_id", "issue", "specs", "created_at", "dup_mail_at", "key", "lang"],
      limit: lim.openRequests + 1,
    });
    // 🧬 too similar to a request that's still open → don't save a second one
    const dup = findDuplicate(form, open.map(dupCandidate), o.now);
    if (dup) {
      const gateDup = await countSubmit(db, env, page, o.ip, o.now, false); // still counts against the IP limit (no free probing)
      if (gateDup) return gateDup;
      const prev = open.find((d) => d.id === dup.id)!;
      const emailed = normEmail(form.email) === normEmail(String(prev.data.email || "")) ? await mailLinkAgain(db, env, o.pageId, st, prev, o.now) : false;
      return {
        status: 409,
        body: { error: "You already have a request in for this — no need to send it again.", code: "duplicate", existing: dup.id, emailed },
      };
    }
    if (open.length >= lim.openRequests) return no("This page has too many open requests right now. Please try again later.", 429, "full");
    if (open.filter((d) => normEmail(String(d.data.email || "")) === normEmail(form.email)).length >= RESV_LIMITS.perEmailOpen)
      return no("You already have open requests here. Wait for the owner to answer them first.", 429, "email_limit");
    const gate = await countSubmit(db, env, page, o.ip, o.now, true);
    if (gate) return gate;
    const svc = st.menu.find((m) => m.id === form.service_id)!;
    const id = db.newId();
    const key = randomId(32);
    await db.commit([
      {
        update: {
          name: db.docName(reqPath(o.pageId, id)),
          fields: toFields({
            ...form,
            times: form.times as any,
            service_name: svc.name,
            service_price: svc.price,
            status: "pending",
            open: true,
            key,
            lang,
            time: null,
            message: "",
            pickup: null,
          }),
        },
        currentDocument: { exists: false },
        updateTransforms: [serverTime("created_at"), serverTime("updated_at")],
      },
    ]);
    const saved = await db.get(reqPath(o.pageId, id)).catch(() => null);
    if (saved) schedule(o.ctx, notifyOwner(env, db, o.pageId, page, saved, "dropoff"));
    if (saved) schedule(o.ctx, raiseAgentEvents(db, env, ownerUid, [reservationEvent(saved, "dropoff")], { source: "customer", now: o.now, ctx: o.ctx })); // ⚡ agents may suggest a time (never approve)
    return ok({ id, key });
  }

  // ---- the customer's own request ----
  const m = o.rest.match(/^\/req\/([A-Za-z0-9]{12,40})\/(view|pickup|cancel)$/);
  if (!m || !RESV_REQ_RE.test(m[1])) return no("Not found", 404);
  const k = String(o.body?.k || "");
  if (!RESV_KEY_RE.test(k)) return no("This link doesn't work.", 404, "link");
  const doc = await db.get(reqPath(o.pageId, m[1])).catch(() => null);
  if (!doc || !sameKey(String(doc.data.key || ""), k)) return no("This link doesn't work.", 404, "link");
  const status = String(doc.data.status || "pending");

  if (m[2] === "view") return ok(customerOut(doc, st.title));

  if (m[2] === "cancel") {
    if (status !== "pending") return no("Only a request that's still waiting can be cancelled here.", 409, "state");
    await db.commit([
      { update: { name: doc.name, fields: toFields({ status: "cancelled", open: false, closed_at: new Date(o.now) }) }, updateMask: { fieldPaths: ["status", "open", "closed_at"] }, currentDocument: { updateTime: doc.updateTime }, updateTransforms: [serverTime("updated_at")] },
    ]).catch(() => null);
    const fresh = await db.get(doc.name.split("/documents/")[1]).catch(() => null);
    return ok(customerOut(fresh || doc, st.title));
  }

  // pick-up
  if (status !== "done" && status !== "pickup_requested") return no("You can request a pick-up time once the owner says it's ready.", 409, "state");
  const p = cleanPickup(o.body, o.now);
  if ("error" in p) return no(p.error, 400, p.code);
  if (status === "pickup_requested" && samePickup(doc.data.pickup, p))
    return { status: 409, body: { error: "You already asked for a pick-up at these times — the owner will answer soon.", code: "duplicate", existing: doc.id, emailed: false } };
  const gate = await countSubmit(db, env, page, o.ip, o.now, false);
  if (gate) return gate;
  try {
    await db.commit([
      {
        update: { name: doc.name, fields: toFields({ status: "pickup_requested", pickup: { times: p.times as any, tz: p.tz, note: p.note, requested_at: new Date(o.now).toISOString(), time: null } }) },
        updateMask: { fieldPaths: ["status", "pickup"] },
        currentDocument: { updateTime: doc.updateTime },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
  } catch {
    return no("Something changed — please reload the page.", 409, "state");
  }
  const fresh = await db.get(reqPath(o.pageId, m[1])).catch(() => null);
  if (fresh) schedule(o.ctx, notifyOwner(env, db, o.pageId, page, fresh, "pickup"));
  if (fresh) schedule(o.ctx, raiseAgentEvents(db, env, ownerUid, [reservationEvent(fresh, "pickup")], { source: "customer", now: o.now, ctx: o.ctx }));
  return ok(customerOut(fresh || doc, st.title));
}

function schedule(ctx: { waitUntil(p: Promise<unknown>): void } | undefined, p: Promise<unknown>) {
  const safe = p.catch((e) => console.error("reservations notify failed", String(e).slice(0, 160)));
  if (ctx) ctx.waitUntil(safe);
}

function dupCandidate(d: Doc): DupCandidate {
  const x = d.data;
  return {
    id: d.id,
    status: String(x.status || "pending"),
    name: String(x.name || ""),
    email: String(x.email || ""),
    phone: String(x.phone || ""),
    device: String(x.device || ""),
    service_id: String(x.service_id || ""),
    issue: String(x.issue || ""),
    specs: String(x.specs || ""),
    created_at: x.created_at ? String(x.created_at) : null,
  };
}

/** Duplicate from the SAME email → send that email its private link again (once a day per request).
 * The link is never put in the API answer: knowing someone's email + problem must not open their request. */
async function mailLinkAgain(db: Firestore, env: Env, pageId: string, st: ResvPageSettings, prev: Doc, now: number): Promise<boolean> {
  const last = Date.parse(String(prev.data.dup_mail_at || ""));
  if (Number.isFinite(last) && now - last < RESV_LIMITS.dup.linkMailHours * 3600_000) return false;
  const to = String(prev.data.email || "");
  const key = String(prev.data.key || "");
  if (!to || !key) return false;
  const gday = mailDay(now);
  const g = await db.get(mailCounterPath(gday), ["sent"]).catch(() => null);
  if (Number(g?.data?.sent || 0) >= AUTOMATION_LIMITS.emailsPerDayTotal) return false;
  const lang: RLang = isRLang(prev.data.lang) ? prev.data.lang : "en";
  const link = requestUrl(appUrl(env), pageId, prev.id, key);
  const text = [s(lang, "hi", { name: String(prev.data.name || "") }), "", s(lang, "linkAgain"), link, "", "— " + s(lang, "footerAuto", { title: st.title })].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#111">${text
    .split("\n")
    .map((l) => (/^https?:\/\//.test(l) ? `<p><a href="${escAttr(l)}">${escHtml(l)}</a></p>` : l ? `<p style="margin:0 0 6px">${escHtml(l)}</p>` : "<br>"))
    .join("")}</div>`;
  try {
    await resvMailer.send(env, to, s(lang, "subjLinkAgain", { title: st.title }).slice(0, 150), text, html, {});
  } catch {
    return false;
  }
  await db
    .commit([
      { update: { name: prev.name, fields: toFields({ dup_mail_at: new Date(now).toISOString() }) }, updateMask: { fieldPaths: ["dup_mail_at"] } },
      { update: { name: db.docName(mailCounterPath(gday)), fields: toFields({ day: gday }) }, updateMask: { fieldPaths: ["day"] }, updateTransforms: [{ fieldPath: "sent", increment: { integerValue: "1" } }] },
    ])
    .catch(() => {});
  return true;
}

/** Per-page counters on the page doc (UTC day): drop-offs per page, submissions per hashed IP. */
async function countSubmit(db: Firestore, env: Env, page: Doc, ip: string, now: number, dropoff: boolean): Promise<Reply | null> {
  const day = new Date(now).toISOString().slice(0, 10);
  const h = await ipHash(env, ip || "none");
  let doc: Doc | null = page;
  for (let attempt = 0; attempt < 3 && doc; attempt++) {
    const same = doc.data.rate_day === day;
    const n = same ? Number(doc.data.rate_n || 0) : 0;
    const ips: Record<string, number> = same && doc.data.rate_ips && typeof doc.data.rate_ips === "object" ? { ...doc.data.rate_ips } : {};
    if ((ips[h] || 0) >= RESV_LIMITS.perIpPerDay) return no("Too many requests from here today. Please try again tomorrow.", 429, "rate");
    if (dropoff && n >= RESV_LIMITS.perPagePerDay) return no("This page has had a lot of requests today. Please try again tomorrow.", 429, "rate");
    ips[h] = (ips[h] || 0) + 1;
    // keep the map small: at most 200 hashed IPs a day (older days are dropped above)
    const keys = Object.keys(ips);
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete ips[k];
    try {
      await db.commit([
        { update: { name: doc.name, fields: toFields({ rate_day: day, rate_n: n + (dropoff ? 1 : 0), rate_ips: ips }) }, updateMask: { fieldPaths: ["rate_day", "rate_n", "rate_ips"] }, currentDocument: { updateTime: doc.updateTime } },
      ]);
      return null;
    } catch {
      doc = await db.get(doc.name.split("/documents/")[1]).catch(() => null);
    }
  }
  return no("Busy — please try again.", 503, "busy_retry");
}

// ---------------------------------------------------------------------------------------------------
// Owner routes

interface Owner {
  uid: string;
  email: string;
  name: string;
}

export async function handleReservations(db: Firestore, env: Env, user: Owner, method: string, sub: string, body: any, lang: string, now = Date.now()): Promise<Reply> {
  const account = await db.get(`users/${user.uid}`, ["resv_page", "msg_tg_chat", "resv_mail_day", "resv_mail_n", "ui_language"]).catch(() => null);
  const pageId = String(account?.data?.resv_page || "");
  const page = pageId && RESV_PAGE_RE.test(pageId) ? await db.get(pagePath(pageId)).catch(() => null) : null;
  const mine = page && String(page.data.owner_uid) === user.uid ? page : null;
  const pro = (await readPro(db, user.uid)).pro;
  const lim = limitsFor(pro);
  const day = new Date(now).toISOString().slice(0, 10);
  const mailsUsed = account?.data?.resv_mail_day === day ? Number(account?.data?.resv_mail_n || 0) : 0;

  if (method === "GET" && !sub) {
    let requests: ResvRequest[] = [];
    if (mine) {
      const docs = await db.query(pagePath(mine.id), "requests", { orderBy: [{ field: "created_at", direction: "DESCENDING" }], limit: 200 });
      // tidy: closed jobs older than keepClosedDays are deleted (at most 20 per visit)
      const cutoff = now - RESV_LIMITS.keepClosedDays * 86400_000;
      const old = docs.filter((d) => isClosed(String(d.data.status)) && Date.parse(String(d.data.closed_at || d.data.updated_at || "")) < cutoff).slice(0, 20);
      if (old.length) await db.commit(old.map((d) => ({ delete: d.name }))).catch(() => {});
      requests = docs.filter((d) => !old.includes(d)).map(requestOut);
    }
    return ok({
      page: mine ? { id: mine.id, settings: settingsOf(mine.data), active: activeCount(mine) } : null,
      requests,
      limits: lim,
      pro,
      telegram: Boolean(account?.data?.msg_tg_chat) && telegramReady(env),
      emailsLeft: Math.max(0, RESV_LIMITS.emailsPerOwnerPerDay - mailsUsed),
    });
  }

  if (sub === "/page" && method === "PUT") {
    const st = cleanSettings(body?.settings ?? body, lim.menuItems, mine ? settingsOf(mine.data) : DEFAULT_SETTINGS);
    if (typeof st === "string") return no(st, 400, "settings");
    if (mine) {
      await db.commit([{ update: { name: mine.name, fields: toFields({ ...st, menu: st.menu as any }) }, updateMask: { fieldPaths: Object.keys(st) }, updateTransforms: [serverTime("updated_at")] }]);
      const fresh = await db.get(pagePath(mine.id));
      return ok({ page: { id: mine.id, settings: settingsOf(fresh?.data), active: fresh ? activeCount(fresh) : 0 } });
    }
    const id = randomId(24);
    await db.commit([
      { update: { name: db.docName(pagePath(id)), fields: toFields({ ...st, menu: st.menu as any, owner_uid: user.uid, active_n: 0 }) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at"), serverTime("updated_at")] },
      { update: { name: db.docName(`users/${user.uid}`), fields: toFields({ resv_page: id }) }, updateMask: { fieldPaths: ["resv_page"] } },
    ]);
    return ok({ page: { id, settings: st, active: 0 } });
  }

  if (sub === "/page" && method === "DELETE") {
    if (mine) {
      for (let round = 0; round < 5; round++) {
        const docs = await db.query(pagePath(mine.id), "requests", { select: ["status"], limit: 300 });
        if (!docs.length) break;
        await db.commit(docs.map((d) => ({ delete: d.name })));
      }
      await db.commit([{ delete: mine.name }]);
    }
    await db.commit([{ update: { name: db.docName(`users/${user.uid}`), fields: toFields({ resv_page: null }) }, updateMask: { fieldPaths: ["resv_page"] } }]);
    return ok({ deleted: true });
  }

  const rm = sub.match(/^\/requests\/([A-Za-z0-9]{12,40})$/);
  if (rm) {
    if (!mine) return no("Turn on Reservations first.", 404, "no_page");
    const doc = await db.get(reqPath(mine.id, rm[1])).catch(() => null);
    if (!doc) return no("That request no longer exists.", 404, "gone_req");
    if (method === "DELETE") {
      const writes: any[] = [{ delete: doc.name }];
      if (isActive(String(doc.data.status))) writes.push(activeDelta(db, mine, -1));
      await db.commit(writes);
      return ok({ deleted: true });
    }
    if (method === "POST") {
      const ownerLang: RLang = isRLang(account?.data?.ui_language) ? account!.data.ui_language : isRLang(lang) ? (lang as RLang) : "en";
      const r = await applyAction(db, env, { owner: user, page: mine, doc, body: body || {}, now, ownerLang, mailsUsed, origin: appUrl(env) });
      return r;
    }
  }
  return no("Not found", 404);
}

const activeDelta = (db: Firestore, page: Doc, d: number) => ({
  update: { name: page.name, fields: {} },
  updateMask: { fieldPaths: [] },
  updateTransforms: [{ fieldPath: "active_n", increment: { integerValue: String(d) } }],
});

const ACTIONS: Record<string, { from: ResvStatus[]; to: ResvStatus }> = {
  approve: { from: ["pending"], to: "approved" },
  decline: { from: ["pending"], to: "declined" },
  start: { from: ["approved"], to: "in_progress" },
  done: { from: ["approved", "in_progress"], to: "done" },
  pickup_approve: { from: ["pickup_requested"], to: "pickup_approved" },
  pickup_decline: { from: ["pickup_requested"], to: "done" },
  picked_up: { from: ["in_progress", "done", "pickup_requested", "pickup_approved"], to: "picked_up" },
  cancel: { from: ["pending", "approved", "in_progress", "done", "pickup_requested", "pickup_approved"], to: "cancelled" },
};
/** Actions that email the customer unless the owner turns it off (cancel is opt-in). */
const MAIL_DEFAULT: Record<string, boolean> = { approve: true, decline: true, done: true, pickup_approve: true, pickup_decline: true, cancel: false, start: false, picked_up: false };

/** One owner action on one request (shared by the app and the Telegram buttons). */
export async function applyAction(
  db: Firestore,
  env: Env,
  o: { owner: Owner; page: Doc; doc: Doc; body: any; now: number; ownerLang: RLang; mailsUsed: number; origin: string },
): Promise<Reply> {
  const action = String(o.body.action || "");
  const rule = ACTIONS[action];
  if (!rule) return no("Unknown action.", 400, "action");
  const cur = String(o.doc.data.status || "pending") as ResvStatus;
  if (!rule.from.includes(cur)) return no("That request has moved on — reload to see where it is.", 409, "state");
  const st = settingsOf(o.page.data);
  const req = requestOut(o.doc);
  const message = String(o.body.message ?? "").replace(/\r\n?/g, "\n").trim().slice(0, TEXT_MAX.message);

  // one PC at a time: approving a new job while another holds the slot
  if (action === "approve" && st.one_at_a_time && activeCount(o.page) > 0) return no("You already have a job in progress (one at a time). Finish it first, or turn that option off.", 409, "busy");

  // the chosen time (drop-off: required for meetups; pick-up: always)
  let time: string | null = null;
  if (action === "approve" || action === "pickup_approve") {
    const raw = o.body.time;
    if (raw) {
      const ms = Date.parse(String(raw));
      if (!Number.isFinite(ms) || ms < o.now - 3600_000 || ms > o.now + 366 * 86400_000) return no("Pick a time in the next year.", 400, "times");
      time = new Date(ms).toISOString();
    }
    const needs = action === "pickup_approve" || req.transport === "meetup";
    if (needs && !time) return no("Pick a time first.", 400, "times");
  }

  // 📍 meetups happen at an agreed spot that isn't the owner's home (Max, 26 Dec) — the owner types it when approving
  const place = String(o.body.place ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX.spot);
  const meetupNow = (action === "approve" && req.transport === "meetup") || action === "pickup_approve";
  const fields: Record<string, any> = { status: rule.to, open: !CLOSED.includes(rule.to) };
  if (action === "approve" && meetupNow) fields.place = place || req.spot || "";
  if (message || "message" in o.body) fields.message = message;
  if (action === "approve") fields.time = time;
  if (action === "pickup_approve") fields.pickup = { ...(req.pickup || { times: [], tz: req.tz, note: "" }), time, place: place || req.place || "" } as any;
  if (action === "pickup_decline") fields.pickup = null;
  if (CLOSED.includes(rule.to)) fields.closed_at = new Date(o.now);

  const writes: any[] = [
    { update: { name: o.doc.name, fields: toFields(fields) }, updateMask: { fieldPaths: Object.keys(fields) }, currentDocument: { updateTime: o.doc.updateTime }, updateTransforms: [serverTime("updated_at")] },
  ];
  const wasActive = isActive(cur);
  const nowActive = isActive(rule.to);
  if (wasActive !== nowActive) writes.push(activeDelta(db, o.page, nowActive ? 1 : -1));
  try {
    await db.commit(writes);
  } catch {
    return no("That request has moved on — reload to see where it is.", 409, "state");
  }

  // 📅 Rosen Calendar (on by default when there's a time)
  let eventId: string | null = null;
  if (time && o.body.calendar !== false) {
    const start = new Date(time);
    const end = new Date(start.getTime() + RESV_LIMITS.slotMinutes * 60_000);
    const title = s(o.ownerLang, action === "approve" ? "calDrop" : "calPick", { name: req.name.slice(0, 40), service: req.service_name.slice(0, 40) }).slice(0, 120);
    const ev = await createEvent(db, o.owner.uid, { title, start: start.toISOString(), end: end.toISOString(), notes: s(o.ownerLang, "calNotes"), color: action === "approve" ? "blue" : "green" }).catch(() => null);
    if (ev && ev.ok) eventId = String(ev.data.id || "");
  }

  // 📧 the customer
  const wantMail = typeof o.body.email === "boolean" ? o.body.email : MAIL_DEFAULT[action];
  let mail: "sent" | "off" | "cap" | "failed" = "off";
  const fresh = (await db.get(o.doc.name.split("/documents/")[1]).catch(() => null)) || o.doc;
  const link = requestUrl(o.origin, o.page.id, o.doc.id, String(o.doc.data.key || ""));
  if (wantMail) mail = await mailCustomer(db, env, { action, owner: o.owner, page: st, req: requestOut(fresh), link, lang: isRLang(o.doc.data.lang) ? o.doc.data.lang : "en", mailsUsed: o.mailsUsed, now: o.now });
  // a copy-ready message for the owner to send themselves (Max's "I message the user")
  const copyText = customerText(action, st, requestOut(fresh), link, isRLang(o.doc.data.lang) ? o.doc.data.lang : "en");
  return ok({ request: requestOut(fresh), event_id: eventId, mail, copy: copyText });
}

function customerText(action: string, st: ResvPageSettings, req: ResvRequest, link: string, lang: RLang): string {
  const service = req.service_name;
  const when = (iso: string | null | undefined, tz: string) => fmtTime(iso, tz, lang === "en" ? "en-GB" : `${lang}-${lang.toUpperCase()}`);
  let main = "";
  if (action === "approve") main = req.transport === "shipping" ? s(lang, "approvedShip", { service }) : s(lang, "approvedAt", { service, time: when(req.time, req.tz) });
  else if (action === "decline") main = s(lang, "declined", { service });
  else if (action === "done") main = `${s(lang, "done", { service })}\n${link}`;
  else if (action === "pickup_approve") main = s(lang, "pickupAt", { time: when(req.pickup?.time, req.pickup?.tz || req.tz) });
  else if (action === "pickup_decline") main = `${s(lang, "pickupDeclined")}\n${link}`;
  else if (action === "cancel") main = s(lang, "cancelled", { service });
  else return "";
  const spot = action === "approve" && req.transport === "meetup" ? req.place : action === "pickup_approve" ? req.pickup?.place || "" : null;
  if (spot !== null) main += "\n" + (spot ? s(lang, "placeLine", { place: spot }) : s(lang, "placeTbd"));
  const parts = [s(lang, "hi", { name: req.name }), "", main];
  if (req.message) parts.push("", s(lang, "noteFrom", { title: st.title }), req.message);
  if (action !== "done" && action !== "pickup_decline") parts.push("", s(lang, "statusLink"), link);
  return parts.join("\n");
}

async function mailCustomer(
  db: Firestore,
  env: Env,
  o: { action: string; owner: Owner; page: ResvPageSettings; req: ResvRequest; link: string; lang: RLang; mailsUsed: number; now: number },
): Promise<"sent" | "cap" | "failed" | "off"> {
  const subjKey: Partial<Record<string, SKey>> = { approve: "subjApproved", decline: "subjDeclined", done: "subjDone", pickup_approve: "subjPickup", pickup_decline: "subjDone", cancel: "subjCancelled" };
  const sk = subjKey[o.action];
  if (!sk) return "off";
  if (o.mailsUsed >= RESV_LIMITS.emailsPerOwnerPerDay) return "cap";
  const gday = mailDay(o.now);
  try {
    const g = await db.get(mailCounterPath(gday), ["sent"]);
    if (Number(g?.data?.sent || 0) >= AUTOMATION_LIMITS.emailsPerDayTotal) return "cap";
  } catch {
    return "failed";
  }
  const text = customerText(o.action, o.page, o.req, o.link, o.lang) + "\n\n— " + s(o.lang, o.page.reply_to_me ? "footerReply" : "footerAuto", { title: o.page.title });
  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111">` +
    text
      .split("\n")
      .map((l) => (/^https?:\/\//.test(l) ? `<p><a href="${escAttr(l)}">${escHtml(l)}</a></p>` : l ? `<p style="margin:0 0 6px">${escHtml(l)}</p>` : "<br>"))
      .join("") +
    `</div>`;
  try {
    await resvMailer.send(env, o.req.email, s(o.lang, sk, { title: o.page.title }).slice(0, 150), text, html, o.page.reply_to_me && o.owner.email ? { replyTo: o.owner.email } : {});
  } catch (err) {
    console.error("reservation email failed", String(err).slice(0, 120));
    return "failed";
  }
  const day = new Date(o.now).toISOString().slice(0, 10);
  await db
    .commit([
      { update: { name: db.docName(`users/${o.owner.uid}`), fields: toFields({ resv_mail_day: day, resv_mail_n: o.mailsUsed + 1 }) }, updateMask: { fieldPaths: ["resv_mail_day", "resv_mail_n"] } },
      { update: { name: db.docName(mailCounterPath(gday)), fields: toFields({ day: gday }) }, updateMask: { fieldPaths: ["day"] }, updateTransforms: [{ fieldPath: "sent", increment: { integerValue: "1" } }] },
    ])
    .catch(() => {});
  return "sent";
}

// ---------------------------------------------------------------------------------------------------
// Telegram

function tgRequestHtml(lang: RLang, title: string, req: ResvRequest, kind: "dropoff" | "pickup"): string {
  const lines: string[] = [`<b>${escHtml(s(lang, kind === "dropoff" ? "tgNewDrop" : "tgNewPick"))}</b> · ${escHtml(title)}`, ""];
  lines.push(`👤 ${escHtml(req.name)}`);
  lines.push(`${req.device === "laptop" ? "💻" : "🖥️"} ${escHtml(s(lang, req.device === "laptop" ? "tgLaptop" : "tgComputer"))} · ${escHtml(req.service_name)}${req.service_price ? ` (${escHtml(req.service_price)})` : ""}`);
  if (kind === "dropoff") {
    lines.push(`🚚 ${escHtml(s(lang, req.transport === "shipping" ? "tgShipping" : "tgMeetup"))}${req.transport === "meetup" && req.spot ? ` · 📍 ${escHtml(req.spot)}` : ""}`);
    if (req.times.length) lines.push(`🕒 ${escHtml(s(lang, "tgTimes"))} ${req.times.map((t, i) => `${i + 1}) ${escHtml(fmtTime(t, req.tz))}`).join("  ")}`);
    lines.push("", `📝 ${escHtml(req.issue.slice(0, 400))}${req.issue.length > 400 ? "…" : ""}`);
  } else if (req.pickup) {
    lines.push(`🕒 ${escHtml(s(lang, "tgTimes"))} ${req.pickup.times.map((t, i) => `${i + 1}) ${escHtml(fmtTime(t, req.pickup!.tz))}`).join("  ")}`);
    if (req.pickup.note) lines.push("", `📝 ${escHtml(req.pickup.note.slice(0, 300))}`);
  }
  return lines.join("\n").slice(0, 3800);
}

function tgKeyboard(lang: RLang, pageId: string, req: ResvRequest, kind: "dropoff" | "pickup", url: string) {
  const timed = kind === "pickup" || req.transport === "meetup";
  return {
    inline_keyboard: [
      [
        { text: s(lang, timed ? "tgApproveFirst" : "tgApprove"), callback_data: resvCallback("a", pageId, req.id) },
        { text: s(lang, "tgDecline"), callback_data: resvCallback("d", pageId, req.id) },
      ],
      [{ text: s(lang, "tgOpen"), url }],
    ],
  };
}

/** New drop-off / pick-up → the owner's linked Telegram chat (if any). Never throws. */
export async function notifyOwner(env: Env, db: Firestore, pageId: string, page: Doc, reqDoc: Doc, kind: "dropoff" | "pickup"): Promise<boolean> {
  if (!telegramReady(env)) return false;
  const owner = await db.get(`users/${page.data.owner_uid}`, ["msg_tg_chat", "ui_language"]).catch(() => null);
  const chat = String(owner?.data?.msg_tg_chat || "");
  if (!chat) return false;
  const lang: RLang = isRLang(owner?.data?.ui_language) ? owner!.data.ui_language : "en";
  const req = requestOut(reqDoc);
  const r = await tgCall(env, "sendMessage", {
    chat_id: chat,
    text: tgRequestHtml(lang, settingsOf(page.data).title, req, kind),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: tgKeyboard(lang, pageId, req, kind, appUrl(env)),
  });
  return r.status === 200 && Boolean(r.data?.ok);
}

/** A tap on ✅ / ❌ under a reservation message. Returns the answerCallbackQuery call (or null). */
export async function handleResvCallback(env: Env, db: Firestore, cb: any, now = Date.now()): Promise<Record<string, any> | null> {
  const parsed = parseResvCallback(cb?.data);
  const chatId = String(cb?.message?.chat?.id ?? "");
  const answer = (text: string) => ({ method: "answerCallbackQuery", callback_query_id: String(cb?.id || ""), text: text.slice(0, 190) });
  if (!cb?.id) return null;
  if (!parsed || cb?.message?.chat?.type !== "private" || !/^-?\d{1,20}$/.test(chatId) || String(cb?.from?.id ?? "") !== chatId) return answer(s("en", "tgExpired"));
  const page = await livePage(db, parsed.pageId);
  if (!page) return answer(s("en", "tgExpired"));
  const ownerUid = String(page.data.owner_uid);
  const account = await db.get(`users/${ownerUid}`, ["msg_tg_chat", "ui_language", "resv_page", "resv_mail_day", "resv_mail_n", "email"]).catch(() => null);
  const lang: RLang = isRLang(account?.data?.ui_language) ? account!.data.ui_language : "en";
  // bound to the owner: the tapping chat must still be the page owner's linked chat
  if (!account || String(account.data.msg_tg_chat || "") !== chatId || String(account.data.resv_page || "") !== parsed.pageId) return answer(s(lang, "tgExpired"));
  const doc = await db.get(reqPath(parsed.pageId, parsed.reqId)).catch(() => null);
  if (!doc) return answer(s(lang, "tgExpired"));
  const req = requestOut(doc);
  let action = "";
  let time: string | null = null;
  if (req.status === "pending") {
    action = parsed.action === "a" ? "approve" : "decline";
    if (action === "approve" && req.transport === "meetup") time = req.times[0] || null;
  } else if (req.status === "pickup_requested") {
    action = parsed.action === "a" ? "pickup_approve" : "pickup_decline";
    if (action === "pickup_approve") time = req.pickup?.times[0] || null;
  } else return answer(s(lang, "tgExpired"));
  const day = new Date(now).toISOString().slice(0, 10);
  const mailsUsed = account.data.resv_mail_day === day ? Number(account.data.resv_mail_n || 0) : 0;
  const r = await applyAction(db, env, {
    owner: { uid: ownerUid, email: "", name: "" },
    page,
    doc,
    body: { action, ...(time ? { time } : {}) },
    now,
    ownerLang: lang,
    mailsUsed,
    origin: appUrl(env),
  });
  const body: any = r.body;
  if (r.status !== 200) return answer(body?.code === "busy" ? s(lang, "tgBusy") : s(lang, "tgExpired"));
  const done = s(lang, parsed.action === "a" ? "tgDoneApproved" : "tgDoneDeclined") + (body.mail === "sent" ? ` · ${s(lang, "tgEmailed")}` : "");
  const original = tgRequestHtml(lang, settingsOf(page.data).title, req, req.status === "pickup_requested" ? "pickup" : "dropoff");
  await tgCall(env, "editMessageText", {
    chat_id: chatId,
    message_id: Number(cb.message.message_id) || 0,
    text: `${original}\n\n<b>${escHtml(done)}</b>`.slice(0, 4096),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: s(lang, "tgOpen"), url: appUrl(env) }]] },
  });
  return answer(done);
}

export const _test = { settingsOf, requestOut, customerText, ipHash, ACTIONS, cleanTz, ACTIVE };
