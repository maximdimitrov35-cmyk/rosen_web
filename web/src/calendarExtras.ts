// Google-Calendar-style event extras (15 Dec 2026): guests, reminders, visibility,
// meeting links, link attachments, time zones and .ics import/export.
// Pure helpers shared by the browser and the Worker (like src/recurrence.ts).
import { addDaysYmd, fieldsFromRule, occurrenceDates, ruleFromFields, type RepeatRule } from "./recurrence";

export type GuestStatus = "needsAction" | "accepted" | "declined" | "tentative";
export interface EventGuest {
  email: string;
  uid: string | null; // Rosen account id when the guest has one, else null (email-only guest)
  name: string;
  status: GuestStatus;
  optional: boolean;
  comment: string;
  removed?: boolean; // guest took it off their own calendar (organizer still sees the decline)
  auto_declined?: boolean; // declined by an Out-of-office block
}
export interface EventReminder {
  type: "popup" | "email";
  minutes: number; // minutes before the start (all-day: whole days before, at `time`)
  time?: string; // all-day only: "HH:MM" local time the reminder fires (Google's "1 day before at 9:00 AM")
}
export interface AttachmentLink {
  name: string;
  url: string;
}
export interface GuestPermissions {
  modify: boolean;
  invite_others: boolean;
  see_guests: boolean;
}
export type Visibility = "default" | "public" | "private";
export type ShowAs = "busy" | "free";
export type EventType = "event" | "focus" | "ooo" | "working" | "exam"; // 📚 Phase 3: "exam" = 📝 Test / Exam

export const CAL_LIMITS = {
  guests: 20, // Google allows far more; Rosen's shared Gmail sender does not (see worker/calendar.ts mail caps)
  reminders: 5, // same as Google
  attachments: 10,
  reminderMinutes: 40320, // 4 weeks, same as Google
  calendars: 20,
} as const;

export const EMAIL_RE = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/;
export const normEmail = (v: unknown) => String(v ?? "").trim().toLowerCase().slice(0, 254);
export const isEmail = (v: string) => EMAIL_RE.test(v) && v.length <= 254;
export const safeHttpUrl = (v: unknown) => {
  const u = String(v ?? "").trim().slice(0, 1000);
  return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "";
};
export function validTz(v: unknown): string {
  const t = String(v ?? "").trim().slice(0, 64);
  if (!t) return "";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: t });
    return t;
  } catch {
    return "";
  }
}

const cleanText = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Guests as sent by a client (email + optional). Statuses/uids are the server's to keep. */
export function cleanGuestInput(v: unknown): { email: string; optional: boolean }[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return "The guest list doesn't look right.";
  const out: { email: string; optional: boolean }[] = [];
  const seen = new Set<string>();
  for (const g of v) {
    const email = normEmail(typeof g === "string" ? g : (g as any)?.email);
    if (!email) continue;
    if (!isEmail(email)) return `“${email.slice(0, 60)}” doesn't look like an email address.`;
    if (seen.has(email)) continue;
    seen.add(email);
    out.push({ email, optional: Boolean((g as any)?.optional) });
  }
  if (out.length > CAL_LIMITS.guests) return `An event can have up to ${CAL_LIMITS.guests} guests.`;
  return out;
}

/** Guests as stored on the event doc / invite doc (anything malformed is dropped, never trusted). */
export function guestsOut(v: unknown): EventGuest[] {
  if (!Array.isArray(v)) return [];
  const out: EventGuest[] = [];
  for (const g of v.slice(0, CAL_LIMITS.guests)) {
    const email = normEmail((g as any)?.email);
    if (!isEmail(email)) continue;
    const status = ["accepted", "declined", "tentative"].includes((g as any)?.status) ? (g as any).status : "needsAction";
    out.push({
      email,
      uid: typeof (g as any)?.uid === "string" && (g as any).uid ? String((g as any).uid).slice(0, 128) : null,
      name: cleanText((g as any)?.name, 80),
      status,
      optional: Boolean((g as any)?.optional),
      comment: String((g as any)?.comment ?? "").replace(/\r/g, "").trim().slice(0, 500),
      ...((g as any)?.removed ? { removed: true } : {}),
      ...((g as any)?.auto_declined ? { auto_declined: true } : {}),
    });
  }
  return out;
}

