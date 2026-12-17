// 📡 Private calendar feed link (16 Dec 2026, Max's request) — Worker side.
//
//   GET    /api/calendar/feed          (signed in) → CalFeedState (masked link only)
//   POST   /api/calendar/feed          (signed in) {tz} → create → { state, url }   (409 if one exists)
//   POST   /api/calendar/feed/reset    (signed in) {tz} → new link; the old one dies at once → { state, url }
//   POST   /api/calendar/feed/copy     (signed in) → { url } (the owner can copy their link again)
//   DELETE /api/calendar/feed          (signed in) → turned off, link deleted
//   GET    /api/cal/feed/<token>.ics   PUBLIC, the token is the gate → text/calendar
//
// Storage (server-only collections, the browser never reads Firestore directly):
//   cal_feeds/{sha256(token)}  { uid, created_at, rl_hour, rl_n }      — the lookup; the token itself is never stored here
//   cal_feed_owners/{uid}      { hash, hint, token_enc, tz, created_at } — token_enc = AES-GCM, so the owner can Copy again
// Lookup is by hash, then the stored hash is compared in constant time. 128+ bits: 32 random bytes, base64url.
import { Firestore, toFields, type Doc, type Env } from "./firestore";
import { eventOut, listEvents } from "./planner";
import { appUrl } from "./automail";
import { INVITES } from "./calendar";
import { guestsOut, validTz } from "../src/calendarExtras";
import { CAL_FEED, FEED_TOKEN_RE, buildFeedIcs, feedPath, maskFeedUrl, type CalFeedState, type FeedEvent } from "../src/calfeed";

export const FEEDS = "cal_feeds";
export const FEED_OWNERS = "cal_feed_owners";

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (s: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/** Constant-time string compare (same length check first; hashes are always 64 hex chars). */
export function sameHash(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function newFeedToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32))); // 256 bits
}

// The owner's copy of the token is encrypted with a key derived from the Worker's own service-account secret.
async function feedKey(env: Env): Promise<CryptoKey> {
  const material = String(env.CAL_FEED_SECRET || env.FIREBASE_SERVICE_ACCOUNT || "rosen");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`rosen-cal-feed-v1:${material}`));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function sealToken(env: Env, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await feedKey(env), enc.encode(token)));
  return `${b64url(iv)}.${b64url(ct)}`;
}
async function openToken(env: Env, sealed: unknown): Promise<string | null> {
  try {
    const [iv, ct] = String(sealed || "").split(".");
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(iv) }, await feedKey(env), unb64url(ct));
    const t = new TextDecoder().decode(pt);
    return FEED_TOKEN_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

const feedUrl = (env: Env, token: string) => `${appUrl(env).replace(/\/+$/, "")}${feedPath(token)}`;
function stateOf(env: Env, owner: Doc | null): CalFeedState {
  if (!owner || typeof owner.data.hash !== "string") return { on: false, masked: null, created_at: null };
  return { on: true, masked: maskFeedUrl(appUrl(env), String(owner.data.hint || "")), created_at: typeof owner.data.created_at === "string" ? owner.data.created_at : null };
}

type R = { status: number; body: any };

/** Signed-in routes. `sub` = "" | "/reset" | "/copy". */
export async function handleCalFeed(db: Firestore, env: Env, uid: string, method: string, sub: string, body: any, now = Date.now()): Promise<R> {
  const ownerPath = `${FEED_OWNERS}/${uid}`;
  const owner = await db.get(ownerPath).catch(() => null);
  if (sub === "" && method === "GET") return { status: 200, body: stateOf(env, owner) };

  if (sub === "/copy" && method === "POST") {
    const token = owner ? await openToken(env, owner.data.token_enc) : null;
    if (!token) return { status: 404, body: { error: "There's no feed link. Create one first." } };
    return { status: 200, body: { url: feedUrl(env, token) } };
  }

  if ((sub === "" && method === "POST") || (sub === "/reset" && method === "POST")) {
    if (sub === "" && owner?.data.hash) return { status: 409, body: { error: "You already have a feed link. Reset it to get a new one.", state: stateOf(env, owner) } };
    if (sub === "/reset" && !owner?.data.hash) return { status: 404, body: { error: "There's no feed link. Create one first." } };
    const tz = validTz(body?.tz) || (owner && validTz(owner.data.tz)) || "UTC";
    const token = newFeedToken();
    const hash = await sha256Hex(token);
    const created = new Date(now).toISOString();
    const writes: any[] = [];
    if (owner?.data.hash) writes.push({ delete: db.docName(`${FEEDS}/${owner.data.hash}`) }); // old link dies in the same write
    writes.push(
      { update: { name: db.docName(`${FEEDS}/${hash}`), fields: toFields({ uid, created_at: created, rl_hour: "", rl_n: 0 }) }, currentDocument: { exists: false } },
      { update: { name: db.docName(ownerPath), fields: toFields({ hash, hint: token.slice(0, 4), token_enc: await sealToken(env, token), tz, created_at: created }) } },
    );
    await db.commit(writes);
    const fresh = await db.get(ownerPath);
    return { status: 200, body: { state: stateOf(env, fresh), url: feedUrl(env, token) } };
  }

  if (sub === "" && method === "DELETE") {
    const writes: any[] = [];
    if (owner?.data.hash) writes.push({ delete: db.docName(`${FEEDS}/${owner.data.hash}`) });
    if (owner) writes.push({ delete: db.docName(ownerPath) });
    if (writes.length) await db.commit(writes);
    return { status: 200, body: { on: false, masked: null, created_at: null } satisfies CalFeedState };
  }
  return { status: 404, body: { error: "Not found" } };
}

