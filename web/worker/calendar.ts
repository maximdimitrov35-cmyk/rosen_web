// Google-Calendar extras on the Worker (15 Dec 2026): guests/invites with RSVP,
// invite/update/cancel/reminder emails, free/busy, and multiple calendars.
//
// Storage (no Google sync, no new services — Firestore + the existing Gmail SMTP sender):
//   users/{uid}/calendar_events/{id}   the organizer's one copy (guests + RSVPs live on it)
//   calendar_invites/{ownerUid}_{eventId}
//       { owner_uid, owner_email, owner_name, event_id, members: [guest uids], guests, token_hashes, sequence }
//       "Invited to" = members array-contains uid (automatic index, same pattern as note_shares).
//   calendar_reminders/{key}  { due_at, kind: "email"|"refresh", event_key, owner_uid, event_id, to, ... }
//       The existing 15-minute cron sends due email reminders; a "refresh" doc rebuilds the
//       horizon for long series. Popup reminders never leave the browser.
//   users/{uid}/calendars/{id}  the user's calendars ("primary" is created on first read).
//
// Mail safety: invites go to arbitrary emails from the shared rosen.ai.noreply@gmail.com,
// so calendar mail has its own caps inside Gmail's ~500/day: 50/day per sender and
// 100/day for the whole app (automation mail caps itself at 300, sign-in codes keep the rest).
// Hitting a cap never blocks saving the event — the reply just says the mail didn't go out.
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import { createEvent, deleteAllEvents, deleteEvent, eventOut, listEvents, updateEvent, COLORS } from "./planner";
import { syncExamAfterDelete, syncExamAfterUpdate } from "./studyplan"; // 📚 Phase 3: 📝 Test ↔ deck exam date
import { findUserByEmail } from "./accounts";
import { sendMailHtml } from "./mail";
import { appUrl } from "./automail";
import {
  buildIcs,
  guestsOut,
  isEmail,
  normEmail,
  occurrenceStarts,
  reminderDueMs,
  validTz,
  zonedParts,
  CAL_LIMITS,
  type EventGuest,
  type GuestStatus,
} from "../src/calendarExtras";

export const INVITES = "calendar_invites";
export const REMINDER_DOCS = "calendar_reminders";
export const CAL_MAIL = { perUserPerDay: 50, perDayTotal: 100 } as const;
const REMINDER_HORIZON_DAYS = 370;
const MAX_REMINDER_DOCS = 240;

export interface CalUser {
  uid: string;
  email: string;
  name: string;
}
type Result = { ok: true; data: any; mail?: MailReport } | { ok: false; status: number; message: string };
const bad = (message: string, status = 400): Result => ({ ok: false, status, message });
export interface MailReport {
  sent: number;
  failed: number;
  capped: boolean;
}
type Mailer = typeof sendMailHtml;
export type BLang = "en" | "bg" | "fr" | "ru";
const langOf = (v: unknown): BLang => (v === "bg" || v === "fr" || v === "ru" ? v : "en");
const inviteIdOf = (ownerUid: string, eventId: string) => `${ownerUid}_${eventId}`;
const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------------- Email wording (en/bg/fr/ru; bg/fr/ru not native-checked) ----------------
const S = {
  inviteSubject: { en: "Invitation: {title} @ {when}", bg: "Покана: {title} @ {when}", fr: "Invitation : {title} @ {when}", ru: "Приглашение: {title} @ {when}" },
  updateSubject: { en: "Updated invitation: {title} @ {when}", bg: "Променена покана: {title} @ {when}", fr: "Invitation modifiée : {title} @ {when}", ru: "Изменённое приглашение: {title} @ {when}" },
  cancelSubject: { en: "Canceled event: {title} @ {when}", bg: "Отменено събитие: {title} @ {when}", fr: "Événement annulé : {title} @ {when}", ru: "Отменённое событие: {title} @ {when}" },
  reminderSubject: { en: "Reminder: {title} @ {when}", bg: "Напомняне: {title} @ {when}", fr: "Rappel : {title} @ {when}", ru: "Напоминание: {title} @ {when}" },
  rsvpSubject: { en: "{who} {answer}: {title}", bg: "{who} {answer}: {title}", fr: "{who} {answer} : {title}", ru: "{who} {answer}: {title}" },
  invitedYou: { en: "{who} invited you to an event in Rosen Calendar.", bg: "{who} те покани на събитие в Rosen Calendar.", fr: "{who} t'a invité à un événement dans Rosen Calendar.", ru: "{who} пригласил(а) тебя на событие в Rosen Calendar." },
  updatedEvent: { en: "{who} changed this event.", bg: "{who} промени това събитие.", fr: "{who} a modifié cet événement.", ru: "{who} изменил(а) это событие." },
  canceledEvent: { en: "{who} canceled this event.", bg: "{who} отмени това събитие.", fr: "{who} a annulé cet événement.", ru: "{who} отменил(а) это событие." },
  reminderLead: { en: "This event is coming up in Rosen Calendar.", bg: "Това събитие предстои в Rosen Calendar.", fr: "Cet événement approche dans Rosen Calendar.", ru: "Это событие скоро начнётся в Rosen Calendar." },
  when: { en: "When", bg: "Кога", fr: "Quand", ru: "Когда" },
  where: { en: "Where", bg: "Къде", fr: "Où", ru: "Где" },
  join: { en: "Join the meeting", bg: "Влез в срещата", fr: "Rejoindre la réunion", ru: "Присоединиться к встрече" },
  guests: { en: "Guests", bg: "Гости", fr: "Invités", ru: "Гости" },
  organizer: { en: "Organizer", bg: "Организатор", fr: "Organisateur", ru: "Организатор" },
  answer: { en: "Going?", bg: "Ще дойдеш ли?", fr: "Tu viens ?", ru: "Ты придёшь?" },
  yes: { en: "Yes", bg: "Да", fr: "Oui", ru: "Да" },
  no: { en: "No", bg: "Не", fr: "Non", ru: "Нет" },
  maybe: { en: "Maybe", bg: "Може би", fr: "Peut-être", ru: "Может быть" },
  openRosen: { en: "Open Rosen Calendar", bg: "Отвори Rosen Calendar", fr: "Ouvrir Rosen Calendar", ru: "Открыть Rosen Calendar" },
  rsvpHint: {
    en: "Tap Yes, No or Maybe above, or open Rosen Calendar to answer there. The .ics file adds the event to other calendar apps.",
    bg: "Натисни Да, Не или Може би отгоре или отвори Rosen Calendar, за да отговориш там. Файлът .ics добавя събитието в други приложения за календар.",
    fr: "Touche Oui, Non ou Peut-être ci-dessus, ou ouvre Rosen Calendar pour répondre là-bas. Le fichier .ics ajoute l'événement à d'autres applications de calendrier.",
    ru: "Нажми Да, Нет или Может быть выше или открой Rosen Calendar, чтобы ответить там. Файл .ics добавит событие в другие приложения календаря.",
  },
  footer: {
    en: "You're getting this because someone invited you to an event in Rosen Calendar. Reply to this email to reach the organizer.",
    bg: "Получаваш това, защото някой те покани на събитие в Rosen Calendar. Отговори на този имейл, за да се свържеш с организатора.",
    fr: "Tu reçois ceci parce que quelqu'un t'a invité à un événement dans Rosen Calendar. Réponds à cet e-mail pour joindre l'organisateur.",
    ru: "Ты получаешь это письмо, потому что тебя пригласили на событие в Rosen Calendar. Ответь на него, чтобы связаться с организатором.",
  },
  answeredYes: { en: "accepted", bg: "прие", fr: "a accepté", ru: "принял(а)" },
  answeredNo: { en: "declined", bg: "отказа", fr: "a refusé", ru: "отклонил(а)" },
  answeredMaybe: { en: "replied maybe to", bg: "отговори „може би“ на", fr: "a répondu peut-être à", ru: "ответил(а) «может быть» на" },
  allDay: { en: "all day", bg: "цял ден", fr: "toute la journée", ru: "весь день" },
} as const;
const s = (lang: BLang, k: keyof typeof S, vars: Record<string, string> = {}) =>
  (S[k][lang] || S[k].en).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
