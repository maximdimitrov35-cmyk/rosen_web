// 🗓️ The public booking page: /b/<pageId>  (and /b/<pageId>?r=<reqId>.<key> = the customer's own request)
// Works without an account. Shows the owner's 🧾 Menu, the drop-off form, and — once the owner marks the job done —
// the pick-up form. The owner's email/address are never part of this page's data.
import { useEffect, useMemo, useState } from "react";
import { ApiError, publicPost } from "./api";
import { getLang, useT, type TKey } from "./i18n";
import {
  RESV_LIMITS,
  TEXT_MAX,
  fmtTime,
  myRequestsKey,
  parseReqParam,
  type CustomerView,
  type Device,
  type PublicPage,
  type Transport,
} from "./resvCore";

interface Saved {
  id: string;
  key: string;
  service: string;
  at: string;
}

export function loadSaved(pageId: string): Saved[] {
  try {
    const v = JSON.parse(localStorage.getItem(myRequestsKey(pageId)) || "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === "string" && typeof x.key === "string").slice(0, 10) : [];
  } catch {
    return [];
  }
}
function remember(pageId: string, s: Saved) {
  try {
    const list = [s, ...loadSaved(pageId).filter((x) => x.id !== s.id)].slice(0, 10);
    localStorage.setItem(myRequestsKey(pageId), JSON.stringify(list));
  } catch {
    /* private mode */
  }
}

const tz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const toIso = (local: string) => {
  const ms = Date.parse(local);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
};
/** datetime-local value for "now + h hours", rounded to 30 min */
const minLocal = () => {
  const d = new Date(Date.now() + 3600_000);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Server error code → translated text (falls back to the server's English). */
export function errText(t: (k: TKey) => string, e: unknown): string {
  const code = e instanceof ApiError ? String((e.data as any)?.code || "") : "";
  const map: Record<string, TKey> = {
    name: "reservations.e_name",
    device: "reservations.e_device",
    issue: "reservations.e_issue",
    service: "reservations.e_service",
    email: "reservations.e_email",
    phone: "reservations.e_phone",
    transport: "reservations.e_transport",
    times: "reservations.e_times",
    rate: "reservations.e_rate",
    full: "reservations.e_full",
    email_limit: "reservations.e_email_limit",
    state: "reservations.e_state",
    closed: "reservations.closed",
    busy: "reservations.busy",
    gone: "reservations.gone",
    link: "reservations.linkBroken",
    settings: "reservations.e_settings",
  };
  if (map[code]) return t(map[code]);
  return e instanceof Error && e.message ? e.message : t("common.somethingWrong");
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { "x-rosen-lang": getLang() } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || "", res.status, data);
  return data as T;
}

export default function BookingPage({ id }: { id: string }) {
  const { t } = useT();
  const [page, setPage] = useState<PublicPage | null>(null);
  const [missing, setMissing] = useState(false);
  const [req, setReq] = useState(() => parseReqParam(new URLSearchParams(location.search).get("r")));

  useEffect(() => {
    const metas = [
      ["robots", "noindex, nofollow"],
      ["referrer", "no-referrer"],
    ].map(([name, content]) => {
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.appendChild(m);
      return m;
    });
    return () => metas.forEach((m) => m.remove());
  }, []);

  useEffect(() => {
    let live = true;
    getJson<PublicPage>(`/api/book/${id}`)
      .then((p) => {
        if (!live) return;
        setPage(p);
        document.title = `${p.title} · Rosen`;
      })
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
  }, [id]);

  const openReq = (r: { id: string; key: string } | null) => {
    setReq(r);
    const url = new URL(location.href);
    if (r) url.searchParams.set("r", `${r.id}.${r.key}`);
    else url.searchParams.delete("r");
    history.replaceState(null, "", url.toString());
    window.scrollTo?.(0, 0);
  };

  if (missing)
    return (
      <div className="book-wrap">
        <div className="book-card">
          <h1 className="book-title">{t("reservations.gone")}</h1>
          <a className="btn" href="/">Rosen</a>
        </div>
      </div>
    );
  if (!page)
    return (
      <div className="book-wrap">
        <div className="spinner" />
      </div>
    );

  return (
    <div className="book-wrap">
      <header className="book-head">
        <div className="brand">РОСЕН<span className="dot" /></div>
      </header>
      <div className="book-card">
        <h1 className="book-title">{page.title}</h1>
        {page.intro && <p className="book-intro">{page.intro}</p>}
        {page.availability && <p className="muted small">🕒 {page.availability}</p>}
      </div>
      {req ? (
        <RequestStatus pageId={id} req={req} onBack={() => openReq(null)} />
      ) : (
        <>
          <MenuSection page={page} />
          <DropoffForm pageId={id} page={page} onSent={(r) => openReq(r)} />
          <SavedList pageId={id} onOpen={openReq} />
        </>
      )}
      <p className="muted small book-foot">Rosen</p>
    </div>
  );
}

export function MenuSection({ page }: { page: PublicPage }) {
  const { t } = useT();
  return (
    <section className="book-card" id="menu" aria-labelledby="menu-h">
      <h2 id="menu-h" className="book-h2">{t("reservations.pubMenu")}</h2>
      <ul className="book-menu">
        {page.menu.map((m) => (
          <li key={m.id} className="book-menu-item">
            <div className="book-menu-row">
              <span className="book-menu-name">{m.name}</span>
              {m.price && <span className="book-menu-price">{m.price}</span>}
            </div>
            {m.desc && <div className="muted small">{m.desc}</div>}
          </li>
        ))}
      </ul>
      {page.shipping && <p className="book-note">{t("reservations.shipNote")}</p>}
      {page.meetup && <p className="book-note">{t("reservations.meetNote")}</p>}
    </section>
  );
}

function TimesInput({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  const { t } = useT();
  const min = useMemo(minLocal, []);
  return (
    <fieldset className="book-field">
      <legend>{label}</legend>
      {value.map((v, i) => (
        <div key={i} className="book-time-row">
          <input
            type="datetime-local"
            min={min}
            value={v}
            aria-label={`${label} ${i + 1}`}
            onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value : x)))}
          />
          {value.length > 1 && (
            <button type="button" className="link small" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              ✕
            </button>
          )}
        </div>
      ))}
      {value.length < RESV_LIMITS.maxTimes && (
        <button type="button" className="link small" onClick={() => onChange([...value, ""])}>
          {t("reservations.fAddTime")}
        </button>
      )}
    </fieldset>
  );
}

