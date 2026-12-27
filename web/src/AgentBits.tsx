// 🧠 Agents Phase 1 (26 Dec 2026): the bits of the 🤖 Agents page that only agents have —
// the goal + tool ticks in the editor, the ✋ approvals card and each agent's Activity log with ↩️ Undo.
// The Worker checks every rule again (src/agentCore.ts, worker/agents.ts).
import { useEffect, useState } from "react";
import { api } from "./api";
import { useT, type TKey } from "./i18n";
import { AGENT_LIMITS, AGENT_TOOL_GROUPS, AGENT_TRIGGERS, type AgentApproval, type AgentLogEntry, type AgentToolGroup, type AgentTrigger } from "./agentCore";

export interface AgentDraft {
  tools: AgentToolGroup[];
  auto_send: boolean;
  webhook_saved: string; // masked, as the Worker sent it ("" = none)
  webhook_url: string; // what the user typed now ("" = keep the saved one)
  webhook_clear: boolean;
  watch_url: string;
  triggers: AgentTrigger[]; // ⚡ Phase 2: "Wake me when…"
  events_only: boolean; // no schedule, only events
}

export const emptyAgentDraft = (): AgentDraft => ({ tools: ["tasks", "calendar"], auto_send: false, webhook_saved: "", webhook_url: "", webhook_clear: false, watch_url: "", triggers: [], events_only: false });

/** Which tool a trigger needs to make sense (the Worker checks page_change → watch and reservation → reservations). */
export const TRIGGER_NEEDS: Partial<Record<AgentTrigger, AgentToolGroup>> = { page_change: "watch", reservation: "reservations" };

/** What the Worker gets for the agent part of a save. The full webhook link is only sent when it was typed. */
export function agentBody(a: AgentDraft): Record<string, unknown> {
  const triggers = a.triggers.filter((tr) => !TRIGGER_NEEDS[tr] || a.tools.includes(TRIGGER_NEEDS[tr]!));
  const out: Record<string, unknown> = { tools: a.tools, auto_send: a.auto_send, watch_url: a.tools.includes("watch") ? a.watch_url.trim() : "", triggers, events_only: a.events_only && triggers.length > 0 };
  if (a.webhook_url.trim()) out.webhook_url = a.webhook_url.trim();
  else if (a.webhook_clear || !a.tools.includes("webhook")) out.webhook_url = null;
  return out;
}

export function AgentFields({ value, set }: { value: AgentDraft; set: (p: Partial<AgentDraft>) => void }) {
  const { t } = useT();
  const toggle = (id: AgentToolGroup, on: boolean) => set({ tools: on ? AGENT_TOOL_GROUPS.map((g) => g.id).filter((g) => g === id || value.tools.includes(g)) : value.tools.filter((x) => x !== id) });
  const group = (side: "rosen" | "outside") => (
    <fieldset className="agent-tools">
      <legend className="muted small">{side === "rosen" ? t("agents.rosenSide") : t("agents.outside")}</legend>
      {AGENT_TOOL_GROUPS.filter((g) => g.side === side).map((g) => (
        <label key={g.id} className="auto-check">
          <input type="checkbox" checked={value.tools.includes(g.id)} onChange={(e) => toggle(g.id, e.target.checked)} /> {t(`agents.tool_${g.id}` as TKey)}
        </label>
      ))}
    </fieldset>
  );
  return (
    <div className="auto-field">
      {t("agents.toolsLabel")}
      {group("rosen")}
      {group("outside")}
      <span className="muted small">{t("agents.never")}</span>
      {value.tools.includes("webhook") && (
        <label className="auto-field">
          {t("agents.webhookLabel")}
          {value.webhook_saved && !value.webhook_clear && (
            <span className="muted small">
              {t("agents.webhookSaved", { url: value.webhook_saved })}{" "}
              <button type="button" className="link small" onClick={() => set({ webhook_clear: true, webhook_url: "" })}>{t("agents.webhookClear")}</button>
            </span>
          )}
          <input type="url" inputMode="url" value={value.webhook_url} maxLength={500} placeholder={t("agents.webhookPh")} onChange={(e) => set({ webhook_url: e.target.value })} />
        </label>
      )}
      {value.tools.includes("watch") && (
        <label className="auto-field">
          {t("agents.watchLabel")}
          <input type="url" inputMode="url" value={value.watch_url} maxLength={500} placeholder={t("agents.watchPh")} onChange={(e) => set({ watch_url: e.target.value })} />
        </label>
      )}
      <TriggerFields value={value} set={set} />
      {(value.tools.includes("email") || value.tools.includes("webhook")) && (
        <label className="auto-check">
          <input type="checkbox" checked={value.auto_send} onChange={(e) => set({ auto_send: e.target.checked })} />
          <span>
            {t("agents.autoSendLabel")}
            <span className="muted small auto-hint">{t("agents.autoSendHint")}</span>
          </span>
        </label>
      )}
    </div>
  );
}

