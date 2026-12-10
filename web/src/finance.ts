// 4.0w Finances — pure logic shared by the browser and the Worker (no I/O here).
// Money never goes to Rosen's AI: everything below is plain code.
//
// Currency model (Max's choice, 9 Dec 2026): every entry keeps its own currency, and its conversion
// rate is LOCKED on the entry's day. Rates are the European Central Bank's daily reference rates
// (EUR-based, via Frankfurter). Each entry stores fx = { date: ECB rate date, eur: units of its currency per 1 EUR }.
// To show it in another currency D we use D's ECB rate on that same date, so history never shifts.

export const CURRENCIES: [string, string][] = [
  ["USD", "US Dollar"], ["EUR", "Euro"], ["GBP", "British Pound"], ["AUD", "Australian Dollar"],
  ["BRL", "Brazilian Real"], ["CAD", "Canadian Dollar"], ["CHF", "Swiss Franc"], ["CNY", "Chinese Yuan"],
  ["CZK", "Czech Koruna"], ["DKK", "Danish Krone"], ["HKD", "Hong Kong Dollar"], ["HUF", "Hungarian Forint"],
  ["IDR", "Indonesian Rupiah"], ["ILS", "Israeli Shekel"], ["INR", "Indian Rupee"], ["ISK", "Icelandic Króna"],
  ["JPY", "Japanese Yen"], ["KRW", "South Korean Won"], ["MXN", "Mexican Peso"], ["MYR", "Malaysian Ringgit"],
  ["NOK", "Norwegian Krone"], ["NZD", "New Zealand Dollar"], ["PHP", "Philippine Peso"], ["PLN", "Polish Złoty"],
  ["RON", "Romanian Leu"], ["SEK", "Swedish Krona"], ["SGD", "Singapore Dollar"], ["THB", "Thai Baht"],
  ["TRY", "Turkish Lira"], ["ZAR", "South African Rand"],
];
const CODES = new Set(CURRENCIES.map(([c]) => c));
export const isCurrency = (c: unknown): c is string => typeof c === "string" && CODES.has(c);

export const DEFAULT_CATEGORIES = ["Food", "Games", "School", "Gifts", "Other"];
export const FALLBACK_CATEGORY = "Other";
export const MAX_ENTRIES = 5000;
export const MAX_CATEGORIES = 30;
export const MAX_GOALS = 20;
export const MAX_RECURRING = 50;
export const MAX_AMOUNT = 1_000_000_000;
export const BUDGET_NEAR = 0.8; // amber from 80% of a budget
export const FIRST_ECB_DATE = "1999-01-04";

export type Flow = "in" | "out";
export interface Fx { date: string; eur: number }
export interface Entry {
  id: string;
  type: Flow;
  amount: number;
  currency: string;
  category: string;
  date: string; // YYYY-MM-DD
  note: string;
  fx: Fx | null; // null = rate not locked yet (rate service was down); converted totals skip it
  recurring_id?: string | null;
}
export interface Settings { home: string; categories: string[]; budgets: Record<string, number> }
export interface Goal { id: string; name: string; target: number; saved: number; currency: string; target_date: string }
export type Freq = "weekly" | "biweekly" | "monthly" | "yearly";
export const FREQS: [Freq, string][] = [["weekly", "Every week"], ["biweekly", "Every 2 weeks"], ["monthly", "Every month"], ["yearly", "Every year"]];
export interface Recurring {
  id: string;
  type: Flow;
  amount: number;
  currency: string;
  category: string;
  note: string;
  freq: Freq;
  start: string; // first occurrence
  end: string; // "" = no end
  generated: number; // how many occurrences have been added so far
  active: boolean;
}

export const defaultSettings = (home = "USD"): Settings => ({ home, categories: [...DEFAULT_CATEGORIES], budgets: {} });

