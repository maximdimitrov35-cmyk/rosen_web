// Rosen 5.0w interactive chats: renders a reply's text + interactive blocks.
// Block content is model output, so it is only ever rendered as React text (never raw HTML).
// Text between blocks goes through the same marked + DOMPurify path as before.
import { useRef, useState } from "react";
import {
  parseReply,
  type Block,
  type CardBlock,
  type ChartBlock,
  type ChecklistBlock,
  type DiagramBlock,
  type EventBlock,
  type FlashcardsBlock,
  type ProgressBlock,
  type QuizBlock,
  type TableBlock,
  type TaskBlock,
  type UiState,
  type UiValue,
} from "./blocks";
import { dateLocale, useT } from "./i18n";
import { FlashcardsView } from "./StudyMakeCards";
import { StudyPlanCard } from "./StudyPlanner"; // 📚 Phase 3
import { CanvasCard } from "./CanvasCard"; // 🖼️ Canvas Phase 1
import { READ_NOTE_CHIP_RE } from "./studygen";
import { addEvent, addTask, atTime, fmtDay, fmtTime, makeDeadline, parseYmd } from "./planner";

export interface RichReplyProps {
  content: string;
  streaming?: boolean;
  ui?: UiState;
  onUi?: (key: string, value: UiValue) => void;
  canPlan: boolean; // signed in: "Add as task / Add to calendar" work
  markdown: (text: string) => { __html: string };
}

