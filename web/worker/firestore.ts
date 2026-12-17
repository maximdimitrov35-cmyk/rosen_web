// Minimal Firestore REST client for the Worker, using the same service account
// as the Streamlit app (so it reads and writes exactly the same data).
import { importPKCS8, SignJWT } from "jose";

export interface Env {
  ASSETS: Fetcher;
  AI: Ai;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  FIREBASE_AUTH_DOMAIN?: string;
  ROSEN_ADMIN_EMAILS?: string;
  ROSEN_EMAIL_ADDRESS?: string;
  ROSEN_EMAIL_APP_PASSWORD?: string;
  GROQ_API_KEY: string;
  GOOGLE_API_KEY?: string;
  FIREBASE_SERVICE_ACCOUNT: string;
  // 📡 Calendar feed links: optional own secret for encrypting the owner's copy of the link (else derived from the service account).
  CAL_FEED_SECRET?: string;
  // 4.3w Rosen Pro payments (Stripe). Missing = payments off; the app keeps the "ask Maxim" text.
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_ID?: string;
  APP_URL?: string;
  // 12 Dec 2026: automatic search router (optional). SEARCH_ROUTER=off turns it off; SEARCH_ROUTER_MODEL picks another model.
  SEARCH_ROUTER?: string;
  SEARCH_ROUTER_MODEL?: string;
  // 12 Dec 2026: 📨 automations → Telegram (optional; missing = the Telegram option says "not set up yet").
  TELEGRAM_BOT_TOKEN?: string; // secret, from @BotFather
  TELEGRAM_BOT_USERNAME?: string; // text variable, the bot's @username without the @
  TELEGRAM_WEBHOOK_SECRET?: string; // optional secret; if missing, one is derived from the bot token
}

type Json = null | boolean | number | string | Date | Bytes | Json[] | { [k: string]: Json };

let cachedToken: { token: string; expires: number; key: string } | null = null;

export async function accessToken(env: Env): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  if (cachedToken && cachedToken.key === sa.client_email + ":v2" && cachedToken.expires - 120 > now) {
    return cachedToken.token;
  }
  const key = await importPKCS8(sa.private_key, "RS256");
  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/cloud-platform" })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(sa.client_email)
    .setSubject(sa.client_email)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { token: data.access_token, expires: now + data.expires_in, key: sa.client_email + ":v2" };
  return data.access_token;
}

// ---------- value encoding ----------
/** Raw bytes for Firestore, given as base64 (no decoding needed in the Worker). */
export class Bytes {
  constructor(public base64: string) {}
}

export function toValue(v: Json): any {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Bytes) return { bytesValue: v.base64 };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v) } };
}
export function toFields(obj: { [k: string]: Json }): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = toValue(v);
  return out;
}
export function fromValue(v: any): any {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("bytesValue" in v) return new Bytes(v.bytesValue);
  if ("referenceValue" in v) return v.referenceValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  return null;
}
export function fromFields(f: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(f || {})) out[k] = fromValue(v);
  return out;
}

export interface Doc {
  id: string;
  name: string;
  updateTime?: string;
  data: Record<string, any>;
}

function parseDoc(d: any): Doc {
  const parts = String(d.name).split("/");
  return { id: parts[parts.length - 1], name: d.name, updateTime: d.updateTime, data: fromFields(d.fields || {}) };
}

export class Firestore {
  constructor(private env: Env) {}

  get root() {
    return `projects/${this.env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  }
  private base(path = "") {
    return `https://firestore.googleapis.com/v1/${this.root}${path ? "/" + path : ""}`;
  }
  private async call(url: string, init: RequestInit = {}) {
    const token = await accessToken(this.env);
    const res = await fetch(url, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers || {}) },
    });
    return res;
  }

  async get(path: string, fields?: string[]): Promise<Doc | null> {
    const mask = fields ? "?" + fields.map((f) => `mask.fieldPaths=${encodeURIComponent(f)}`).join("&") : "";
    const res = await this.call(this.base(path) + mask);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Firestore get failed (${res.status})`);
    return parseDoc(await res.json());
  }

  /** runQuery on a collection under `parentPath` ("" = root). */
  async query(
    parentPath: string,
    collectionId: string,
    opts: {
      orderBy?: { field: string; direction: "ASCENDING" | "DESCENDING" }[];
      limit?: number;
      select?: string[];
      where?: { field: string; equals: Json } | { field: string; op: "LESS_THAN_OR_EQUAL" | "ARRAY_CONTAINS"; value: Json }; // one filter
      startAfter?: any[]; // raw Firestore values matching orderBy (cursor paging)
    } = {},
  ): Promise<Doc[]> {
    const structuredQuery: any = { from: [{ collectionId }] };
    if (opts.select) structuredQuery.select = { fields: opts.select.map((fieldPath) => ({ fieldPath })) };
    if (opts.where) {
      // 4.3w Phase 3: also `<=` (due automations) and array-contains (notes shared with me). Both use Firestore's
      // automatic single-field indexes, so no custom index is needed.
      const w = opts.where as any;
      structuredQuery.where = { fieldFilter: { field: { fieldPath: w.field }, op: "op" in w ? w.op : "EQUAL", value: toValue("op" in w ? w.value : w.equals) } };
    }
    if (opts.orderBy) structuredQuery.orderBy = opts.orderBy.map((o) => ({ field: { fieldPath: o.field }, direction: o.direction }));
    if (opts.startAfter) structuredQuery.startAt = { values: opts.startAfter, before: false };
    if (opts.limit) structuredQuery.limit = opts.limit;
    const res = await this.call(`${this.base(parentPath)}:runQuery`, {
      method: "POST",
      body: JSON.stringify({ structuredQuery }),
    });
    if (!res.ok) throw new Error(`Firestore query failed (${res.status})`);
    const rows = (await res.json()) as any[];
    return rows.filter((r) => r.document).map((r) => parseDoc(r.document));
  }

  async count(parentPath: string, collectionId: string): Promise<number> {
    const res = await this.call(`${this.base(parentPath)}:runAggregationQuery`, {
      method: "POST",
      body: JSON.stringify({
        structuredAggregationQuery: {
          structuredQuery: { from: [{ collectionId }] },
          aggregations: [{ alias: "n", count: {} }],
        },
      }),
    });
    if (!res.ok) throw new Error(`Firestore count failed (${res.status})`);
    const rows = (await res.json()) as any[];
    return Number(rows[0]?.result?.aggregateFields?.n?.integerValue || 0);
  }

  /** Atomic batch of writes. Each write: { update: {name, fields}, updateMask?, currentDocument?, transforms? } | { delete } */
  async commit(writes: any[]): Promise<void> {
    const res = await this.call(`${this.base()}:commit`, { method: "POST", body: JSON.stringify({ writes }) });
    if (!res.ok) throw new Error(`Firestore commit failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }

  docName(path: string) {
    return `${this.root}/${path}`;
  }

  newId() {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    return Array.from(bytes, (b) => chars[b % chars.length]).join("");
  }

  async deleteRecursive(path: string, subcollections: string[]) {
    for (const sub of subcollections) {
      const docs = await this.query(path, sub, { limit: 300 });
      if (docs.length) await this.commit(docs.map((d) => ({ delete: d.name })));
    }
    await this.commit([{ delete: this.docName(path) }]);
  }
}

export const serverTime = (fieldPath: string) => ({ fieldPath, setToServerValue: "REQUEST_TIME" });