const LOCALE: Record<BLang, string> = { en: "en-US", bg: "bg-BG", fr: "fr-FR", ru: "ru-RU" };

/** "Wed, Dec 16, 2026, 3:00 PM – 4:00 PM (America/New_York)" in the event's zone. */
export function whenText(ev: any, lang: BLang, occStartMs?: number): string {
  const tz = validTz(ev.timezone) || "UTC";
  const fmt = (ms: number, withTime: boolean) =>
    new Intl.DateTimeFormat(LOCALE[lang], {
      timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric",
      ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
    }).format(new Date(ms));
  if (ev.all_day) {
    const first = occStartMs !== undefined ? zonedParts(new Date(occStartMs), tz).date : ev.start_date;
    const span = Math.max(0, Math.round((Date.parse(ev.end_date || ev.start_date) - Date.parse(ev.start_date)) / 86400000));
    const startMs = Date.parse(`${first}T12:00:00Z`);
    const lastMs = startMs + span * 86400000;
    const dayFmt = (ms: number) =>
      new Intl.DateTimeFormat(LOCALE[lang], { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(ms));
    return `${span ? `${dayFmt(startMs)} – ${dayFmt(lastMs)}` : dayFmt(startMs)} · ${s(lang, "allDay")}`;
  }
  const startMs = occStartMs ?? Date.parse(ev.start);
  const dur = Date.parse(ev.end) - Date.parse(ev.start);
  const sameDay = zonedParts(new Date(startMs), tz).date === zonedParts(new Date(startMs + dur), tz).date;
  const end = sameDay
    ? new Intl.DateTimeFormat(LOCALE[lang], { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(startMs + dur))
    : fmt(startMs + dur, true);
  return `${fmt(startMs, true)} – ${end} (${tz})`;
}

function buildEventEmail(
  kind: "invite" | "update" | "cancel" | "reminder",
  ev: any,
  organizer: { email: string; name: string },
  lang: BLang,
  o: { url: string; rsvpUrl?: string; occStartMs?: number },
) {
  const when = whenText(ev, lang, o.occStartMs);
  const who = organizer.name || organizer.email;
  const subjectKey = { invite: "inviteSubject", update: "updateSubject", cancel: "cancelSubject", reminder: "reminderSubject" }[kind] as keyof typeof S;
  const leadKey = { invite: "invitedYou", update: "updatedEvent", cancel: "canceledEvent", reminder: "reminderLead" }[kind] as keyof typeof S;
  const subject = s(lang, subjectKey, { title: ev.title, when });
  const lines: string[] = [s(lang, leadKey, { who }), "", ev.title, `${s(lang, "when")}: ${when}`];
  if (ev.location) lines.push(`${s(lang, "where")}: ${ev.location}`);
  if (ev.meeting_url) lines.push(`${s(lang, "join")}: ${ev.meeting_url}`);
  lines.push(`${s(lang, "organizer")}: ${who} <${organizer.email}>`);
  const guests: EventGuest[] = ev.guests || [];
  if (guests.length && ev.guest_permissions?.see_guests !== false)
    lines.push(`${s(lang, "guests")}: ${guests.map((g) => g.email + (g.optional ? " (optional)" : "")).join(", ")}`);
  if (ev.notes) lines.push("", ev.notes);
  const rsvpLinks = o.rsvpUrl
    ? (["accepted", "declined", "tentative"] as const).map((st) => ({
        st,
        label: s(lang, st === "accepted" ? "yes" : st === "declined" ? "no" : "maybe"),
        url: `${o.rsvpUrl}&a=${st}`,
      }))
    : [];
  if (rsvpLinks.length) lines.push("", `${s(lang, "answer")} ${rsvpLinks.map((r) => `${r.label}: ${r.url}`).join("  ·  ")}`, s(lang, "rsvpHint"));
  lines.push("", `${s(lang, "openRosen")}: ${o.url}`, "", "—", s(lang, "footer"));
  const text = lines.join("\n");
  const row = (label: string, value: string) =>
    `<p style="margin:0 0 6px"><strong>${esc(label)}:</strong> ${value}</p>`;
  const html =
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(subject)}</title></head>` +
    `<body style="margin:0;padding:0;background:#f4f4f7"><div style="max-width:600px;margin:0 auto;padding:20px;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d1d24;background:#ffffff">` +
    `<p style="margin:0 0 12px">${esc(s(lang, leadKey, { who }))}</p>` +
    `<h2 style="margin:0 0 12px;font-size:20px">${esc(ev.title)}</h2>` +
    row(s(lang, "when"), esc(when)) +
    (ev.location ? row(s(lang, "where"), esc(ev.location)) : "") +
    (ev.meeting_url ? row(s(lang, "join"), `<a href="${esc(ev.meeting_url)}">${esc(ev.meeting_url)}</a>`) : "") +
    row(s(lang, "organizer"), `${esc(who)} &lt;${esc(organizer.email)}&gt;`) +
    (guests.length && ev.guest_permissions?.see_guests !== false
      ? row(s(lang, "guests"), esc(guests.map((g) => g.email + (g.optional ? " (optional)" : "")).join(", ")))
      : "") +
    (ev.notes ? `<p style="margin:12px 0;white-space:pre-wrap">${esc(ev.notes)}</p>` : "") +
    (rsvpLinks.length
      ? `<p style="margin:16px 0 6px"><strong>${esc(s(lang, "answer"))}</strong></p><p style="margin:0 0 8px">` +
        rsvpLinks
          .map((r) => `<a href="${esc(r.url)}" style="display:inline-block;margin-right:8px;padding:8px 18px;border:1px solid #ccc;border-radius:999px;text-decoration:none;color:#1d1d24">${esc(r.label)}</a>`)
          .join("") +
        `</p><p style="margin:0 0 12px;font-size:13px;color:#666">${esc(s(lang, "rsvpHint"))}</p>`
      : "") +
    `<p style="margin:16px 0 0"><a href="${esc(o.url)}">${esc(s(lang, "openRosen"))}</a></p>` +
    `<hr style="border:none;border-top:1px solid #ddd;margin:20px 0 12px"><p style="margin:0;font-size:13px;color:#666">${esc(s(lang, "footer"))}</p>` +
    `</div></body></html>`;
  return { subject, text, html };
}

// ---------------- Mail caps ----------------
const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
/** Reserve `count` calendar emails for a sender. False = a cap is hit (send nothing). */
async function reserveMail(db: Firestore, senderUid: string, count: number): Promise<boolean> {
  if (count <= 0) return true;
  const day = utcDay();
  try {
    const [mine, global] = await Promise.all([
      db.get(`users/${senderUid}`, ["cal_mail_day", "cal_mails"]),
      db.get(`calendar_mail/daily_${day}`, ["sent"]),
    ]);
    const myCount = mine?.data.cal_mail_day === day ? Number(mine.data.cal_mails || 0) : 0;
    const globalCount = Number(global?.data.sent || 0);
    if (myCount + count > CAL_MAIL.perUserPerDay || globalCount + count > CAL_MAIL.perDayTotal) return false;
    await db.commit([
      {
        update: { name: db.docName(`users/${senderUid}`), fields: toFields({ cal_mail_day: day, cal_mails: myCount + count }) },
        updateMask: { fieldPaths: ["cal_mail_day", "cal_mails"] },
      },
      {
        update: { name: db.docName(`calendar_mail/daily_${day}`), fields: toFields({ day }) },
        updateMask: { fieldPaths: ["day"] },
        updateTransforms: [{ fieldPath: "sent", increment: { integerValue: String(count) } }],
      },
    ]);
    return true;
  } catch {
    return false; // can't check the caps → don't risk the shared Gmail quota
  }
}

async function langForUid(db: Firestore, uid: string | null, fallback: BLang): Promise<BLang> {
  if (!uid) return fallback;
  const doc = await db.get(`users/${uid}`, ["ui_language"]).catch(() => null);
  return doc?.data.ui_language ? langOf(doc.data.ui_language) : fallback;
}

// ---------------- Guests: resolve accounts, out-of-office, invite doc ----------------
export type Lookup = (env: Env, email: string) => Promise<any | null>;
/** Fill in uid/name for guests who have a Rosen account; auto-decline guests who are out of office then. */
export async function resolveGuests(
  db: Firestore,
  env: Env,
  ev: any,
  lookup: Lookup = findUserByEmail,
): Promise<EventGuest[]> {
  const guests: EventGuest[] = (ev.guests || []).map((g: EventGuest) => ({ ...g }));
  for (const g of guests) {
    if (!g.uid) {
      const target = await lookup(env, g.email).catch(() => null);
      if (target?.localId && !target.disabled) {
        g.uid = String(target.localId);
        g.name = String(target.displayName || g.name || "").slice(0, 80);
      }
    }
    // Google: an Out-of-office block declines new invitations that land inside it.
    if (g.uid && g.status === "needsAction" && !g.removed) {
      const theirs = await db.query(`users/${g.uid}`, "calendar_events", { limit: 200 }).catch(() => [] as Doc[]);
      const mine = occurrenceStarts(ev, Date.now() - 86400000, Date.now() + 370 * 86400000);
      const ooo = theirs.map((d) => eventOut(d)).filter((e: any) => e.event_type === "ooo");
      const clash = ooo.some((block: any) =>
        occurrenceStarts(block, Date.now() - 86400000, Date.now() + 370 * 86400000).some((b) =>
          mine.some((m) => m.startMs < b.endMs && b.startMs < m.endMs),
        ),
      );
      if (clash) {
        g.status = "declined";
        g.auto_declined = true;
      }
    }
  }
  return guests;
}

async function writeGuests(db: Firestore, owner: CalUser, ev: any, guests: EventGuest[]): Promise<void> {
  ev.guests = guests;
  const writes: any[] = [
    {
      update: { name: db.docName(`users/${owner.uid}/calendar_events/${ev.id}`), fields: toFields({ guests: guests as any }) },
      updateMask: { fieldPaths: ["guests"] },
    },
  ];
  const invitePath = `${INVITES}/${inviteIdOf(owner.uid, ev.id)}`;
  if (!guests.length) {
    writes.push({ delete: db.docName(invitePath) });
  } else {
    const prev = await db.get(invitePath).catch(() => null);
    writes.push({
      update: {
        name: db.docName(invitePath),
        fields: toFields({
          owner_uid: owner.uid,
          owner_email: owner.email,
          owner_name: owner.name,
          event_id: ev.id,
          members: guests.map((g) => g.uid).filter(Boolean),
          guests: guests as any,
          token_hashes: (prev?.data.token_hashes || {}) as any,
          sequence: Number(prev?.data.sequence || 0),
        }),
      },
      updateTransforms: [serverTime("updated_at")],
    });
  }
  await db.commit(writes);
}

// ---------------- Email reminders (cron) ----------------
const reminderKey = (ownerUid: string, eventId: string) => `${ownerUid}_${eventId}`;
async function deleteReminderDocs(db: Firestore, ownerUid: string, eventId: string) {
  const docs = await db
    .query("", REMINDER_DOCS, { where: { field: "event_key", equals: reminderKey(ownerUid, eventId) }, limit: 400 })
    .catch(() => [] as Doc[]);
  if (docs.length) await db.commit(docs.map((d) => ({ delete: d.name })));
}
/** Rebuild the email-reminder docs for one event (organizer + accepted guests). */
export async function syncReminders(db: Firestore, owner: CalUser, ev: any, lang: BLang): Promise<void> {
  await deleteReminderDocs(db, owner.uid, ev.id);
  const emailReminders = (ev.reminders || []).filter((r: any) => r.type === "email");
  if (!emailReminders.length) return;
  const now = Date.now();
  const occs = occurrenceStarts(ev, now - 3600000, now + REMINDER_HORIZON_DAYS * 86400000).slice(0, 120);
  const recipients = [
    { email: owner.email, uid: owner.uid as string | null },
    ...(ev.guests || [])
      .filter((g: EventGuest) => g.status === "accepted" && !g.removed)
      .map((g: EventGuest) => ({ email: g.email, uid: g.uid })),
  ].filter((r, i, a) => r.email && a.findIndex((x) => x.email === r.email) === i);
  const writes: any[] = [];
  let n = 0;
  for (const occ of occs) {
    for (const r of emailReminders) {
      const due = reminderDueMs(ev, occ.date, occ.startMs, r);
      if (due <= now - 15 * 60000) continue; // already past (the cron runs every 15 minutes)
      for (const to of recipients) {
        if (n >= MAX_REMINDER_DOCS) break;
        const id = `${reminderKey(owner.uid, ev.id)}_${n++}`;
        writes.push({
          update: {
            name: db.docName(`${REMINDER_DOCS}/${id}`),
            fields: toFields({
              kind: "email",
              event_key: reminderKey(owner.uid, ev.id),
              owner_uid: owner.uid,
              owner_email: owner.email,
              owner_name: owner.name,
              event_id: ev.id,
              to: to.email,
              to_uid: to.uid,
              lang,
              occ_start: occ.startMs,
              due_at: new Date(Math.max(due, now)),
            }),
          },
        });
      }
    }
  }
  // A long series outlives the horizon: wake up before the last scheduled occurrence and rebuild.
  if (occs.length >= 120 || (ev.repeat !== "none" && occs.length)) {
    const last = occs[occs.length - 1];
    if (last && ev.repeat !== "none") {
      const refreshAt = Math.max(now + 86400000, last.startMs - 7 * 86400000);
      if (refreshAt < now + REMINDER_HORIZON_DAYS * 86400000)
        writes.push({
          update: {
            name: db.docName(`${REMINDER_DOCS}/${reminderKey(owner.uid, ev.id)}_refresh`),
            fields: toFields({
              kind: "refresh",
              event_key: reminderKey(owner.uid, ev.id),
              owner_uid: owner.uid,
              owner_email: owner.email,
              owner_name: owner.name,
              event_id: ev.id,
              lang,
              due_at: new Date(refreshAt),
            }),
          },
        });
    }
  }
  for (let i = 0; i < writes.length; i += 400) await db.commit(writes.slice(i, i + 400));
}

/** Cron tick: send due email reminders (at most 20), rebuild horizons. Never throws. */
export async function runDueCalendarReminders(
  env: Env,
  now = Date.now(),
  db: Firestore = new Firestore(env),
  mailer: Mailer = sendMailHtml,
): Promise<{ picked: number; sent: number }> {
  const due = await db
    .query("", REMINDER_DOCS, {
      where: { field: "due_at", op: "LESS_THAN_OR_EQUAL", value: new Date(now) },
      orderBy: [{ field: "due_at", direction: "ASCENDING" }],
      limit: 20,
    })
    .catch(() => [] as Doc[]);
  let sent = 0;
  for (const doc of due) {
    const d = doc.data;
    try {
      const owner: CalUser = { uid: String(d.owner_uid), email: String(d.owner_email || ""), name: String(d.owner_name || "") };
      const evDoc = await db.get(`users/${owner.uid}/calendar_events/${d.event_id}`).catch(() => null);
      if (d.kind === "refresh") {
        if (evDoc) await syncReminders(db, owner, eventOut(evDoc), langOf(d.lang));
        continue;
      }
      if (!evDoc) continue; // event deleted; the doc goes away below
      const ev = eventOut(evDoc);
      // The occurrence may have been deleted/edited away since the doc was written.
      const occ = occurrenceStarts(ev, Number(d.occ_start) - 60000, Number(d.occ_start) + 60000);
      if (!occ.length) continue;
      if (!(await reserveMail(db, owner.uid, 1))) continue;
      const lang = await langForUid(db, d.to_uid || null, langOf(d.lang));
      const mail = buildEventEmail("reminder", ev, owner, lang, { url: appUrl(env), occStartMs: Number(d.occ_start) });
      await mailer(env, String(d.to), mail.subject, mail.text, mail.html, { replyTo: owner.email });
      sent++;
    } catch (err) {
      console.error("Calendar reminder failed", doc.id, String(err).slice(0, 120));
    } finally {
      await db.commit([{ delete: doc.name }]).catch(() => {});
    }
  }
  return { picked: due.length, sent };
}

// ---------------- Sending invite / update / cancel mail ----------------
const sha256Hex = async (text: string) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const newToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function sendGuestMail(
  db: Firestore,
  env: Env,
  owner: CalUser,
  ev: any,
  kind: "invite" | "update" | "cancel",
  recipients: EventGuest[],
  lang: BLang,
  mailer: Mailer,
): Promise<MailReport> {
  const report: MailReport = { sent: 0, failed: 0, capped: false };
  let to = recipients.filter((g) => isEmail(g.email));
  if (kind !== "cancel") {
    const blocked = await blockedEmails(db, owner.uid, to.map((g) => g.email)).catch(() => new Set<string>());
    to = to.filter((g) => !blocked.has(normEmail(g.email)));
  }
  if (!to.length) return report;
  if (!(await reserveMail(db, owner.uid, to.length))) return { ...report, capped: true };
  // Fresh RSVP tokens for this email (older links stop working, like Google's latest invitation).
  const invitePath = `${INVITES}/${inviteIdOf(owner.uid, ev.id)}`;
  const invite = kind === "cancel" ? null : await db.get(invitePath).catch(() => null);
  const hashes: Record<string, string> = { ...(invite?.data.token_hashes || {}) };
  const tokens = new Map<string, string>();
  if (invite) {
    for (const g of to) {
      const token = newToken();
      tokens.set(g.email, token);
      hashes[g.email] = await sha256Hex(token);
    }
    const sequence = Number(invite.data.sequence || 0) + 1;
    await db
      .commit([
        {
          update: { name: db.docName(invitePath), fields: toFields({ token_hashes: hashes as any, sequence }) },
          updateMask: { fieldPaths: ["token_hashes", "sequence"] },
        },
      ])
      .catch(() => {});
    ev._sequence = sequence;
  }
  const ics = buildIcs(ev, {
    method: kind === "cancel" ? "CANCEL" : "REQUEST",
    uid: `${ev.id}@rosen-ai`,
    organizerEmail: owner.email,
    organizerName: owner.name,
    sequence: Number(ev._sequence || 0),
    rsvp: kind !== "cancel",
  });
  for (const g of to) {
    try {
      const glang = await langForUid(db, g.uid, lang);
      const token = tokens.get(g.email);
      const rsvpUrl = token
        ? `${appUrl(env)}/api/calendar/rsvp?i=${encodeURIComponent(inviteIdOf(owner.uid, ev.id))}&e=${encodeURIComponent(g.email)}&t=${token}`
        : undefined;
      const mail = buildEventEmail(kind, ev, owner, glang, { url: appUrl(env), rsvpUrl });
      await mailer(env, g.email, mail.subject, mail.text, mail.html, {
        replyTo: owner.email,
        attachments: [{ filename: "invite.ics", contentType: `text/calendar; method=${kind === "cancel" ? "CANCEL" : "REQUEST"}; charset=utf-8`, content: ics }],
      });
      report.sent++;
    } catch (err) {
      console.error("Calendar invite mail failed", ev.id, String(err).slice(0, 120));
      report.failed++;
    }
  }
  return report;
}

// ---------------- Event create / update / delete with guests ----------------
function selfGuest(body: Record<string, any>, owner: CalUser): boolean {
  return Array.isArray(body.guests) && body.guests.some((g: any) => normEmail(typeof g === "string" ? g : g?.email) === normEmail(owner.email));
}

export async function createCalendarEvent(
  db: Firestore,
  env: Env,
  owner: CalUser,
  body: Record<string, any>,
  lang: BLang,
  mailer: Mailer = sendMailHtml,
  lookup: Lookup = findUserByEmail,
): Promise<Result> {
  if (selfGuest(body, owner)) return bad("That's your own email — you're already the organizer.");
  const r = await createEvent(db, owner.uid, body, { email: owner.email, name: owner.name });
  if (!r.ok) return r;
  const ev = r.data;
  let mail: MailReport | undefined;
  if (ev.guests?.length) {
    const guests = await resolveGuests(db, env, ev, lookup);
    await writeGuests(db, owner, ev, guests);
    if (body.send_updates) mail = await sendGuestMail(db, env, owner, ev, "invite", guests, lang, mailer);
  }
  await syncReminders(db, owner, ev, lang).catch(() => {});
  return { ok: true, data: { ...ev, role: "organizer" }, mail };
}

export async function updateCalendarEvent(
  db: Firestore,
  env: Env,
  owner: CalUser,
  id: string,
  body: Record<string, any>,
  lang: BLang,
  mailer: Mailer = sendMailHtml,
  lookup: Lookup = findUserByEmail,
): Promise<Result> {
  if (selfGuest(body, owner)) return bad("That's your own email — you're already the organizer.");
  const prevDoc = await db.get(`users/${owner.uid}/calendar_events/${id}`).catch(() => null);
  if (!prevDoc) return bad("That event no longer exists.", 404);
  const prevGuests = guestsOut(prevDoc.data.guests);
  const r = await updateEvent(db, owner.uid, id, body);
  if (!r.ok) return r;
  const ev = r.data;
  let mail: MailReport | undefined;
  const guests = ev.guests?.length ? await resolveGuests(db, env, ev, lookup) : [];
  await writeGuests(db, owner, ev, guests);
  if (body.send_updates) {
    const prevEmails = new Set(prevGuests.map((g) => g.email));
    const added = guests.filter((g) => !prevEmails.has(g.email));
    const kept = guests.filter((g) => prevEmails.has(g.email));
    const removed = prevGuests.filter((g) => !guests.some((x) => x.email === g.email));
    const parts: MailReport[] = [];
    if (added.length) parts.push(await sendGuestMail(db, env, owner, ev, "invite", added, lang, mailer));
    if (kept.length) parts.push(await sendGuestMail(db, env, owner, ev, "update", kept, lang, mailer));
    if (removed.length) parts.push(await sendGuestMail(db, env, owner, { ...eventOut(prevDoc), guests: prevGuests }, "cancel", removed, lang, mailer));
    if (parts.length)
      mail = {
        sent: parts.reduce((a, p) => a + p.sent, 0),
        failed: parts.reduce((a, p) => a + p.failed, 0),
        capped: parts.some((p) => p.capped),
      };
  }
  await syncReminders(db, owner, ev, lang).catch(() => {});
  // 📚 Phase 3: a linked 📝 Test that moved moves its deck's exam date (or unlinks when it stops being a 📝 Test).
  await syncExamAfterUpdate(db, owner.uid, ev).catch((e) => console.error("exam sync failed", String(e).slice(0, 200)));
  return { ok: true, data: { ...ev, role: "organizer" }, mail };
}

export async function deleteCalendarEvent(
  db: Firestore,
  env: Env,
  owner: CalUser,
  id: string,
  sendUpdates: boolean,
  lang: BLang,
  mailer: Mailer = sendMailHtml,
): Promise<{ mail?: MailReport }> {
  const doc = await db.get(`users/${owner.uid}/calendar_events/${id}`).catch(() => null);
  const ev = doc ? eventOut(doc) : null;
  await deleteEvent(db, owner.uid, id);
  await db.commit([{ delete: db.docName(`${INVITES}/${inviteIdOf(owner.uid, id)}`) }]).catch(() => {});
  await deleteReminderDocs(db, owner.uid, id).catch(() => {});
  // 📚 Phase 3: deleting a linked 📝 Test clears its deck's exam date.
  if (doc?.data.study_deck_id) await syncExamAfterDelete(db, owner.uid, id, doc.data.study_deck_id).catch(() => {});
  if (sendUpdates && ev?.guests?.length) {
    const mail = await sendGuestMail(db, env, owner, ev, "cancel", ev.guests, lang, mailer);
    return { mail };
  }
  return {};
}

/** Danger Zone: own events + their invite/reminder docs (no cancellation mail — it's a wipe). */
export async function deleteAllCalendar(db: Firestore, owner: CalUser): Promise<number> {
  const own = await listEvents(db, owner.uid).catch(() => []);
  const deleted = await deleteAllEvents(db, owner.uid);
  const writes: any[] = [];
  for (const ev of own) writes.push({ delete: db.docName(`${INVITES}/${inviteIdOf(owner.uid, ev.id)}`) });
  for (let i = 0; i < writes.length; i += 400) await db.commit(writes.slice(i, i + 400)).catch(() => {});
  const reminders = await db
    .query("", REMINDER_DOCS, { where: { field: "owner_uid", equals: owner.uid }, limit: 400 })
    .catch(() => [] as Doc[]);
  if (reminders.length) await db.commit(reminders.map((d) => ({ delete: d.name }))).catch(() => {});
  return deleted;
}

// ---------------- The guest's view, RSVP, free/busy ----------------
export function guestView(ev: any, invite: Doc, uid: string) {
  const guests = guestsOut(invite.data.guests);
  const me = guests.find((g) => g.uid === uid);
  const seeGuests = ev.guest_permissions?.see_guests !== false;
  return {
    ...ev,
    study_deck_id: null, // 📚 the organizer's own deck / plan ids stay theirs
    study_plan_id: null,
    guests: seeGuests ? guests : me ? [me] : [],
    role: "guest" as const,
    invite_id: invite.id,
    organizer_uid: String(invite.data.owner_uid || ""),
    organizer_email: String(invite.data.owner_email || ev.organizer_email || ""),
    organizer_name: String(invite.data.owner_name || ev.organizer_name || ""),
    my_status: me?.status || "needsAction",
  };
}

/** Own events + events invited to (one copy each, on the organizer's calendar). */
export async function listAllEvents(db: Firestore, user: CalUser) {
  const own = (await listEvents(db, user.uid)).map((e: any) => ({ ...e, role: "organizer" }));
  const invites = await db
    .query("", INVITES, { where: { field: "members", op: "ARRAY_CONTAINS", value: user.uid }, limit: 200 })
    .catch(() => [] as Doc[]);
  const invited = await Promise.all(
    invites.map(async (inv) => {
      const me = guestsOut(inv.data.guests).find((g) => g.uid === user.uid);
      if (!me || me.removed) return null;
      const doc = await db.get(`users/${inv.data.owner_uid}/calendar_events/${inv.data.event_id}`).catch(() => null);
      return doc ? guestView(eventOut(doc), inv, user.uid) : null;
    }),
  );
  const shared = await sharedEvents(db, user).catch(() => []);
  return [...own, ...invited.filter(Boolean), ...shared];
}

export async function rsvp(
  db: Firestore,
  env: Env,
  user: CalUser,
  inviteId: string,
  status: GuestStatus,
  comment: string,
  lang: BLang,
  mailer: Mailer = sendMailHtml,
): Promise<Result> {
  const invite = await db.get(`${INVITES}/${inviteId}`).catch(() => null);
  if (!invite) return bad("That invitation no longer exists.", 404);
  const guests = guestsOut(invite.data.guests);
  const me = guests.find((g) => g.uid === user.uid);
  if (!me) return bad("That invitation isn't for you.", 403);
  me.status = status;
  me.comment = String(comment || "").trim().slice(0, 500);
  me.removed = false;
  delete me.auto_declined;
  const owner: CalUser = {
    uid: String(invite.data.owner_uid),
    email: String(invite.data.owner_email || ""),
    name: String(invite.data.owner_name || ""),
  };
  const evDoc = await db.get(`users/${owner.uid}/calendar_events/${invite.data.event_id}`).catch(() => null);
  if (!evDoc) return bad("That event no longer exists.", 404);
  const ev = eventOut(evDoc);
  await writeGuests(db, owner, ev, guests);
  await syncReminders(db, owner, ev, lang).catch(() => {});
  // Google tells the organizer. One small email, inside the same caps.
  let mail: MailReport | undefined;
  if (owner.email && (await reserveMail(db, user.uid, 1))) {
    try {
      const olang = await langForUid(db, owner.uid, lang);
      const answer = s(olang, status === "accepted" ? "answeredYes" : status === "declined" ? "answeredNo" : "answeredMaybe");
      const who = user.name || user.email;
      const subject = s(olang, "rsvpSubject", { who, answer, title: ev.title });
      const text = `${who} ${answer}: ${ev.title}\n${s(olang, "when")}: ${whenText(ev, olang)}${me.comment ? `\n\n“${me.comment}”` : ""}\n\n${s(olang, "openRosen")}: ${appUrl(env)}\n`;
      const html = `<p>${esc(who)} ${esc(answer)}: <strong>${esc(ev.title)}</strong></p><p>${esc(s(olang, "when"))}: ${esc(whenText(ev, olang))}</p>${me.comment ? `<p>“${esc(me.comment)}”</p>` : ""}<p><a href="${esc(appUrl(env))}">${esc(s(olang, "openRosen"))}</a></p>`;
      await mailer(env, owner.email, subject, text, html, { replyTo: user.email });
      mail = { sent: 1, failed: 0, capped: false };
    } catch {
      mail = { sent: 0, failed: 1, capped: false };
    }
  }
  const fresh = await db.get(`${INVITES}/${inviteId}`).catch(() => invite);
  return { ok: true, data: guestView(ev, fresh || invite, user.uid), mail };
}

/** Remove an invited event from my calendar (a decline the organizer can see). */
export async function removeInvite(db: Firestore, user: CalUser, inviteId: string): Promise<Result> {
  const invite = await db.get(`${INVITES}/${inviteId}`).catch(() => null);
  if (!invite) return bad("That invitation no longer exists.", 404);
  const guests = guestsOut(invite.data.guests);
  const me = guests.find((g) => g.uid === user.uid);
  if (!me) return bad("That invitation isn't for you.", 403);
  me.status = "declined";
  me.removed = true;
  const owner: CalUser = { uid: String(invite.data.owner_uid), email: String(invite.data.owner_email || ""), name: String(invite.data.owner_name || "") };
  const evDoc = await db.get(`users/${owner.uid}/calendar_events/${invite.data.event_id}`).catch(() => null);
  if (evDoc) {
    const ev = eventOut(evDoc);
    await writeGuests(db, owner, ev, guests);
    await syncReminders(db, owner, ev, "en").catch(() => {});
  }
  return { ok: true, data: { ok: true } };
}

/**
 * Free/busy for the "Find a time" check: busy intervals only, never titles.
 * Private events count as busy; "Show as free" and declined invites don't block.
 */
export async function freeBusy(
  db: Firestore,
  env: Env,
  emails: string[],
  startMs: number,
  endMs: number,
  lookup: Lookup = findUserByEmail,
) {
  const out: { email: string; known: boolean; busy: { start: string; end: string }[] }[] = [];
  for (const email of [...new Set(emails.map(normEmail).filter(isEmail))].slice(0, CAL_LIMITS.guests)) {
    const target = await lookup(env, email).catch(() => null);
    if (!target?.localId || target.disabled) {
      out.push({ email, known: false, busy: [] });
      continue;
    }
    const uid = String(target.localId);
    const own = await db.query(`users/${uid}`, "calendar_events", { limit: 500 }).catch(() => [] as Doc[]);
    const events: any[] = own.map((d) => eventOut(d));
    const invites = await db
      .query("", INVITES, { where: { field: "members", op: "ARRAY_CONTAINS", value: uid }, limit: 100 })
      .catch(() => [] as Doc[]);
    for (const inv of invites) {
      const me = guestsOut(inv.data.guests).find((g) => g.uid === uid);
      if (!me || me.removed || me.status === "declined") continue;
      const doc = await db.get(`users/${inv.data.owner_uid}/calendar_events/${inv.data.event_id}`).catch(() => null);
      if (doc) events.push(eventOut(doc));
    }
    const busy = events
      .filter((e) => e.show_as !== "free")
      .flatMap((e) => occurrenceStarts(e, startMs, endMs))
      .map((o) => ({ start: Math.max(o.startMs, startMs), end: Math.min(o.endMs, endMs) }))
      .filter((b) => b.end > b.start)
      .sort((a, b) => a.start - b.start);
    const merged: { start: string; end: string }[] = [];
    for (const b of busy) {
      const last = merged[merged.length - 1];
      if (last && b.start <= Date.parse(last.end)) last.end = new Date(Math.max(Date.parse(last.end), b.end)).toISOString();
      else merged.push({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() });
    }
    out.push({ email, known: true, busy: merged.slice(0, 100) });
  }
  return out;
}

// ---------------- Multiple calendars ----------------
export interface CalCalendarOut {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  primary: boolean;
  default_reminder?: number | null;
}
const calendarOut = (d: Doc): CalCalendarOut => ({
  id: d.id,
  name: String(d.data.name || "").slice(0, 60),
  color: (COLORS as readonly string[]).includes(d.data.color) ? d.data.color : "pink",
  visible: d.data.visible !== false,
  primary: d.id === "primary",
  default_reminder: typeof d.data.default_reminder === "number" ? d.data.default_reminder : null,
});
export async function listCalendars(db: Firestore, uid: string): Promise<CalCalendarOut[]> {
  let docs = await db.query(`users/${uid}`, "calendars", { limit: 50 }).catch(() => [] as Doc[]);
  if (!docs.some((d) => d.id === "primary")) {
    await db
      .commit([
        {
          update: { name: db.docName(`users/${uid}/calendars/primary`), fields: toFields({ name: "", color: "pink", visible: true }) },
          currentDocument: { exists: false },
        },
      ])
      .catch(() => {});
    docs = await db.query(`users/${uid}`, "calendars", { limit: 50 }).catch(() => docs);
  }
  return docs.map(calendarOut).sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
}
export async function createCalendar(db: Firestore, uid: string, body: Record<string, any>): Promise<Result> {
  const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return bad("Give the calendar a name.");
  const color = (COLORS as readonly string[]).includes(body.color) ? body.color : "blue";
  const existing = await listCalendars(db, uid);
  if (existing.length >= CAL_LIMITS.calendars) return bad(`You can have up to ${CAL_LIMITS.calendars} calendars.`, 409);
  const id = db.newId();
  await db.commit([
    { update: { name: db.docName(`users/${uid}/calendars/${id}`), fields: toFields({ name, color, visible: true }) }, currentDocument: { exists: false } },
  ]);
  return { ok: true, data: { id, name, color, visible: true, primary: false } };
}
export async function updateCalendar(db: Firestore, uid: string, id: string, body: Record<string, any>): Promise<Result> {
  const fields: Record<string, any> = {};
  if ("name" in body && id !== "primary") fields.name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 60);
  if ("color" in body && (COLORS as readonly string[]).includes(body.color)) fields.color = body.color;
  if ("visible" in body) fields.visible = Boolean(body.visible);
  if ("default_reminder" in body)
    fields.default_reminder = body.default_reminder === null ? null : Math.max(0, Math.min(40320, Math.trunc(Number(body.default_reminder) || 0)));
  if (!Object.keys(fields).length) return bad("Nothing to change.");
  try {
    await db.commit([
      {
        update: { name: db.docName(`users/${uid}/calendars/${id}`), fields: toFields(fields) },
        updateMask: { fieldPaths: Object.keys(fields) },
        currentDocument: { exists: true },
      },
    ]);
  } catch {
    return bad("That calendar no longer exists.", 404);
  }
  const doc = await db.get(`users/${uid}/calendars/${id}`);
  return doc ? { ok: true, data: calendarOut(doc) } : bad("That calendar no longer exists.", 404);
}
/** Delete a calendar; its events move to the primary calendar (Google asks — Rosen keeps them). */
export async function deleteCalendar(db: Firestore, uid: string, id: string): Promise<Result> {
  if (id === "primary") return bad("Your main calendar can't be deleted.");
  const events = await db
    .query(`users/${uid}`, "calendar_events", { where: { field: "calendar_id", equals: id }, limit: 400, select: ["calendar_id"] })
    .catch(() => [] as Doc[]);
  const writes: any[] = events.map((d) => ({
    update: { name: d.name, fields: toFields({ calendar_id: "primary" }) },
    updateMask: { fieldPaths: ["calendar_id"] },
  }));
  writes.push({ delete: db.docName(`users/${uid}/calendars/${id}`) });
  for (let i = 0; i < writes.length; i += 400) await db.commit(writes.slice(i, i + 400));
  return { ok: true, data: { ok: true, moved: events.length } };
}

// ---------------- Public RSVP page (the Yes/No/Maybe links in invite emails) ----------------
/**
 * GET shows the event and three buttons (a mail scanner following the link changes nothing);
 * POST records the answer. The token is random per email and only its hash is stored.
 */
export async function handlePublicRsvp(request: Request, env: Env, url: URL, db: Firestore = new Firestore(env)): Promise<Response> {
  const inviteId = url.searchParams.get("i") || "";
  const email = normEmail(url.searchParams.get("e"));
  const token = url.searchParams.get("t") || "";
  const page = (title: string, body: string, status = 200) =>
    new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)} · Rosen Calendar</title></head>` +
        `<body style="margin:0;background:#f4f4f7;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1d1d24">` +
        `<div style="max-width:520px;margin:32px auto;padding:24px;background:#fff;border-radius:16px">${body}</div></body></html>`,
      { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
    );
  const dead = () => page("Invitation", `<h2>This invitation link no longer works</h2><p>It may have been replaced by a newer invitation email. Open <a href="${esc(appUrl(env))}">Rosen Calendar</a> to answer there.</p>`, 404);
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(inviteId) || !isEmail(email) || token.length < 20) return dead();
  const invite = await db.get(`${INVITES}/${inviteId}`).catch(() => null);
  if (!invite) return dead();
  const hash = await sha256Hex(token);
  if ((invite.data.token_hashes || {})[email] !== hash) return dead();
  const guests = guestsOut(invite.data.guests);
  const me = guests.find((g) => g.email === email);
  if (!me) return dead();
  const owner: CalUser = { uid: String(invite.data.owner_uid), email: String(invite.data.owner_email || ""), name: String(invite.data.owner_name || "") };
  const evDoc = await db.get(`users/${owner.uid}/calendar_events/${invite.data.event_id}`).catch(() => null);
  if (!evDoc) return dead();
  const ev = eventOut(evDoc);
  const lang = await langForUid(db, me.uid, "en");
  if (request.method === "POST") {
    const form = await request.formData().catch(() => null);
    const answer = String(form?.get("a") || url.searchParams.get("a") || "");
    if (answer === "block") {
      await blockOrganizer(db, { uid: me.uid || "external", email, name: "" }, owner.uid).catch(() => {});
      return page(ev.title, `<h2>${esc(ev.title)}</h2><p>✓</p>`);
    }
    if (!["accepted", "declined", "tentative"].includes(answer)) return dead();
    me.status = answer as GuestStatus;
    me.removed = false;
    delete me.auto_declined;
    await writeGuests(db, owner, ev, guests);
    await syncReminders(db, owner, ev, lang).catch(() => {});
    const label = answer === "accepted" ? s(lang, "yes") : answer === "declined" ? s(lang, "no") : s(lang, "maybe");
    return page(
      ev.title,
      `<h2>${esc(ev.title)}</h2><p>${esc(s(lang, "when"))}: ${esc(whenText(ev, lang))}</p><p><strong>${esc(s(lang, "answer"))} ${esc(label)}</strong> ✓</p><p><a href="${esc(appUrl(env))}">${esc(s(lang, "openRosen"))}</a></p>`,
    );
  }
  const preselect = url.searchParams.get("a") || "";
  const button = (value: string, label: string) =>
    `<form method="POST" style="display:inline-block;margin-right:8px"><input type="hidden" name="a" value="${value}">` +
    `<button type="submit" style="padding:10px 22px;border-radius:999px;border:1px solid ${preselect === value ? "#e75480" : "#ccc"};background:${preselect === value ? "#fde7ef" : "#fff"};font-size:15px;cursor:pointer">${esc(label)}</button></form>`;
  return page(
    ev.title,
    `<p style="color:#666;margin:0 0 8px">${esc(s(lang, "invitedYou", { who: owner.name || owner.email }))}</p>` +
      `<h2 style="margin:0 0 12px">${esc(ev.title)}</h2>` +
      `<p><strong>${esc(s(lang, "when"))}:</strong> ${esc(whenText(ev, lang))}</p>` +
      (ev.location ? `<p><strong>${esc(s(lang, "where"))}:</strong> ${esc(ev.location)}</p>` : "") +
      (ev.notes ? `<p style="white-space:pre-wrap">${esc(ev.notes)}</p>` : "") +
      `<p style="margin:20px 0 10px"><strong>${esc(s(lang, "answer"))}</strong></p>` +
      button("accepted", s(lang, "yes")) +
      button("declined", s(lang, "no")) +
      button("tentative", s(lang, "maybe")) +
      `<form method="POST" style="margin-top:18px"><input type="hidden" name="a" value="block"><button type="submit" style="background:none;border:none;color:#888;text-decoration:underline;cursor:pointer;padding:0">Block invitations from this organizer</button></form>` +
      `<p style="margin-top:20px"><a href="${esc(appUrl(env))}">${esc(s(lang, "openRosen"))}</a></p>`,
  );
}