const PALETTE = ["#f472b6", "#a78bfa", "#60a5fa", "#34d399", "#fbbf24", "#fb923c", "#f87171", "#22d3ee"];
export const fmtNum = (n: number, locale: string | undefined = dateLocale()) => {
  if (!Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  // Huge numbers get the short form (1.2M, 3.4B) so they never push a chart off a phone screen.
  if (a >= 1e6) return n.toLocaleString(locale, { notation: "compact", maximumFractionDigits: 1 });
  if (a >= 1000) return n.toLocaleString(locale, { maximumFractionDigits: 1 });
  const small = Math.round(n * 100) / 100;
  // English keeps the old plain form; other languages get their own decimal separator.
  return locale === undefined ? String(small) : small.toLocaleString(locale, { maximumFractionDigits: 2 });
};

export default function RichReply({ content, streaming, ui = {}, onUi, canPlan, markdown }: RichReplyProps) {
  const { t } = useT();
  // 📝 Phase 2: "Read note: <title>" at the top of a reply that read notes the user named → a small chip.
  const chip = content.match(READ_NOTE_CHIP_RE)?.[0] || "";
  const segments = parseReply(chip ? content.slice(chip.length) : content, streaming);
  const set = (key: string) => (v: UiValue) => onUi?.(key, v);
  return (
    <div className={`md ${streaming ? "streaming" : ""}`}>
      {chip && <div className="rr-note-chip" translate="no">{chip.trim()}</div>}
      {segments.map((s, i) => {
        if (s.type === "text") return <div key={i} className="md-part" dangerouslySetInnerHTML={markdown(s.text)} />;
        if (s.type === "pending")
          return (
            <div key={i} className="rb rb-pending" aria-live="polite">
              <div className="typing"><span /><span /><span /></div> {t("blocks.building")}
            </div>
          );
        if (s.type === "broken") return <BrokenBlock key={i} raw={s.kind === "quiz" ? "" : s.raw} />;
        const key = `b${s.index}`;
        return <BlockView key={i} block={s.block} value={ui[key]} onChange={set(key)} canPlan={canPlan} />;
      })}
    </div>
  );
}

/** 12 Dec: a block Rosen wrote with JSON we couldn't read even after repair: a small note instead of raw tags. */
function BrokenBlock({ raw }: { raw: string }) {
  const { t } = useT();
  return (
    <div className="rb rb-broken" role="note">
      <span aria-hidden>⚠️</span> {t("blocks.broken")}
      {raw && (
        // Raw text only behind a closed toggle, as plain React text (never HTML). Quizzes get none: it would show the answers.
        <details className="rb-broken-details">
          <summary>{t("blocks.brokenShow")}</summary>
          <pre>{raw}</pre>
        </details>
      )}
    </div>
  );
}

function BlockView({ block, value, onChange, canPlan }: { block: Block; value?: UiValue; onChange: (v: UiValue) => void; canPlan: boolean }) {
  switch (block.kind) {
    case "card":
      return <Card b={block} />;
    case "table":
      return <Table b={block} />;
    case "progress":
      return <Progress b={block} />;
    case "checklist":
      return <Checklist b={block} value={Array.isArray(value) ? value : []} onChange={onChange} />;
    case "quiz":
      return <Quiz b={block} value={Array.isArray(value) ? value : []} onChange={onChange} />;
    case "chart":
      return <Chart b={block} />;
    case "diagram":
      return <Diagram b={block} />;
    case "task":
      return <TaskButton b={block} added={value === "added"} onAdded={() => onChange("added")} canPlan={canPlan} />;
    case "event":
      return <EventButton b={block} added={value === "added"} onAdded={() => onChange("added")} canPlan={canPlan} />;
    case "flashcards":
      return <Flashcards b={block} saved={value === "added"} onSaved={() => onChange("added")} canSave={canPlan} />;
    case "studyplan":
      return <StudyPlanCard b={block} added={value === "added"} onAdded={() => onChange("added")} canPlan={canPlan} />;
    case "canvas":
      return <CanvasCard b={block} value={value} onChange={onChange} canPlan={canPlan} />;
  }
}

// 📚 Phase 2: flashcards Rosen wrote in chat. "Save as deck" only when signed in (never on shared pages or for guests).
function Flashcards({ b, saved, onSaved, canSave }: { b: FlashcardsBlock; saved: boolean; onSaved: () => void; canSave: boolean }) {
  return <FlashcardsView title={b.title} cards={b.cards} saved={saved} canSave={canSave} onSaved={onSaved} />;
}

function Title({ text, icon }: { text: string; icon: string }) {
  return text ? <div className="rb-title"><span aria-hidden>{icon}</span> {text}</div> : null;
}

function Card({ b }: { b: CardBlock }) {
  return (
    <div className="rb rb-card">
      {b.title && <div className="rb-title">{b.title}</div>}
      {b.body && <p className="rb-body">{b.body}</p>}
      {b.metrics.length > 0 && (
        <div className="rb-metrics">
          {b.metrics.map((m, i) => (
            <div key={i} className="rb-metric">
              <div className="rb-metric-value">{m.value}</div>
              <div className="rb-metric-label">{m.label}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Table({ b }: { b: TableBlock }) {
  const { t, locale } = useT();
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const rows = [...b.rows];
  if (sort) {
    const asNum = (v: string) => Number(v.replace(/[^0-9.\-]/g, ""));
    // Numeric only when every filled cell actually has a number in it ("abc" used to count as 0).
    const numeric = rows.every((r) => r[sort.col] === "" || (/\d/.test(r[sort.col]) && Number.isFinite(asNum(r[sort.col]))));
    rows.sort((x, y) => {
      const a = x[sort.col] || "";
      const c = y[sort.col] || "";
      return (numeric ? asNum(a) - asNum(c) : a.localeCompare(c, locale, { numeric: true })) * sort.dir;
    });
  }
  return (
    <div className="rb rb-table-wrap">
      <table className="rb-table">
        {b.headers.length > 0 && (
          <thead>
            <tr>
              {b.headers.map((h, i) => (
                <th key={i}>
                  <button
                    className="rb-sort"
                    onClick={() => setSort((s) => (s?.col === i ? (s.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 }))}
                    title={t("blocks.sortColumn")}
                  >
                    {h}
                    <span className="rb-sort-mark">{sort?.col === i ? (sort.dir === 1 ? " ▲" : " ▼") : ""}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bar({ pct, label }: { pct: number; label?: string }) {
  return (
    <div className="rb-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={label}>
      <div className="rb-bar-fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  );
}

function Progress({ b }: { b: ProgressBlock }) {
  const { t, locale } = useT();
  const pct = (b.value / b.max) * 100;
  return (
    <div className="rb rb-progress">
      <div className="rb-row">
        <span className="rb-label">{b.label || t("blocks.progress")}</span>
        <span className="rb-muted">{b.max === 100 ? `${fmtNum(b.value, locale)}%` : `${fmtNum(b.value, locale)} / ${fmtNum(b.max, locale)} · ${Math.round(pct)}%`}</span>
      </div>
      <Bar pct={pct} label={b.label} />
    </div>
  );
}

function Checklist({ b, value, onChange }: { b: ChecklistBlock; value: number[]; onChange: (v: UiValue) => void }) {
  const ticked = new Set(value.filter((n) => n >= 0 && n < b.items.length));
  const toggle = (i: number) => {
    const next = new Set(ticked);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    onChange([...next].sort((x, y) => x - y));
  };
  const done = ticked.size;
  const { t } = useT();
  return (
    <div className="rb rb-checklist">
      <div className="rb-row">
        <Title text={b.title || t("blocks.checklist")} icon="✅" />
        <span className="rb-muted">{done}/{b.items.length}{done === b.items.length ? t("blocks.allDone") : ""}</span>
      </div>
      <Bar pct={(done / b.items.length) * 100} label={t("blocks.checklistProgress")} />
      <ul>
        {b.items.map((item, i) => (
          <li key={i}>
            <label className={ticked.has(i) ? "done" : ""}>
              <input type="checkbox" checked={ticked.has(i)} onChange={() => toggle(i)} />
              <span>{item}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Quiz({ b, value, onChange }: { b: QuizBlock; value: number[]; onChange: (v: UiValue) => void }) {
  const answers = b.questions.map((_, i) => (Number.isInteger(value[i]) && value[i] >= 0 && value[i] < b.questions[i].options.length ? value[i] : -1));
  const answered = answers.filter((a) => a >= 0).length;
  const score = answers.filter((a, i) => a === b.questions[i].answer).length;
  const finished = answered === b.questions.length;
  const { t, tp } = useT();
  // Latest answers, so two quick taps (before React re-renders) can't answer a question twice
  // or wipe the answer to another question in the same quiz.
  const latest = useRef(answers);
  latest.current = answers;
  const pick = (q: number, o: number) => {
    if (latest.current[q] >= 0) return; // one try per question, like a real quiz
    const next = [...latest.current];
    next[q] = o;
    latest.current = next;
    onChange(next);
  };
  return (
    <div className="rb rb-quiz">
      <div className="rb-row">
        <Title text={b.title} icon="🧠" />
        <span className="rb-muted">{answered ? t("blocks.rightOf", { score, answered }) : tp("blocks.questions", b.questions.length)}</span>
      </div>
      <Bar pct={(answered / b.questions.length) * 100} label={t("blocks.quizProgress")} />
      <ol className="rb-questions">
        {b.questions.map((q, qi) => {
          const a = answers[qi];
          return (
            <li key={qi} className="rb-question">
              <div className="rb-q">{q.question}</div>
              <div className="rb-options">
                {q.options.map((o, oi) => {
                  const state = a < 0 ? "" : oi === q.answer ? "right" : oi === a ? "wrong" : "dim";
                  return (
                    <button key={oi} className={`rb-option ${state}`} onClick={() => pick(qi, oi)} disabled={a >= 0} aria-pressed={a === oi}>
                      <span className="rb-letter">{String.fromCharCode(65 + oi)}</span>
                      <span>{o}</span>
                      {state === "right" && <span className="rb-mark">✓</span>}
                      {state === "wrong" && <span className="rb-mark">✗</span>}
                    </button>
                  );
                })}
              </div>
              {a >= 0 && (
                <div className={`rb-feedback ${a === q.answer ? "right" : "wrong"}`}>
                  {a === q.answer ? t("blocks.correct") : t("blocks.notQuite", { letter: String.fromCharCode(65 + q.answer) })}
                  {q.explanation && <> {q.explanation}</>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {finished && (
        <div className="rb-score">
          <strong>
            {t("blocks.score")} {score}/{b.questions.length}
          </strong>{" "}
          {score === b.questions.length ? t("blocks.perfect") : score / b.questions.length >= 0.7 ? t("blocks.niceWork") : t("blocks.anotherLook")}
          <button className="rb-btn" onClick={() => { latest.current = b.questions.map(() => -1); onChange(latest.current); }}>{t("blocks.tryAgain")}</button>
        </div>
      )}
    </div>
  );
}

function Legend({ names }: { names: string[] }) {
  if (names.filter(Boolean).length < 2) return null;
  return (
    <div className="rb-legend">
      {names.map((n, i) => (
        <span key={i}><i style={{ background: PALETTE[i % PALETTE.length] }} /> {n}</span>
      ))}
    </div>
  );
}

export function Chart({ b }: { b: ChartBlock }) {
  useT(); // re-render the chart (numbers, labels) when the language changes
  const unit = b.unit ? ` ${b.unit}` : "";
  return (
    <div className="rb rb-chart">
      <Title text={b.title} icon="📊" />
      {b.type === "pie" ? <Pie b={b} unit={unit} /> : b.type === "line" ? <Line b={b} unit={unit} /> : <Bars b={b} unit={unit} />}
    </div>
  );
}

function Bars({ b, unit }: { b: ChartBlock; unit: string }) {
  const { locale } = useT();
  const all = b.series.flatMap((s) => s.values);
  const max = Math.max(...all.map(Math.abs), 0) || 1;
  return (
    <>
      <Legend names={b.series.map((s) => s.name)} />
      <div className="rb-hbars">
        {b.labels.map((l, i) => (
          <div key={i} className="rb-hbar-row">
            <div className="rb-hbar-label" title={l}>{l}</div>
            <div className="rb-hbar-cells">
              {b.series.map((s, si) => (
                <div key={si} className="rb-hbar-line">
                  <div className="rb-hbar-track">
                    <div
                      className={`rb-hbar${s.values[i] < 0 ? " neg" : ""}`}
                      style={{ width: `${(Math.abs(s.values[i]) / max) * 100}%`, background: PALETTE[si % PALETTE.length] }}
                    />
                  </div>
                  <span className="rb-hbar-val">{fmtNum(s.values[i], locale)}{unit}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function Line({ b, unit }: { b: ChartBlock; unit: string }) {
  const W = 320, H = 170, L = 34, R = 10, T = 10, B = 30;
  const all = b.series.flatMap((s) => s.values);
  let lo = Math.min(...all, 0);
  let hi = Math.max(...all);
  if (hi === lo) hi = lo + 1;
  const x = (i: number) => L + (b.labels.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (b.labels.length - 1));
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const every = Math.ceil(b.labels.length / 6);
  const [hover, setHover] = useState<number | null>(null);
  const { t, locale } = useT();
  return (
    <>
      <Legend names={b.series.map((s) => s.name)} />
      <svg
        className="rb-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={b.title || t("blocks.lineChart")}
        tabIndex={0}
        onKeyDown={(e) => {
          // Arrow keys step through the points (keyboard version of tapping).
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const step = e.key === "ArrowRight" ? 1 : -1;
          setHover((h) => (h === null ? (step > 0 ? 0 : b.labels.length - 1) : Math.min(b.labels.length - 1, Math.max(0, h + step))));
        }}
        onBlur={() => setHover(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - R} y1={y(lo + f * (hi - lo))} y2={y(lo + f * (hi - lo))} className="rb-grid" />
            <text x={L - 4} y={y(lo + f * (hi - lo)) + 3} className="rb-axis" textAnchor="end">{fmtNum(lo + f * (hi - lo), locale)}</text>
          </g>
        ))}
        {b.labels.map((l, i) => (i % every === 0 ? <text key={i} x={x(i)} y={H - 10} className="rb-axis" textAnchor="middle">{l.slice(0, 8)}</text> : null))}
        {b.series.map((s, si) => (
          <g key={si}>
            <polyline fill="none" stroke={PALETTE[si % PALETTE.length]} strokeWidth="2.2" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            {s.values.map((v, i) => (
              <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 4.5 : 3} fill={PALETTE[si % PALETTE.length]} />
            ))}
          </g>
        ))}
        {b.labels.map((_, i) => (
          <rect key={i} x={x(i) - 10} y={T} width={20} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => setHover(i)} />
        ))}
      </svg>
      <div className="rb-muted rb-hover">
        {hover !== null && hover < b.labels.length ? `${b.labels[hover]}: ${b.series.map((s) => `${s.name ? s.name + " " : ""}${fmtNum(s.values[hover], locale)}${unit}`).join(" · ")}` : t("blocks.tapPoint")}
      </div>
    </>
  );
}

function Pie({ b, unit }: { b: ChartBlock; unit: string }) {
  const { t, locale } = useT();
  const vals = b.series[0].values;
  const total = vals.reduce((a, c) => a + c, 0);
  let angle = -Math.PI / 2;
  const R = 60, r = 34, C = 70;
  const arcs = vals.map((v, i) => {
    const a0 = angle;
    const a1 = angle + (v / total) * Math.PI * 2;
    angle = a1;
    const big = a1 - a0 > Math.PI ? 1 : 0;
    const p = (rad: number, a: number) => `${C + rad * Math.cos(a)},${C + rad * Math.sin(a)}`;
    const d =
      v / total >= 0.9999
        ? `M ${C - R} ${C} A ${R} ${R} 0 1 1 ${C + R} ${C} A ${R} ${R} 0 1 1 ${C - R} ${C} M ${C - r} ${C} A ${r} ${r} 0 1 0 ${C + r} ${C} A ${r} ${r} 0 1 0 ${C - r} ${C} Z`
        : `M ${p(R, a0)} A ${R} ${R} 0 ${big} 1 ${p(R, a1)} L ${p(r, a1)} A ${r} ${r} 0 ${big} 0 ${p(r, a0)} Z`;
    return <path key={i} d={d} fill={PALETTE[i % PALETTE.length]} fillRule="evenodd" />;
  });
  return (
    <div className="rb-pie">
      <svg viewBox="0 0 140 140" className="rb-pie-svg" role="img" aria-label={b.title || t("blocks.pieChart")}>{arcs}</svg>
      <div className="rb-pie-legend">
        {b.labels.map((l, i) => (
          <div key={i}>
            <i style={{ background: PALETTE[i % PALETTE.length] }} /> <span>{l}</span>
            <span className="rb-muted"> {fmtNum(vals[i], locale)}{unit} · {Math.round((vals[i] / total) * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Diagram({ b }: { b: DiagramBlock }) {
  const [open, setOpen] = useState<number | null>(null);
  const { t } = useT();
  return (
    <div className="rb rb-diagram">
      <Title text={b.title} icon="🧭" />
      <div className="rb-flow">
        {b.steps.map((s, i) => (
          <div key={i} className="rb-flow-item">
            <button className={`rb-step ${open === i ? "on" : ""}`} onClick={() => setOpen(open === i ? null : i)} disabled={!s.note}>
              <span className="rb-step-n">{i + 1}</span>
              <span>{s.label}</span>
              {s.note && <span className="rb-muted rb-step-more">{open === i ? "▾" : "▸"}</span>}
            </button>
            {open === i && s.note && <div className="rb-step-note">{s.note}</div>}
            {i < b.steps.length - 1 && <div className="rb-arrow" aria-hidden>↓</div>}
          </div>
        ))}
        {b.cycle && <div className="rb-arrow rb-cycle" aria-hidden>{t("blocks.backToStep1")}</div>}
      </div>
    </div>
  );
}

function useAdder(onAdded: () => void) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const inFlight = useRef(false); // a double tap must not add the task/event twice
  const run = async (fn: () => Promise<unknown>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setErr("");
    try {
      await fn();
      onAdded();
    } catch (e: any) {
      setErr(e?.message || t("blocks.addFailed"));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return { busy, err, run };
}

function AddButton({ added, busy, canPlan, label, onClick }: { added: boolean; busy: boolean; canPlan: boolean; label: string; onClick: () => void }) {
  const { t } = useT();
  if (added) return <span className="rb-added">{t("blocks.added")}</span>;
  if (!canPlan) return <button className="rb-btn" disabled title={t("blocks.signInTitle")}>{t("blocks.signInToAdd")}</button>;
  return <button className="rb-btn primary" onClick={onClick} disabled={busy}>{busy ? t("blocks.adding") : label}</button>;
}

const PRIORITY = { low: "blocks.priorityLow", medium: "blocks.priorityMedium", high: "blocks.priorityHigh" } as const;

function TaskButton({ b, added, onAdded, canPlan }: { b: TaskBlock; added: boolean; onAdded: () => void; canPlan: boolean }) {
  const { busy, err, run } = useAdder(onAdded);
  const { t } = useT();
  const when = b.date ? `${fmtDay(parseYmd(b.date))}${b.time ? " · " + fmtTime(atTime(b.date, b.time)) : ""}` : t("blocks.noDeadline");
  return (
    <div className="rb rb-action">
      <div className="rb-action-main">
        <span className="rb-action-icon" aria-hidden>📌</span>
        <div className="rb-action-text">
          <div className="rb-label">{b.text}</div>
          <div className="rb-muted">{when}{b.priority !== "none" ? ` · ${t(PRIORITY[b.priority])}` : ""}</div>
        </div>
        <AddButton added={added} busy={busy} canPlan={canPlan} label={t("blocks.addTask")} onClick={() => run(() => addTask({ text: b.text, priority: b.priority, ...makeDeadline(b.date, b.time) }))} />
      </div>
      {err && <div className="rb-err">{err}</div>}
    </div>
  );
}

/** Event block → the planner's EventInput (local times are read in the browser's timezone). */
export function eventInput(b: EventBlock) {
  const base = { title: b.title, color: "purple" as const, location: b.location, notes: b.notes, repeat: "none" as const };
  if (b.allDay) return { ...base, all_day: true, start_date: b.startDate, end_date: b.endDate, start: null, end: null };
  const s = new Date(b.start);
  let e = b.end ? new Date(b.end) : new Date(s.getTime() + 3600_000);
  if (!(e.getTime() > s.getTime())) e = new Date(s.getTime() + 3600_000);
  return { ...base, all_day: false, start: s.toISOString(), end: e.toISOString(), start_date: null, end_date: null };
}

function EventButton({ b, added, onAdded, canPlan }: { b: EventBlock; added: boolean; onAdded: () => void; canPlan: boolean }) {
  const { busy, err, run } = useAdder(onAdded);
  const { t } = useT();
  const ev = eventInput(b);
  const when = ev.all_day
    ? `${fmtDay(parseYmd(b.startDate))}${b.endDate !== b.startDate ? " – " + fmtDay(parseYmd(b.endDate)) : ""} · ${t("blocks.allDay")}`
    : `${fmtDay(new Date(ev.start!))} · ${fmtTime(new Date(ev.start!))} – ${fmtTime(new Date(ev.end!))}`;
  return (
    <div className="rb rb-action">
      <div className="rb-action-main">
        <span className="rb-action-icon" aria-hidden>📅</span>
        <div className="rb-action-text">
          <div className="rb-label">{b.title}</div>
          <div className="rb-muted">{when}{b.location ? ` · ${b.location}` : ""}</div>
        </div>
        <AddButton added={added} busy={busy} canPlan={canPlan} label={t("blocks.addCalendar")} onClick={() => run(() => addEvent(ev))} />
      </div>
      {err && <div className="rb-err">{err}</div>}
    </div>
  );
}
