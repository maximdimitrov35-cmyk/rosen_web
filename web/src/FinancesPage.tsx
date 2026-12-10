// 4.0w 💰 Finances — behind the Hash Pass. Everything here is plain code: Rosen's AI never sees this data.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type VaultCall } from "./api";
import { Chart } from "./RichReply";
import { Toasts } from "./TasksPage";
import { useUndoDelete } from "./planner";
import { dateLocale, getLang, t as tr, tp as tpr, useT, type PKey, type TKey } from "./i18n";
import {
  CURRENCIES,
  DEFAULT_CATEGORIES,
  FALLBACK_CATEGORY,
  FREQS,
  budgetRows,
  convertEntry,
  convertToday,
  daysBetween,
  inMonth,
  makeSeries,
  money,
  monthLabel,
  monthOf,
  nextOccurrence,
  niceDate,
  pieData,
  quickAnswer,
  shiftMonth,
  toCsv,
  totals,
  trendData,
  type Entry,
  type Flow,
  type Freq,
  type Goal,
  type QuickId,
  type Recurring,
  type Series,
  type Settings,
  type View,
} from "./finance";

type Tab = "overview" | "entries" | "repeat" | "goals" | "settings";
const TABS: [Tab, TKey][] = [
  ["overview", "finances.tabOverview"],
  ["entries", "finances.tabEntries"],
  ["repeat", "finances.tabRepeat"],
  ["goals", "finances.tabGoals"],
  ["settings", "common.settings"],
];
const QUICK: [QuickId, TKey][] = [
  ["spent", "finances.qSpent"],
  ["earned", "finances.qEarned"],
  ["biggest", "finances.qBiggest"],
  ["goals", "finances.qGoals"],
  ["balance", "finances.qBalance"],
];
const FREQ_KEYS: Record<Freq, TKey> = { weekly: "finances.freqWeekly", biweekly: "finances.freqBiweekly", monthly: "finances.freqMonthly", yearly: "finances.freqYearly" };
const CAT_KEYS: Record<string, TKey> = { Food: "finances.catFood", Games: "finances.catGames", School: "finances.catSchool", Gifts: "finances.catGifts", Other: "finances.catOther" };
void DEFAULT_CATEGORIES;