// ---------------------------------------------------------------- dates
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const ymd = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}
/** Adds months, keeping the start's day but clamping to the month's end (Jan 31 → Feb 28 → Mar 31). */
export function addMonths(date: string, n: number): string {
  const [y, m, day] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return ymd(new Date(Date.UTC(ny, nm, Math.min(day, last))));
}
/** Date of occurrence k (0 = start), always counted from the start so nothing drifts. */
export function occurrenceDate(start: string, freq: Freq, k: number): string {
  if (freq === "weekly") return addDays(start, 7 * k);
  if (freq === "biweekly") return addDays(start, 14 * k);
  if (freq === "monthly") return addMonths(start, k);
  return addMonths(start, 12 * k);
}
/** Occurrences that are due (on or before today) and haven't been added yet. Capped so one load stays light. */
export function dueOccurrences(rule: Pick<Recurring, "start" | "freq" | "end" | "generated" | "active">, today: string, max = 60) {
  const out: { k: number; date: string }[] = [];
  if (!rule.active || !isDate(rule.start)) return out;
  for (let k = Math.max(0, rule.generated | 0); out.length < max; k++) {
    const date = occurrenceDate(rule.start, rule.freq, k);
    if (date > today || (rule.end && date > rule.end)) break;
    out.push({ k, date });
  }
  return out;
}
export const nextOccurrence = (rule: Recurring) => {
  const date = occurrenceDate(rule.start, rule.freq, Math.max(0, rule.generated | 0));
  return rule.active && (!rule.end || date <= rule.end) ? date : "";
};
/** Today's date where the user is (falls back to UTC). */
export function localToday(tz?: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return ymd(now);
  }
}
export const monthOf = (date: string) => date.slice(0, 7);
export function shiftMonth(month: string, n: number) {
  return addMonths(month + "-01", n).slice(0, 7);
}
export function monthLabel(month: string, long = false, locale = "en-GB") {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString(locale, { month: long ? "long" : "short", year: long ? "numeric" : "2-digit", timeZone: "UTC" });
}
export function niceDate(date: string, locale = "en-GB") {
  if (!isDate(date)) return date;
  return new Date(date + "T00:00:00Z").toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}

// ---------------------------------------------------------------- validation
const cleanText = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
export const round2 = (n: number) => Math.round(n * 100) / 100;
export function cleanAmount(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[\s,]/g, ""));
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) return null;
  const r = round2(n);
  return r > 0 ? r : null;
}
export function cleanCategoryName(v: unknown): string {
  return cleanText(v, 40);
}

type Ok<T> = { ok: true; value: T } | { ok: false; message: string };

/** Validates a new/edited entry (without id/fx). `latest` = the newest allowed date (today + 1 year). */
export function cleanEntry(body: any, latest: string): Ok<Omit<Entry, "id" | "fx">> {
  const type = body?.type === "in" ? "in" : body?.type === "out" ? "out" : null;
  if (!type) return { ok: false, message: "Pick money in or money out." };
  const amount = cleanAmount(body?.amount);
  if (amount === null) return { ok: false, message: "Enter an amount above 0." };
  if (!isCurrency(body?.currency)) return { ok: false, message: "Pick a currency from the list." };
  if (!isDate(body?.date) || body.date < FIRST_ECB_DATE || body.date > latest) return { ok: false, message: "Pick a valid date." };
  const category = cleanCategoryName(body?.category) || FALLBACK_CATEGORY;
  return { ok: true, value: { type, amount, currency: body.currency, category, date: body.date, note: cleanText(body?.note, 300) } };
}

