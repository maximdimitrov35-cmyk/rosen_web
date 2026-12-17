// 📡 Private calendar feed link (16 Dec 2026, Max's request): one secret read-only .ics link per account, so
// another calendar app (or Muse, for Max's morning recap) can subscribe to the Rosen Calendar.
// Pure part, shared by the Worker (builds the feed) and the browser (types + limits). No guest emails, ever.
import { addDaysYmd, ruleFromFields, weekdayOrdinal, weekdayOf, type RepeatRule } from "./recurrence";
import { occurrenceStarts, rruleOf, validTz, zonedParts, zonedToUtc, type EventLike } from "./calendarExtras";

export const CAL_FEED = {
  pastDays: 30, // the feed covers 30 days back …
  futureDays: 365, // … to 365 days ahead (?days=N shortens the future part, 1–365)
  perHour: 60, // requests per token per hour
  maxEvents: 1500,
  cacheSeconds: 300,
} as const;

/** State the Settings panel shows. The full link only comes back from create / reset / copy. */
export interface CalFeedState {
  on: boolean;
  masked: string | null; // ".../api/cal/feed/AbCd…••••.ics"
  created_at: string | null;
}

export const FEED_TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
export const feedPath = (token: string) => `/api/cal/feed/${token}.ics`;
export const maskFeedUrl = (base: string, hint: string) => `${base.replace(/\/+$/, "")}/api/cal/feed/${hint}…••••.ics`;

/** One event as it goes into the feed (own event or an invite the owner accepted / said maybe to). */
export interface FeedEvent extends EventLike {
  id: string;
  title: string;
  location?: string;
  notes?: string;
  meeting_url?: string | null;
  visibility?: string;
  show_as?: string;
  event_type?: string;
  study_plan_id?: string | null;
  /** Only for invited events: the owner's own answer. */
  my_status?: "accepted" | "tentative";
  /** Only for invited events: the organizer's uid (keeps UIDs unique). Never an email. */
  organizer_uid?: string;
}

const esc = (s: string) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function fold(line: string): string {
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
const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const day = (ymd: string) => ymd.replace(/-/g, "");
const local = (ymd: string, hm: string) => `${day(ymd)}T${hm.replace(":", "")}00`;
const safeTzid = (tz: string) => (/^[A-Za-z0-9_+\-/]{1,64}$/.test(tz) ? tz : "UTC");

/** RRULE for the feed: rruleOf() plus monthly "third Wednesday" and an UNTIL that's right in the event's zone. */
export function feedRrule(rule: RepeatRule, firstDay: string, allDay: boolean, wall: string, tz: string): string | null {
  const base = rruleOf(rule);
  if (!base) return null;
  let parts = base.split(";").filter((p) => !p.startsWith("UNTIL="));
  if (rule.freq === "monthly" && rule.monthly === "weekday") {
    const code = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][weekdayOf(firstDay)];
    parts.push(`BYDAY=${weekdayOrdinal(firstDay)}${code}`);
  }
  if (rule.end === "on" && rule.until) {
    // UNTIL is inclusive: the last occurrence starts on `until` at the event's wall time.
    parts.push(allDay ? `UNTIL=${day(rule.until)}` : `UNTIL=${utc(zonedToUtc(rule.until, wall, tz).getTime())}`);
  }
  parts = parts.filter(Boolean);
  return parts.join(";");
}

const TYPE_LABEL: Record<string, { cat: string; emoji: string }> = {
  exam: { cat: "Test", emoji: "📝" },
  focus: { cat: "Focus", emoji: "🎯" },
  ooo: { cat: "Out of office", emoji: "🌴" },
  working: { cat: "Working location", emoji: "🏢" },
};