export function cleanReminders(v: unknown): EventReminder[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return "The reminders don't look right.";
  const out: EventReminder[] = [];
  const seen = new Set<string>();
  for (const r of v) {
    const type = (r as any)?.type === "email" ? "email" : (r as any)?.type === "popup" ? "popup" : null;
    const minutes = Math.trunc(Number((r as any)?.minutes));
    if (!type || !Number.isFinite(minutes) || minutes < 0 || minutes > CAL_LIMITS.reminderMinutes)
      return "A reminder can be at most 4 weeks before the event.";
    const time = /^\d{2}:\d{2}$/.test(String((r as any)?.time || "")) ? String((r as any).time) : undefined;
    const key = `${type}:${minutes}:${time || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(time ? { type, minutes, time } : { type, minutes });
  }
  if (out.length > CAL_LIMITS.reminders) return `An event can have up to ${CAL_LIMITS.reminders} reminders.`;
  return out.sort((a, b) => b.minutes - a.minutes);
}

export function cleanAttachments(v: unknown): AttachmentLink[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return "The attachments don't look right.";
  const out: AttachmentLink[] = [];
  for (const a of v) {
    const url = safeHttpUrl((a as any)?.url);
    if (!url) return "Attachment links have to start with http:// or https://.";
    out.push({ name: cleanText((a as any)?.name, 120) || url.slice(0, 120), url });
  }
  if (out.length > CAL_LIMITS.attachments) return `An event can have up to ${CAL_LIMITS.attachments} attachment links.`;
  return out;
}

export function cleanPermissions(v: unknown): GuestPermissions {
  const p = (v || {}) as Record<string, unknown>;
  // Google's defaults: guests can't modify, can invite others, can see the guest list.
  return {
    modify: p.modify === true,
    invite_others: p.invite_others !== false,
    see_guests: p.see_guests !== false,
  };
}

// ---------- Time zones (Intl only, no library) ----------
const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    dtfCache.set(tz, f);
  }
  return f;
}
/** Wall-clock parts of an instant in `tz`: {date: "YYYY-MM-DD", time: "HH:MM"}. */
export function zonedParts(d: Date, tz: string): { date: string; time: string } {
  const parts = dtf(tz).formatToParts(d);
  const g = (k: string) => parts.find((x) => x.type === k)?.value || "00";
  return { date: `${g("year")}-${g("month")}-${g("day")}`, time: `${g("hour")}:${g("minute")}` };
}
function tzOffsetMs(d: Date, tz: string): number {
  const p = zonedParts(d, tz);
  const asUtc = Date.parse(`${p.date}T${p.time}:00Z`);
  return asUtc - Math.floor(d.getTime() / 60000) * 60000;
}
/** The instant of a wall-clock date+time in `tz` (DST gaps resolve to the later reading, like Google). */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const guess = Date.parse(`${date}T${time || "00:00"}:00Z`);
  let utc = guess - tzOffsetMs(new Date(guess), tz);
  const again = guess - tzOffsetMs(new Date(utc), tz);
  if (again !== utc) utc = Math.max(utc, again);
  return new Date(utc);
}

// ---------- Occurrence instants (reminders, free/busy, invite mail) ----------
export interface EventLike {
  all_day: boolean;
  start: string | null;
  end: string | null;
  start_date: string | null;
  end_date: string | null;
  timezone?: string;
  exdates?: string[];
  [k: string]: any;
}
/** First day (YYYY-MM-DD) of the event in its own time zone. */
export function eventFirstDay(ev: EventLike, fallbackTz = "UTC"): string {
  if (ev.all_day) return ev.start_date || "";
  if (!ev.start) return "";
  return zonedParts(new Date(ev.start), validTz(ev.timezone) || fallbackTz).date;
}
/**
 * Occurrence start instants overlapping [fromMs, toMs), honouring exdates.
 * Timed series keep their wall-clock time in the event's time zone across DST.
 */
export function occurrenceStarts(ev: EventLike, fromMs: number, toMs: number, fallbackTz = "UTC"): { startMs: number; endMs: number; date: string }[] {
  const tz = validTz(ev.timezone) || fallbackTz;
  const firstDay = eventFirstDay(ev, fallbackTz);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDay)) return [];
  const durMs = ev.all_day
    ? (Math.max(0, Math.round((Date.parse(ev.end_date || firstDay) - Date.parse(firstDay)) / 86400000)) + 1) * 86400000
    : Math.max(0, Date.parse(ev.end || "") - Date.parse(ev.start || ""));
  const wallTime = ev.all_day ? "00:00" : zonedParts(new Date(ev.start!), tz).time;
  const rule = ruleFromFields(ev);
  const fromDay = addDaysYmd(zonedParts(new Date(fromMs), tz).date, -Math.ceil(durMs / 86400000) - 1);
  const toDay = addDaysYmd(zonedParts(new Date(toMs), tz).date, 1);
  const dates = rule.freq === "none" ? [firstDay] : occurrenceDates(rule, firstDay, toDay, fromDay);
  const ex = new Set(ev.exdates || []);
  const out: { startMs: number; endMs: number; date: string }[] = [];
  for (const date of dates) {
    if (ex.has(date)) continue;
    const startMs = ev.all_day ? zonedToUtc(date, "00:00", tz).getTime() : zonedToUtc(date, wallTime, tz).getTime();
    const endMs = startMs + durMs;
    if (startMs < toMs && endMs > fromMs) out.push({ startMs, endMs, date });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** When a reminder fires for an occurrence starting at startMs (all-day: `time` on the day `minutes` before). */
export function reminderDueMs(ev: EventLike, occDate: string, startMs: number, r: EventReminder, fallbackTz = "UTC"): number {
  if (ev.all_day) {
    const tz = validTz(ev.timezone) || fallbackTz;
    const daysBefore = Math.round(r.minutes / 1440);
    return zonedToUtc(addDaysYmd(occDate, -daysBefore), r.time || "09:00", tz).getTime();
  }
  return startMs - r.minutes * 60000;
}

/** Truncate a series so its last occurrence is before `date` ("this and following" split / delete). */
export function ruleEndingBefore(rule: RepeatRule, date: string): RepeatRule {
  return { ...rule, end: "on", until: addDaysYmd(date, -1), count: null };
}
/** How many occurrences of the series fall strictly before `date` (for splitting an "after N" series). */
export function occurrencesBefore(ev: EventLike, date: string, fallbackTz = "UTC"): number {
  const firstDay = eventFirstDay(ev, fallbackTz);
  const rule = ruleFromFields(ev);
  if (rule.freq === "none" || !firstDay) return firstDay && firstDay < date ? 1 : 0;
  const ex = new Set(ev.exdates || []);
  return occurrenceDates(rule, firstDay, date).filter((d) => !ex.has(d)).length;
}

// ---------- .ics (RFC 5545) ----------
const icsEsc = (s: string) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsUnesc = (s: string) =>
  String(s || "").replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
function fold(line: string): string {
  // Fold at 73 chars (continuation lines start with a space). Byte-exact folding is not
  // critical for the mail clients that read this; they unfold before parsing.
  if (line.length <= 73) return line;
  const parts = [line.slice(0, 73)];
  let rest = line.slice(73);
  while (rest.length > 72) {
    parts.push(" " + rest.slice(0, 72));
    rest = rest.slice(72);
  }
  if (rest) parts.push(" " + rest);
  return parts.join("\r\n");
}
const icsUtc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsDay = (ymd: string) => ymd.replace(/-/g, "");

export function rruleOf(rule: RepeatRule): string | null {
  if (rule.freq === "none") return null;
  const parts = [`FREQ=${rule.freq.toUpperCase()}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === "weekly" && rule.days?.length) parts.push(`BYDAY=${rule.days.map((d) => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][d]).join(",")}`);
  if (rule.end === "on" && rule.until) parts.push(`UNTIL=${icsDay(rule.until)}T235959Z`);
  if (rule.end === "after" && rule.count) parts.push(`COUNT=${rule.count}`);
  return parts.join(";");
}

