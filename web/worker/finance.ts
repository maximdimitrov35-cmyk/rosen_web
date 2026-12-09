// 4.0w Finances API. Every route here runs only after the Hash Pass check in index.ts.
// None of this data is ever put in a prompt, the planner summary or memory: Rosen's AI never sees it.
import { Firestore, serverTime, toFields, type Doc, type Env } from "./firestore";
import {
  CURRENCIES,
  FALLBACK_CATEGORY,
  MAX_ENTRIES,
  MAX_GOALS,
  MAX_RECURRING,
  addDays,
  cleanAmount,
  cleanCategoryName,
  cleanEntry,
  cleanGoal,
  cleanRecurring,
  cleanSettings,
  defaultSettings,
  dueOccurrences,
  isCurrency,
  isDate,
  localToday,
  occurrenceDate,
  makeSeries,
  rateOn,
  round2,
  type Entry,
  type Fx,
  type Goal,
  type Recurring,
  type Settings,
} from "../src/finance";

export const FX_API = "https://api.frankfurter.dev/v1"; // ECB reference rates, free, no key
const ENTRY_FIELDS = ["type", "amount", "currency", "category", "date", "note", "fx", "recurring_id"];
const PAGE = 500;

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const no = (message: string, status = 400): Reply => ({ status, body: { error: message } });

// ---------------------------------------------------------------- ECB rates (Frankfurter)
// Small in-memory cache per Worker instance, plus Cloudflare's edge cache hint. Past days never change.
const memo = new Map<string, { until: number; data: any }>();
async function fxGet(path: string, ttlSeconds: number): Promise<any> {
  const url = `${FX_API}/${path}`;
  const hit = memo.get(url);
  if (hit && hit.until > Date.now()) return hit.data;
  const res = await fetch(url, { headers: { accept: "application/json" }, cf: { cacheTtl: ttlSeconds, cacheEverything: true } } as RequestInit);
  if (!res.ok) throw new Error(`Rate service error (${res.status})`);
  const data = await res.json();
  if (memo.size > 60) memo.delete(memo.keys().next().value as string);
  memo.set(url, { until: Date.now() + ttlSeconds * 1000, data });
  return data;
}

/** EUR-based daily rates for some currencies between two dates (business days only). */
export async function fxRange(from: string, to: string, symbols: string[]): Promise<Record<string, Record<string, number>>> {
  const syms = [...new Set(symbols.filter((s) => isCurrency(s) && s !== "EUR"))].sort();
  if (!syms.length) return {};
  const today = new Date().toISOString().slice(0, 10);
  const end = to > today ? today : to;
  const start = from > end ? addDays(end, -10) : from;
  const ttl = end < addDays(today, -3) ? 30 * 86400 : 3 * 3600;
  const data = await fxGet(`${start}..${end}?symbols=${syms.join(",")}`, ttl);
  return data && typeof data.rates === "object" ? data.rates : {};
}

/** Today's EUR-based table for all ECB currencies (for goals and budgets, which are present-day amounts). */
export async function fxLatest(): Promise<{ date: string; rates: Record<string, number> } | null> {
  try {
    const d = await fxGet("latest", 3 * 3600);
    if (!d?.rates) return null;
    return { date: String(d.date || ""), rates: { ...d.rates, EUR: 1 } };
  } catch {
    return null;
  }
}

/**
 * Locks each entry's rate on its own date: the ECB rate for that day, or the last one before it
 * (weekends/holidays). EUR entries need no rate. One Frankfurter call covers the whole batch.
 * Entries that can't be locked (service down) keep fx = null and are retried on a later load.
 */
export async function lockRates(entries: { currency: string; date: string }[]): Promise<(Fx | null)[]> {
  const need = entries.filter((e) => e.currency !== "EUR");
  let table: Record<string, Record<string, number>> = {};
  if (need.length) {
    const dates = need.map((e) => e.date).sort();
    try {
      table = await fxRange(addDays(dates[0], -10), dates[dates.length - 1], need.map((e) => e.currency));
    } catch (err) {
      console.error("Rate lock failed", String(err));
    }
  }
  const byCur = new Map<string, ReturnType<typeof makeSeries>>();
  return entries.map((e) => {
    if (e.currency === "EUR") return { date: e.date, eur: 1 };
    let s = byCur.get(e.currency);
    if (!s) {
      const one: Record<string, number> = {};
      for (const [d, r] of Object.entries(table)) if (r && r[e.currency] > 0) one[d] = r[e.currency];
      s = makeSeries(one);
      byCur.set(e.currency, s);
    }
    const r = rateOn(s, e.date);
    return r ? { date: r.date, eur: r.rate } : null;
  });
}

