// 🗓️ Reservations (26 Dec 2026). Shared by the Worker (worker/reservations.ts), the app and the tests.
//
// Any signed-in Rosen user can open ONE booking page with their own 🧾 Menu (services + prices). Anyone with the
// link (no account needed — guests welcome) can send a DROP-OFF request; when the owner marks the job done, the
// customer comes back to the same page (private link) and sends a PICK-UP request. Every request waits for the owner
// to approve it (nothing is booked automatically).
//
// Firestore:
//   reservation_pages/{pageId}                 the owner's page (title, intro, availability, menu, options)
//   reservation_pages/{pageId}/requests/{id}   one job: drop-off details → status → pick-up
//   users/{uid}.resv_page                      the owner's page id (one page per account)
//   resv_rate/{hash}                           public-submit counters (hashed IP + UTC day), no raw IPs stored
// The customer's private link carries a random key; only its SHA-256 is stored on the request.

export const RESV_PAGES = "reservation_pages";
export const RESV_RATE = "resv_rate";
/** Page ids: same strength as share links (24 url-safe chars ≈ 144 bits). */
export const RESV_PAGE_RE = /^[A-Za-z0-9_-]{22,64}$/;
export const RESV_REQ_RE = /^[A-Za-z0-9]{12,40}$/;
export const RESV_KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;

/** Defaults Max can change. Pro numbers are never prices. */
export const RESV_LIMITS = {
  free: { menuItems: 8, openRequests: 30 },
  pro: { menuItems: 30, openRequests: 150 },
  /** public submissions per hashed IP per UTC day (drop-offs + pick-ups) */
  perIpPerDay: 6,
  /** open (not finished/declined) requests one email may have on one page */
  perEmailOpen: 2,
  /** new drop-off requests one page accepts per UTC day */
  perPagePerDay: 25,
  /** emails an owner can send customers per UTC day (approve / ready / decline) */
  emailsPerOwnerPerDay: 30,
  /** preferred times a customer can suggest */
  maxTimes: 3,
  /** calendar event length for a drop-off / pick-up slot */
  slotMinutes: 30,
  /** finished / declined jobs are deleted this many days after they close */
  keepClosedDays: 90,
  /** 🧬 duplicate protection (Max, 26 Dec): a new drop-off that's too similar to an OPEN request on the same page,
   * made in the last `dupWindowDays`, isn't saved; the customer gets "you already have a request in". */
  dup: {
    windowDays: 30,
    /** issue texts at least this similar (0–1, letter-trigram overlap) count as "the same problem" */
    issue: 0.6,
    /** with a different email/phone, the name must be this close AND the issue this close */
    nameStrict: 0.85,
    issueStrict: 0.8,
    /** same contact + same name + same device + same service + specs this close = the same machine */
    specs: 0.6,
    /** "send me my link again" emails per request per day */
    linkMailHours: 24,
  },
} as const;

export const TEXT_MAX = { title: 80, intro: 600, availability: 300, itemName: 60, itemPrice: 20, itemDesc: 200, name: 80, specs: 1000, issue: 1500, notes: 1500, email: 200, phone: 25, message: 800, spot: 120 } as const;

export type Device = "computer" | "laptop";
export type Transport = "shipping" | "meetup";
export type ResvStatus =
  | "pending" // drop-off request waiting for the owner
  | "approved" // drop-off approved (time chosen, or shipping on its way)
  | "in_progress" // the owner has the device and is working on it
  | "done" // finished → the customer is asked to request a pick-up time
  | "pickup_requested" // customer sent a pick-up request
  | "pickup_approved" // pick-up time approved
  | "picked_up" // closed: back with the customer
  | "declined" // closed: drop-off declined
  | "cancelled"; // closed: cancelled by the owner
export const STATUSES: ResvStatus[] = ["pending", "approved", "in_progress", "done", "pickup_requested", "pickup_approved", "picked_up", "declined", "cancelled"];
export const CLOSED: ResvStatus[] = ["picked_up", "declined", "cancelled"];
/** Jobs that hold the "one PC at a time" slot (the owner has it, or has said yes to it). */
export const ACTIVE: ResvStatus[] = ["approved", "in_progress", "done", "pickup_requested", "pickup_approved"];
export const isClosed = (s: string) => (CLOSED as string[]).includes(s);
export const isActive = (s: string) => (ACTIVE as string[]).includes(s);

export interface MenuItem {
  id: string;
  name: string;
  price: string; // free text: "$20", "from $30", "free"
  desc: string;
}

