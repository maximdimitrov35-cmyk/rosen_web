// 🗓️ Reservations — the owner's page (sidebar button at the very top). Settings + 🧾 Menu, the booking link and the
// requests inbox. Guests see what it is, can open a booking link, and get "create an account to take bookings".
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { useT, type TKey } from "./i18n";
import { SettingsButton } from "./Settings";
import { errText } from "./BookingPage";
import {
  CLOSED,
  DEFAULT_SETTINGS,
  TEXT_MAX,
  bookingIdFromPath,
  bookingUrl,
  fmtTime,
  type MenuItem,
  type ResvPageSettings,
  type ResvRequest,
  type ResvStatus,
} from "./resvCore";

export interface ResvData {
  page: { id: string; settings: ResvPageSettings; active: number } | null;
  requests: ResvRequest[];
  limits: { menuItems: number; openRequests: number };
  pro: boolean;
  telegram: boolean;
  emailsLeft: number;
}

type Filter = "all" | "pending" | "approved" | "in_progress" | "done" | "pickup" | "closed";
const FILTERS: { key: Filter; label: TKey; match: (s: ResvStatus) => boolean }[] = [
  { key: "all", label: "reservations.fAll", match: (s) => !CLOSED.includes(s) },
  { key: "pending", label: "reservations.fPending", match: (s) => s === "pending" },
  { key: "approved", label: "reservations.fApproved", match: (s) => s === "approved" },
  { key: "in_progress", label: "reservations.fProgress", match: (s) => s === "in_progress" },
  { key: "done", label: "reservations.fDone", match: (s) => s === "done" },
  { key: "pickup", label: "reservations.fPickup", match: (s) => s === "pickup_requested" || s === "pickup_approved" },
  { key: "closed", label: "reservations.fClosed", match: (s) => CLOSED.includes(s) },
];

const localTz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