// ---------------------------------------------------------------- helpers
const base = (uid: string) => `users/${uid}`;
const settingsPath = (uid: string) => `${base(uid)}/finance_settings/main`;

function toEntry(d: Doc): Entry {
  const x = d.data;
  const fx = x.fx && Number(x.fx.eur) > 0 && isDate(x.fx.date) ? { date: x.fx.date, eur: Number(x.fx.eur) } : null;
  return {
    id: d.id,
    type: x.type === "in" ? "in" : "out",
    amount: Number(x.amount) || 0,
    currency: isCurrency(x.currency) ? x.currency : "USD",
    category: String(x.category || FALLBACK_CATEGORY),
    date: isDate(x.date) ? x.date : "1999-01-04",
    note: String(x.note || ""),
    fx,
    recurring_id: x.recurring_id ? String(x.recurring_id) : null,
  };
}
const toGoal = (d: Doc): Goal => ({
  id: d.id,
  name: String(d.data.name || "Goal"),
  target: Number(d.data.target) || 0,
  saved: Number(d.data.saved) || 0,
  currency: isCurrency(d.data.currency) ? d.data.currency : "USD",
  target_date: isDate(d.data.target_date) ? d.data.target_date : "",
});
const toRule = (d: Doc): Recurring => ({
  id: d.id,
  type: d.data.type === "in" ? "in" : "out",
  amount: Number(d.data.amount) || 0,
  currency: isCurrency(d.data.currency) ? d.data.currency : "USD",
  category: String(d.data.category || FALLBACK_CATEGORY),
  note: String(d.data.note || ""),
  freq: ["weekly", "biweekly", "monthly", "yearly"].includes(d.data.freq) ? d.data.freq : "monthly",
  start: isDate(d.data.start) ? d.data.start : "1999-01-04",
  end: isDate(d.data.end) ? d.data.end : "",
  generated: Math.max(0, Number(d.data.generated) || 0),
  active: d.data.active !== false,
});

export async function loadSettings(db: Firestore, uid: string): Promise<Settings> {
  const doc = await db.get(settingsPath(uid));
  if (!doc) return defaultSettings();
  const c = cleanSettings(doc.data);
  return c.ok ? c.value : defaultSettings();
}

const entryWrite = (db: Firestore, uid: string, id: string, data: Record<string, any>, create: boolean) => ({
  update: { name: db.docName(`${base(uid)}/finance_entries/${id}`), fields: toFields(data) },
  ...(create ? { updateTransforms: [serverTime("created_at"), serverTime("updated_at")] } : { updateTransforms: [serverTime("updated_at")] }),
});

/**
 * Adds every due occurrence of the user's recurring entries. Exactly once: the rule's `generated`
 * counter moves forward in the same atomic write, guarded by the rule's update time, and each
 * occurrence has a fixed id (r-<rule>-<n>), so a repeat can never create a duplicate.
 */
export async function generateRecurring(db: Firestore, uid: string, rules: { doc: Doc; rule: Recurring }[], today: string) {
  let added = 0;
  for (const { doc, rule } of rules) {
    const due = dueOccurrences(rule, today);
    if (!due.length) continue;
    const fx = await lockRates(due.map((o) => ({ currency: rule.currency, date: o.date })));
    const writes: any[] = due.map((o, i) =>
      entryWrite(db, uid, `r-${rule.id}-${o.k}`, {
        type: rule.type,
        amount: rule.amount,
        currency: rule.currency,
        category: rule.category,
        date: o.date,
        note: rule.note,
        fx: fx[i],
        recurring_id: rule.id,
      }, true),
    );
    writes.push({
      update: { name: doc.name, fields: toFields({ generated: due[due.length - 1].k + 1 }) },
      updateMask: { fieldPaths: ["generated"] },
      currentDocument: { updateTime: doc.updateTime },
    });
    try {
      await db.commit(writes);
      added += due.length;
      rule.generated = due[due.length - 1].k + 1;
    } catch (err) {
      console.error("Recurring add skipped (probably added by another request)", String(err).slice(0, 200));
    }
  }
  return added;
}