export interface ResvPageSettings {
  title: string;
  intro: string;
  availability: string;
  menu: MenuItem[];
  shipping: boolean; // customers may ship the device to the owner
  meetup: boolean; // customers may meet up / drop off in person
  one_at_a_time: boolean; // only one active job: new drop-offs close while one is active
  open: boolean; // taking new drop-off requests
  reply_to_me: boolean; // emails to customers get Reply-To: the owner's sign-in email
}

export const DEFAULT_SETTINGS: ResvPageSettings = {
  title: "",
  intro: "",
  availability: "",
  menu: [],
  shipping: true,
  meetup: true,
  one_at_a_time: true,
  open: true,
  reply_to_me: false,
};

/** What anyone with the link sees. No owner uid/email, no address, no other customers. */
export interface PublicPage {
  title: string;
  intro: string;
  availability: string;
  menu: MenuItem[];
  shipping: boolean;
  meetup: boolean;
  open: boolean;
  busy: boolean; // one-at-a-time and a job is active → drop-offs paused
  mine?: boolean;
}

export interface PickupInfo {
  times: string[];
  tz: string;
  note: string;
  requested_at?: string | null;
  time?: string | null; // approved
  place?: string; // meetup spot the owner confirmed for the pick-up
}

/** One request as the OWNER sees it. */
export interface ResvRequest {
  id: string;
  status: ResvStatus;
  name: string;
  device: Device;
  specs: string;
  issue: string;
  service_id: string;
  service_name: string;
  service_price: string;
  email: string;
  phone: string;
  transport: Transport;
  times: string[];
  tz: string;
  notes: string;
  time: string | null; // approved drop-off time
  message: string; // the owner's last message to the customer
  pickup: PickupInfo | null;
  /** customer's suggested meetup spot (optional) and the spot the owner confirmed — never the owner's home */
  spot: string;
  place: string;
  created_at: string | null;
  updated_at: string | null;
}

/** One request as the CUSTOMER sees it (their own private link). */
export interface CustomerView {
  id: string;
  status: ResvStatus;
  name: string;
  service_name: string;
  transport: Transport;
  time: string | null;
  message: string;
  pickup: PickupInfo | null;
  place: string;
  page_title: string;
}

// ---------- cleaning ----------
const oneLine = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const multiLine = (v: unknown, max: number) =>
  String(v ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim()
    .slice(0, max);
export const EMAIL_RE = /^[^\s<>@,;"']+@[^\s<>@,;"']+\.[^\s<>@,;"']{2,}$/;
export const PHONE_RE = /^\+?[0-9 ()./-]{5,25}$/;

export function cleanMenu(v: unknown, max: number): MenuItem[] | string {
  if (!Array.isArray(v)) return [];
  if (v.length > max) return `Your menu can have up to ${max} items.`;
  const out: MenuItem[] = [];
  const ids = new Set<string>();
  for (const raw of v) {
    const name = oneLine(raw?.name, TEXT_MAX.itemName);
    if (!name) continue;
    let id = typeof raw?.id === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(raw.id) ? raw.id : "";
    while (!id || ids.has(id)) id = randomId(8);
    ids.add(id);
    out.push({ id, name, price: oneLine(raw?.price, TEXT_MAX.itemPrice), desc: multiLine(raw?.desc, TEXT_MAX.itemDesc) });
  }
  return out;
}

export function cleanSettings(body: any, maxItems: number, prev: ResvPageSettings = DEFAULT_SETTINGS): ResvPageSettings | string {
  const pick = <K extends keyof ResvPageSettings>(k: K) => (body && k in body ? body[k] : prev[k]);
  const title = oneLine(pick("title"), TEXT_MAX.title);
  if (!title) return "Give your booking page a title.";
  const menu = cleanMenu(pick("menu"), maxItems);
  if (typeof menu === "string") return menu;
  if (!menu.length) return "Add at least one thing to your menu.";
  const shipping = Boolean(pick("shipping"));
  const meetup = Boolean(pick("meetup"));
  if (!shipping && !meetup) return "Turn on shipping, meetup or both.";
  return {
    title,
    intro: multiLine(pick("intro"), TEXT_MAX.intro),
    availability: multiLine(pick("availability"), TEXT_MAX.availability),
    menu,
    shipping,
    meetup,
    one_at_a_time: Boolean(pick("one_at_a_time")),
    open: Boolean(pick("open")),
    reply_to_me: Boolean(pick("reply_to_me")),
  };
}

/** Preferred times: ISO strings (UTC) in the future, at most a year ahead, max 3, no duplicates. */
export function cleanTimes(v: unknown, now: number): string[] | string {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const raw of v.slice(0, 10)) {
    const ms = Date.parse(String(raw || ""));
    if (!Number.isFinite(ms)) continue;
    if (ms < now - 5 * 60_000) return "Pick a time in the future.";
    if (ms > now + 366 * 86400_000) return "Pick a time within the next year.";
    const iso = new Date(ms).toISOString();
    if (!out.includes(iso)) out.push(iso);
  }
  if (out.length > RESV_LIMITS.maxTimes) return `Suggest up to ${RESV_LIMITS.maxTimes} times.`;
  return out.sort();
}