export default function ReservationsPage({ guest, onBack, onMenu, onSignUp, initial }: { guest: boolean; onBack: () => void; onMenu: () => void; onSignUp?: () => void; initial?: ResvData }) {
  const { t } = useT();
  const [data, setData] = useState<ResvData | null>(initial || null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"inbox" | "menu">("inbox");
  const [editing, setEditing] = useState(false);

  const load = () =>
    api<ResvData>("/api/reservations")
      .then((d) => {
        setData(d);
        setErr("");
      })
      .catch((e) => setErr(errText(t, e)));
  useEffect(() => {
    if (!guest && !initial) load();
  }, [guest]);

  return (
    <>
      <header className="topbar">
        <button className="menu-btn" aria-label={t("common.openMenu")} onClick={onMenu}>☰</button>
        <div className="topbar-title">
          <div className="title">{t("reservations.title")}</div>
          <div className="subtitle">{t("reservations.subtitle")}</div>
        </div>
        <SettingsButton />
        <button className="btn small-btn" onClick={onBack}>{t("common.backToChat")}</button>
      </header>
      <div className="resv-page">
        {guest ? (
          <GuestView onSignUp={onSignUp} />
        ) : err && !data ? (
          <div className="resv-card">
            <p className="error small">{err}</p>
            <button className="btn" onClick={load}>{t("common.retry")}</button>
          </div>
        ) : !data ? (
          <div className="skeleton" />
        ) : !data.page && !editing ? (
          <div className="resv-card resv-intro">
            <h2>{t("reservations.introTitle")}</h2>
            <p>{t("reservations.introText")}</p>
            <button className="btn primary" onClick={() => setEditing(true)}>{t("reservations.turnOn")}</button>
          </div>
        ) : (
          <>
            {data.page && <LinkCard id={data.page.id} data={data} />}
            {data.page && (
              <div className="resv-tabs" role="tablist">
                <button role="tab" aria-selected={tab === "inbox"} className={`resv-tab ${tab === "inbox" ? "on" : ""}`} onClick={() => setTab("inbox")}>
                  {t("reservations.tabInbox")}
                  {data.requests.filter((r) => r.status === "pending" || r.status === "pickup_requested").length > 0 && (
                    <span className="resv-count">{data.requests.filter((r) => r.status === "pending" || r.status === "pickup_requested").length}</span>
                  )}
                </button>
                <button role="tab" aria-selected={tab === "menu"} className={`resv-tab ${tab === "menu" ? "on" : ""}`} onClick={() => setTab("menu")}>
                  {t("reservations.tabMenu")}
                </button>
              </div>
            )}
            {!data.page || tab === "menu" ? (
              <SettingsEditor
                data={data}
                onSaved={(page) => {
                  setData({ ...data, page });
                  setEditing(false);
                  setTab("inbox");
                }}
                onOff={() => {
                  setData({ ...data, page: null, requests: [] });
                  setEditing(false);
                }}
              />
            ) : (
              <Inbox data={data} onChange={(r) => setData({ ...data, requests: data.requests.map((x) => (x.id === r.id ? r : x)) })} onRemove={(id) => setData({ ...data, requests: data.requests.filter((x) => x.id !== id) })} reload={load} />
            )}
          </>
        )}
      </div>
    </>
  );
}

function GuestView({ onSignUp }: { onSignUp?: () => void }) {
  const { t } = useT();
  const [link, setLink] = useState("");
  const [bad, setBad] = useState(false);
  const open = () => {
    let path = link.trim();
    try {
      path = new URL(path, location.origin).pathname;
    } catch {
      /* keep */
    }
    const id = bookingIdFromPath(path);
    if (!id) return setBad(true);
    location.assign(`/b/${id}${link.includes("?r=") ? link.slice(link.indexOf("?r=")) : ""}`);
  };
  return (
    <div className="resv-card resv-intro">
      <h2>{t("reservations.introTitle")}</h2>
      <p>{t("reservations.guestText")}</p>
      <label className="book-field">
        <span>{t("reservations.guestPaste")}</span>
        <div className="resv-row">
          <input value={link} placeholder="https://…/b/…" onChange={(e) => { setLink(e.target.value); setBad(false); }} />
          <button className="btn small-btn" onClick={open}>{t("reservations.guestOpen")}</button>
        </div>
      </label>
      {bad && <p className="error small">{t("reservations.guestBad")}</p>}
      {onSignUp && <button className="btn primary" onClick={onSignUp}>{t("reservations.createAccount")}</button>}
    </div>
  );
}

function LinkCard({ id, data }: { id: string; data: ResvData }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const url = bookingUrl(location.origin, id);
  return (
    <div className="resv-card">
      <div className="resv-label">{t("reservations.yourLink")}</div>
      <div className="resv-row">
        <code className="book-link">{url}</code>
        <button className="btn small-btn" onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
          {copied ? t("reservations.copied") : t("reservations.copyLink")}
        </button>
        <a className="btn small-btn" href={url} target="_blank" rel="noopener noreferrer">{t("reservations.openPage")}</a>
      </div>
      <p className="muted small">{t("reservations.linkHint")}</p>
      <p className="muted small">{data.telegram ? t("reservations.telegramOn") : t("reservations.telegramOff")}</p>
    </div>
  );
}

/** Very light "looks like a street address" check for the public texts (warning only). */
export const looksLikeAddress = (s: string) => /\b\d{1,5}\s+\p{L}[\p{L}.' -]{2,}\s(st|street|ave|avenue|rd|road|dr|drive|ln|lane|blvd|ct|court|way|pl|place|ул|бул|rue)\b/iu.test(s);

function SettingsEditor({ data, onSaved, onOff }: { data: ResvData; onSaved: (p: NonNullable<ResvData["page"]>) => void; onOff: () => void }) {
  const { t } = useT();
  const [st, setSt] = useState<ResvPageSettings>(() => data.page?.settings || { ...DEFAULT_SETTINGS, menu: [{ id: "", name: "", price: "", desc: "" }] });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [confirmOff, setConfirmOff] = useState(false);
  const setItem = (i: number, k: keyof MenuItem, v: string) => setSt((s) => ({ ...s, menu: s.menu.map((m, j) => (j === i ? { ...m, [k]: v } : m)) }));
  const addressy = [st.title, st.intro, st.availability, ...st.menu.map((m) => m.desc)].some(looksLikeAddress);

  async function save() {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const r = await api<{ page: NonNullable<ResvData["page"]> }>("/api/reservations/page", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: st }) });
      setSt(r.page.settings);
      setMsg(t("reservations.saved"));
      onSaved(r.page);
    } catch (e) {
      setErr(errText(t, e));
    } finally {
      setBusy(false);
    }
  }
  async function off() {
    if (!confirmOff) return setConfirmOff(true);
    setBusy(true);
    try {
      await api("/api/reservations/page", { method: "DELETE" });
      onOff();
    } catch (e) {
      setErr(errText(t, e));
    } finally {
      setBusy(false);
    }
  }
  const check = (k: "shipping" | "meetup" | "one_at_a_time" | "open" | "reply_to_me", label: TKey, hint?: TKey) => (
    <label className="resv-check">
      <input type="checkbox" checked={st[k]} onChange={(e) => setSt({ ...st, [k]: e.target.checked })} />
      <span>
        {t(label)}
        {hint && <span className="muted small resv-hint">{t(hint)}</span>}
      </span>
    </label>
  );

  return (
    <div className="resv-card resv-settings">
      <label className="book-field">
        <span>{t("reservations.pageTitle")} *</span>
        <input value={st.title} maxLength={TEXT_MAX.title} placeholder={t("reservations.pageTitlePh")} onChange={(e) => setSt({ ...st, title: e.target.value })} />
      </label>
      <label className="book-field">
        <span>{t("reservations.pageIntro")}</span>
        <textarea rows={2} value={st.intro} maxLength={TEXT_MAX.intro} placeholder={t("reservations.pageIntroPh")} onChange={(e) => setSt({ ...st, intro: e.target.value })} />
      </label>
      <label className="book-field">
        <span>{t("reservations.availability")}</span>
        <input value={st.availability} maxLength={TEXT_MAX.availability} placeholder={t("reservations.availabilityPh")} onChange={(e) => setSt({ ...st, availability: e.target.value })} />
      </label>
      <p className={`small ${addressy ? "error" : "muted"}`}>⚠️ {t("reservations.noAddressHint")}</p>

      <div className="resv-label">{t("reservations.menuTitle")} <span className="muted small">{t("reservations.menuLimit", { n: st.menu.length, max: data.limits.menuItems })}</span></div>
      <p className="muted small">{t("reservations.menuHint")}</p>
      {st.menu.map((m, i) => (
        <div key={i} className="resv-item">
          <input aria-label={t("reservations.itemName")} placeholder={t("reservations.itemName")} value={m.name} maxLength={TEXT_MAX.itemName} onChange={(e) => setItem(i, "name", e.target.value)} />
          <input aria-label={t("reservations.itemPrice")} placeholder={t("reservations.itemPrice")} className="resv-price" value={m.price} maxLength={TEXT_MAX.itemPrice} onChange={(e) => setItem(i, "price", e.target.value)} />
          <input aria-label={t("reservations.itemDesc")} placeholder={t("reservations.itemDesc")} className="resv-desc" value={m.desc} maxLength={TEXT_MAX.itemDesc} onChange={(e) => setItem(i, "desc", e.target.value)} />
          <button className="link small" onClick={() => setSt({ ...st, menu: st.menu.filter((_, j) => j !== i) })}>{t("reservations.removeItem")}</button>
        </div>
      ))}
      {st.menu.length < data.limits.menuItems && (
        <button className="link small" onClick={() => setSt({ ...st, menu: [...st.menu, { id: "", name: "", price: "", desc: "" }] })}>{t("reservations.addItem")}</button>
      )}
      <div className="resv-checks">
        {check("shipping", "reservations.optShipping")}
        {check("meetup", "reservations.optMeetup")}
        {check("one_at_a_time", "reservations.optOne")}
        {check("open", "reservations.optOpen")}
        {check("reply_to_me", "reservations.optReply", "reservations.optReplyHint")}
      </div>
      {err && <p className="error small" role="alert">{err}</p>}
      {msg && <p className="small">{msg}</p>}
      <div className="resv-row">
        <button className="btn primary" disabled={busy} onClick={save}>{busy ? t("reservations.saving") : data.page ? t("reservations.save") : t("reservations.turnOn")}</button>
        {data.page && <button className="link small danger" disabled={busy} onClick={off}>{confirmOff ? t("reservations.confirmOff") : t("reservations.turnOff")}</button>}
      </div>
    </div>
  );
}