// ---------------------------------------------------------------- routes
export async function handleFinance(db: Firestore, uid: string, method: string, path: string, url: URL, body: any): Promise<Reply> {
  const tz = url.searchParams.get("tz") || (typeof body?.tz === "string" ? body.tz : "") || "UTC";
  const today = localToday(tz);
  const latestAllowed = addDays(today, 366);
  const col = (c: string) => `${base(uid)}/${c}`;

  // GET /api/finance — settings, goals, recurring (adds any due occurrences first) and today's rates
  if (path === "" && method === "GET") {
    const [settingsDoc, goalDocs, ruleDocs, latest] = await Promise.all([
      db.get(settingsPath(uid)),
      db.query(base(uid), "finance_goals", { limit: MAX_GOALS }),
      db.query(base(uid), "finance_recurring", { limit: MAX_RECURRING }),
      fxLatest(),
    ]);
    const settings = settingsDoc ? (cleanSettings(settingsDoc.data) as any).value || defaultSettings() : defaultSettings();
    const rules = ruleDocs.map((doc) => ({ doc, rule: toRule(doc) }));
    const added = await generateRecurring(db, uid, rules, today);
    return ok({
      settings,
      saved: Boolean(settingsDoc),
      goals: goalDocs.map(toGoal),
      recurring: rules.map((r) => r.rule),
      latest,
      today,
      added,
      currencies: CURRENCIES,
    });
  }

  // GET /api/finance/entries?after=<date>|<id> — newest first, 500 at a time. Fills in any missing rates.
  if (path === "/entries" && method === "GET") {
    const after = url.searchParams.get("after") || "";
    const [ad, aid] = after.split("|");
    const docs = await db.query(base(uid), "finance_entries", {
      select: ENTRY_FIELDS,
      orderBy: [
        { field: "date", direction: "DESCENDING" },
        { field: "__name__", direction: "DESCENDING" },
      ],
      limit: PAGE,
      ...(isDate(ad) && /^[A-Za-z0-9_-]{1,64}$/.test(aid || "")
        ? { startAfter: [{ stringValue: ad }, { referenceValue: db.docName(`${col("finance_entries")}/${aid}`) }] }
        : {}),
    });
    const entries = docs.map(toEntry);
    const missing = entries.filter((e) => !e.fx).slice(0, 50);
    if (missing.length) {
      const fx = await lockRates(missing);
      const writes: any[] = [];
      missing.forEach((e, i) => {
        if (!fx[i]) return;
        e.fx = fx[i];
        writes.push({
          update: { name: db.docName(`${col("finance_entries")}/${e.id}`), fields: toFields({ fx: fx[i] as any }) },
          updateMask: { fieldPaths: ["fx"] },
          currentDocument: { exists: true },
        });
      });
      if (writes.length) await db.commit(writes).catch((err) => console.error("Could not save locked rates", String(err).slice(0, 200)));
    }
    const last = entries[entries.length - 1];
    return ok({ entries, next: entries.length === PAGE && last ? `${last.date}|${last.id}` : null });
  }

  // GET /api/finance/rates?symbol=USD&from=YYYY-MM-DD — one currency's EUR rates, for the display switcher
  if (path === "/rates" && method === "GET") {
    const symbol = url.searchParams.get("symbol") || "";
    const from = url.searchParams.get("from") || "";
    if (!isCurrency(symbol) || !isDate(from)) return no("Pick a currency.");
    if (symbol === "EUR") return ok({ symbol, rates: {} });
    try {
      const table = await fxRange(addDays(from, -10), today, [symbol]);
      const rates: Record<string, number> = {};
      for (const [d, r] of Object.entries(table)) if (r && r[symbol] > 0) rates[d] = r[symbol];
      return ok({ symbol, rates });
    } catch {
      return no("Couldn't load exchange rates right now. Totals are shown without converting.", 502);
    }
  }

  // Entries: POST /entries, PATCH|DELETE /entries/:id
  const em = path.match(/^\/entries(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (em) {
    const id = em[1];
    if (!id && method === "POST") {
      const c = cleanEntry(body, latestAllowed);
      if (!c.ok) return no(c.message);
      if ((await db.count(base(uid), "finance_entries")) >= MAX_ENTRIES) return no(`You've reached ${MAX_ENTRIES.toLocaleString("en-US")} entries. Delete some old ones first.`, 409);
      const [fx] = await lockRates([c.value]);
      const newId = db.newId();
      const entry: Entry = { id: newId, ...c.value, fx, recurring_id: null };
      await db.commit([{ ...entryWrite(db, uid, newId, { ...c.value, fx: fx as any, recurring_id: null }, true), currentDocument: { exists: false } }]);
      return ok({ entry });
    }
    if (id && method === "PATCH") {
      const docPath = `${col("finance_entries")}/${id}`;
      const old = await db.get(docPath);
      if (!old) return no("That entry no longer exists.", 404);
      const c = cleanEntry(body, latestAllowed);
      if (!c.ok) return no(c.message);
      const prev = toEntry(old);
      // The rate stays locked unless the currency or date changed.
      const fx = prev.currency === c.value.currency && prev.date === c.value.date && prev.fx ? prev.fx : (await lockRates([c.value]))[0];
      await db.commit([
        {
          update: { name: old.name, fields: toFields({ ...c.value, fx: fx as any }) },
          updateMask: { fieldPaths: ["type", "amount", "currency", "category", "date", "note", "fx"] },
          currentDocument: { exists: true },
          updateTransforms: [serverTime("updated_at")],
        },
      ]);
      return ok({ entry: { ...prev, ...c.value, fx } });
    }
    if (id && method === "DELETE") {
      await db.commit([{ delete: db.docName(`${col("finance_entries")}/${id}`) }]);
      return ok({ ok: true });
    }
    return no("Not found", 404);
  }

  // PUT /api/finance/settings — home currency, categories, monthly budgets (in the home currency)
  if (path === "/settings" && method === "PUT") {
    const c = cleanSettings(body);
    if (!c.ok) return no(c.message);
    await db.commit([
      {
        update: { name: db.docName(settingsPath(uid)), fields: toFields(c.value as any) },
        updateTransforms: [serverTime("updated_at")],
      },
    ]);
    return ok({ settings: c.value });
  }

  // POST /api/finance/categories/rename {from, to} — also moves that category's entries and recurring rules.
  // POST /api/finance/categories/delete {name} — its entries/rules move to "Other".
  if ((path === "/categories/rename" || path === "/categories/delete") && method === "POST") {
    const from = cleanCategoryName(path.endsWith("delete") ? body?.name : body?.from);
    const to = path.endsWith("delete") ? FALLBACK_CATEGORY : cleanCategoryName(body?.to);
    const settings = await loadSettings(db, uid);
    if (!from || !settings.categories.includes(from)) return no("That category doesn't exist.");
    if (from === FALLBACK_CATEGORY) return no(`"${FALLBACK_CATEGORY}" is needed for uncategorised entries, so it can't be changed.`);
    if (!to) return no("Give the category a name.");
    if (path.endsWith("rename") && settings.categories.some((c) => c.toLowerCase() === to.toLowerCase() && c !== from)) return no("You already have a category with that name.");
    const categories = path.endsWith("delete") ? settings.categories.filter((c) => c !== from) : settings.categories.map((c) => (c === from ? to : c));
    const budgets: Record<string, number> = {};
    for (const [c, b] of Object.entries(settings.budgets)) {
      if (c === from) {
        if (path.endsWith("rename")) budgets[to] = b;
      } else budgets[c] = b;
    }
    const next = cleanSettings({ ...settings, categories, budgets });
    if (!next.ok) return no(next.message);
    let moved = 0;
    for (const colName of ["finance_entries", "finance_recurring"]) {
      for (let round = 0; round < 20; round++) {
        const docs = await db.query(base(uid), colName, { where: { field: "category", equals: from }, select: ["category"], limit: 400 });
        if (!docs.length) break;
        await db.commit(docs.map((d) => ({ update: { name: d.name, fields: toFields({ category: to }) }, updateMask: { fieldPaths: ["category"] }, currentDocument: { exists: true } })));
        moved += docs.length;
        if (docs.length < 400) break;
      }
    }
    await db.commit([{ update: { name: db.docName(settingsPath(uid)), fields: toFields(next.value as any) }, updateTransforms: [serverTime("updated_at")] }]);
    return ok({ settings: next.value, moved });
  }

  // Goals: POST /goals, PATCH|DELETE /goals/:id. PATCH {add: n} adds (or with a minus, takes out) money.
  const gm = path.match(/^\/goals(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (gm) {
    const id = gm[1];
    if (!id && method === "POST") {
      const c = cleanGoal(body);
      if (!c.ok) return no(c.message);
      if ((await db.count(base(uid), "finance_goals")) >= MAX_GOALS) return no(`Up to ${MAX_GOALS} goals.`, 409);
      const newId = db.newId();
      await db.commit([{ update: { name: db.docName(`${col("finance_goals")}/${newId}`), fields: toFields(c.value as any) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at")] }]);
      return ok({ goal: { id: newId, ...c.value } });
    }
    if (id && method === "PATCH") {
      const doc = await db.get(`${col("finance_goals")}/${id}`);
      if (!doc) return no("That goal no longer exists.", 404);
      const g = toGoal(doc);
      let next: Omit<Goal, "id">;
      if (body && "add" in body) {
        const n = Number(body.add);
        if (!Number.isFinite(n) || n === 0 || Math.abs(n) > 1e9) return no("Enter an amount.");
        next = { ...g, saved: round2(Math.max(0, g.saved + n)) };
      } else {
        const c = cleanGoal({ ...g, ...body });
        if (!c.ok) return no(c.message);
        next = c.value;
      }
      const { id: _drop, ...data } = next as Goal;
      try {
        await db.commit([{ update: { name: doc.name, fields: toFields(data as any) }, updateMask: { fieldPaths: ["name", "target", "saved", "currency", "target_date"] }, currentDocument: { updateTime: doc.updateTime } }]);
      } catch {
        return no("That goal just changed. Try again.", 409);
      }
      return ok({ goal: { id, ...data } });
    }
    if (id && method === "DELETE") {
      await db.commit([{ delete: db.docName(`${col("finance_goals")}/${id}`) }]);
      return ok({ ok: true });
    }
    return no("Not found", 404);
  }

  // Recurring: POST /recurring, PATCH /recurring/:id (amount, category, note, end, active), DELETE (keeps entries already added)
  const rm = path.match(/^\/recurring(?:\/([A-Za-z0-9_-]{1,64}))?$/);
  if (rm) {
    const id = rm[1];
    if (!id && method === "POST") {
      const c = cleanRecurring(body, today);
      if (!c.ok) return no(c.message);
      if ((await db.count(base(uid), "finance_recurring")) >= MAX_RECURRING) return no(`Up to ${MAX_RECURRING} repeating entries.`, 409);
      const newId = db.newId();
      const rule: Recurring = { id: newId, ...c.value, generated: 0 };
      await db.commit([{ update: { name: db.docName(`${col("finance_recurring")}/${newId}`), fields: toFields({ ...c.value, generated: 0 } as any) }, currentDocument: { exists: false }, updateTransforms: [serverTime("created_at")] }]);
      const fresh = await db.get(`${col("finance_recurring")}/${newId}`);
      const added = fresh ? await generateRecurring(db, uid, [{ doc: fresh, rule }], today) : 0;
      return ok({ rule, added });
    }
    if (id && method === "PATCH") {
      const doc = await db.get(`${col("finance_recurring")}/${id}`);
      if (!doc) return no("That repeating entry no longer exists.", 404);
      const r = toRule(doc);
      const merged = { ...r, ...body, start: r.start, freq: r.freq }; // start/how often stay fixed (they decide which dates were already added)
      const c = cleanRecurring(merged, today);
      if (!c.ok) return no(c.message);
      const { start: _s, freq: _f, ...rest } = c.value;
      const data: Record<string, any> = { ...rest };
      if (!r.active && rest.active) {
        // Turning it back on doesn't back-fill the dates missed while it was paused: start from today.
        let k = r.generated;
        while (k < r.generated + 2000 && occurrenceDate(r.start, r.freq, k) < today) k++;
        data.generated = k;
      }
      await db.commit([{ update: { name: doc.name, fields: toFields(data) }, updateMask: { fieldPaths: Object.keys(data) }, currentDocument: { exists: true } }]);
      return ok({ rule: { ...r, ...data } });
    }
    if (id && method === "DELETE") {
      await db.commit([{ delete: db.docName(`${col("finance_recurring")}/${id}`) }]);
      return ok({ ok: true });
    }
    return no("Not found", 404);
  }

  return no("Not found", 404);
}

export const _test = { memo, cleanAmount };
