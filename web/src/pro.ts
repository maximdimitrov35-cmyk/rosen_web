// 4.3w Rosen Pro — shared by the browser and the Worker. The Worker is the only source of truth for
// who has Pro (users/{uid}.pro); the browser only uses these numbers to draw the right UI.
// No prices anywhere: Rosen never states what Pro costs.

export interface Limits {
  /** Saved chats a user can have before "New chat" is blocked. */
  chats: number;
  /** FastAsk buttons shown / allowed. */
  fastask: number;
  /** Past messages sent to Rosen with each normal message. */
  history: number;
  /** Character budget for those past messages. */
  historyChars: number;
  /** Memory items Rosen reads (users/{uid}/memory/profile.items) and the Memory Manager can hold. */
  memory: number;
  /** Characters in one note (Notes in 💰 Finances & Notes). */
  noteChars: number;
  /** Notes in total (Normal + Private). */
  notes: number;
  /** Pinned chats (0 = can't pin). */
  pins: number;
  /** Versions kept per Rosen reply when regenerating (0 = can't regenerate). */
  versions: number;
}

export const FREE_LIMITS: Limits = {
  chats: 12,
  fastask: 8,
  history: 15,
  historyChars: 6000,
  memory: 30,
  noteChars: 20_000,
  notes: 1000,
  pins: 0,
  versions: 0,
};

export const PRO_LIMITS: Limits = {
  chats: 25,
  fastask: 16,
  history: 30,
  historyChars: 12_000,
  memory: 60,
  noteChars: 60_000,
  notes: 2000,
  pins: 5,
  versions: 5,
};

export const limitsFor = (pro: boolean): Limits => (pro ? PRO_LIMITS : FREE_LIMITS);

/** Biggest value of each limit (what the code must be able to hold, e.g. FastAsk storage). */
export const MAX_LIMITS = PRO_LIMITS;

/** Characters per Memory Manager item. */
export const MEMORY_ITEM_MAX = 300;

/** Fields on users/{uid}. Written only by the Worker (admin grant now, Stripe webhook later). */
export const PRO_FIELDS = {
  on: "pro",
  grantedAt: "pro_granted_at",
  source: "pro_source", // "admin" | "stripe"
  expiresAt: "pro_expires_at", // optional ISO time; past = Pro is over
  grantedBy: "pro_granted_by", // admin email (admin grants)
} as const;
export const PRO_FIELD_LIST: string[] = Object.values(PRO_FIELDS);
export type ProSource = "admin" | "stripe";

/** True if a users/{uid} doc (or part of it) says Pro is on right now. */
export function isProActive(data: Record<string, any> | null | undefined, now = Date.now()): boolean {
  if (!data || data[PRO_FIELDS.on] !== true) return false;
  const exp = data[PRO_FIELDS.expiresAt];
  if (exp) {
    const t = new Date(exp).getTime();
    if (Number.isFinite(t) && t <= now) return false;
  }
  return true;
}

/** What /api/me sends about Pro. */
export interface ProInfo {
  active: boolean;
  source?: ProSource;
  since?: string | null;
  expires_at?: string | null;
}

export function proInfo(data: Record<string, any> | null | undefined): ProInfo {
  const active = isProActive(data);
  if (!active) return { active: false };
  const src = data?.[PRO_FIELDS.source];
  return {
    active: true,
    source: src === "stripe" ? "stripe" : "admin",
    since: data?.[PRO_FIELDS.grantedAt] ? String(data[PRO_FIELDS.grantedAt]) : null,
    expires_at: data?.[PRO_FIELDS.expiresAt] ? String(data[PRO_FIELDS.expiresAt]) : null,
  };
}

// ---------------------------------------------------------------------------
/** 4.3w: pinned chats first (newest pin on top); the rest keep their order. Same rule as the Worker. */
export function pinnedFirst(a: { pinned?: boolean; pinned_at?: string | null }, b: { pinned?: boolean; pinned_at?: string | null }) {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned && b.pinned) return String(b.pinned_at || "").localeCompare(String(a.pinned_at || ""));
  return 0;
}

/** 4.3w: can this reply get a "↻ New version"? Rosen's latest plain-text reply only (the Worker re-checks). */
export function canRegenerate(list: { role: string; content: string; type?: string; sources?: unknown[]; image?: string; hasImage?: boolean; files?: unknown[]; attachments?: number; streaming?: boolean; savedId?: string }[], index: number) {
  const m = list[index];
  const q = list[index - 1];
  if (!m || index !== list.length - 1 || m.role !== "assistant" || m.streaming || !m.savedId || !m.content) return false;
  if ((m.type && m.type !== "text") || m.image || m.hasImage || (m.sources && m.sources.length)) return false;
  if (m.content.startsWith("Generated image:")) return false;
  return !!q && q.role === "user" && !(q.files && q.files.length) && !q.attachments;
}

// ---------------------------------------------------------------------------
// Browser store: App sets it from /api/me; components read it with usePro() (ProBits.tsx).

let current = false;
const listeners = new Set<(pro: boolean) => void>();
export const getPro = () => current;
export function setPro(pro: boolean) {
  if (pro === current) return;
  current = pro;
  listeners.forEach((f) => f(pro));
}
export function onProChange(f: (pro: boolean) => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}

// ---------------------------------------------------------------------------
// 4.3w Rosen Pro payments (Stripe). The browser only shows a button and opens Stripe's own pages;
// the Worker creates the sessions and the webhook turns Pro on. No prices here, ever.

export interface BillingInfo {
  /** Stripe keys are set up on the Worker. false = keep the old "ask Maxim" wording. */
  enabled: boolean;
  /** This browser is a guest (or signed out): "sign in to get Rosen Pro". */
  guest?: boolean;
  hasCustomer?: boolean;
  status?: string | null;
  cancelAtPeriodEnd?: boolean;
  periodEnd?: string | null;
  /** Stripe test keys: show "no real money" next to the button. */
  testMode?: boolean;
}

let billing: BillingInfo = { enabled: false };
const billingListeners = new Set<(b: BillingInfo) => void>();
export const getBilling = () => billing;
export function setBilling(b: BillingInfo) {
  billing = b;
  billingListeners.forEach((f) => f(b));
}
export function onBillingChange(f: (b: BillingInfo) => void) {
  billingListeners.add(f);
  return () => void billingListeners.delete(f);
}

/** "… — ask Maxim for access." in any of the 4 languages (with the dash or a full stop before it). */
const ASK_RE = /\s*[—.]?\s*(ask Maxim for access|поискай достъп от Максим|demande l'accès à Maxim|попроси доступ у Максима)\.?/gi;
/** With payments on, drops the "ask Maxim" part of an upsell text (the 💎 Get Rosen Pro button replaces it). */
export function stripAskMaxim(text: string): string {
  const out = text.replace(ASK_RE, ".").replace(/\.\s*\./g, ".").replace(/^\s*\.\s*/, "").trim();
  return out === "." ? "" : out;
}