// Server messages (from the Worker / finance.ts) shown in the chosen language when they match exactly.
const SERVER_MSGS: Record<string, TKey> = {
  "Pick money in or money out.": "finances.errPickFlow",
  "Enter an amount above 0.": "finances.errAmount",
  "Pick a currency from the list.": "finances.errCurrency",
  "Pick a valid date.": "finances.errDate",
  "Pick a home currency.": "finances.errHome",
  "Give the goal a name.": "finances.errGoalName",
  "Enter a target above 0.": "finances.errTarget",
  "Saved amount can't be below 0.": "finances.errSaved",
  "Pick a valid target date.": "finances.errTargetDate",
  "Pick a valid start date.": "finances.errStartDate",
  "Pick how often it repeats.": "finances.errFreq",
  "The end date must be after the start.": "finances.errEnd",
  "Pick a currency.": "finances.errPickCurrency",
  "Couldn't load exchange rates right now. Totals are shown without converting.": "finances.errRates",
  "That entry no longer exists.": "finances.errEntryGone",
  "That category doesn't exist.": "finances.errCatGone",
  "Give the category a name.": "finances.errCatName",
  "You already have a category with that name.": "finances.errCatDup",
  "That goal no longer exists.": "finances.errGoalGone",
  "Enter an amount.": "finances.errEnterAmount",
  "That goal just changed. Try again.": "finances.errGoalChanged",
  "That repeating entry no longer exists.": "finances.errRepeatGone",
  "Hash Pass locked. Enter it again.": "vault.lockedAgain",
};
const SERVER_PATTERNS: [RegExp, TKey][] = [
  [/^You've reached ([\d,]+) entries\. Delete some old ones first\.$/, "finances.errMaxEntries"],
  [/^Up to (\d+) categories\.$/, "finances.errMaxCats"],
  [/^Up to (\d+) goals\.$/, "finances.errMaxGoals"],
  [/^Up to (\d+) repeating entries\.$/, "finances.errMaxRepeats"],
];
function serverText(msg: string): string {
  if (getLang() === "en") return msg;
  const key = SERVER_MSGS[msg];
  if (key) return tr(key);
  for (const [re, k] of SERVER_PATTERNS) {
    const m = re.exec(msg);
    if (m) return tr(k, { n: Number(m[1].replace(/,/g, "")).toLocaleString(dateLocale()) });
  }
  return msg;
}

const curNames = new Map<string, Intl.DisplayNames | null>();
/** Currency names from Intl in the chosen language (English keeps the list's names). */
function currencyName(code: string, englishName: string, locale: string | undefined): string {
  if (!locale) return englishName;
  if (!curNames.has(locale)) {
    try {
      curNames.set(locale, new Intl.DisplayNames([locale], { type: "currency" }));
    } catch {
      curNames.set(locale, null);
    }
  }
  const n = curNames.get(locale)?.of(code);
  return n && n !== code ? n : englishName;
}

/** Language helpers for every piece of this page (re-render on language change). */
function useFin() {
  const { t, tp, lang, locale } = useT();
  const dateLoc = locale ?? "en-GB";
  const moneyLoc = locale ?? "en-US";
  return {
    t,
    tp: tp as (key: PKey, n: number, params?: Record<string, string | number>) => string,
    lang,
    locale,
    m: (n: number, cur: string) => money(n, cur, moneyLoc),
    ml: (month: string, long = false) => monthLabel(month, long, dateLoc),
    nd: (date: string) => niceDate(date, dateLoc),
    /** Untouched default category names are shown translated; stored values never change. */
    cat: (c: string) => (lang !== "en" && CAT_KEYS[c] ? t(CAT_KEYS[c]) : c),
    cur: (code: string, name: string) => currencyName(code, name, locale),
    trendLoc: dateLoc,
  };
}
type Fin = ReturnType<typeof useFin>;

/** Quick answers: English uses finance.ts's quickAnswer as-is; other languages build the same answer from keys. */
function quickText(id: QuickId, v: View, f: Fin): string {
  if (f.lang === "en") return quickAnswer(id, v);
  const { t, tp } = f;
  const month = monthOf(v.today);
  const name = f.ml(month, true);
  const m = (n: number) => f.m(n, v.display);
  const skip = (n: number) => (n ? tp("finances.skippedNote", n) : "");
  if (id === "spent" || id === "earned" || id === "biggest") {
    const tt = totals(v.entries, v.display, v.series, inMonth(month));
    if (id === "spent") return (tt.spent ? t("finances.aSpent", { amount: m(tt.spent), month: name }) : t("finances.aSpentNone", { month: name })) + skip(tt.skipped);
    if (id === "earned") return (tt.earned ? t("finances.aEarned", { amount: m(tt.earned), month: name }) : t("finances.aEarnedNone", { month: name })) + skip(tt.skipped);
    const top = Object.entries(tt.byCategory).sort((a, b) => b[1] - a[1])[0];
    if (!top) return t("finances.aBiggestNone", { month: name }) + skip(tt.skipped);
    return t("finances.aBiggest", { cat: f.cat(top[0]), month: name, amount: m(top[1]), pct: Math.round((top[1] / tt.spent) * 100) }) + skip(tt.skipped);
  }
  if (id === "goals") {
    if (!v.goals.length) return t("finances.aNoGoals");
    return v.goals
      .map((g) => {
        const pct = g.target ? Math.min(999, Math.round((g.saved / g.target) * 100)) : 0;
        const conv = (n: number) => {
          const c = convertToday(n, g.currency, v.display, v.latest);
          return c === null ? f.m(n, g.currency) : f.m(c, v.display);
        };
        const left = Math.max(0, g.target - g.saved);
        let s = t("finances.aGoal", { name: g.name, saved: conv(g.saved), target: conv(g.target), pct });
        s += left > 0 ? t("finances.aGoalToGo", { amount: conv(left) }) : t("finances.aGoalReached");
        if (g.target_date && left > 0) {
          const d = daysBetween(v.today, g.target_date);
          s += d >= 0 ? tp("finances.aGoalDaysLeft", d) : t("finances.aGoalPassed");
        }
        return left > 0 ? s + "." : s;
      })
      .join("\n");
  }
  const tt = totals(v.entries, v.display, v.series);
  return t("finances.aBalance", { bal: m(tt.earned - tt.spent), in: m(tt.earned), out: m(tt.spent) }) + skip(tt.skipped);
}
interface Info {
  settings: Settings;
  saved: boolean;
  goals: Goal[];
  recurring: Recurring[];
  latest: { date: string; rates: Record<string, number> } | null;
  today: string;
  added: number;
}
type RateState = { from: string; series: Series } | { error: string };
const tzName = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const errText = (e: unknown) => (e instanceof ApiError ? serverText(e.message) : tr("vault.networkError"));
const PAGE_LIMIT = 10; // 10 × 500 = the 5,000-entry limit

export default function FinancesPage({ call, onMenu, onLock }: { call: VaultCall; onMenu: () => void; onLock: () => void }) {
  const f = useFin();
  const { t, tp } = f;
  const [info, setInfo] = useState<Info | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [display, setDisplay] = useState("");
  const [rates, setRates] = useState<Record<string, RateState>>({});
  const [month, setMonth] = useState("");
  const [answer, setAnswer] = useState<{ q: string; a: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const d = await call<Info>(`/api/finance?tz=${encodeURIComponent(tzName())}`);
      const all: Entry[] = [];
      let after = "";
      for (let i = 0; i < PAGE_LIMIT; i++) {
        const p = await call<{ entries: Entry[]; next: string | null }>(`/api/finance/entries?after=${encodeURIComponent(after)}`);
        all.push(...p.entries);
        if (!p.next) break;
        after = p.next;
      }
      if (!alive.current) return;
      setInfo(d);
      setEntries(all);
      setDisplay((cur) => cur || d.settings.home);
      setMonth((cur) => cur || monthOf(d.today));
      if (d.added) setNotice(tpr("finances.addedDue", d.added));
    } catch (e) {
      if (alive.current) setError(errText(e));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [call]);
  useEffect(() => {
    load();
  }, [load]);

  // ECB rates for the display and home currencies, back to the oldest entry (each entry's rate is locked on its date).
  const oldest = useMemo(() => entries.reduce((m, e) => (e.fx && e.fx.date < m ? e.fx.date : m), info?.today || "9999-12-31"), [entries, info]);
  const needRates = useCallback(
    (symbol: string) => {
      if (!symbol || symbol === "EUR" || !info) return;
      if (!entries.some((e) => e.currency !== symbol)) return;
      const have = rates[symbol];
      if (have && ("error" in have || have.from <= oldest)) return;
      setRates((r) => ({ ...r, [symbol]: { from: oldest, series: (have && "series" in have && have.series) || makeSeries({}) } }));
      call<{ rates: Record<string, number> }>(`/api/finance/rates?symbol=${symbol}&from=${oldest}`)
        .then((d) => alive.current && setRates((r) => ({ ...r, [symbol]: { from: oldest, series: makeSeries(d.rates) } })))
        .catch((e) => alive.current && setRates((r) => ({ ...r, [symbol]: { error: errText(e) } })));
    },
    [call, entries, info, oldest, rates],
  );
  useEffect(() => {
    needRates(display);
    if (info) needRates(info.settings.home);
  }, [display, info, needRates]);

  const seriesOf = (sym: string): Series | null => {
    const r = rates[sym];
    return r && "series" in r ? r.series : null;
  };

  // Deletes wait 5 seconds for Undo, like Tasks and Calendar.
  const entryUndo = useUndoDelete(
    (id, keepalive) => call(`/api/finance/entries/${id}`, { method: "DELETE", keepalive }).then(() => alive.current && setEntries((l) => l.filter((e) => e.id !== id))),
    setError,
  );
  const goalUndo = useUndoDelete(
    (id, keepalive) => call(`/api/finance/goals/${id}`, { method: "DELETE", keepalive }).then(() => alive.current && setInfo((i) => (i ? { ...i, goals: i.goals.filter((g) => g.id !== id) } : i))),
    setError,
  );
  const ruleUndo = useUndoDelete(
    (id, keepalive) => call(`/api/finance/recurring/${id}`, { method: "DELETE", keepalive }).then(() => alive.current && setInfo((i) => (i ? { ...i, recurring: i.recurring.filter((r) => r.id !== id) } : i))),
    setError,
  );

  const shown = useMemo(() => entries.filter((e) => !entryUndo.hidden.has(e.id)), [entries, entryUndo.hidden]);
  const goals = useMemo(() => (info?.goals || []).filter((g) => !goalUndo.hidden.has(g.id)), [info, goalUndo.hidden]);

  const view: View | null = useMemo(
    () =>
      info && display
        ? {
            entries: shown,
            display,
            series: seriesOf(display),
            homeSeries: seriesOf(info.settings.home),
            settings: info.settings,
            goals,
            latest: info.latest?.rates || null,
            today: info.today,
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [info, display, shown, goals, rates],
  );

  async function run(fn: () => Promise<void>) {
    setError("");
    setNotice("");
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    }
  }

  const header = (
    <div className="fin-head">
      <div className="fin-head-row">
        <button className="btn small-btn" onClick={onMenu}>{t("finances.menu")}</button>
        <h2 className="fin-h">{t("finances.title")}</h2>
        <button className="btn small-btn" onClick={onLock}>{t("finances.lock")}</button>
      </div>
      {info && (
        <label className="fin-switch">
          <span>{t("finances.showMoneyIn")}</span>
          <select value={display} onChange={(e) => setDisplay(e.target.value)} aria-label={t("finances.displayCurrency")}>
            {CURRENCIES.map(([c, n]) => (
              <option key={c} value={c}>{c} · {f.cur(c, n)}</option>
            ))}
          </select>
        </label>
      )}
      <div className="fin-tabs" role="tablist" aria-label={t("finances.sections")}>
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={`fin-tab${tab === id ? " active" : ""}`} onClick={() => setTab(id)}>
            {t(label)}
          </button>
        ))}
      </div>
    </div>
  );

  if (loading && !info)
    return (
      <div className="fin">
        {header}
        <div className="center-inline"><div className="spinner" /></div>
      </div>
    );
  if (!info || !view)
    return (
      <div className="fin">
        {header}
        <p className="error">{error || t("finances.loadFailed")}</p>
        <button className="btn" onClick={load}>{t("common.retry")}</button>
      </div>
    );

  const rateState = display === "EUR" ? null : rates[display];
  const rateNote =
    rateState && "error" in rateState
      ? t("finances.rateError", { error: rateState.error })
      : t("finances.rateNote", { newest: info.latest?.date ? t("finances.newestRate", { date: f.nd(info.latest.date) }) : "" });

  const ctx = { call, info, setInfo, entries, setEntries, run, setNotice, view, display };

  return (
    <div className="fin">
      {header}
      <div aria-live="polite">
        {notice && <p className="notice small">{notice}</p>}
        {error && <p className="error small">{error}</p>}
      </div>

      {tab === "overview" && (
        <section className="fin-sec" aria-label={t("finances.tabOverview")}>
          <div className="fin-card">
            <h3>{t("finances.quickTitle")}</h3>
            <p className="muted small">{t("finances.quickHint")}</p>
            <div className="fin-quick">
              {QUICK.map(([id, key]) => (
                <button key={id} className="chip fin-chip" onClick={() => setAnswer({ q: t(key), a: quickText(id, view, f) })}>{t(key)}</button>
              ))}
            </div>
            {answer && (
              <div className="fin-answer" role="status">
                <div className="muted small">{answer.q}</div>
                <div className="fin-answer-text">{answer.a}</div>
              </div>
            )}
          </div>
          <MonthPicker month={month} setMonth={setMonth} />
          <Summary view={view} month={month} />
          <p className="muted small fin-rate-note">{rateNote}</p>
          <Budgets view={view} month={month} onEdit={() => setTab("settings")} />
          <div className="fin-charts">
            <PieChart view={view} month={month} />
            <TrendChart view={view} />
          </div>
        </section>
      )}

      {tab === "entries" && <EntriesTab {...ctx} hidden={entryUndo.hidden} onDelete={(e) => entryUndo.schedule(e.id, e.note || `${f.cat(e.category)} ${f.m(e.amount, e.currency)}`)} />}
      {tab === "repeat" && <RepeatTab {...ctx} hidden={ruleUndo.hidden} onDelete={(r) => ruleUndo.schedule(r.id, r.note || `${f.cat(r.category)} ${f.m(r.amount, r.currency)}`)} onReload={load} />}
      {tab === "goals" && <GoalsTab {...ctx} goals={goals} onDelete={(g) => goalUndo.schedule(g.id, g.name)} />}
      {tab === "settings" && <SettingsTab {...ctx} homeSeries={seriesOf(info.settings.home)} />}

      <Toasts toasts={entryUndo.toasts} onUndo={entryUndo.undo} noun="Entry" text={t("finances.toastEntry")} />
      <Toasts toasts={goalUndo.toasts} onUndo={goalUndo.undo} noun="Goal" text={t("finances.toastGoal")} />
      <Toasts toasts={ruleUndo.toasts} onUndo={ruleUndo.undo} noun="Repeating entry" text={t("finances.toastRepeat")} />
    </div>
  );
}