// ---------------- Sharing a whole calendar (Google's "Share with specific people") ----------------
export const CAL_SHARES = "calendar_shares";
export const CAL_BLOCKS = "calendar_blocks";
export type SharePerm = "freebusy" | "details" | "edit" | "manage";
const isSharePerm = (v: unknown): v is SharePerm => v === "freebusy" || v === "details" || v === "edit" || v === "manage";
const shareIdOf = (ownerUid: string, calendarId: string) => `${ownerUid}_${calendarId}`;

export interface ShareRecipientOut { uid: string; email: string; perm: SharePerm }
function shareRecipients(data: Record<string, any> | undefined): ShareRecipientOut[] {
  const members: string[] = Array.isArray(data?.members) ? data!.members.filter((x: unknown) => typeof x === "string") : [];
  return members.map((uid) => ({
    uid,
    email: String((data?.emails || {})[uid] || ""),
    perm: isSharePerm((data?.perms || {})[uid]) ? (data!.perms[uid] as SharePerm) : "details",
  }));
}
async function writeCalendarShare(db: Firestore, owner: CalUser, calendar: CalCalendarOut, list: ShareRecipientOut[]) {
  const path = `${CAL_SHARES}/${shareIdOf(owner.uid, calendar.id)}`;
  if (!list.length) return db.commit([{ delete: db.docName(path) }]);
  return db.commit([
    {
      update: {
        name: db.docName(path),
        fields: toFields({
          owner_uid: owner.uid,
          owner_email: owner.email,
          owner_name: owner.name,
          calendar_id: calendar.id,
          calendar_name: calendar.name,
          color: calendar.color,
          members: list.map((r) => r.uid),
          perms: Object.fromEntries(list.map((r) => [r.uid, r.perm])),
          emails: Object.fromEntries(list.map((r) => [r.uid, r.email])),
        }),
      },
      updateTransforms: [serverTime("updated_at")],
    },
  ]);
}
async function ownedCalendar(db: Firestore, uid: string, calendarId: string): Promise<CalCalendarOut | null> {
  const list = await listCalendars(db, uid);
  return list.find((c) => c.id === calendarId) || null;
}