export function cleanSettings(body: any): Ok<Settings> {
  if (!isCurrency(body?.home)) return { ok: false, message: "Pick a home currency." };
  const cats: string[] = [];
  for (const c of Array.isArray(body?.categories) ? body.categories : []) {
    const name = cleanCategoryName(c);
    if (name && !cats.some((x) => x.toLowerCase() === name.toLowerCase())) cats.push(name);
  }
  if (!cats.some((c) => c === FALLBACK_CATEGORY)) cats.push(FALLBACK_CATEGORY);
  if (cats.length > MAX_CATEGORIES) return { ok: false, message: `Up to ${MAX_CATEGORIES} categories.` };
  const budgets: Record<string, number> = {};
  const raw = body?.budgets && typeof body.budgets === "object" ? body.budgets : {};
  for (const c of cats) {
    const b = cleanAmount(raw[c]);
    if (b !== null) budgets[c] = b;
  }
  return { ok: true, value: { home: body.home, categories: cats, budgets } };
}

export function cleanGoal(body: any): Ok<Omit<Goal, "id">> {
  const name = cleanText(body?.name, 60);
  if (!name) return { ok: false, message: "Give the goal a name." };
  const target = cleanAmount(body?.target);
  if (target === null) return { ok: false, message: "Enter a target above 0." };
  if (!isCurrency(body?.currency)) return { ok: false, message: "Pick a currency from the list." };
  const saved = body?.saved === undefined || body?.saved === "" ? 0 : Number(body.saved);
  if (!Number.isFinite(saved) || saved < 0 || saved > MAX_AMOUNT) return { ok: false, message: "Saved amount can't be below 0." };
  const td = body?.target_date ? String(body.target_date) : "";
  if (td && (!isDate(td) || td < FIRST_ECB_DATE)) return { ok: false, message: "Pick a valid target date." };
  return { ok: true, value: { name, target, saved: round2(saved), currency: body.currency, target_date: td } };
}

export function cleanRecurring(body: any, today: string): Ok<Omit<Recurring, "id" | "generated">> {
  const base = cleanEntry({ ...body, date: body?.start }, addDays(today, 366));
  if (!base.ok) return base.message === "Pick a valid date." ? { ok: false, message: "Pick a valid start date." } : base;
  const freq = FREQS.some(([f]) => f === body?.freq) ? (body.freq as Freq) : null;
  if (!freq) return { ok: false, message: "Pick how often it repeats." };
  const end = body?.end ? String(body.end) : "";
  if (end && (!isDate(end) || end < base.value.date)) return { ok: false, message: "The end date must be after the start." };
  const { date, ...rest } = base.value;
  return { ok: true, value: { ...rest, freq, start: date, end, active: body?.active !== false } };
}

// ---------------------------------------------------------------- currency conversion
/** EUR-based daily rates for one currency: sorted dates + values, looked up as "latest on or before". */
export interface Series { dates: string[]; values: number[] }
export function makeSeries(rates: Record<string, number> | null | undefined): Series {
  const dates = Object.keys(rates || {}).filter((d) => isDate(d) && Number(rates![d]) > 0).sort();
  return { dates, values: dates.map((d) => Number(rates![d])) };
}
export function rateOn(series: Series | null | undefined, date: string): { rate: number; date: string } | null {
  if (!series || !series.dates.length) return null;
  let lo = 0, hi = series.dates.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series.dates[mid] <= date) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found < 0 ? null : { rate: series.values[found], date: series.dates[found] };
}

/**
 * An entry's amount in `display`, at the rates locked on its date. null = can't convert yet
 * (no locked rate, or the display currency's rate for that day isn't loaded).
 */
export function convertEntry(e: Pick<Entry, "amount" | "currency" | "fx">, display: string, series: Series | null): number | null {
  if (e.currency === display) return e.amount;
  if (!e.fx || !(e.fx.eur > 0)) return null;
  const eur = e.currency === "EUR" ? e.amount : e.amount / e.fx.eur;
  if (display === "EUR") return eur;
  const d = rateOn(series, e.fx.date);
  return d ? eur * d.rate : null;
}