export interface IcsOptions {
  method?: "PUBLISH" | "REQUEST" | "CANCEL";
  uid: string;
  organizerEmail?: string;
  organizerName?: string;
  sequence?: number;
  nowMs?: number;
  rsvp?: boolean;
}
/** One event as an .ics calendar (invite attachment / export). */
export function buildIcs(ev: EventLike & { title: string; location?: string; notes?: string; meeting_url?: string; guests?: EventGuest[]; reminders?: EventReminder[]; visibility?: string; show_as?: string }, o: IcsOptions): string {
  const lines: string[] = ["BEGIN:VCALENDAR", "PRODID:-//Rosen AI//Calendar//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", `METHOD:${o.method || "PUBLISH"}`, "BEGIN:VEVENT"];
  lines.push(`UID:${o.uid}`, `DTSTAMP:${icsUtc(o.nowMs ?? Date.now())}`, `SEQUENCE:${o.sequence || 0}`);
  if (o.method === "CANCEL") lines.push("STATUS:CANCELLED");
  if (ev.all_day) {
    lines.push(`DTSTART;VALUE=DATE:${icsDay(ev.start_date!)}`);
    lines.push(`DTEND;VALUE=DATE:${icsDay(addDaysYmd(ev.end_date || ev.start_date!, 1))}`); // DTEND is exclusive for all-day
  } else {
    lines.push(`DTSTART:${icsUtc(Date.parse(ev.start!))}`, `DTEND:${icsUtc(Date.parse(ev.end!))}`);
  }
  const rule = ruleFromFields(ev);
  const rr = rruleOf(rule);
  if (rr) lines.push(`RRULE:${rr}`);
  if (ev.exdates?.length) lines.push(`EXDATE${ev.all_day ? ";VALUE=DATE" : ""}:${ev.exdates.map(icsDay).join(",")}`);
  lines.push(`SUMMARY:${icsEsc(ev.title)}`);
  if (ev.location) lines.push(`LOCATION:${icsEsc(ev.location)}`);
  const desc = [ev.notes || "", ev.meeting_url ? `Join: ${ev.meeting_url}` : ""].filter(Boolean).join("\n\n");
  if (desc) lines.push(`DESCRIPTION:${icsEsc(desc)}`);
  if (ev.meeting_url) lines.push(`URL:${ev.meeting_url}`);
  if (ev.visibility === "private") lines.push("CLASS:PRIVATE");
  else if (ev.visibility === "public") lines.push("CLASS:PUBLIC");
  lines.push(`TRANSP:${ev.show_as === "free" ? "TRANSPARENT" : "OPAQUE"}`);
  if (o.organizerEmail) lines.push(`ORGANIZER${o.organizerName ? `;CN=${icsEsc(o.organizerName)}` : ""}:mailto:${o.organizerEmail}`);
  for (const g of ev.guests || []) {
    const partstat = { accepted: "ACCEPTED", declined: "DECLINED", tentative: "TENTATIVE", needsAction: "NEEDS-ACTION" }[g.status];
    lines.push(`ATTENDEE;PARTSTAT=${partstat};ROLE=${g.optional ? "OPT-PARTICIPANT" : "REQ-PARTICIPANT"}${o.rsvp ? ";RSVP=TRUE" : ""}:mailto:${g.email}`);
  }
  for (const r of ev.reminders || []) {
    lines.push("BEGIN:VALARM", `ACTION:${r.type === "email" ? "EMAIL" : "DISPLAY"}`, `TRIGGER:-PT${r.minutes}M`, `DESCRIPTION:${icsEsc(ev.title)}`, "END:VALARM");
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

export interface ParsedIcsEvent {
  title: string;
  all_day: boolean;
  start: string | null;
  end: string | null;
  start_date: string | null;
  end_date: string | null;
  location: string;
  notes: string;
  meeting_url: string;
  timezone: string;
  guests: { email: string; optional: boolean }[];
  reminders: EventReminder[];
  exdates: string[];
  visibility: Visibility;
  show_as: ShowAs;
  rule: RepeatRule;
}
const DAY_CODE: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
function parseIcsDateTime(v: string, tzid: string): { ms: number; date: string; allDay: boolean } | null {
  v = v.trim();
  let m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return { ms: Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`), date: `${m[1]}-${m[2]}-${m[3]}`, allDay: true };
  m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const time = `${m[4]}:${m[5]}`;
  if (m[7]) return { ms: Date.parse(`${date}T${time}:${m[6] || "00"}Z`), date, allDay: false };
  const tz = validTz(tzid);
  // Floating time (no zone): read it in the importing browser's zone — the caller passes it as tzid fallback.
  return { ms: tz ? zonedToUtc(date, time, tz).getTime() : Date.parse(`${date}T${time}:00`), date, allDay: false };
}
/** Parse an .ics file (Google/Apple/Outlook export) into Rosen events. Unknown bits are skipped, never fatal. */
export function parseIcs(text: string, fallbackTz = ""): ParsedIcsEvent[] {
  const raw = String(text || "").replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const blocks = raw.split(/BEGIN:VEVENT/i).slice(1);
  const out: ParsedIcsEvent[] = [];
  for (const block of blocks.slice(0, 500)) {
    const body = block.split(/END:VEVENT/i)[0];
    const props = new Map<string, { params: Record<string, string>; value: string }[]>();
    let alarm: { action: string; trigger: string } | null = null;
    const alarms: { action: string; trigger: string }[] = [];
    for (const line of body.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const [namePart, ...paramParts] = line.slice(0, idx).split(";");
      const name = namePart.trim().toUpperCase();
      const value = line.slice(idx + 1);
      if (name === "BEGIN" && value.trim().toUpperCase() === "VALARM") alarm = { action: "DISPLAY", trigger: "" };
      else if (name === "END" && value.trim().toUpperCase() === "VALARM") {
        if (alarm) alarms.push(alarm);
        alarm = null;
      } else if (alarm) {
        if (name === "ACTION") alarm.action = value.trim().toUpperCase();
        if (name === "TRIGGER") alarm.trigger = value.trim();
      } else {
        const params: Record<string, string> = {};
        for (const p of paramParts) {
          const eq = p.indexOf("=");
          if (eq > 0) params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).trim().replace(/^"|"$/g, "");
        }
        if (!props.has(name)) props.set(name, []);
        props.get(name)!.push({ params, value });
      }
    }
    const one = (n: string) => props.get(n)?.[0];
    if ((one("STATUS")?.value || "").trim().toUpperCase() === "CANCELLED") continue;
    const ds = one("DTSTART");
    if (!ds) continue;
    const tzid = ds.params.TZID || fallbackTz;
    const start = parseIcsDateTime(ds.value, tzid);
    if (!start) continue;
    const de = one("DTEND");
    const end = de ? parseIcsDateTime(de.value, de.params.TZID || tzid) : null;
    const title = cleanText(icsUnesc(one("SUMMARY")?.value || ""), 120) || "(no title)";
    // Recurrence
    const rule: RepeatRule = { freq: "none", interval: 1, days: null, monthly: null, end: "never", until: null, count: null };
    const rr = one("RRULE")?.value || "";
    if (rr) {
      const kv: Record<string, string> = Object.fromEntries(rr.split(";").map((s) => s.split("=").map((x) => x.trim().toUpperCase())));
      const freq = ({ DAILY: "daily", WEEKLY: "weekly", MONTHLY: "monthly", YEARLY: "yearly" } as Record<string, string>)[kv.FREQ || ""];
      if (freq) {
        rule.freq = freq as RepeatRule["freq"];
        rule.interval = Math.min(99, Math.max(1, parseInt(kv.INTERVAL || "1", 10) || 1));
        if (freq === "weekly" && kv.BYDAY) {
          const days = kv.BYDAY.split(",").map((d: string) => DAY_CODE[d.replace(/^[+-]?\d+/, "")]).filter((d: number | undefined): d is number => d !== undefined);
          if (days.length) rule.days = [...new Set(days)].sort((a: number, b: number) => a - b);
        }
        if (freq === "monthly") rule.monthly = kv.BYDAY ? "weekday" : "day";
        if (kv.COUNT) {
          rule.end = "after";
          rule.count = Math.min(730, Math.max(1, parseInt(kv.COUNT, 10) || 1));
        } else if (kv.UNTIL) {
          const u = parseIcsDateTime(kv.UNTIL, tzid);
          if (u) {
            rule.end = "on";
            rule.until = u.date;
          }
        }
      }
    }
    const exdates = (props.get("EXDATE") || [])
      .flatMap((p) => p.value.split(","))
      .map((v) => parseIcsDateTime(v, tzid)?.date)
      .filter(Boolean) as string[];
    const guests = (props.get("ATTENDEE") || [])
      .map((p) => ({ email: normEmail(p.value.replace(/^mailto:/i, "")), optional: (p.params.ROLE || "").toUpperCase() === "OPT-PARTICIPANT" }))
      .filter((g) => isEmail(g.email))
      .slice(0, CAL_LIMITS.guests);
    const reminders: EventReminder[] = [];
    for (const a of alarms) {
      const m = a.trigger.match(/^-?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/i);
      if (!m) continue;
      const minutes = (parseInt(m[1] || "0", 10) * 1440 + parseInt(m[2] || "0", 10) * 60 + parseInt(m[3] || "0", 10)) | 0;
      if (minutes <= CAL_LIMITS.reminderMinutes) reminders.push({ type: a.action === "EMAIL" ? "email" : "popup", minutes });
    }
    const url = safeHttpUrl(one("URL")?.value || "");
    const cls = (one("CLASS")?.value || "").trim().toUpperCase();
    out.push({
      title,
      all_day: start.allDay,
      start: start.allDay ? null : new Date(start.ms).toISOString(),
      end: start.allDay ? null : new Date(end && end.ms > start.ms ? end.ms : start.ms + 3600000).toISOString(),
      start_date: start.allDay ? start.date : null,
      // DTEND for all-day is exclusive in .ics, inclusive in Rosen.
      end_date: start.allDay ? addDaysYmd(end?.date && end.date > start.date ? end.date : addDaysYmd(start.date, 1), -1) : null,
      location: cleanText(icsUnesc(one("LOCATION")?.value || ""), 200),
      notes: icsUnesc(one("DESCRIPTION")?.value || "").trim().slice(0, 2000),
      meeting_url: url,
      timezone: validTz(ds.params.TZID || ""),
      guests,
      reminders: reminders.slice(0, CAL_LIMITS.reminders),
      exdates: [...new Set(exdates)].slice(0, 366),
      visibility: cls === "PRIVATE" ? "private" : cls === "PUBLIC" ? "public" : "default",
      show_as: (one("TRANSP")?.value || "").trim().toUpperCase() === "TRANSPARENT" ? "free" : "busy",
      rule,
    });
  }
  return out;
}
export { fieldsFromRule };