export async function listCalendarShares(db: Firestore, owner: CalUser, calendarId: string): Promise<Result> {
  if (!(await ownedCalendar(db, owner.uid, calendarId))) return bad("That calendar no longer exists.", 404);
  const doc = await db.get(`${CAL_SHARES}/${shareIdOf(owner.uid, calendarId)}`).catch(() => null);
  return { ok: true, data: shareRecipients(doc?.data) };
}
export async function shareCalendarWith(
  db: Firestore,
  env: Env,
  owner: CalUser,
  calendarId: string,
  emailRaw: unknown,
  permRaw: unknown,
  lookup: Lookup = findUserByEmail,
): Promise<Result> {
  const calendar = await ownedCalendar(db, owner.uid, calendarId);
  if (!calendar) return bad("That calendar no longer exists.", 404);
  const email = normEmail(emailRaw);
  if (!isEmail(email)) return bad("Please enter a valid email address.");
  if (email === normEmail(owner.email)) return bad("That's your own email.");
  if (!isSharePerm(permRaw)) return bad("Pick what they can see or do.");
  const target = await lookup(env, email).catch(() => null);
  if (!target?.localId || target.disabled) return bad("No Rosen account uses that email.", 404);
  const doc = await db.get(`${CAL_SHARES}/${shareIdOf(owner.uid, calendarId)}`).catch(() => null);
  const list = shareRecipients(doc?.data);
  const existing = list.find((r) => r.uid === String(target.localId));
  if (!existing && list.length >= 20) return bad("A calendar can be shared with up to 20 people.", 409);
  const next = existing
    ? list.map((r) => (r.uid === existing.uid ? { ...r, email, perm: permRaw } : r))
    : [...list, { uid: String(target.localId), email, perm: permRaw }];
  await writeCalendarShare(db, owner, calendar, next);
  return { ok: true, data: next };
}
export async function unshareCalendar(db: Firestore, owner: CalUser, calendarId: string, uid: string): Promise<Result> {
  const calendar = await ownedCalendar(db, owner.uid, calendarId);
  if (!calendar) return bad("That calendar no longer exists.", 404);
  const doc = await db.get(`${CAL_SHARES}/${shareIdOf(owner.uid, calendarId)}`).catch(() => null);
  const next = shareRecipients(doc?.data).filter((r) => r.uid !== uid);
  await writeCalendarShare(db, owner, calendar, next);
  return { ok: true, data: next };
}
/** Calendars other people shared with me. */
export async function listSharedCalendars(db: Firestore, user: CalUser) {
  const docs = await db
    .query("", CAL_SHARES, { where: { field: "members", op: "ARRAY_CONTAINS", value: user.uid }, limit: 50 })
    .catch(() => [] as Doc[]);
  return docs.map((d) => ({
    id: d.id,
    name: String(d.data.calendar_name || ""),
    color: (COLORS as readonly string[]).includes(d.data.color) ? d.data.color : "purple",
    visible: true,
    primary: false,
    shared: true,
    owner_email: String(d.data.owner_email || ""),
    owner_name: String(d.data.owner_name || ""),
    calendar_id: String(d.data.calendar_id || "primary"),
    perm: shareRecipients(d.data).find((r) => r.uid === user.uid)?.perm || "details",
  }));
}
export async function leaveSharedCalendar(db: Firestore, user: CalUser, shareId: string): Promise<Result> {
  const doc = await db.get(`${CAL_SHARES}/${shareId}`).catch(() => null);
  if (!doc || !shareRecipients(doc.data).some((r) => r.uid === user.uid)) return bad("That calendar isn't shared with you.", 404);
  const owner: CalUser = { uid: String(doc.data.owner_uid), email: String(doc.data.owner_email || ""), name: String(doc.data.owner_name || "") };
  const calendar: CalCalendarOut = {
    id: String(doc.data.calendar_id || "primary"),
    name: String(doc.data.calendar_name || ""),
    color: String(doc.data.color || "purple"),
    visible: true,
    primary: doc.data.calendar_id === "primary",
  };
  await writeCalendarShare(db, owner, calendar, shareRecipients(doc.data).filter((r) => r.uid !== user.uid));
  return { ok: true, data: { ok: true } };
}
/** Resolve a share the caller belongs to (for editing/deleting/creating in a shared calendar). */
export async function resolveShare(db: Firestore, user: CalUser, shareId: string) {
  const doc = await db.get(`${CAL_SHARES}/${shareId}`).catch(() => null);
  if (!doc) return null;
  const me = shareRecipients(doc.data).find((r) => r.uid === user.uid);
  if (!me) return null;
  return {
    doc,
    perm: me.perm,
    owner: { uid: String(doc.data.owner_uid), email: String(doc.data.owner_email || ""), name: String(doc.data.owner_name || "") } as CalUser,
    calendarId: String(doc.data.calendar_id || "primary"),
  };
}
/** Events from calendars shared with me, filtered by permission (private/freebusy = "Busy" only). */
export async function sharedEvents(db: Firestore, user: CalUser) {
  const docs = await db
    .query("", CAL_SHARES, { where: { field: "members", op: "ARRAY_CONTAINS", value: user.uid }, limit: 50 })
    .catch(() => [] as Doc[]);
  const out: any[] = [];
  for (const share of docs) {
    const me = shareRecipients(share.data).find((r) => r.uid === user.uid);
    if (!me) continue;
    const ownerUid = String(share.data.owner_uid);
    const calendarId = String(share.data.calendar_id || "primary");
    const events = await db
      .query(`users/${ownerUid}`, "calendar_events", { where: { field: "calendar_id", equals: calendarId }, limit: 500 })
      .catch(() => [] as Doc[]);
    // Events saved before calendars existed have no calendar_id and belong to the primary calendar.
    const legacy = calendarId === "primary"
      ? (await db.query(`users/${ownerUid}`, "calendar_events", { limit: 500 }).catch(() => [] as Doc[])).filter((d) => !d.data.calendar_id)
      : [];
    for (const doc of [...events, ...legacy]) {
      const ev = { ...eventOut(doc), study_deck_id: null, study_plan_id: null }; // 📚 deck / plan ids stay the owner's
      const busyOnly = me.perm === "freebusy" || ev.visibility === "private";
      out.push({
        ...(busyOnly
          ? { ...ev, title: "Busy", location: "", notes: "", meeting_url: "", guests: [], attachments: [], reminders: [], event_type: ev.event_type === "exam" ? "event" : ev.event_type }
          : ev),
        calendar_id: share.id, // visibility filtering on the client is per share
        role: "shared",
        share_id: share.id,
        share_perm: me.perm,
        organizer_uid: ownerUid,
        organizer_email: String(share.data.owner_email || ""),
        organizer_name: String(share.data.owner_name || ""),
      });
    }
  }
  return out;
}