function Inbox({ data, onChange, onRemove, reload }: { data: ResvData; onChange: (r: ResvRequest) => void; onRemove: (id: string) => void; reload: () => void }) {
  const { t } = useT();
  const [filter, setFilter] = useState<Filter>("all");
  const shown = data.requests.filter((r) => FILTERS.find((f) => f.key === filter)!.match(r.status));
  return (
    <div className="resv-inbox">
      <div className="resv-filters" role="group">
        {FILTERS.map((f) => {
          const n = data.requests.filter((r) => f.match(r.status)).length;
          return (
            <button key={f.key} className={`resv-filter ${filter === f.key ? "on" : ""}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {t(f.label)} <span className="muted">{n}</span>
            </button>
          );
        })}
        <span className="muted small resv-mails">{t("reservations.emailsLeft", { n: data.emailsLeft })}</span>
      </div>
      {!shown.length && <p className="muted resv-empty">{t("reservations.empty")}</p>}
      {shown.map((r) => (
        <RequestCard key={r.id} r={r} oneAtATime={Boolean(data.page?.settings.one_at_a_time)} onChange={onChange} onRemove={onRemove} reload={reload} />
      ))}
    </div>
  );
}

type Panel = null | "approve" | "pickup_approve" | "done" | "decline" | "pickup_decline";

export function RequestCard({ r, oneAtATime, onChange, onRemove, reload }: { r: ResvRequest; oneAtATime: boolean; onChange: (r: ResvRequest) => void; onRemove: (id: string) => void; reload: () => void }) {
  const { t, locale } = useT();
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState<{ mail: string; copy: string; event: boolean } | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const when = (iso?: string | null) => fmtTime(iso, localTz(), locale);

  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setErr("");
    try {
      const res = await api<{ request: ResvRequest; mail: string; copy: string; event_id: string | null }>(`/api/reservations/requests/${r.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      onChange(res.request);
      setPanel(null);
      setResult(res.copy ? { mail: res.mail, copy: res.copy, event: Boolean(res.event_id) } : null);
    } catch (e) {
      setErr(errText(t, e));
      if ((e as any)?.data?.code === "state") reload();
    } finally {
      setBusy(false);
    }
  }
  async function del() {
    if (!confirmDel) return setConfirmDel(true);
    try {
      await api(`/api/reservations/requests/${r.id}`, { method: "DELETE" });
      onRemove(r.id);
    } catch (e) {
      setErr(errText(t, e));
    }
  }

  const closed = CLOSED.includes(r.status);
  return (
    <article className={`resv-req st-${r.status}`}>
      <div className="resv-req-head">
        <span className={`resv-badge st-${r.status}`}>{t(`reservations.st_${r.status}` as TKey)}</span>
        <strong className="resv-req-name">{r.name}</strong>
        <span className="muted small">{r.created_at ? new Date(r.created_at).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}</span>
      </div>
      <div className="resv-req-line">
        {t(r.device === "laptop" ? "reservations.laptop" : "reservations.computer")} · <b>{r.service_name}</b>
        {r.service_price ? ` (${r.service_price})` : ""} · {t(r.transport === "shipping" ? "reservations.shipping" : "reservations.meetup")}
      </div>
      {r.time && <div className="resv-req-line">🕒 {t("reservations.approvedFor", { time: when(r.time) })}{r.place ? ` · 📍 ${r.place}` : ""}</div>}
      {r.pickup?.time && <div className="resv-req-line">📦 {t("reservations.pickupFor", { time: when(r.pickup.time) })}{r.pickup.place ? ` · 📍 ${r.pickup.place}` : ""}</div>}
      <details className="resv-details" open={r.status === "pending"}>
        <summary className="small">{t("reservations.issue")}: {r.issue.slice(0, 80)}{r.issue.length > 80 ? "…" : ""}</summary>
        <dl className="resv-dl">
          <dt>{t("reservations.issue")}</dt>
          <dd>{r.issue}</dd>
          {r.specs && (<><dt>{t("reservations.specs")}</dt><dd>{r.specs}</dd></>)}
          {r.notes && (<><dt>{t("reservations.notes")}</dt><dd>{r.notes}</dd></>)}
          <dt>{t("reservations.contact")}</dt>
          <dd>
            <a href={`mailto:${r.email}`}>{r.email}</a>
            {r.phone && <> · <a href={`tel:${r.phone.replace(/[^+0-9]/g, "")}`}>{r.phone}</a></>}
          </dd>
          {r.times.length > 0 && (<><dt>{t("reservations.times")}</dt><dd>{r.times.map(when).join(" · ")}</dd></>)}
          {r.spot && (<><dt>{t("reservations.spotSuggested")}</dt><dd>{r.spot}</dd></>)}
          {r.pickup && r.status === "pickup_requested" && (
            <>
              <dt>📦 {t("reservations.times")}</dt>
              <dd>{r.pickup.times.map(when).join(" · ")}{r.pickup.note ? ` — ${r.pickup.note}` : ""}</dd>
            </>
          )}
        </dl>
      </details>

      {panel ? (
        <ActionPanel r={r} panel={panel} busy={busy} onCancel={() => setPanel(null)} onConfirm={(extra) => act(panel, extra)} />
      ) : (
        <div className="resv-actions">
          {r.status === "pending" && (
            <>
              <button className="btn small-btn primary" disabled={busy} onClick={() => setPanel("approve")}>{t("reservations.approve")}</button>
              <button className="btn small-btn" disabled={busy} onClick={() => setPanel("decline")}>{t("reservations.decline")}</button>
            </>
          )}
          {r.status === "approved" && <button className="btn small-btn" disabled={busy} onClick={() => act("start")}>{t("reservations.start")}</button>}
          {(r.status === "approved" || r.status === "in_progress") && <button className="btn small-btn primary" disabled={busy} onClick={() => setPanel("done")}>{t("reservations.markDone")}</button>}
          {r.status === "pickup_requested" && (
            <>
              <button className="btn small-btn primary" disabled={busy} onClick={() => setPanel("pickup_approve")}>{t("reservations.pickupApprove")}</button>
              <button className="btn small-btn" disabled={busy} onClick={() => setPanel("pickup_decline")}>{t("reservations.pickupDecline")}</button>
            </>
          )}
          {["in_progress", "done", "pickup_requested", "pickup_approved"].includes(r.status) && (
            <button className="btn small-btn" disabled={busy} onClick={() => act("picked_up")}>{t("reservations.pickedUp")}</button>
          )}
          {!closed && r.status !== "pending" && <button className="link small" disabled={busy} onClick={() => act("cancel")}>{t("reservations.cancel")}</button>}
          {closed && <button className="link small danger" onClick={del}>{confirmDel ? t("reservations.confirmDelete") : t("reservations.delete")}</button>}
          {oneAtATime && ["approved", "in_progress", "done", "pickup_requested", "pickup_approved"].includes(r.status) && <span className="muted small">🔒 {t("reservations.activeJob")}</span>}
        </div>
      )}
      {err && <p className="error small" role="alert">{err}</p>}
      {result && <ResultBox result={result} onClose={() => setResult(null)} />}
    </article>
  );
}

function ActionPanel({ r, panel, busy, onCancel, onConfirm }: { r: ResvRequest; panel: Exclude<Panel, null>; busy: boolean; onCancel: () => void; onConfirm: (extra: Record<string, unknown>) => void }) {
  const { t, locale } = useT();
  const proposals = panel === "pickup_approve" ? r.pickup?.times || [] : panel === "approve" ? r.times : [];
  const timed = panel === "pickup_approve" || (panel === "approve" && r.transport === "meetup");
  const meetup = timed; // a timed hand-over happens at a meetup spot (never the owner's home)
  const [choice, setChoice] = useState<string>(proposals[0] || (timed ? "custom" : ""));
  const [custom, setCustom] = useState("");
  const [place, setPlace] = useState(panel === "approve" ? r.spot : r.place || "");
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState(true);
  const [calendar, setCalendar] = useState(true);
  const time = useMemo(() => (choice === "custom" ? (Date.parse(custom) ? new Date(custom).toISOString() : "") : choice), [choice, custom]);
  return (
    <div className="resv-panel">
      {panel === "done" && <div className="resv-label">{t("reservations.doneTitle")}</div>}
      {timed && (
        <fieldset className="book-field">
          <legend>{t("reservations.pickTime")}</legend>
          {proposals.map((p) => (
            <label key={p} className="resv-check">
              <input type="radio" name={`t-${r.id}`} checked={choice === p} onChange={() => setChoice(p)} /> {fmtTime(p, localTz(), locale)}
            </label>
          ))}
          <label className="resv-check">
            <input type="radio" name={`t-${r.id}`} checked={choice === "custom"} onChange={() => setChoice("custom")} /> {t("reservations.custom")}
          </label>
          {choice === "custom" && <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />}
        </fieldset>
      )}
      {meetup && (
        <label className="book-field">
          <span>📍 {t("reservations.placeLabel")}</span>
          <input value={place} maxLength={TEXT_MAX.spot} placeholder={t("reservations.placePh")} onChange={(e) => setPlace(e.target.value)} />
        </label>
      )}
      <label className="book-field">
        <span>{t("reservations.messageLabel")}</span>
        <textarea rows={2} value={message} maxLength={TEXT_MAX.message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      <label className="resv-check">
        <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> {t("reservations.emailCustomer")}
      </label>
      {timed && (
        <label className="resv-check">
          <input type="checkbox" checked={calendar} onChange={(e) => setCalendar(e.target.checked)} /> {t("reservations.addCalendar")}
        </label>
      )}
      <div className="resv-row">
        <button className="btn small-btn primary" disabled={busy || (timed && !time)} onClick={() => onConfirm({ ...(timed ? { time, calendar, place } : {}), message, email })}>
          {t("reservations.confirm")}
        </button>
        <button className="link small" onClick={onCancel}>{t("reservations.back")}</button>
      </div>
    </div>
  );
}

function ResultBox({ result, onClose }: { result: { mail: string; copy: string; event: boolean }; onClose: () => void }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const mailKey = (["sent", "cap", "failed", "off"].includes(result.mail) ? `reservations.mail_${result.mail}` : "reservations.mail_off") as TKey;
  return (
    <div className="resv-result" role="status">
      <p className="small">{t(mailKey)}{result.event ? ` ${t("reservations.calendarAdded")}` : ""}</p>
      <textarea className="resv-copy" readOnly rows={5} value={result.copy} />
      <div className="resv-row">
        <button className="btn small-btn" onClick={() => navigator.clipboard?.writeText(result.copy).then(() => setCopied(true))}>{copied ? t("reservations.copied") : t("reservations.copyMessage")}</button>
        <button className="link small" onClick={onClose}>✕</button>
      </div>
    </div>
  );
}