/** Account deleted / banned / suspended → the feed simply doesn't exist. */
async function ownerBlocked(db: Firestore, uid: string, now: number): Promise<boolean> {
  const [user, mod] = await Promise.all([db.get(`users/${uid}`).catch(() => null), db.get(`user_moderation/${uid}`).catch(() => null)]);
  if (!user) return true;
  const status = String(mod?.data.status || "active").toLowerCase();
  if (status === "banned") return true;
  if (status === "suspended") {
    const exp = mod?.data.expires_at ? Date.parse(String(mod.data.expires_at)) : NaN;
    return !(Number.isFinite(exp) && exp <= now);
  }
  return false;
}

/** Own events + invites the owner accepted or said maybe to. Shared-with-me calendars are not part of it. */
export async function feedEvents(db: Firestore, uid: string): Promise<FeedEvent[]> {
  const own = (await listEvents(db, uid)) as any[];
  const invites = await db.query("", INVITES, { where: { field: "members", op: "ARRAY_CONTAINS", value: uid }, limit: 200 }).catch(() => [] as Doc[]);
  const invited = await Promise.all(
    invites.map(async (inv) => {
      const me = guestsOut(inv.data.guests).find((g: any) => g.uid === uid);
      if (!me || (me as any).removed || (me.status !== "accepted" && me.status !== "tentative")) return null;
      const doc = await db.get(`users/${inv.data.owner_uid}/calendar_events/${inv.data.event_id}`).catch(() => null);
      if (!doc) return null;
      const ev: any = eventOut(doc);
      return { ...ev, my_status: me.status, organizer_uid: String(inv.data.owner_uid || "") } as FeedEvent;
    }),
  );
  // Strip everything the feed must never carry (guest lists, attachments, reminders, organizer emails).
  const strip = (e: any): FeedEvent => {
    const { guests, attachments, reminders, organizer_email, organizer_name, guest_permissions, ...rest } = e;
    return rest;
  };
  return [...own.map(strip), ...(invited.filter(Boolean) as FeedEvent[]).map(strip)];
}

const feedHeaders = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };
const notFound = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...feedHeaders } });

/** PUBLIC: GET /api/cal/feed/<token>.ics[?days=N] */
export async function handlePublicFeed(request: Request, env: Env, url: URL, db: Firestore = new Firestore(env), now = Date.now()): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD", ...feedHeaders } });
  const m = url.pathname.match(/^\/api\/cal\/feed\/([A-Za-z0-9_-]{1,100})\.ics$/);
  if (!m || !FEED_TOKEN_RE.test(m[1])) return notFound();
  const hash = await sha256Hex(m[1]);
  const doc = await db.get(`${FEEDS}/${hash}`).catch(() => null);
  if (!doc || typeof doc.data.uid !== "string") return notFound();
  const owner = await db.get(`${FEED_OWNERS}/${doc.data.uid}`).catch(() => null);
  if (!owner || !sameHash(String(owner.data.hash || ""), hash)) return notFound(); // reset / turned off
  if (await ownerBlocked(db, doc.data.uid, now)) return notFound();

  // Rate limit: CAL_FEED.perHour per token per clock hour (UTC), one conditional write per request.
  const hour = new Date(now).toISOString().slice(0, 13);
  const used = doc.data.rl_hour === hour ? Number(doc.data.rl_n) || 0 : 0;
  if (used >= CAL_FEED.perHour) {
    const retry = Math.max(1, Math.ceil((Date.parse(`${hour}:00:00Z`) + 3600_000 - now) / 1000));
    return new Response("Too many requests for this feed. Try again later.", { status: 429, headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(retry), "cache-control": "no-store", ...feedHeaders } });
  }
  try {
    await db.commit([{ update: { name: doc.name, fields: toFields({ rl_hour: hour, rl_n: used + 1 }) }, updateMask: { fieldPaths: ["rl_hour", "rl_n"] }, currentDocument: { updateTime: doc.updateTime } }]);
  } catch {
    // Two readers at the same moment: one wins, the other is still served (the limit is approximate by design).
  }

  const daysRaw = url.searchParams.get("days");
  const days = daysRaw && /^\d{1,3}$/.test(daysRaw) ? Math.min(CAL_FEED.futureDays, Math.max(1, Number(daysRaw))) : CAL_FEED.futureDays;
  const events = await feedEvents(db, doc.data.uid);
  const ics = buildFeedIcs(events, { ownerTz: String(owner.data.tz || "UTC"), nowMs: now, fromMs: now - CAL_FEED.pastDays * 86400_000, toMs: now + days * 86400_000 });
  return new Response(request.method === "HEAD" ? null : ics, {
    status: 200,
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": 'inline; filename="rosen-calendar.ics"',
      "cache-control": `private, max-age=${CAL_FEED.cacheSeconds}`,
      ...feedHeaders,
    },
  });
}