/** Converts a present-day amount (goals, budgets) with today's rates. `latest` = EUR-based table. */
export function convertToday(amount: number, from: string, to: string, latest: Record<string, number> | null): number | null {
  if (from === to) return amount;
  const rf = from === "EUR" ? 1 : latest?.[from];
  const rt = to === "EUR" ? 1 : latest?.[to];
  if (!rf || !rt) return null;
  return (amount / rf) * rt;
}

const fmtCache = new Map<string, Intl.NumberFormat>();
export function money(n: number, currency: string, locale = "en-US") {
  const key = locale + "|" + currency;
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 2 });
    } catch {
      f = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    }
    fmtCache.set(key, f);
  }
  return f.format(n);
}

// ---------------------------------------------------------------- totals, budgets, quick answers
export interface View {
  entries: Entry[];
  display: string;
  series: Series | null; // display currency's EUR rates (unused when display is EUR)
  homeSeries?: Series | null; // home currency's EUR rates (for budgets); defaults to series when display = home
  settings: Settings;
  goals: Goal[];
  latest: Record<string, number> | null; // today's EUR-based table
  today: string;
}

export interface Totals { spent: number; earned: number; byCategory: Record<string, number>; skipped: number; count: number }
export function totals(entries: Entry[], display: string, series: Series | null, filter: (e: Entry) => boolean = () => true): Totals {
  const t: Totals = { spent: 0, earned: 0, byCategory: {}, skipped: 0, count: 0 };
  for (const e of entries) {
    if (!filter(e)) continue;
    const v = convertEntry(e, display, series);
    if (v === null) {
      t.skipped++;
      continue;
    }
    t.count++;
    if (e.type === "out") {
      t.spent += v;
      t.byCategory[e.category] = (t.byCategory[e.category] || 0) + v;
    } else t.earned += v;
  }
  return t;
}
export const inMonth = (month: string) => (e: Entry) => monthOf(e.date) === month;

export interface BudgetRow { category: string; spent: number; budget: number; pct: number; level: "ok" | "near" | "over" }
/** Monthly budgets are set in the home currency; spending is converted to home at each entry's locked rate. */
export function budgetRows(v: View, month: string): BudgetRow[] {
  const home = v.settings.home;
  const hs = home === v.display ? v.series : v.homeSeries ?? null;
  const t = totals(v.entries, home, hs, inMonth(month));
  return Object.entries(v.settings.budgets)
    .filter(([c, b]) => b > 0 && v.settings.categories.includes(c))
    .map(([category, budget]) => {
      const spent = round2(t.byCategory[category] || 0);
      const pct = spent / budget;
      return { category, spent, budget, pct, level: pct > 1 ? "over" : pct >= BUDGET_NEAR ? "near" : "ok" } as BudgetRow;
    });
}

export const QUICK_QUESTIONS: [QuickId, string][] = [
  ["spent", "How much did I spend this month?"],
  ["earned", "How much did I earn this month?"],
  ["biggest", "What's my biggest spending category?"],
  ["goals", "How close am I to my savings goal?"],
  ["balance", "What's my balance (in minus out)?"],
];
export type QuickId = "spent" | "earned" | "biggest" | "goals" | "balance";

const skippedNote = (n: number) => (n ? ` (${n} entr${n === 1 ? "y isn't" : "ies aren't"} converted yet, so not counted.)` : "");