type Ctx = {
  call: VaultCall;
  info: Info;
  setInfo: React.Dispatch<React.SetStateAction<Info | null>>;
  entries: Entry[];
  setEntries: React.Dispatch<React.SetStateAction<Entry[]>>;
  run: (fn: () => Promise<void>) => Promise<boolean>;
  setNotice: (s: string) => void;
  view: View;
  display: string;
};

// ---------------------------------------------------------------- overview pieces
function MonthPicker({ month, setMonth }: { month: string; setMonth: (m: string) => void }) {
  const f = useFin();
  return (
    <div className="fin-month">
      <button className="btn small-btn" aria-label={f.t("finances.prevMonth")} onClick={() => setMonth(shiftMonth(month, -1))}>◀</button>
      <strong>{f.ml(month, true)}</strong>
      <button className="btn small-btn" aria-label={f.t("finances.nextMonth")} onClick={() => setMonth(shiftMonth(month, 1))}>▶</button>
    </div>
  );
}

function Summary({ view, month }: { view: View; month: string }) {
  const f = useFin();
  const t = totals(view.entries, view.display, view.series, inMonth(month));
  const m = (n: number) => f.m(n, view.display);
  return (
    <div className="fin-stats">
      <div className="fin-stat out"><span>{f.t("finances.spent")}</span><strong>{m(t.spent)}</strong></div>
      <div className="fin-stat in"><span>{f.t("finances.earned")}</span><strong>{m(t.earned)}</strong></div>
      <div className={`fin-stat ${t.earned - t.spent < 0 ? "out" : "in"}`}><span>{f.t("finances.inMinusOut")}</span><strong>{m(t.earned - t.spent)}</strong></div>
      {t.skipped > 0 && <p className="muted small fin-wide">{f.tp("finances.notConverted", t.skipped)}</p>}
    </div>
  );
}

