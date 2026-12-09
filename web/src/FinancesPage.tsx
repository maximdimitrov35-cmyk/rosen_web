// 4.0w 💰 Finances — behind the Hash Pass. Everything here is plain code: Rosen's AI never sees this data.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type VaultCall } from "./api";
import { Chart } from "./RichReply";
import { Toasts } from "./TasksPage";
import { useUndoDelete } from "./planner";
import {
  CURRENCIES,
  FALLBACK_CATEGORY,
  FREQS,
  QUICK_QUESTIONS,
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
const TABS: [Tab, string][] = [
  ["overview", "Overview"],
  ["entries", "Entries"],
  ["repeat", "Repeating"],
  ["goals", "Goals"],
  ["settings", "Settings"],
];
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
const errText = (e: unknown) => (e instanceof ApiError ? e.message : "Network problem. Check your connection and try again.");
const PAGE_LIMIT = 10; // 10 × 500 = the 5,000-entry limit

export default function FinancesPage({ call, onMenu, onLock }: { call: VaultCall; onMenu: () => void; onLock: () => void }) {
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
      if (d.added) setNotice(`Added ${d.added} repeating entr${d.added === 1 ? "y" : "ies"} that came due.`);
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
        <button className="btn small-btn" onClick={onMenu}>⬅ Menu</button>
        <h2 className="fin-h">💰 Finances</h2>
        <button className="btn small-btn" onClick={onLock}>🔒 Lock</button>
      </div>
      {info && (
        <label className="fin-switch">
          <span>Show money in</span>
          <select value={display} onChange={(e) => setDisplay(e.target.value)} aria-label="Display currency">
            {CURRENCIES.map(([c, n]) => (
              <option key={c} value={c}>{c} · {n}</option>
            ))}
          </select>
        </label>
      )}
      <div className="fin-tabs" role="tablist" aria-label="Finances sections">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={`fin-tab${tab === id ? " active" : ""}`} onClick={() => setTab(id)}>
            {label}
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
        <p className="error">{error || "Couldn't load your finances."}</p>
        <button className="btn" onClick={load}>Try again</button>
      </div>
    );

  const rateState = display === "EUR" ? null : rates[display];
  const rateNote =
    rateState && "error" in rateState
      ? `Couldn't load exchange rates (${rateState.error}). Entries in other currencies aren't counted until they load.`
      : `Converted with European Central Bank rates locked on each entry's date${info.latest?.date ? ` · newest rate ${niceDate(info.latest.date)}` : ""}.`;

  const ctx = { call, info, setInfo, entries, setEntries, run, setNotice, view, display };

  return (
    <div className="fin">
      {header}
      <div aria-live="polite">
        {notice && <p className="notice small">{notice}</p>}
        {error && <p className="error small">{error}</p>}
      </div>

      {tab === "overview" && (
        <section className="fin-sec" aria-label="Overview">
          <div className="fin-card">
            <h3>⚡ Quick questions</h3>
            <p className="muted small">Answered right here from your own entries. Nothing is sent to Rosen's AI.</p>
            <div className="fin-quick">
              {QUICK_QUESTIONS.map(([id, q]) => (
                <button key={id} className="chip fin-chip" onClick={() => setAnswer({ q, a: quickAnswer(id as QuickId, view) })}>{q}</button>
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

      {tab === "entries" && <EntriesTab {...ctx} hidden={entryUndo.hidden} onDelete={(e) => entryUndo.schedule(e.id, e.note || `${e.category} ${money(e.amount, e.currency)}`)} />}
      {tab === "repeat" && <RepeatTab {...ctx} hidden={ruleUndo.hidden} onDelete={(r) => ruleUndo.schedule(r.id, r.note || `${r.category} ${money(r.amount, r.currency)}`)} onReload={load} />}
      {tab === "goals" && <GoalsTab {...ctx} goals={goals} onDelete={(g) => goalUndo.schedule(g.id, g.name)} />}
      {tab === "settings" && <SettingsTab {...ctx} homeSeries={seriesOf(info.settings.home)} />}

      <Toasts toasts={entryUndo.toasts} onUndo={entryUndo.undo} noun="Entry" />
      <Toasts toasts={goalUndo.toasts} onUndo={goalUndo.undo} noun="Goal" />
      <Toasts toasts={ruleUndo.toasts} onUndo={ruleUndo.undo} noun="Repeating entry" />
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
  return (
    <div className="fin-month">
      <button className="btn small-btn" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>◀</button>
      <strong>{monthLabel(month, true)}</strong>
      <button className="btn small-btn" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>▶</button>
    </div>
  );
}

function Summary({ view, month }: { view: View; month: string }) {
  const t = totals(view.entries, view.display, view.series, inMonth(month));
  const m = (n: number) => money(n, view.display);
  return (
    <div className="fin-stats">
      <div className="fin-stat out"><span>Spent</span><strong>{m(t.spent)}</strong></div>
      <div className="fin-stat in"><span>Earned</span><strong>{m(t.earned)}</strong></div>
      <div className={`fin-stat ${t.earned - t.spent < 0 ? "out" : "in"}`}><span>In minus out</span><strong>{m(t.earned - t.spent)}</strong></div>
      {t.skipped > 0 && <p className="muted small fin-wide">{t.skipped} entr{t.skipped === 1 ? "y isn't" : "ies aren't"} converted yet, so not counted.</p>}
    </div>
  );
}

function Budgets({ view, month, onEdit }: { view: View; month: string; onEdit: () => void }) {
  const rows = budgetRows(view, month);
  const home = view.settings.home;
  return (
    <div className="fin-card">
      <h3>🎯 Budgets · {monthLabel(month, true)}</h3>
      {!rows.length ? (
        <p className="muted small">
          No budgets yet. <button className="link" onClick={onEdit}>Set monthly budgets in Settings</button>
        </p>
      ) : (
        <div className="fin-budgets">
          {rows.map((r) => (
            <div key={r.category} className={`fin-budget ${r.level}`}>
              <div className="fin-budget-top">
                <span>{r.category}: {money(r.spent, home)} of {money(r.budget, home)} used</span>
                <span className="fin-budget-tag">{r.level === "over" ? "Over!" : r.level === "near" ? "Nearly there" : `${Math.round(r.pct * 100)}%`}</span>
              </div>
              <div className="fin-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(r.pct * 100))} aria-label={`${r.category} budget`}>
                <div style={{ width: `${Math.min(100, r.pct * 100)}%` }} />
              </div>
            </div>
          ))}
          <p className="muted small">Budgets are in your home currency ({home}).</p>
        </div>
      )}
    </div>
  );
}

function PieChart({ view, month }: { view: View; month: string }) {
  const d = pieData(view, month);
  if (!d.labels.length) return <div className="fin-card"><h3>Spending by category</h3><p className="muted small">No spending in {monthLabel(month, true)}.</p></div>;
  return <Chart b={{ kind: "chart", type: "pie", title: `Spending by category · ${monthLabel(month)}`, labels: d.labels, series: [{ name: "Spent", values: d.values }], unit: view.display }} />;
}

function TrendChart({ view }: { view: View }) {
  const d = trendData(view);
  if (!d.spent.some(Boolean) && !d.earned.some(Boolean)) return <div className="fin-card"><h3>Month by month</h3><p className="muted small">Add some entries to see your trend.</p></div>;
  return (
    <Chart
      b={{ kind: "chart", type: "line", title: "Month by month (last 12 months)", labels: d.labels, series: [{ name: "Spent", values: d.spent }, { name: "Earned", values: d.earned }], unit: view.display }}
    />
  );
}

// ---------------------------------------------------------------- entries
interface EntryDraft { type: Flow; amount: string; currency: string; category: string; date: string; note: string }
const draftOf = (e: Entry): EntryDraft => ({ type: e.type, amount: String(e.amount), currency: e.currency, category: e.category, date: e.date, note: e.note });

function EntryForm({ initial, categories, onSave, onCancel, saveLabel }: { initial: EntryDraft; categories: string[]; onSave: (d: EntryDraft) => Promise<boolean>; onCancel?: () => void; saveLabel: string }) {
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
      <div className="fin-flow" role="radiogroup" aria-label="Money in or out">
        <button role="radio" aria-checked={d.type === "out"} className={`chip${d.type === "out" ? " on out" : ""}`} onClick={() => setD({ ...d, type: "out" })}>➖ Money out</button>
        <button role="radio" aria-checked={d.type === "in"} className={`chip${d.type === "in" ? " on in" : ""}`} onClick={() => setD({ ...d, type: "in" })}>➕ Money in</button>
      </div>
      <div className="fin-grid">
        <label>Amount<input inputMode="decimal" value={d.amount} onChange={set("amount")} placeholder="0.00" /></label>
        <label>Currency<select value={d.currency} onChange={set("currency")}>{CURRENCIES.map(([c]) => <option key={c}>{c}</option>)}</select></label>
        <label>Category<select value={d.category} onChange={set("category")}>{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Date<input type="date" value={d.date} onChange={set("date")} /></label>
        <label className="fin-wide">Note<input value={d.note} onChange={set("note")} maxLength={300} placeholder="What was it? (optional)" /></label>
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
          {busy ? "Saving…" : saveLabel}
        </button>
        {onCancel && <button className="btn" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  );
}

function EntriesTab({ call, info, entries, setEntries, run, view, display, hidden, onDelete }: Ctx & { hidden: Set<string>; onDelete: (e: Entry) => void }) {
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
        (!needle || e.note.toLowerCase().includes(needle) || e.category.toLowerCase().includes(needle) || String(e.amount).includes(needle)),
    );
  }, [entries, hidden, q, flow, cat, mon]);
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
    <section className="fin-sec" aria-label="Entries">
      <div className="fin-card">
        <h3>➕ Add an entry</h3>
        <EntryForm initial={blank} categories={info.settings.categories} onSave={save(null)} saveLabel="Add entry" />
      </div>
      <div className="fin-card">
        <div className="fin-filters">
          <input type="search" placeholder="Search notes, categories, amounts…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search entries" />
          <select value={flow} onChange={(e) => setFlow(e.target.value as any)} aria-label="In or out"><option value="all">In and out</option><option value="out">Money out</option><option value="in">Money in</option></select>
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category"><option value="all">All categories</option>{info.settings.categories.map((c) => <option key={c}>{c}</option>)}</select>
          <select value={mon} onChange={(e) => setMon(e.target.value)} aria-label="Month"><option value="all">All months</option>{months.map((m) => <option key={m} value={m}>{monthLabel(m, true)}</option>)}</select>
        </div>
        <p className="muted small">
          {list.length} entr{list.length === 1 ? "y" : "ies"} · out {money(t.spent, display)} · in {money(t.earned, display)}
          {t.skipped ? ` · ${t.skipped} not converted yet` : ""}
        </p>
        {!list.length ? (
          <p className="muted small">{entries.length ? "Nothing matches those filters." : "No entries yet. Add your first one above."}</p>
        ) : (
          <ul className="fin-list">
            {list.slice(0, limit).map((e) =>
              editing === e.id ? (
                <li key={e.id} className="fin-row editing">
                  <EntryForm initial={draftOf(e)} categories={info.settings.categories} onSave={save(e.id)} onCancel={() => setEditing(null)} saveLabel="Save" />
                </li>
              ) : (
                <EntryRow key={e.id} e={e} display={display} series={view.series} onEdit={() => setEditing(e.id)} onDelete={() => onDelete(e)} />
              ),
            )}
          </ul>
        )}
        {list.length > limit && <button className="btn" onClick={() => setLimit((l) => l + 200)}>Show more ({list.length - limit} left)</button>}
      </div>
    </section>
  );
}
const byDate = (a: Entry, b: Entry) => (a.date === b.date ? b.id.localeCompare(a.id) : b.date.localeCompare(a.date));

function EntryRow({ e, display, series, onEdit, onDelete }: { e: Entry; display: string; series: Series | null; onEdit: () => void; onDelete: () => void }) {
  const conv = e.currency === display ? null : convertEntry(e, display, series);
  const sign = e.type === "out" ? "−" : "+";
  return (
    <li className={`fin-row ${e.type}`}>
      <div className="fin-row-main">
        <span className="fin-row-note">{e.note || e.category}{e.recurring_id ? <span className="fin-tag" title="Added by a repeating entry"> 🔁</span> : null}</span>
        <span className="muted small">{niceDate(e.date)} · <span className="fin-cat">{e.category}</span></span>
      </div>
      <div className="fin-row-amt">
        <strong>{sign}{money(e.amount, e.currency)}</strong>
        {e.currency !== display && (
          <span className="muted small" title={e.fx ? `ECB rate from ${niceDate(e.fx.date)}: 1 EUR = ${e.fx.eur} ${e.currency}` : ""}>
            {conv === null ? (e.fx ? "rate loading…" : "rate not locked yet") : `≈ ${money(conv, display)}${e.fx ? ` · rate ${e.fx.date}` : ""}`}
          </span>
        )}
      </div>
      <div className="fin-row-btns">
        <button className="btn small-btn" onClick={onEdit} aria-label={`Edit ${e.note || e.category}`}>Edit</button>
        <button className="btn small-btn danger" onClick={onDelete} aria-label={`Delete ${e.note || e.category}`}>Delete</button>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- repeating entries
function RepeatTab({ call, info, setInfo, run, setNotice, hidden, onDelete, onReload }: Ctx & { hidden: Set<string>; onDelete: (r: Recurring) => void; onReload: () => void }) {
  const [d, setD] = useState({ type: "in" as Flow, amount: "", currency: info.settings.home, category: info.settings.categories[0] || FALLBACK_CATEGORY, note: "", freq: "weekly" as Freq, start: info.today, end: "" });
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState({ amount: "", category: "", note: "", end: "" });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof d) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setD({ ...d, [k]: e.target.value });
  const rules = info.recurring.filter((r) => !hidden.has(r.id));
  const freqLabel = (f: Freq) => FREQS.find(([x]) => x === f)?.[1] || f;
  const patch = (r: Recurring, body: object) =>
    run(async () => {
      const res = await call<{ rule: Recurring }>(`/api/finance/recurring/${r.id}?tz=${encodeURIComponent(tzName())}`, { method: "PATCH", body: JSON.stringify(body) });
      setInfo((i) => (i ? { ...i, recurring: i.recurring.map((x) => (x.id === r.id ? res.rule : x)) } : i));
      setEditing(null);
    });
  return (
    <section className="fin-sec" aria-label="Repeating entries">
      <div className="fin-card">
        <h3>🔁 New repeating entry</h3>
        <p className="muted small">Pocket money, a subscription… It adds itself on each date (checked whenever you open Finances).</p>
        <div className="fin-form">
          <div className="fin-flow" role="radiogroup" aria-label="Money in or out">
            <button role="radio" aria-checked={d.type === "out"} className={`chip${d.type === "out" ? " on out" : ""}`} onClick={() => setD({ ...d, type: "out" })}>➖ Money out</button>
            <button role="radio" aria-checked={d.type === "in"} className={`chip${d.type === "in" ? " on in" : ""}`} onClick={() => setD({ ...d, type: "in" })}>➕ Money in</button>
          </div>
          <div className="fin-grid">
            <label>Amount<input inputMode="decimal" value={d.amount} onChange={set("amount")} placeholder="0.00" /></label>
            <label>Currency<select value={d.currency} onChange={set("currency")}>{CURRENCIES.map(([c]) => <option key={c}>{c}</option>)}</select></label>
            <label>Category<select value={d.category} onChange={set("category")}>{info.settings.categories.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>How often<select value={d.freq} onChange={set("freq")}>{FREQS.map(([f, l]) => <option key={f} value={f}>{l}</option>)}</select></label>
            <label>First date<input type="date" value={d.start} onChange={set("start")} /></label>
            <label>End date (optional)<input type="date" value={d.end} onChange={set("end")} /></label>
            <label className="fin-wide">Note<input value={d.note} onChange={set("note")} maxLength={300} placeholder="e.g. Pocket money" /></label>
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
                    setNotice(`Added ${r.added} entr${r.added === 1 ? "y" : "ies"} that were already due.`);
                    onReload();
                  } else setNotice("Saved. It'll add itself on each date.");
                });
                setBusy(false);
              }}
            >
              {busy ? "Saving…" : "Add repeating entry"}
            </button>
          </div>
        </div>
      </div>
      <div className="fin-card">
        <h3>Your repeating entries</h3>
        {!rules.length ? (
          <p className="muted small">None yet.</p>
        ) : (
          <ul className="fin-list">
            {rules.map((r) => {
              const next = nextOccurrence(r);
              return (
                <li key={r.id} className={`fin-row ${r.type}${r.active ? "" : " paused"}`}>
                  {editing === r.id ? (
                    <div className="fin-form fin-wide">
                      <div className="fin-grid">
                        <label>Amount ({r.currency})<input inputMode="decimal" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></label>
                        <label>Category<select value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{info.settings.categories.map((c) => <option key={c}>{c}</option>)}</select></label>
                        <label>End date<input type="date" value={edit.end} onChange={(e) => setEdit({ ...edit, end: e.target.value })} /></label>
                        <label className="fin-wide">Note<input value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} maxLength={300} /></label>
                      </div>
                      <p className="muted small">Changes apply to future dates. Entries already added stay as they are.</p>
                      <div className="fin-actions">
                        <button className="btn primary" onClick={() => patch(r, edit)}>Save</button>
                        <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="fin-row-main">
                        <span className="fin-row-note">{r.note || r.category}</span>
                        <span className="muted small">
                          {freqLabel(r.freq)} from {niceDate(r.start)}{r.end ? ` to ${niceDate(r.end)}` : ""} · {r.category} ·{" "}
                          {!r.active ? "Paused" : next ? `next ${niceDate(next)}` : "Finished"}
                        </span>
                      </div>
                      <div className="fin-row-amt"><strong>{r.type === "out" ? "−" : "+"}{money(r.amount, r.currency)}</strong></div>
                      <div className="fin-row-btns">
                        <button className="btn small-btn" onClick={() => patch(r, { active: !r.active })}>{r.active ? "Pause" : "Resume"}</button>
                        <button className="btn small-btn" onClick={() => { setEdit({ amount: String(r.amount), category: r.category, note: r.note, end: r.end }); setEditing(r.id); }}>Edit</button>
                        <button className="btn small-btn danger" onClick={() => onDelete(r)}>Delete</button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="muted small">Deleting or pausing stops new entries. Ones already added stay in Entries.</p>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- savings goals
function GoalsTab({ call, info, setInfo, run, display, goals, onDelete }: Ctx & { goals: Goal[]; onDelete: (g: Goal) => void }) {
  const [d, setD] = useState({ name: "", target: "", saved: "", currency: info.settings.home, target_date: "" });
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: "", target: "", target_date: "" });
  const latest = info.latest?.rates || null;
  const put = (g: Goal) => setInfo((i) => (i ? { ...i, goals: i.goals.map((x) => (x.id === g.id ? g : x)) } : i));
  const change = (g: Goal, sign: 1 | -1) =>
    run(async () => {
      const n = Number(String(amounts[g.id] || "").replace(",", "."));
      if (!(n > 0)) throw new ApiError("Enter an amount first.", 400, {});
      const r = await call<{ goal: Goal }>(`/api/finance/goals/${g.id}`, { method: "PATCH", body: JSON.stringify({ add: sign * n }) });
      put(r.goal);
      setAmounts((a) => ({ ...a, [g.id]: "" }));
    });
  return (
    <section className="fin-sec" aria-label="Savings goals">
      <div className="fin-card">
        <h3>🏆 Savings goals</h3>
        <p className="muted small">Each goal has its own pot: use Add money / Take out as you save. Pots are separate from your entries.</p>
        {!goals.length && <p className="muted small">No goals yet. Add one below.</p>}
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
                      <label className="fin-wide">Name<input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={60} /></label>
                      <label>Target ({g.currency})<input inputMode="decimal" value={edit.target} onChange={(e) => setEdit({ ...edit, target: e.target.value })} /></label>
                      <label>Target date<input type="date" value={edit.target_date} onChange={(e) => setEdit({ ...edit, target_date: e.target.value })} /></label>
                    </div>
                    <div className="fin-actions">
                      <button className="btn primary" onClick={() => run(async () => { const r = await call<{ goal: Goal }>(`/api/finance/goals/${g.id}`, { method: "PATCH", body: JSON.stringify(edit) }); put(r.goal); setEditing(null); })}>Save</button>
                      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="fin-goal-top">
                      <strong>{g.name}</strong>
                      <span>{Math.round((g.saved / (g.target || 1)) * 100)}%</span>
                    </div>
                    <div className={`fin-bar goal${pct >= 100 ? " done" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={`${g.name} progress`}>
                      <div style={{ width: `${pct}%` }} />
                    </div>
                    <div className="muted small">
                      {money(g.saved, g.currency)} of {money(g.target, g.currency)}
                      {g.currency !== display && conv(g.saved) !== null ? ` (≈ ${money(conv(g.saved)!, display)} of ${money(conv(g.target)!, display)} at today's rate)` : ""}
                      {days !== null ? ` · ${g.saved >= g.target ? "reached!" : days >= 0 ? `${days} day${days === 1 ? "" : "s"} left (${niceDate(g.target_date)})` : `target date passed (${niceDate(g.target_date)})`}` : ""}
                    </div>
                    <div className="fin-goal-add">
                      <input inputMode="decimal" placeholder={`Amount (${g.currency})`} value={amounts[g.id] || ""} onChange={(e) => setAmounts((a) => ({ ...a, [g.id]: e.target.value }))} aria-label={`Amount for ${g.name}`} />
                      <button className="btn small-btn" onClick={() => change(g, 1)}>Add money</button>
                      <button className="btn small-btn" onClick={() => change(g, -1)}>Take out</button>
                      <button className="btn small-btn" onClick={() => { setEdit({ name: g.name, target: String(g.target), target_date: g.target_date }); setEditing(g.id); }}>Edit</button>
                      <button className="btn small-btn danger" onClick={() => onDelete(g)}>Delete</button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="fin-card">
        <h3>➕ New goal</h3>
        <div className="fin-form">
          <div className="fin-grid">
            <label className="fin-wide">Name<input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={60} placeholder="e.g. GTA VI" /></label>
            <label>Target<input inputMode="decimal" value={d.target} onChange={(e) => setD({ ...d, target: e.target.value })} placeholder="0.00" /></label>
            <label>Already saved<input inputMode="decimal" value={d.saved} onChange={(e) => setD({ ...d, saved: e.target.value })} placeholder="0.00" /></label>
            <label>Currency<select value={d.currency} onChange={(e) => setD({ ...d, currency: e.target.value })}>{CURRENCIES.map(([c]) => <option key={c}>{c}</option>)}</select></label>
            <label>Target date (optional)<input type="date" value={d.target_date} onChange={(e) => setD({ ...d, target_date: e.target.value })} /></label>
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
              Add goal
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- settings: home currency, categories, budgets, CSV
function SettingsTab({ call, info, setInfo, entries, setEntries, run, setNotice, homeSeries }: Ctx & { homeSeries: Series | null }) {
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
    <section className="fin-sec" aria-label="Settings">
      <div className="fin-card">
        <h3>🏠 Home currency</h3>
        <p className="muted small">Budgets and the CSV export use it. The switcher at the top only changes how things are shown.</p>
        <div className="fin-inline">
          <select value={home} onChange={(e) => setHome(e.target.value)} aria-label="Home currency">{CURRENCIES.map(([c, n]) => <option key={c} value={c}>{c} · {n}</option>)}</select>
          <button className="btn primary" disabled={home === s.home && info.saved} onClick={() => saveSettings({ ...s, home }, `Home currency is now ${home}.`)}>Save</button>
        </div>
        <p className="muted small">Rates: European Central Bank daily reference rates (about 30 currencies, no BGN since Bulgaria uses the euro). Each entry's rate is locked on its date; weekends and holidays use the last rate before.</p>
      </div>

      <div className="fin-card">
        <h3>🏷️ Categories</h3>
        <ul className="fin-cats">
          {s.categories.map((c) => (
            <li key={c}>
              {renaming === c ? (
                <div className="fin-inline">
                  <input value={renameTo} onChange={(e) => setRenameTo(e.target.value)} maxLength={40} aria-label={`New name for ${c}`} autoFocus />
                  <button
                    className="btn small-btn primary"
                    onClick={() =>
                      run(async () => {
                        const r = await call<{ settings: Settings; moved: number }>("/api/finance/categories/rename", { method: "POST", body: JSON.stringify({ from: c, to: renameTo }) });
                        setInfo((i) => (i ? { ...i, settings: r.settings, recurring: i.recurring.map((x) => (x.category === c ? { ...x, category: renameTo.trim() } : x)) } : i));
                        moveCategory(c, renameTo.trim());
                        setBudgets((b) => { const n = { ...b, [renameTo.trim()]: b[c] || "" }; delete n[c]; return n; });
                        setRenaming(null);
                        setNotice(`Renamed. ${r.moved} entr${r.moved === 1 ? "y" : "ies"} updated.`);
                      })
                    }
                  >
                    Save
                  </button>
                  <button className="btn small-btn" onClick={() => setRenaming(null)}>Cancel</button>
                </div>
              ) : (
                <>
                  <span>{c}</span>
                  {c !== FALLBACK_CATEGORY ? (
                    <span className="fin-row-btns">
                      <button className="btn small-btn" onClick={() => { setRenaming(c); setRenameTo(c); }}>Rename</button>
                      <button
                        className="btn small-btn danger"
                        onClick={() => {
                          if (!window.confirm(`Delete "${c}"? Its entries move to "${FALLBACK_CATEGORY}".`)) return;
                          run(async () => {
                            const r = await call<{ settings: Settings; moved: number }>("/api/finance/categories/delete", { method: "POST", body: JSON.stringify({ name: c }) });
                            setInfo((i) => (i ? { ...i, settings: r.settings, recurring: i.recurring.map((x) => (x.category === c ? { ...x, category: FALLBACK_CATEGORY } : x)) } : i));
                            moveCategory(c, FALLBACK_CATEGORY);
                            setNotice(`Deleted. ${r.moved} entr${r.moved === 1 ? "y" : "ies"} moved to ${FALLBACK_CATEGORY}.`);
                          });
                        }}
                      >
                        Delete
                      </button>
                    </span>
                  ) : (
                    <span className="muted small">always kept</span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        <div className="fin-inline">
          <input value={newCat} onChange={(e) => setNewCat(e.target.value)} maxLength={40} placeholder="New category" aria-label="New category" />
          <button
            className="btn"
            onClick={() => {
              const name = newCat.trim();
              if (!name) return;
              if (s.categories.some((c) => c.toLowerCase() === name.toLowerCase())) return setNotice("You already have that category.");
              saveSettings({ ...s, categories: [...s.categories, name] }, `Added "${name}".`).then((ok) => ok && setNewCat(""));
            }}
          >
            Add
          </button>
        </div>
      </div>

      <div className="fin-card">
        <h3>🎯 Monthly budgets ({s.home})</h3>
        <p className="muted small">Leave empty for no budget. Bars turn amber from 80% and red when you go over.</p>
        <div className="fin-grid">
          {s.categories.map((c) => (
            <label key={c}>{c}<input inputMode="decimal" value={budgets[c] || ""} onChange={(e) => setBudgets({ ...budgets, [c]: e.target.value })} placeholder="No budget" /></label>
          ))}
        </div>
        <div className="fin-actions">
          <button className="btn primary" onClick={() => saveSettings({ ...s, budgets: Object.fromEntries(Object.entries(budgets).filter(([, v]) => v.trim()).map(([k, v]) => [k, Number(v.replace(",", "."))])) }, "Budgets saved.")}>
            Save budgets
          </button>
        </div>
      </div>

      <div className="fin-card">
        <h3>📄 Export</h3>
        <p className="muted small">All {entries.length} entries as a CSV file: original amount and currency, the ECB rate used, and the amount in {s.home}.</p>
        {missingHomeRates && <p className="muted small">Exchange rates for {s.home} haven't loaded, so the {s.home} column may be empty for some rows.</p>}
        <button className="btn" onClick={exportCsv} disabled={!entries.length}>⬇ Download CSV</button>
      </div>
    </section>
  );
}