/** FastAsk test #1: fixed questions answered by plain code from the user's own data. No AI involved. */
export function quickAnswer(id: QuickId, v: View): string {
  const month = monthOf(v.today);
  const name = monthLabel(month, true);
  const m = (n: number) => money(n, v.display);
  if (id === "spent" || id === "earned" || id === "biggest") {
    const t = totals(v.entries, v.display, v.series, inMonth(month));
    if (id === "spent") return t.spent ? `You've spent ${m(t.spent)} in ${name}.${skippedNote(t.skipped)}` : `You haven't spent anything in ${name} yet.${skippedNote(t.skipped)}`;
    if (id === "earned") return t.earned ? `You've earned ${m(t.earned)} in ${name}.${skippedNote(t.skipped)}` : `No money in yet for ${name}.${skippedNote(t.skipped)}`;
    const top = Object.entries(t.byCategory).sort((a, b) => b[1] - a[1])[0];
    if (!top) return `No spending in ${name} yet, so there's no biggest category.${skippedNote(t.skipped)}`;
    return `${top[0]} is your biggest category in ${name}: ${m(top[1])}, ${Math.round((top[1] / t.spent) * 100)}% of your spending.${skippedNote(t.skipped)}`;
  }
  if (id === "goals") {
    if (!v.goals.length) return "You don't have a savings goal yet. Add one in Goals.";
    return v.goals
      .map((g) => {
        const pct = g.target ? Math.min(999, Math.round((g.saved / g.target) * 100)) : 0;
        const conv = (n: number) => {
          const c = convertToday(n, g.currency, v.display, v.latest);
          return c === null ? money(n, g.currency) : money(c, v.display);
        };
        const left = Math.max(0, g.target - g.saved);
        let s = `${g.name}: ${conv(g.saved)} of ${conv(g.target)} (${pct}%)`;
        s += left > 0 ? `, ${conv(left)} to go` : ", reached! 🎉";
        if (g.target_date && left > 0) {
          const d = daysBetween(v.today, g.target_date);
          s += d >= 0 ? `, ${d} day${d === 1 ? "" : "s"} left` : `, target date passed`;
        }
        return left > 0 ? s + "." : s;
      })
      .join("\n");
  }
  const t = totals(v.entries, v.display, v.series);
  const bal = t.earned - t.spent;
  return `Your balance is ${m(bal)}: ${m(t.earned)} in, ${m(t.spent)} out (all time).${skippedNote(t.skipped)}`;
}

// ---------------------------------------------------------------- charts (same shape as chat's CHART blocks)
export function pieData(v: View, month: string) {
  const t = totals(v.entries, v.display, v.series, inMonth(month));
  const rows = Object.entries(t.byCategory).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  return { labels: rows.map(([c]) => c), values: rows.map(([, n]) => round2(n)) };
}
export function trendData(v: View, months = 12, locale = "en-GB") {
  const end = monthOf(v.today);
  const keys = Array.from({ length: months }, (_, i) => shiftMonth(end, i - months + 1));
  const spent = keys.map(() => 0);
  const earned = keys.map(() => 0);
  const idx = new Map(keys.map((k, i) => [k, i]));
  for (const e of v.entries) {
    const i = idx.get(monthOf(e.date));
    if (i === undefined) continue;
    const n = convertEntry(e, v.display, v.series);
    if (n === null) continue;
    if (e.type === "out") spent[i] += n;
    else earned[i] += n;
  }
  return { labels: keys.map((k) => monthLabel(k, false, locale)), spent: spent.map(round2), earned: earned.map(round2) };
}

// ---------------------------------------------------------------- CSV export
const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s) && typeof v === "string") s = "'" + s; // stop spreadsheet formulas
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** All entries, original currency plus converted to home at the locked rate. */
export function toCsv(entries: Entry[], home: string, homeSeries: Series | null): string {
  const head = ["date", "type", "amount", "currency", "category", "note", "ecb_rate_date", "eur_rate", `amount_${home}`, "recurring"];
  const rows = [...entries]
    .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)))
    .map((e) => {
      const conv = convertEntry(e, home, homeSeries);
      return [e.date, e.type === "in" ? "in" : "out", e.amount.toFixed(2), e.currency, e.category, e.note, e.fx?.date || "", e.fx ? e.fx.eur : "", conv === null ? "" : conv.toFixed(2), e.recurring_id ? "yes" : ""]
        .map(csvCell)
        .join(",");
    });
  return "\uFEFF" + [head.join(","), ...rows].join("\r\n") + "\r\n";
}