export const cleanTz = (v: unknown) => {
  const tz = String(v || "");
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz) || tz.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
};

export interface DropoffInput {
  name: string;
  device: Device;
  specs: string;
  issue: string;
  service_id: string;
  email: string;
  phone: string;
  transport: Transport;
  times: string[];
  tz: string;
  notes: string;
  spot: string;
}

/** Validates a public drop-off form. Error strings are English; the app maps `code` to its own language. */
export function cleanDropoff(body: any, page: { menu: MenuItem[]; shipping: boolean; meetup: boolean }, now: number): DropoffInput | { error: string; code: string } {
  const name = oneLine(body?.name, TEXT_MAX.name);
  if (!name) return { error: "Please tell us your name.", code: "name" };
  const device = body?.device === "laptop" ? "laptop" : body?.device === "computer" ? "computer" : null;
  if (!device) return { error: "Pick computer or laptop.", code: "device" };
  const issue = multiLine(body?.issue, TEXT_MAX.issue);
  if (!issue) return { error: "Please describe the issue.", code: "issue" };
  const service_id = String(body?.service_id || "");
  if (!page.menu.some((m) => m.id === service_id)) return { error: "Pick something from the menu.", code: "service" };
  const email = oneLine(body?.email, TEXT_MAX.email).toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: "That email doesn't look right.", code: "email" };
  const phone = oneLine(body?.phone, TEXT_MAX.phone);
  if (phone && !PHONE_RE.test(phone)) return { error: "That phone number doesn't look right.", code: "phone" };
  const transport = body?.transport === "shipping" ? "shipping" : body?.transport === "meetup" ? "meetup" : null;
  if (!transport || (transport === "shipping" && !page.shipping) || (transport === "meetup" && !page.meetup))
    return { error: "Pick how the device gets to the owner.", code: "transport" };
  const times = cleanTimes(body?.times, now);
  if (typeof times === "string") return { error: times, code: "times" };
  if (transport === "meetup" && !times.length) return { error: "Suggest at least one drop-off time.", code: "times" };
  return {
    name,
    device,
    specs: multiLine(body?.specs, TEXT_MAX.specs),
    issue,
    service_id,
    email,
    phone,
    transport,
    times: transport === "meetup" ? times : [],
    tz: cleanTz(body?.tz),
    notes: multiLine(body?.notes, TEXT_MAX.notes),
    spot: transport === "meetup" ? oneLine(body?.spot, TEXT_MAX.spot) : "",
  };
}