function Budgets({ view, month, onEdit }: { view: View; month: string; onEdit: () => void }) {
  const f = useFin();
  const { t } = f;
  const rows = budgetRows(view, month);
  const home = view.settings.home;
  return (
    <div className="fin-card">
      <h3>{t("finances.budgetsTitle", { month: f.ml(month, true) })}</h3>
      {!rows.length ? (
        <p className="muted small">
          {t("finances.noBudgets")} <button className="link" onClick={onEdit}>{t("finances.setBudgets")}</button>
        </p>
      ) : (
        <div className="fin-budgets">
          {rows.map((r) => (
            <div key={r.category} className={`fin-budget ${r.level}`}>
              <div className="fin-budget-top">
                <span>{t("finances.budgetUsed", { cat: f.cat(r.category), spent: f.m(r.spent, home), budget: f.m(r.budget, home) })}</span>
                <span className="fin-budget-tag">{r.level === "over" ? t("finances.over") : r.level === "near" ? t("finances.near") : `${Math.round(r.pct * 100)}%`}</span>
              </div>
              <div className="fin-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(r.pct * 100))} aria-label={t("finances.budgetAria", { cat: f.cat(r.category) })}>
                <div style={{ width: `${Math.min(100, r.pct * 100)}%` }} />
              </div>
            </div>
          ))}
          <p className="muted small">{t("finances.budgetsHome", { home })}</p>
        </div>
      )}
    </div>
  );
}

function PieChart({ view, month }: { view: View; month: string }) {
  const f = useFin();
  const { t } = f;
  const d = pieData(view, month);
  if (!d.labels.length) return <div className="fin-card"><h3>{t("finances.pieTitle")}</h3><p className="muted small">{t("finances.noSpendingIn", { month: f.ml(month, true) })}</p></div>;
  return <Chart b={{ kind: "chart", type: "pie", title: t("finances.pieChartTitle", { month: f.ml(month) }), labels: d.labels.map(f.cat), series: [{ name: t("finances.spent"), values: d.values }], unit: view.display }} />;
}

function TrendChart({ view }: { view: View }) {
  const f = useFin();
  const { t } = f;
  const d = trendData(view, 12, f.trendLoc);
  if (!d.spent.some(Boolean) && !d.earned.some(Boolean)) return <div className="fin-card"><h3>{t("finances.trendTitle")}</h3><p className="muted small">{t("finances.trendEmpty")}</p></div>;
  return (
    <Chart
      b={{ kind: "chart", type: "line", title: t("finances.trendChartTitle"), labels: d.labels, series: [{ name: t("finances.spent"), values: d.spent }, { name: t("finances.earned"), values: d.earned }], unit: view.display }}
    />
  );
}

// ---------------------------------------------------------------- entries
interface EntryDraft { type: Flow; amount: string; currency: string; category: string; date: string; note: string }
const draftOf = (e: Entry): EntryDraft => ({ type: e.type, amount: String(e.amount), currency: e.currency, category: e.category, date: e.date, note: e.note });

function EntryForm({ initial, categories, onSave, onCancel, saveLabel }: { initial: EntryDraft; categories: string[]; onSave: (d: EntryDraft) => Promise<boolean>; onCancel?: () => void; saveLabel: string }) {
  const f = useFin();
  const { t } = f;
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof EntryDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setD({ ...d, [k]: e.target.value });
  const cats = categories.includes(d.category) ? categories : [...categories, d.category];
  return (
    <div
      className="fin-form"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
          e.preventDefault();
          (e.currentTarget.querySelector(".fin-save") as HTMLButtonElement | null)?.click();
        }
      }}
    >
      <div className="fin-flow" role="radiogroup" aria-label={t("finances.moneyInOut")}>
        <button role="radio" aria-checked={d.type === "out"} className={`chip${d.type === "out" ? " on out" : ""}`} onClick={() => setD({ ...d, type: "out" })}>{t("finances.moneyOut")}</button>
        <button role="radio" aria-checked={d.type === "in"} className={`chip${d.type === "in" ? " on in" : ""}`} onClick={() => setD({ ...d, type: "in" })}>{t("finances.moneyIn")}</button>
      </div>
      <div className="fin-grid">
        <label>{t("finances.amount")}<input inputMode="decimal" value={d.amount} onChange={set("amount")} placeholder="0.00" /></label>
        <label>{t("finances.currency")}<select value={d.currency} onChange={set("currency")}>{CURRENCIES.map(([c]) => <option key={c}>{c}</option>)}</select></label>
        <label>{t("finances.category")}<select value={d.category} onChange={set("category")}>{cats.map((c) => <option key={c} value={c}>{f.cat(c)}</option>)}</select></label>
        <label>{t("finances.date")}<input type="date" value={d.date} onChange={set("date")} /></label>
        <label className="fin-wide">{t("finances.note")}<input value={d.note} onChange={set("note")} maxLength={300} placeholder={t("finances.notePh")} /></label>
      </div>
      <div className="fin-actions">
        <button
          className="btn primary fin-save"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const ok = await onSave(d);
            setBusy(false);
            if (ok && !onCancel) setD({ ...initial, currency: d.currency, category: d.category, date: d.date });
          }}
        >
          {busy ? t("common.saving") : saveLabel}
        </button>
        {onCancel && <button className="btn" onClick={onCancel}>{t("common.cancel")}</button>}
      </div>
    </div>
  );
}