/** The whole feed. Events outside [fromMs, toMs) — every occurrence — are left out. */
export function buildFeedIcs(events: FeedEvent[], o: { ownerTz: string; nowMs: number; fromMs: number; toMs: number; name?: string }): string {
  const ownerTz = validTz(o.ownerTz) || "UTC";
  const out: string[] = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Rosen AI//Calendar feed//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(o.name || "Rosen Calendar")}`,
    `X-WR-TIMEZONE:${safeTzid(ownerTz)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  let n = 0;
  for (const ev of events) {
    if (n >= CAL_FEED.maxEvents) break;
    const tz = validTz(ev.timezone) || ownerTz;
    if (!occurrenceStarts(ev, o.fromMs, o.toMs, tz).length) continue; // nothing inside the window
    const rule = ruleFromFields(ev as any);
    const isUtc = tz === "UTC" || tz === "Etc/UTC";
    const L: string[] = ["BEGIN:VEVENT", `UID:${ev.organizer_uid ? `${ev.organizer_uid}-` : ""}${ev.id}@rosen-ai`, `DTSTAMP:${utc(o.nowMs)}`];
    let firstDay: string;
    let wall = "00:00";
    if (ev.all_day) {
      firstDay = ev.start_date!;
      L.push(`DTSTART;VALUE=DATE:${day(firstDay)}`, `DTEND;VALUE=DATE:${day(addDaysYmd(ev.end_date || firstDay, 1))}`);
    } else {
      const s = zonedParts(new Date(ev.start!), tz);
      const e = zonedParts(new Date(ev.end || ev.start!), tz);
      firstDay = s.date;
      wall = s.time;
      if (isUtc) L.push(`DTSTART:${utc(Date.parse(ev.start!))}`, `DTEND:${utc(Date.parse(ev.end || ev.start!))}`);
      else L.push(`DTSTART;TZID=${safeTzid(tz)}:${local(s.date, s.time)}`, `DTEND;TZID=${safeTzid(tz)}:${local(e.date, e.time)}`);
    }
    const rr = feedRrule(rule, firstDay, ev.all_day, wall, tz);
    if (rr) {
      L.push(`RRULE:${rr}`);
      const ex = (ev.exdates || []).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
      if (ex.length) {
        if (ev.all_day) L.push(`EXDATE;VALUE=DATE:${ex.map(day).join(",")}`);
        else if (isUtc) L.push(`EXDATE:${ex.map((d) => utc(zonedToUtc(d, wall, tz).getTime())).join(",")}`);
        else L.push(`EXDATE;TZID=${safeTzid(tz)}:${ex.map((d) => local(d, wall)).join(",")}`);
      }
    }
    const type = TYPE_LABEL[ev.event_type || ""];
    const isStudyBlock = !!ev.study_plan_id || /^📚/.test(ev.title);
    let title = ev.title || "(no title)";
    if (type && !isStudyBlock && !title.startsWith(type.emoji)) title = `${type.emoji} ${title}`;
    L.push(`SUMMARY:${esc(title)}`);
    if (ev.location) L.push(`LOCATION:${esc(ev.location)}`);
    const desc = [ev.notes || "", ev.meeting_url ? `Join: ${ev.meeting_url}` : ""].filter(Boolean).join("\n\n");
    if (desc) L.push(`DESCRIPTION:${esc(desc)}`);
    if (ev.meeting_url && /^https?:\/\//i.test(ev.meeting_url)) L.push(`URL:${ev.meeting_url}`);
    const cats = [isStudyBlock ? "Study" : "", type?.cat || ""].filter(Boolean);
    if (cats.length) L.push(`CATEGORIES:${cats.map(esc).join(",")}`);
    L.push(`X-ROSEN-TYPE:${isStudyBlock ? "study" : ev.event_type || "event"}`);
    if (ev.visibility === "private") L.push("CLASS:PRIVATE");
    L.push(`TRANSP:${ev.show_as === "free" ? "TRANSPARENT" : "OPAQUE"}`);
    if (ev.my_status) {
      // The owner's own answer only — never anyone's email.
      L.push(`STATUS:${ev.my_status === "tentative" ? "TENTATIVE" : "CONFIRMED"}`, `X-ROSEN-MY-STATUS:${ev.my_status === "tentative" ? "TENTATIVE" : "ACCEPTED"}`);
    } else L.push("STATUS:CONFIRMED");
    L.push("END:VEVENT");
    out.push(...L);
    n++;
  }
  out.push("END:VCALENDAR");
  return out.map(fold).join("\r\n") + "\r\n";
}