// ---------- 🧬 duplicate protection ----------
/** "Max.Smith+pc@GMail.com" → "maxsmith@gmail.com" (dots ignored for Gmail, +tags ignored everywhere). */
export function normEmail(v: string): string {
  const e = String(v || "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at).replace(/\+.*$/, "");
  let dom = e.slice(at + 1);
  if (dom === "googlemail.com") dom = "gmail.com";
  if (dom === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${dom}`;
}
/** Digits only, last 10 (so "+1 (704) 555-0101" = "704-555-0101"). Empty if too short to mean anything. */
export function normPhone(v: string): string {
  const d = String(v || "").replace(/\D+/g, "");
  return d.length >= 7 ? d.slice(-10) : "";
}
/** Lower case, accents off, punctuation → spaces, single spaces. Works for Cyrillic too. */
export function normText(v: string): string {
  return String(v || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
function trigrams(t: string): Map<string, number> {
  const m = new Map<string, number>();
  const s = ` ${t} `;
  for (let i = 0; i + 3 <= s.length; i++) {
    const g = s.slice(i, i + 3);
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}
/** 0–1 similarity (Sørensen–Dice over letter trigrams) after normText. Word order and typos matter little. */
export function similarity(a: string, b: string): number {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = trigrams(x);
  const B = trigrams(y);
  let both = 0;
  let total = 0;
  for (const n of A.values()) total += n;
  for (const n of B.values()) total += n;
  for (const [g, n] of A) both += Math.min(n, B.get(g) || 0);
  return total ? (2 * both) / total : 0;
}

export interface DupCandidate {
  id: string;
  status: string;
  name: string;
  email: string;
  phone: string;
  device: string;
  service_id: string;
  issue: string;
  specs: string;
  created_at: string | null;
}
/** The open request a new drop-off duplicates, or null. Rules (defaults in RESV_LIMITS.dup):
 *  1. same contact (email or phone) + the issue at least `issue` similar;
 *  2. same contact + name ≥ `nameStrict` + same device + same service + both gave specs and they're ≥ `specs` alike;
 *  3. different contact but name ≥ `nameStrict` AND issue ≥ `issueStrict` (same person, new email). */
export function findDuplicate(form: Pick<DropoffInput, "name" | "email" | "phone" | "device" | "service_id" | "issue" | "specs">, open: DupCandidate[], now: number): DupCandidate | null {
  const D = RESV_LIMITS.dup;
  const since = now - D.windowDays * 86400_000;
  const em = normEmail(form.email);
  const ph = normPhone(form.phone);
  for (const c of open) {
    if (isClosed(c.status)) continue;
    const at = Date.parse(String(c.created_at || ""));
    if (Number.isFinite(at) && at < since) continue;
    const contact = (em && normEmail(c.email) === em) || (ph && normPhone(c.phone) === ph);
    const issue = similarity(form.issue, c.issue);
    const name = similarity(form.name, c.name);
    if (contact && issue >= D.issue) return c;
    if (contact && name >= D.nameStrict && form.device === c.device && form.service_id === c.service_id && form.specs && c.specs && similarity(form.specs, c.specs) >= D.specs) return c;
    if (!contact && name >= D.nameStrict && issue >= D.issueStrict) return c;
  }
  return null;
}
/** A pick-up request that repeats the one already waiting (same times, or same note with overlapping times). */
export function samePickup(prev: { times: string[]; note: string } | null | undefined, next: { times: string[]; note: string }): boolean {
  if (!prev || !Array.isArray(prev.times)) return false;
  const a = new Set(prev.times.map((t) => new Date(t).toISOString()));
  const b = next.times.map((t) => new Date(t).toISOString());
  const sameSet = a.size === new Set(b).size && b.every((t) => a.has(t));
  if (sameSet) return true;
  const overlap = b.some((t) => a.has(t));
  return overlap && (normText(prev.note) === normText(next.note) || similarity(prev.note, next.note) >= 0.8);
}

export function cleanPickup(body: any, now: number): { times: string[]; tz: string; note: string } | { error: string; code: string } {
  const times = cleanTimes(body?.times, now);
  if (typeof times === "string") return { error: times, code: "times" };
  if (!times.length) return { error: "Suggest at least one pick-up time.", code: "times" };
  return { times, tz: cleanTz(body?.tz), note: multiLine(body?.note, TEXT_MAX.notes) };
}

// ---------- ids, links ----------
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export function randomId(len = 24): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => ALPHABET[b & 63]).join("");
}

/** /b/<pageId> → pageId (the public booking page). */
export function bookingIdFromPath(path: string): string | null {
  const m = String(path || "").match(/^\/b\/([A-Za-z0-9_-]{22,64})\/?$/);
  return m ? m[1] : null;
}
/** ?r=<reqId>.<key> → the customer's private request link. */
export function parseReqParam(v: string | null): { id: string; key: string } | null {
  const m = String(v || "").match(/^([A-Za-z0-9]{12,40})\.([A-Za-z0-9_-]{20,64})$/);
  return m ? { id: m[1], key: m[2] } : null;
}
export const bookingUrl = (origin: string, pageId: string) => `${origin.replace(/\/+$/, "")}/b/${pageId}`;
export const requestUrl = (origin: string, pageId: string, reqId: string, key: string) => `${bookingUrl(origin, pageId)}?r=${reqId}.${key}`;

/** Browser memory of "my requests on this page" (customers without an account). */
export const myRequestsKey = (pageId: string) => `rosen_resv:${pageId}`;

// ---------- Telegram buttons ----------
/** callback_data "rv:a:<pageId>:<reqId>" (approve) / "rv:d:…" (decline). ≤ 64 bytes. */
export function resvCallback(action: "a" | "d", pageId: string, reqId: string): string {
  return `rv:${action}:${pageId}:${reqId}`;
}
export function parseResvCallback(data: unknown): { action: "a" | "d"; pageId: string; reqId: string } | null {
  const m = String(data || "").match(/^rv:([ad]):([A-Za-z0-9_-]{22,30}):([A-Za-z0-9]{12,24})$/);
  return m ? { action: m[1] as "a" | "d", pageId: m[2], reqId: m[3] } : null;
}

/** Formats an ISO time in a zone, e.g. "Sat 2 Jan, 14:30". */
export function fmtTime(iso: string | null | undefined, tz: string, locale?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale || "en-GB", { timeZone: cleanTz(tz), weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }
}