/** ⚡ "Wake me when…": events that make the agent run straight away (besides, or instead of, its schedule). */
export function TriggerFields({ value, set }: { value: AgentDraft; set: (p: Partial<AgentDraft>) => void }) {
  const { t } = useT();
  const toggle = (id: AgentTrigger, on: boolean) => set({ triggers: on ? AGENT_TRIGGERS.filter((x) => x === id || value.triggers.includes(x)) : value.triggers.filter((x) => x !== id) });
  return (
    <fieldset className="agent-tools agent-triggers">
      <legend className="muted small">{t("agents.wakeLabel")}</legend>
      {AGENT_TRIGGERS.map((id) => {
        const need = TRIGGER_NEEDS[id];
        const off = !!need && !value.tools.includes(need);
        return (
          <label key={id} className="auto-check">
            <input type="checkbox" disabled={off} checked={!off && value.triggers.includes(id)} onChange={(e) => toggle(id, e.target.checked)} />{" "}
            <span>
              {t(`agents.trig_${id}` as TKey)}
              {off && <span className="muted small auto-hint">{t(id === "page_change" ? "agents.trigNeedsWatch" : "agents.trigNeedsResv")}</span>}
              {id === "telegram" && value.triggers.includes("telegram") && <span className="muted small auto-hint">{t("agents.trigTelegramHint")}</span>}
            </span>
          </label>
        );
      })}
      {value.triggers.length > 0 && (
        <label className="auto-check">
          <input type="checkbox" checked={value.events_only} onChange={(e) => set({ events_only: e.target.checked })} /> <span>{t("agents.eventsOnly")}</span>
        </label>
      )}
      <span className="muted small">{t("agents.wakeHint", { min: Math.round(AGENT_LIMITS.eventCooldownSeconds / 60), n: AGENT_LIMITS.eventRunsPerAgentPerDay })}</span>
    </fieldset>
  );
}

/** ✋ Things agents want to send that wait for the owner's tap (also offered on Telegram). */
export function ApprovalsCard({ pro, refreshKey }: { pro: boolean; refreshKey: number }) {
  const { t, locale } = useT();
  const [items, setItems] = useState<AgentApproval[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  useEffect(() => {
    api<{ approvals: AgentApproval[] }>("/api/agents/approvals").then((r) => setItems(r.approvals || []), () => setItems([]));
  }, [refreshKey]);
  if (!items.length) return null;
  const decide = async (a: AgentApproval, approve: boolean) => {
    setBusy(a.id);
    try {
      const r = await api<{ text?: string }>(`/api/agents/approvals/${a.id}`, { method: "POST", body: JSON.stringify({ approve }) });
      setNotes((n) => ({ ...n, [a.id]: r.text || (approve ? t("agents.approvedNote") : t("agents.skippedNote")) }));
    } catch (e: any) {
      setNotes((n) => ({ ...n, [a.id]: String(e?.message || "") }));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="memory-card agent-approvals" role="region" aria-label={t("agents.approvalsTitle")}>
      <div className="section-label">{t("agents.approvalsTitle")}</div>
      <ul className="auto-list">
        {items.map((a) => (
          <li key={a.id} className="agent-approval">
            <div className="small"><strong>🧠 {a.agent_title}</strong></div>
            <pre className="agent-preview small">{a.preview}</pre>
            <div className="muted small">{t("agents.expires", { when: new Date(a.expires_at).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }) })}</div>
            {notes[a.id] ? (
              <p className="small" role="status">{notes[a.id]}</p>
            ) : (
              <div className="auto-actions">
                <button type="button" className="btn primary" disabled={!pro || busy === a.id} onClick={() => decide(a, true)}>{t("agents.approve")}</button>
                <button type="button" className="btn" disabled={busy === a.id} onClick={() => decide(a, false)}>{t("agents.skip")}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One agent's recent runs: what it did, each action ✅/⚠️, and ↩️ Undo for the Rosen-side ones (7 days, once). */
export function AgentActivity({ agentId }: { agentId: string }) {
  const { t, locale } = useT();
  const [log, setLog] = useState<AgentLogEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const load = () => api<{ log: AgentLogEntry[] }>(`/api/agents/${agentId}/log`).then((r) => setLog(r.log || []), () => setFailed(true));
  useEffect(() => {
    load();
  }, [agentId]);
  const undo = async (e: AgentLogEntry) => {
    setBusy(e.id);
    try {
      await api(`/api/agents/${agentId}/undo/${e.id}`, { method: "POST", body: "{}" });
      setNotes((n) => ({ ...n, [e.id]: t("agents.undone") }));
      setLog((l) => (l ? l.map((x) => (x.id === e.id ? { ...x, undoable: false, undone: true } : x)) : l));
    } catch (err: any) {
      setNotes((n) => ({ ...n, [e.id]: String(err?.message || "") || t("agents.undoFailed") }));
    } finally {
      setBusy("");
    }
  };
  if (failed) return <p className="muted small">{t("agents.activityFailed")}</p>;
  if (!log) return <div className="skeleton" />;
  if (!log.length) return <p className="muted small">{t("agents.activityEmpty")}</p>;
  return (
    <ol className="agent-log">
      {log.map((e) => (
        <li key={e.id} className="agent-log-item">
          <div className="muted small">{new Date(e.at).toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
          {e.summary && <div className="small">{e.summary}</div>}
          {e.actions.length > 0 && (
            <ul className="agent-actions small">
              {e.actions.map((a, i) => (
                <li key={i}>{a.ok || /^[✅✋↩❌⚠]/u.test(a.text) ? a.text : `⚠️ ${a.text}`}</li>
              ))}
            </ul>
          )}
          {e.undone && !notes[e.id] && <div className="muted small">{t("agents.undone")}</div>}
          {notes[e.id] && <div className="small" role="status">{notes[e.id]}</div>}
          {e.undoable && !notes[e.id] && (
            <button type="button" className="link small" disabled={busy === e.id} onClick={() => undo(e)}>{busy === e.id ? t("agents.undoing") : t("agents.undo")}</button>
          )}
        </li>
      ))}
    </ol>
  );
}

export const AGENT_GOAL_MAX = AGENT_LIMITS.goal;