// ---------------- Email guests + blocking an organizer ----------------
export async function blockOrganizer(db: Firestore, user: CalUser, organizerUid: string): Promise<Result> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(organizerUid) || organizerUid === user.uid) return bad("That organizer doesn't look right.");
  const id = `${organizerUid}_${await sha256Hex(normEmail(user.email))}`;
  await db.commit([
    {
      update: { name: db.docName(`${CAL_BLOCKS}/${id}`), fields: toFields({ organizer_uid: organizerUid, email_hash: await sha256Hex(normEmail(user.email)) }) },
      updateTransforms: [serverTime("created_at")],
    },
  ]);
  return { ok: true, data: { ok: true } };
}
async function blockedEmails(db: Firestore, organizerUid: string, emails: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const email of emails) {
    const id = `${organizerUid}_${await sha256Hex(normEmail(email))}`;
    if (await db.get(`${CAL_BLOCKS}/${id}`).catch(() => null)) out.add(normEmail(email));
  }
  return out;
}

/** Google's "Email guests": a message from the organizer (or a guest) to everyone on the event. */
export async function emailGuests(
  db: Firestore,
  env: Env,
  sender: CalUser,
  owner: CalUser,
  eventId: string,
  message: string,
  lang: BLang,
  mailer: Mailer = sendMailHtml,
): Promise<Result> {
  const text = String(message || "").trim().slice(0, 2000);
  if (!text) return bad("Write a message first.");
  const doc = await db.get(`users/${owner.uid}/calendar_events/${eventId}`).catch(() => null);
  if (!doc) return bad("That event no longer exists.", 404);
  const ev = eventOut(doc);
  const recipients = [
    ...(owner.email && normEmail(owner.email) !== normEmail(sender.email) ? [{ email: owner.email, uid: owner.uid as string | null }] : []),
    ...(ev.guests || []).filter((g) => normEmail(g.email) !== normEmail(sender.email)).map((g) => ({ email: g.email, uid: g.uid })),
  ].filter((r, i, a) => a.findIndex((x) => x.email === r.email) === i);
  if (!recipients.length) return bad("There are no guests to email.");
  if (!(await reserveMail(db, sender.uid, recipients.length)))
    return { ok: true, data: { ok: true }, mail: { sent: 0, failed: 0, capped: true } };
  const report: MailReport = { sent: 0, failed: 0, capped: false };
  for (const r of recipients) {
    try {
      const rlang = await langForUid(db, r.uid, lang);
      const subject = `${ev.title} — ${sender.name || sender.email}`;
      const body = `${text}\n\n— ${sender.name || sender.email}\n${s(rlang, "when")}: ${whenText(ev, rlang)}\n${s(rlang, "openRosen")}: ${appUrl(env)}\n`;
      const html = `<p style="white-space:pre-wrap">${esc(text)}</p><p>— ${esc(sender.name || sender.email)}</p><p>${esc(s(rlang, "when"))}: ${esc(whenText(ev, rlang))}</p><p><a href="${esc(appUrl(env))}">${esc(s(rlang, "openRosen"))}</a></p>`;
      await mailer(env, r.email, subject, body, html, { replyTo: sender.email });
      report.sent++;
    } catch {
      report.failed++;
    }
  }
  return { ok: true, data: { ok: true }, mail: report };
}