function EntriesTab({ call, info, entries, setEntries, run, view, display, hidden, onDelete }: Ctx & { hidden: Set<string>; onDelete: (e: Entry) => void }) {
  const f = useFin();
  const { t: tx, tp } = f;
  const [q, setQ] = useState("");
  const [flow, setFlow] = useState<"all" | Flow>("all");
  const [cat, setCat] = useState("all");
  const [mon, setMon] = useState("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [limit, setLimit] = useState(100);
  const blank: EntryDraft = { type: "out", amount: "", currency: info.settings.home, category: info.settings.categories[0] || FALLBACK_CATEGORY, date: info.today, note: "" };
  const months = useMemo(() => [...new Set(entries.map((e) => monthOf(e.date)))].sort().reverse(), [entries]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return entries.filter(
      (e) =>
        !hidden.has(e.id) &&
        (flow === "all" || e.type === flow) &&
        (cat === "all" || e.category === cat) &&
        (mon === "all" || monthOf(e.date) === mon) &&
        (!needle || e.note.toLowerCase().includes(needle) || e.category.toLowerCase().includes(needle) || f.cat(e.category).toLowerCase().includes(needle) || String(e.amount).includes(needle)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, hidden, q, flow, cat, mon, f.lang]);
  const t = totals(list, display, view.series);

  const save = (id: string | null) => (d: EntryDraft) =>
    run(async () => {
      const body = JSON.stringify({ ...d, amount: d.amount });
      if (id) {
        const r = await call<{ entry: Entry }>(`/api/finance/entries/${id}?tz=${encodeURIComponent(tzName())}`, { method: "PATCH", body });
        setEntries((l) => l.map((e) => (e.id === id ? r.entry : e)).sort(byDate));
        setEditing(null);
      } else {
        const r = await call<{ entry: Entry }>(`/api/finance/entries?tz=${encodeURIComponent(tzName())}`, { method: "POST", body });
        setEntries((l) => [r.entry, ...l].sort(byDate));
      }
    });

  return (
    <section className="fin-sec" aria-label={tx("finances.tabEntries")}>
      <div className="fin-card">
        <h3>{tx("finances.addEntryTitle")}</h3>
        <EntryForm initial={blank} categories={info.settings.categories} onSave={save(null)} saveLabel={tx("finances.addEntry")} />
      </div>
      <div className="fin-card">
        <div className="fin-filters">
          <input type="search" placeholder={tx("finances.searchPh")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tx("finances.searchAria")} />
          <select value={flow} onChange={(e) => setFlow(e.target.value as any)} aria-label={tx("finances.inOrOut")}><option value="all">{tx("finances.inAndOut")}</option><option value="out">{tx("finances.optOut")}</option><option value="in">{tx("finances.optIn")}</option></select>
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label={tx("finances.category")}><option value="all">{tx("finances.allCategories")}</option>{info.settings.categories.map((c) => <option key={c} value={c}>{f.cat(c)}</option>)}</select>
          <select value={mon} onChange={(e) => setMon(e.target.value)} aria-label={tx("finances.month")}><option value="all">{tx("finances.allMonths")}</option>{months.map((m) => <option key={m} value={m}>{f.ml(m, true)}</option>)}</select>
        </div>
        <p className="muted small">
          {tp("finances.entriesCount", list.length)}{tx("finances.summaryOutIn", { out: f.m(t.spent, display), in: f.m(t.earned, display) })}
          {t.skipped ? tp("finances.summaryNotConv", t.skipped) : ""}
        </p>
        {!list.length ? (
          <p className="muted small">{entries.length ? tx("finances.noMatch") : tx("finances.noEntries")}</p>
        ) : (
          <ul className="fin-list">
            {list.slice(0, limit).map((e) =>
              editing === e.id ? (
                <li key={e.id} className="fin-row editing">
                  <EntryForm initial={draftOf(e)} categories={info.settings.categories} onSave={save(e.id)} onCancel={() => setEditing(null)} saveLabel={tx("common.save")} />
                </li>
              ) : (
                <EntryRow key={e.id} e={e} display={display} series={view.series} onEdit={() => setEditing(e.id)} onDelete={() => onDelete(e)} />
              ),
            )}
          </ul>
        )}
        {list.length > limit && <button className="btn" onClick={() => setLimit((l) => l + 200)}>{tp("finances.showMore", list.length - limit)}</button>}
      </div>
    </section>
  );
}
const byDate = (a: Entry, b: Entry) => (a.date === b.date ? b.id.localeCompare(a.id) : b.date.localeCompare(a.date));

function EntryRow({ e, display, series, onEdit, onDelete }: { e: Entry; display: string; series: Series | null; onEdit: () => void; onDelete: () => void }) {
  const f = useFin();
  const { t } = f;
  const conv = e.currency === display ? null : convertEntry(e, display, series);
  const sign = e.type === "out" ? "−" : "+";
  const label = e.note || f.cat(e.category);
  return (
    <li className={`fin-row ${e.type}`}>
      <div className="fin-row-main">
        <span className="fin-row-note">{label}{e.recurring_id ? <span className="fin-tag" title={t("finances.addedByRepeat")}> 🔁</span> : null}</span>
        <span className="muted small">{f.nd(e.date)} · <span className="fin-cat">{f.cat(e.category)}</span></span>
      </div>
      <div className="fin-row-amt">
        <strong>{sign}{f.m(e.amount, e.currency)}</strong>
        {e.currency !== display && (
          <span className="muted small" title={e.fx ? t("finances.ecbRateFrom", { date: f.nd(e.fx.date), eur: e.fx.eur, cur: e.currency }) : ""}>
            {conv === null ? (e.fx ? t("finances.rateLoading") : t("finances.rateNotLocked")) : `≈ ${f.m(conv, display)}${e.fx ? t("finances.rateOn", { date: e.fx.date }) : ""}`}
          </span>
        )}
      </div>
      <div className="fin-row-btns">
        <button className="btn small-btn" onClick={onEdit} aria-label={t("finances.editAria", { name: label })}>{t("common.edit")}</button>
        <button className="btn small-btn danger" onClick={onDelete} aria-label={t("finances.deleteAria", { name: label })}>{t("common.delete")}</button>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- repeating entries
function RepeatTab({ call, info, setInfo, run, setNotice, hidden, onDelete, onReload }: Ctx & { hidden: Set<string>; onDelete: (r: Recurring) => void; onReload: () => void }) {
  const f = useFin();
  const { t, tp } = f;
  const [d, setD] = useState({ type: "in" as Flow, amount: "", currency: info.settings.home, category: info.settings.categories[0] || FALLBACK_CATEGORY, note: "", freq: "weekly" as Freq, start: info.today, end: "" });
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState({ amount: "", category: "", note: "", end: "" });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof d) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setD({ ...d, [k]: e.target.value });
  const rules = info.recurring.filter((r) => !hidden.has(r.id));
  const freqLabel = (fr: Freq) => (FREQ_KEYS[fr] ? t(FREQ_KEYS[fr]) : FREQS.find(([x]) => x === fr)?.[1] || fr);
  const patch = (r: Recurring, body: object) =>
    run(async () => {
      const res = await call<{ rule: Recurring }>(`/api/finance/recurring/${r.id}?tz=${encodeURIComponent(tzName())}`, { method: "PATCH", body: JSON.stringify(body) });
      setInfo((i) => (i ? { ...i, recurring: i.recurring.map((x) => (x.id === r.id ? res.rule : x)) } : i));
      setEditing(null);
    });
  return (
    <section className="fin-sec" aria-label={t("finances.repeatAria")}>
      <div className="fin-card">
        <h3>{t("finances.newRepeatTitle")}</h3>
        <p className="muted small">{t("finances.repeatHint")}</p>
        <div className="fin-form">
          <div className="fin-flow" role="radiogroup" aria-label={t("finances.moneyInOut")}>
            <button role="radio" aria-checked={d.type === "out"} className={`chip${d.type === "out" ? " on out" : ""}`} onClick={() => setD({ ...d, type: "out" })}>{t("finances.moneyOut")}</button>
            <button role="radio" aria-checked={d.type === "in"} className={`chip${d.type === "in" ? " on in" : ""}`} onClick={() => setD({ ...d, type: "in" })}>{t("finances.moneyIn")}</button>
          </div>
          <div className="fin-grid">
            <label>{t("finances.amount")}<input inputMode="decimal" value={d.amount} onChange={set("amount")} placeholder="0.00" /></label>
            <label>{t("finances.currency")}<select value={d.currency} onChange={set("currency")}>{CURRENCIES.map(([c]) => <option key={c}>{c}</option>)}</select></label>
            <label>{t("finances.category")}<select value={d.category} onChange={set("category")}>{info.settings.categories.map((c) => <option key={c} value={c}>{f.cat(c)}</option>)}</select></label>
            <label>{t("finances.howOften")}<select value={d.freq} onChange={set("freq")}>{FREQS.map(([fr]) => <option key={fr} value={fr}>{freqLabel(fr)}</option>)}</select></label>
            <label>{t("finances.firstDate")}<input type="date" value={d.start} onChange={set("start")} /></label>
            <label>{t("finances.endDateOpt")}<input type="date" value={d.end} onChange={set("end")} /></label>
            <label className="fin-wide">{t("finances.note")}<input value={d.note} onChange={set("note")} maxLength={300} placeholder={t("finances.repeatNotePh")} /></label>
          </div>
          <div className="fin-actions">
            <button
              className="btn primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await run(async () => {
                  const r = await call<{ rule: Recurring; added: number }>(`/api/finance/recurring?tz=${encodeURIComponent(tzName())}`, { method: "POST", body: JSON.stringify(d) });
                  setInfo((i) => (i ? { ...i, recurring: [...i.recurring, r.rule] } : i));
                  setD({ ...d, amount: "", note: "" });
                  if (r.added) {
                    setNotice(tp("finances.addedAlreadyDue", r.added));
                    onReload();
                  } else setNotice(t("finances.repeatSaved"));
                });
                setBusy(false);
              }}
            >
              {busy ? t("common.saving") : t("finances.addRepeat")}
            </button>
          </div>
        </div>
      </div>
      <div className="fin-card">
        <h3>{t("finances.yourRepeats")}</h3>
        {!rules.length ? (
          <p className="muted small">{t("finances.noneYet")}</p>
        ) : (
          <ul className="fin-list">
            {rules.map((r) => {
              const next = nextOccurrence(r);
              return (
                <li key={r.id} className={`fin-row ${r.type}${r.active ? "" : " paused"}`}>
                  {editing === r.id ? (
                    <div className="fin-form fin-wide">
                      <div className="fin-grid">
                        <label>{t("finances.amountCur", { cur: r.currency })}<input inputMode="decimal" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></label>
                        <label>{t("finances.category")}<select value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{info.settings.categories.map((c) => <option key={c} value={c}>{f.cat(c)}</option>)}</select></label>
                        <label>{t("finances.endDate")}<input type="date" value={edit.end} onChange={(e) => setEdit({ ...edit, end: e.target.value })} /></label>
                        <label className="fin-wide">{t("finances.note")}<input value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} maxLength={300} /></label>
                      </div>
                      <p className="muted small">{t("finances.futureOnly")}</p>
                      <div className="fin-actions">
                        <button className="btn primary" onClick={() => patch(r, edit)}>{t("common.save")}</button>
                        <button className="btn" onClick={() => setEditing(null)}>{t("common.cancel")}</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="fin-row-main">
                        <span className="fin-row-note">{r.note || f.cat(r.category)}</span>
                        <span className="muted small">
                          {t("finances.repeatFrom", { freq: freqLabel(r.freq), start: f.nd(r.start) })}{r.end ? t("finances.repeatTo", { end: f.nd(r.end) }) : ""} · {f.cat(r.category)} ·{" "}
                          {!r.active ? t("finances.paused") : next ? t("finances.nextOn", { date: f.nd(next) }) : t("finances.finished")}
                        </span>
                      </div>
                      <div className="fin-row-amt"><strong>{r.type === "out" ? "−" : "+"}{f.m(r.amount, r.currency)}</strong></div>
                      <div className="fin-row-btns">
                        <button className="btn small-btn" onClick={() => patch(r, { active: !r.active })}>{r.active ? t("finances.pause") : t("finances.resume")}</button>
                        <button className="btn small-btn" onClick={() => { setEdit({ amount: String(r.amount), category: r.category, note: r.note, end: r.end }); setEditing(r.id); }}>{t("common.edit")}</button>
                        <button className="btn small-btn danger" onClick={() => onDelete(r)}>{t("common.delete")}</button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="muted small">{t("finances.repeatFoot")}</p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- savings goals
function GoalsTab({ call, info, setInfo, run, display, goals, onDelete }: Ctx & { goals: Goal[]; onDelete: (g: Goal) => void }) {
  const f = useFin();
  const { t, tp } = f;
  const [d, setD] = useState({ name: "", target: "", saved: "", currency: info.settings.home, target_date: "" });
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: "", target: "", target_date: "" });
  const latest = info.latest?.rates || null;
  const put = (g: Goal) => setInfo((i) => (i ? { ...i, goals: i.goals.map((x) => (x.id === g.id ? g : x)) } : i));
  const change = (g: Goal, sign: 1 | -1) =>
    run(async () => {
      const n = Number(String(amounts[g.id] || "").replace(",", "."));
      if (!(n > 0)) throw new ApiError(t("finances.enterAmountFirst"), 400, {});
      const r = await call<{ goal: Goal }>(`/api/finance/goals/${g.id}`, { method: "PATCH", body: JSON.stringify({ add: sign * n }) });
      put(r.goal);
      setAmounts((a) => ({ ...a, [g.id]: "" }));
    });
  return (
    <section className="fin-sec" aria-label={t("finances.goalsAria")}>
      <div className="fin-card">
        <h3>{t("finances.goalsTitle")}</h3>
        <p className="muted small">{t("finances.goalsHint")}</p>
        {!goals.length && <p className="muted small">{t("finances.noGoals")}</p>}
        <div className="fin-goals">
          {goals.map((g) => {
            const pct = g.target ? Math.min(100, (g.saved / g.target) * 100) : 0;
            const conv = (n: number) => convertToday(n, g.currency, display, latest);
            const days = g.target_date ? daysBetween(info.today, g.target_date) : null;
            return (
              <div key={g.id} className="fin-goal">
                {editing === g.id ? (
                  <div className="fin-form">
                    <div className="fin-grid">
                      <label className="fin-wide">{t("finances.name")}<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={60} /></label>
                      <label>{t("finances.targetCur", { cur: g.currency })}<input inputMode="decimal" value={edit.target} onChange={(e) => setEdit({ ...edit, target: e.target.value })} /></label>
                      <label>{t("finances.targetDate")}<input type="date" value={edit.target_date} onChange={(e) => setEdit({ ...edit, target_date: e.target.value })} /></label>
                    </div>
                    <div className="fin-actions">
                      <button className="btn primary" onClick={() => run(async () => { const r = await call<{ goal: Goal }>(`/api/finance/goals/${g.id}`, { method: "PATCH", body: JSON.stringify(edit) }); put(r.goal); setEditing(null); })}>{t("common.save")}</button>
                      <button className="btn" onClick={() => setEditing(null)}>{t("common.cancel")}</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="fin-goal-top">
                      <strong>{g.name}</strong>
                      <span>{Math.round((g.saved / (g.target || 1)) * 100)}%</span>
                    </div>
                    <div className={`fin-bar goal${pct >= 100 ? " done" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={t("finances.progressAria", { name: g.name })}>
                      <div style={{ width: `${pct}%` }} />
                    </div>
                    <div className="muted small">
                      {t("finances.savedOf", { saved: f.m(g.saved, g.currency), target: f.m(g.target, g.currency) })}
                      {g.currency !== display && conv(g.saved) !== null ? t("finances.savedOfToday", { saved: f.m(conv(g.saved)!, display), target: f.m(conv(g.target)!, display) }) : ""}
                      {days !== null ? ` · ${g.saved >= g.target ? t("finances.reached") : days >= 0 ? tp("finances.daysLeft", days, { date: f.nd(g.target_date) }) : t("finances.datePassed", { date: f.nd(g.target_date) })}` : ""}
                    </div>
                    <div className="fin-goal-add">
                      <input inputMode="decimal" placeholder={t("finances.amountCur", { cur: g.currency })} value={amounts[g.id] || ""} onChange={(e) => setAmounts((a) => ({ ...a, [g.id]: e.target.value }))} aria-label={t("finances.amountFor", { name: g.name })} />
                      <button className="btn small-btn" onClick={() => change(g, 1)}>{t("finances.addMoney")}</button>
                      <button className="btn small-btn" onClick={() => change(g, -1)}>{t("finances.takeOut")}</button>
                      <button className="btn small-btn" onClick={() => { setEdit({ name: g.name, target: String(g.target), target_date: g.target_date }); setEditing(g.id); }}>{t("common.edit")}</button>
                      <button className="btn small-btn danger" onClick={() => onDelete(g)}>{t("common.delete")}</button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="fin-card">
        <h3>{t("finances.newGoal")}</h3>
        <div className="fin-form">
          <div className="fin-grid">
            <label className="fin-wide">{t("finances.name")}<input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={60} placeholder={t("finances.goalNamePh")} /></label>
            <label>{t("finances.target")}<input inputMode="decimal" value={d.target} onChange={(e) => setD({ ...d, target: e.target.value })} placeholder="0.00" /></label>
            <label>{t("finances.alreadySaved")}<input inputMode="decimal" value={d.saved} onChange={(e) => setD({ ...d, saved: e.target.value })} placeholder="0.00" /></label>
            <label>{t("finances.currency")}<select value={d.currency} onChange={(e) => setD({ ...d, currency: e.target.value })}>{CURRENCIES.map(([c]) => <option key={c}>{c}</option>)}</select></label>
            <label>{t("finances.targetDateOpt")}<input type="date" value={d.target_date} onChange={(e) => setD({ ...d, target_date: e.target.value })} /></label>
          </div>
          <div className="fin-actions">
            <button
              className="btn primary"
              onClick={() =>
                run(async () => {
                  const r = await call<{ goal: Goal }>("/api/finance/goals", { method: "POST", body: JSON.stringify({ ...d, saved: d.saved || 0 }) });
                  setInfo((i) => (i ? { ...i, goals: [...i.goals, r.goal] } : i));
                  setD({ ...d, name: "", target: "", saved: "", target_date: "" });
                })
              }
            >
              {t("finances.addGoal")}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- settings: home currency, categories, budgets, CSV
function SettingsTab({ call, info, setInfo, entries, setEntries, run, setNotice, homeSeries }: Ctx & { homeSeries: Series | null }) {
  const f = useFin();
  const { t, tp } = f;
  const s = info.settings;
  const [home, setHome] = useState(s.home);
  const [newCat, setNewCat] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [budgets, setBudgets] = useState<Record<string, string>>(() => Object.fromEntries(s.categories.map((c) => [c, s.budgets[c] ? String(s.budgets[c]) : ""])));
  const saveSettings = (next: Settings, msg: string) =>
    run(async () => {
      const r = await call<{ settings: Settings }>("/api/finance/settings", { method: "PUT", body: JSON.stringify(next) });
      setInfo((i) => (i ? { ...i, settings: r.settings, saved: true } : i));
      setNotice(msg);
    });
  const moveCategory = (from: string, to: string) => setEntries((l) => l.map((e) => (e.category === from ? { ...e, category: to } : e)));
  const exportCsv = () => {
    const blob = new Blob([toCsv(entries, s.home, homeSeries)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rosen-finances-${info.today}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const missingHomeRates = s.home !== "EUR" && entries.some((e) => e.currency !== s.home) && !homeSeries?.dates.length;
  return (
    <section className="fin-sec" aria-label={t("common.settings")}>
      <div className="fin-card">
        <h3>{t("finances.homeTitle")}</h3>
        <p className="muted small">{t("finances.homeHint")}</p>
        <div className="fin-inline">
          <select value={home} onChange={(e) => setHome(e.target.value)} aria-label={t("finances.homeAria")}>{CURRENCIES.map(([c, n]) => <option key={c} value={c}>{c} · {f.cur(c, n)}</option>)}</select>
          <button className="btn primary" disabled={home === s.home && info.saved} onClick={() => saveSettings({ ...s, home }, t("finances.homeSaved", { cur: home }))}>{t("common.save")}</button>
        </div>
        <p className="muted small">{t("finances.ratesInfo")}</p>
      </div>

      <div className="fin-card">
        <h3>{t("finances.catsTitle")}</h3>
        <ul className="fin-cats">
          {s.categories.map((c) => (
            <li key={c}>
              {renaming === c ? (
                <div className="fin-inline">
                  <input value={renameTo} onChange={(e) => setRenameTo(e.target.value)} maxLength={40} aria-label={t("finances.newNameFor", { cat: f.cat(c) })} autoFocus />
                  <button
                    className="btn small-btn primary"
                    onClick={() =>
                      run(async () => {
                        const r = await call<{ settings: Settings; moved: number }>("/api/finance/categories/rename", { method: "POST", body: JSON.stringify({ from: c, to: renameTo }) });
                        setInfo((i) => (i ? { ...i, settings: r.settings, recurring: i.recurring.map((x) => (x.category === c ? { ...x, category: renameTo.trim() } : x)) } : i));
                        moveCategory(c, renameTo.trim());
                        setBudgets((b) => { const n = { ...b, [renameTo.trim()]: b[c] || "" }; delete n[c]; return n; });
                        setRenaming(null);
                        setNotice(tp("finances.renamed", r.moved));
                      })
                    }
                  >
                    {t("common.save")}
                  </button>
                  <button className="btn small-btn" onClick={() => setRenaming(null)}>{t("common.cancel")}</button>
                </div>
              ) : (
                <>
                  <span>{f.cat(c)}</span>
                  {c !== FALLBACK_CATEGORY ? (
                    <span className="fin-row-btns">
                      <button className="btn small-btn" onClick={() => { setRenaming(c); setRenameTo(c); }}>{t("finances.rename")}</button>
                      <button
                        className="btn small-btn danger"
                        onClick={() => {
                          if (!window.confirm(t("finances.confirmDelete", { cat: f.cat(c), fallback: f.cat(FALLBACK_CATEGORY) }))) return;
                          run(async () => {
                            const r = await call<{ settings: Settings; moved: number }>("/api/finance/categories/delete", { method: "POST", body: JSON.stringify({ name: c }) });
                            setInfo((i) => (i ? { ...i, settings: r.settings, recurring: i.recurring.map((x) => (x.category === c ? { ...x, category: FALLBACK_CATEGORY } : x)) } : i));
                            moveCategory(c, FALLBACK_CATEGORY);
                            setNotice(tp("finances.deletedMoved", r.moved, { fallback: f.cat(FALLBACK_CATEGORY) }));
                          });
                        }}
                      >
                        {t("common.delete")}
                      </button>
                    </span>
                  ) : (
                    <span className="muted small">{t("finances.alwaysKept")}</span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        <div className="fin-inline">
          <input value={newCat} onChange={(e) => setNewCat(e.target.value)} maxLength={40} placeholder={t("finances.newCategory")} aria-label={t("finances.newCategory")} />
          <button
            className="btn"
            onClick={() => {
              const name = newCat.trim();
              if (!name) return;
              if (s.categories.some((c) => c.toLowerCase() === name.toLowerCase())) return setNotice(t("finances.catExists"));
              saveSettings({ ...s, categories: [...s.categories, name] }, t("finances.catAdded", { name })).then((ok) => ok && setNewCat(""));
            }}
          >
            {t("common.add")}
          </button>
        </div>
      </div>

      <div className="fin-card">
        <h3>{t("finances.monthlyBudgets", { home: s.home })}</h3>
        <p className="muted small">{t("finances.budgetsHint")}</p>
        <div className="fin-grid">
          {s.categories.map((c) => (
            <label key={c}>{f.cat(c)}<input inputMode="decimal" value={budgets[c] || ""} onChange={(e) => setBudgets({ ...budgets, [c]: e.target.value })} placeholder={t("finances.noBudget")} /></label>
          ))}
        </div>
        <div className="fin-actions">
          <button className="btn primary" onClick={() => saveSettings({ ...s, budgets: Object.fromEntries(Object.entries(budgets).filter(([, v]) => v.trim()).map(([k, v]) => [k, Number(v.replace(",", "."))])) }, t("finances.budgetsSaved"))}>
            {t("finances.saveBudgets")}
          </button>
        </div>
      </div>

      <div className="fin-card">
        <h3>{t("finances.exportTitle")}</h3>
        <p className="muted small">{tp("finances.exportHint", entries.length, { home: s.home })}</p>
        {missingHomeRates && <p className="muted small">{t("finances.missingRates", { home: s.home })}</p>}
        <button className="btn" onClick={exportCsv} disabled={!entries.length}>{t("finances.download")}</button>
      </div>
    </section>
  );
}