interface DupInfo {
  existing: string;
  emailed: boolean;
}

function DupBox({ pageId, dup, onOpen, pickup }: { pageId: string; dup: DupInfo; onOpen?: (r: { id: string; key: string }) => void; pickup?: boolean }) {
  const { t } = useT();
  const saved = loadSaved(pageId).find((s) => s.id === dup.existing);
  return (
    <div className="book-dup" role="status">
      <strong>{pickup ? t("reservations.dupPickup") : t("reservations.dupTitle")}</strong>
      {!pickup && <p className="small">{t("reservations.dupText")}</p>}
      {!pickup && saved && onOpen && (
        <button type="button" className="btn small-btn" onClick={() => onOpen({ id: saved.id, key: saved.key })}>
          {t("reservations.dupOpenSaved")}
        </button>
      )}
      {!pickup && dup.emailed && <p className="small">{t("reservations.dupEmailed")}</p>}
    </div>
  );
}

export function DropoffForm({ pageId, page, onSent }: { pageId: string; page: PublicPage; onSent: (r: { id: string; key: string }) => void }) {
  const { t } = useT();
  const [f, setF] = useState({ name: "", device: "" as Device | "", specs: "", issue: "", service_id: "", email: "", phone: "", transport: (page.meetup ? "" : "shipping") as Transport | "", spot: "", notes: "", website: "" });
  const [times, setTimes] = useState<string[]>([""]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dup, setDup] = useState<DupInfo | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const closed = !page.open || page.busy;

  async function send() {
    setErr("");
    setDup(null);
    setBusy(true);
    try {
      const body = { ...f, times: f.transport === "meetup" ? times.map(toIso).filter(Boolean) : [], tz: tz() };
      const r = await publicPost<{ id: string; key: string; ignored?: boolean }>(`/api/book/${pageId}/request`, body);
      const svc = page.menu.find((m) => m.id === f.service_id)?.name || "";
      if (!r.ignored) remember(pageId, { id: r.id, key: r.key, service: svc, at: new Date().toISOString() });
      onSent({ id: r.id, key: r.key });
    } catch (e) {
      const d = e instanceof ApiError ? (e.data as any) : null;
      if (d?.code === "duplicate") setDup({ existing: String(d.existing || ""), emailed: Boolean(d.emailed) });
      else setErr(errText(t, e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="book-card" aria-labelledby="drop-h">
      <h2 id="drop-h" className="book-h2">{t("reservations.dropTitle")}</h2>
      {closed ? (
        <p className="book-note">{page.busy ? t("reservations.busy") : t("reservations.closed")}</p>
      ) : (
        <div className="book-form">
          <p className="muted small">{t("reservations.dropHint")}</p>
          <label className="book-field">
            <span>{t("reservations.fName")} *</span>
            <input value={f.name} maxLength={TEXT_MAX.name} autoComplete="name" onChange={set("name")} />
          </label>
          <fieldset className="book-field">
            <legend>{t("reservations.fDevice")} *</legend>
            <div className="book-choice">
              {(["computer", "laptop"] as Device[]).map((d) => (
                <label key={d} className={`book-pill ${f.device === d ? "on" : ""}`}>
                  <input type="radio" name="device" value={d} checked={f.device === d} onChange={set("device")} />
                  {t(d === "computer" ? "reservations.computer" : "reservations.laptop")}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="book-field">
            <span>{t("reservations.fSpecs")}</span>
            <textarea rows={3} value={f.specs} maxLength={TEXT_MAX.specs} placeholder={t("reservations.fSpecsPh")} onChange={set("specs")} />
          </label>
          <label className="book-field">
            <span>{t("reservations.fIssue")} *</span>
            <textarea rows={4} value={f.issue} maxLength={TEXT_MAX.issue} placeholder={t("reservations.fIssuePh")} onChange={set("issue")} />
          </label>
          <label className="book-field">
            <span>
              {t("reservations.fService")} <a href="#menu">{t("reservations.fServiceLink")}</a>? *
            </span>
            <select value={f.service_id} onChange={set("service_id")}>
              <option value="">{t("reservations.fServicePick")}</option>
              {page.menu.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.price ? ` — ${m.price}` : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="book-two">
            <label className="book-field">
              <span>{t("reservations.fEmail")} *</span>
              <input type="email" value={f.email} maxLength={TEXT_MAX.email} autoComplete="email" onChange={set("email")} />
            </label>
            <label className="book-field">
              <span>{t("reservations.fPhone")}</span>
              <input type="tel" value={f.phone} maxLength={TEXT_MAX.phone} autoComplete="tel" onChange={set("phone")} />
            </label>
          </div>
          <fieldset className="book-field">
            <legend>{t("reservations.fTransport")} *</legend>
            <div className="book-choice">
              {page.shipping && (
                <label className={`book-pill ${f.transport === "shipping" ? "on" : ""}`}>
                  <input type="radio" name="transport" value="shipping" checked={f.transport === "shipping"} onChange={set("transport")} />
                  {t("reservations.fShipping")}
                </label>
              )}
              {page.meetup && (
                <label className={`book-pill ${f.transport === "meetup" ? "on" : ""}`}>
                  <input type="radio" name="transport" value="meetup" checked={f.transport === "meetup"} onChange={set("transport")} />
                  {t("reservations.fMeetup")}
                </label>
              )}
            </div>
            {f.transport === "shipping" && <p className="book-note small">{t("reservations.shipNote")}</p>}
            {f.transport === "meetup" && <p className="book-note small">{t("reservations.meetNote")}</p>}
          </fieldset>
          {f.transport === "meetup" && (
            <>
              <label className="book-field">
                <span>{t("reservations.fSpot")}</span>
                <input value={f.spot} maxLength={TEXT_MAX.spot} placeholder={t("reservations.fSpotPh")} onChange={set("spot")} />
              </label>
              <TimesInput label={`${t("reservations.fTimes")} *`} value={times} onChange={setTimes} />
            </>
          )}
          <label className="book-field">
            <span>{t("reservations.fNotes")}</span>
            <textarea rows={3} value={f.notes} maxLength={TEXT_MAX.notes} placeholder={t("reservations.fNotesPh")} onChange={set("notes")} />
          </label>
          {/* honeypot: hidden from people, bots fill it in */}
          <label className="book-hp" aria-hidden="true">
            Website <input tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} />
          </label>
          {err && <p className="error small" role="alert">{err}</p>}
          {dup && <DupBox pageId={pageId} dup={dup} onOpen={onSent} />}
          <button type="button" className="btn primary" disabled={busy} onClick={send}>
            {busy ? t("reservations.sending") : t("reservations.send")}
          </button>
          <p className="muted small">{t("reservations.privacy")}</p>
        </div>
      )}
    </section>
  );
}

function SavedList({ pageId, onOpen }: { pageId: string; onOpen: (r: { id: string; key: string }) => void }) {
  const { t, locale } = useT();
  const list = loadSaved(pageId);
  if (!list.length) return null;
  return (
    <section className="book-card">
      <h2 className="book-h2">{t("reservations.myRequests")}</h2>
      <ul className="book-saved">
        {list.map((s) => (
          <li key={s.id}>
            <span>
              {s.service || "—"} <span className="muted small">{new Date(s.at).toLocaleDateString(locale)}</span>
            </span>
            <button type="button" className="link small" onClick={() => onOpen({ id: s.id, key: s.key })}>
              {t("reservations.open")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RequestStatus({ pageId, req, onBack }: { pageId: string; req: { id: string; key: string }; onBack: () => void }) {
  const { t, locale } = useT();
  const [v, setV] = useState<CustomerView | null>(null);
  const [err, setErr] = useState("");
  const [justSent] = useState(() => loadSaved(pageId)[0]?.id === req.id && Date.now() - Date.parse(loadSaved(pageId)[0]?.at || "") < 60_000);
  const [confirm, setConfirm] = useState(false);
  const link = `${location.origin}/b/${pageId}?r=${req.id}.${req.key}`;

  useEffect(() => {
    let live = true;
    publicPost<CustomerView>(`/api/book/${pageId}/req/${req.id}/view`, { k: req.key })
      .then((x) => {
        if (!live) return;
        setV(x);
        remember(pageId, { id: req.id, key: req.key, service: x.service_name, at: loadSaved(pageId).find((s) => s.id === req.id)?.at || new Date().toISOString() });
      })
      .catch((e) => live && setErr(errText(t, e)));
    return () => {
      live = false;
    };
  }, [pageId, req.id, req.key]);

  async function cancel() {
    if (!confirm) return setConfirm(true);
    try {
      setV(await publicPost<CustomerView>(`/api/book/${pageId}/req/${req.id}/cancel`, { k: req.key }));
    } catch (e) {
      setErr(errText(t, e));
    }
  }

  const when = (iso?: string | null) => fmtTime(iso, tz(), locale);
  return (
    <>
      <section className="book-card" aria-labelledby="st-h">
        <h2 id="st-h" className="book-h2">{t("reservations.statusTitle")}</h2>
        {err && <p className="error small">{err}</p>}
        {!v && !err && <div className="skeleton" />}
        {v && (
          <>
            {justSent && (
              <div className="book-sent">
                <strong>{t("reservations.sentTitle")}</strong>
                <p className="small">{t("reservations.sentText")}</p>
                <code className="book-link">{link}</code>
              </div>
            )}
            <div className="book-status">
              <span className={`resv-badge st-${v.status}`}>{t(`reservations.st_${v.status}` as TKey)}</span>
              <span>{v.service_name}</span>
            </div>
            <p>{t(`reservations.cust_${v.status}` as TKey)}</p>
            {v.time && ["approved", "in_progress"].includes(v.status) && <p>🕒 {when(v.time)}</p>}
            {v.transport === "meetup" && v.place && ["approved", "in_progress"].includes(v.status) && (
              <p>📍 {t("reservations.place")}: {v.place}</p>
            )}
            {v.transport === "shipping" && v.status === "approved" && <p className="small">{t("reservations.shipAfter")}</p>}
            {v.pickup?.time && (
              <p>
                📦 {t("reservations.pickupFor", { time: when(v.pickup.time) })}
                {v.pickup.place ? ` · 📍 ${v.pickup.place}` : ""}
              </p>
            )}
            {v.message && (
              <div className="book-msg">
                <div className="muted small">{t("reservations.msgFromOwner")}</div>
                <div>{v.message}</div>
              </div>
            )}
            {v.status === "pending" && (
              <button type="button" className="link small" onClick={cancel}>
                {confirm ? t("reservations.confirmCancel") : t("reservations.cancelReq")}
              </button>
            )}
          </>
        )}
      </section>
      {v && (v.status === "done" || v.status === "pickup_requested") && <PickupForm pageId={pageId} req={req} view={v} onDone={setV} />}
      <button type="button" className="link book-back" onClick={onBack}>
        {t("reservations.backToPage")}
      </button>
    </>
  );
}

export function PickupForm({ pageId, req, view, onDone }: { pageId: string; req: { id: string; key: string }; view: CustomerView; onDone: (v: CustomerView) => void }) {
  const { t } = useT();
  const [times, setTimes] = useState<string[]>([""]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dup, setDup] = useState(false);
  async function send() {
    setErr("");
    setDup(false);
    setBusy(true);
    try {
      onDone(await publicPost<CustomerView>(`/api/book/${pageId}/req/${req.id}/pickup`, { k: req.key, times: times.map(toIso).filter(Boolean), tz: tz(), note }));
      setTimes([""]);
      setNote("");
    } catch (e) {
      const d = e instanceof ApiError ? (e.data as any) : null;
      if (d?.code === "duplicate") setDup(true);
      else setErr(errText(t, e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="book-card" aria-labelledby="pk-h">
      <h2 id="pk-h" className="book-h2">{t("reservations.pickupTitle")}</h2>
      {view.transport === "meetup" && <p className="book-note small">{t("reservations.meetNote")}</p>}
      <div className="book-form">
        <TimesInput label={`${t("reservations.fTimesPickup")} *`} value={times} onChange={setTimes} />
        <label className="book-field">
          <span>{t("reservations.pickupNote")}</span>
          <textarea rows={2} value={note} maxLength={TEXT_MAX.notes} onChange={(e) => setNote(e.target.value)} />
        </label>
        {err && <p className="error small" role="alert">{err}</p>}
        {dup && <DupBox pageId={pageId} dup={{ existing: req.id, emailed: false }} pickup />}
        <button type="button" className="btn primary" disabled={busy} onClick={send}>
          {busy ? t("reservations.sending") : t("reservations.pickupSend")}
        </button>
      </div>
    </section>
  );
}
