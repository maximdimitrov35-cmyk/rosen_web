// 4.3w Rosen Pro — 🤖 Automations "📧 Also email me the result" (12 Dec 2026).
//
// After a successful run (the result is already in the chat), Rosen can also email the result to the
// account's sign-in email through the same Gmail SMTP sender as the sign-in codes (worker/mail.ts).
// Gmail allows ~500 sends a day for the whole app and the sign-in codes share that, so two caps:
//   • per user:  AUTOMATION_LIMITS.emailsPerUserPerDay (6, the same as the run limit), user's local day,
//                counted on users/{uid}.auto_mail_day / auto_mails (written in the same commit as auto_runs);
//   • whole app: AUTOMATION_LIMITS.emailsPerDayTotal (300, UTC day) in automation_mail/daily_YYYY-MM-DD.sent,
//                which leaves ~200 a day for sign-in / reset codes.
// A failed email never fails the run: the job just gets last_email_status = "failed".
import { Firestore, toFields, type Env } from "./firestore";
import { sendMailHtml } from "./mail";
import { AUTOMATION_LIMITS as L, type Automation, type BLang } from "../src/automations";
import type { Source } from "./search";

export const DEFAULT_APP_URL = "https://app.rosen-ai.workers.dev";
export const MAIL_COUNTER = "automation_mail";
export const mailDay = (now: number) => new Date(now).toISOString().slice(0, 10); // UTC, like Gmail's quota
export const mailCounterPath = (day: string) => `${MAIL_COUNTER}/daily_${day}`;

/** Last email outcome saved on the job (null = "Also email me" is off). */
export type MailStatus = "sent" | "failed" | "cap_user" | "cap_global" | "no_email";

const S = {
  subject: { en: "Rosen — {title}", bg: "Rosen — {title}", fr: "Rosen — {title}", ru: "Rosen — {title}" },
  open: { en: "Open Rosen", bg: "Отвори Rosen", fr: "Ouvrir Rosen", ru: "Открыть Rosen" },
  sources: { en: "Sources", bg: "Източници", fr: "Sources", ru: "Источники" },
  footer: {
    en: "You're getting this because 'Also email me' is on for this automation in Rosen → Automations. Turn it off there.",
    bg: "Получаваш това, защото „Изпрати ми резултата и по имейл“ е включено за тази автоматизация в Rosen → Автоматизации. Можеш да го изключиш там.",
    fr: "Tu reçois ceci parce que « M'envoyer aussi le résultat par e-mail » est activé pour cette automatisation dans Rosen → Automatisations. Tu peux le désactiver là-bas.",
    ru: "Ты получаешь это письмо, потому что для этой автоматизации включено «Присылать результат и на почту» в Rosen → Автоматизации. Отключить можно там.",
  },
} as const;
const s = (lang: BLang, k: keyof typeof S, vars: Record<string, string> = {}) =>
  (S[k][lang] || S[k].en).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");

const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const safeUrl = (u: string) => (/^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "");

/** Inline Markdown (already HTML-escaped text): **bold**, *italic*, `code`, [text](https://…). */
function inline(x: string): string {
  return x
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)"'<>]{1,500})\)/g, (_, t, u) => `<a href="${u}">${t}</a>`)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

/** Simple Markdown → HTML for an email: headings, lists, paragraphs, line breaks. Everything is escaped first. */
export function mdToHtml(md: string): string {
  const lines = String(md || "").replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p style="margin:0 0 12px">${para.join("<br>")}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/);
    if (!line.trim()) {
      flushPara();
      closeList();
    } else if (h) {
      flushPara();
      closeList();
      const size = h[1].length <= 2 ? 20 : 17;
      out.push(`<h3 style="margin:16px 0 8px;font-size:${size}px">${inline(esc(h[2]))}</h3>`);
    } else if (ul || ol) {
      flushPara();
      const want = ul ? "ul" : "ol";
      if (list !== want) {
        closeList();
        out.push(`<${want} style="margin:0 0 12px;padding-left:22px">`);
        list = want;
      }
      out.push(`<li>${inline(esc((ul || ol)![1]))}</li>`);
    } else {
      closeList();
      para.push(inline(esc(line)));
    }
  }
  flushPara();
  closeList();
  return out.join("\n");
}

/** Markdown → readable plain text (drops ** and # markers, keeps lists and links as "text (url)"). */
export function mdToText(md: string): string {
  return String(md || "")
    .replace(/\r/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function appUrl(env: Env): string {
  const u = String(env.APP_URL || "").trim().replace(/\/+$/, "");
  return safeUrl(u) || DEFAULT_APP_URL;
}

/** Subject + text + HTML for one automation result, in the user's saved language. No images, no scripts. */
export function buildAutomationEmail(o: { title: string; content: string; sources?: Source[]; lang: BLang; url: string }) {
  const title = String(o.title || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "🤖";
  const subject = s(o.lang, "subject", { title });
  const sources = (o.sources || []).map((x) => ({ url: safeUrl(String(x.url || "")), title: String(x.title || x.url || "") })).filter((x) => x.url).slice(0, 8);
  const footer = s(o.lang, "footer");
  const text =
    `${title}\n\n${mdToText(o.content)}\n\n` +
    (sources.length ? `${s(o.lang, "sources")}:\n${sources.map((x) => `- ${x.title}: ${x.url}`).join("\n")}\n\n` : "") +
    `—\n${footer}\n${s(o.lang, "open")}: ${o.url}\n`;
  const html =
    `<!doctype html><html lang="${o.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(subject)}</title></head>` +
    `<body style="margin:0;padding:0;background:#f4f4f7">` +
    `<div style="max-width:600px;margin:0 auto;padding:20px;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d1d24;background:#ffffff">` +
    `<h2 style="margin:0 0 14px;font-size:20px">${esc(title)}</h2>` +
    mdToHtml(o.content) +
    (sources.length
      ? `<p style="margin:16px 0 6px"><strong>${esc(s(o.lang, "sources"))}</strong></p><ul style="margin:0 0 12px;padding-left:22px">` +
        sources.map((x) => `<li><a href="${esc(x.url)}">${esc(x.title.slice(0, 120))}</a></li>`).join("") +
        "</ul>"
      : "") +
    `<hr style="border:none;border-top:1px solid #ddd;margin:20px 0 12px">` +
    `<p style="margin:0 0 8px;font-size:13px;color:#666">${esc(footer)}</p>` +
    `<p style="margin:0;font-size:13px"><a href="${esc(o.url)}">${esc(s(o.lang, "open"))}</a> · <span style="color:#666">${esc(o.url)}</span></p>` +
    `</div></body></html>`;
  return { subject, text, html };
}

/** Per-tick / per-request counters. The cron sums them into ONE stats bump at the end of a tick. */
export interface Meter {
  runs: number;
  emails: number;
  tokens: number;
  globalSent?: number; // today's app-wide automation email count, read at most once per tick
  apps?: number; // 📨 results delivered to Discord / Telegram (worker/messaging.ts)
  appCalls?: number; // 📨 Discord/Telegram requests made so far this tick (capped by MSG_LIMITS.callsPerTick)
}
export const newMeter = (): Meter => ({ runs: 0, emails: 0, tokens: 0 });

export interface MailResult {
  status: MailStatus | null;
  userFields: Record<string, any>; // merged into the users/{uid} write (auto_mail_day / auto_mails)
  writes: any[]; // the app-wide counter write, rides in the run's final commit
}

/**
 * Sends the result email when "Also email me" is on and both caps allow it. Never throws.
 * `account` is the users/{uid} data read at the start of the run; `day` is the user's local day (same as auto_day).
 */
export async function emailResult(
  db: Firestore,
  env: Env,
  o: { job: Automation; to: string; content: string; sources: Source[]; lang: BLang; day: string; account: Record<string, any> | undefined; now: number; meter: Meter },
): Promise<MailResult> {
  const none: MailResult = { status: null, userFields: {}, writes: [] };
  if (!o.job.email_result) return none;
  const to = String(o.to || "").trim().toLowerCase();
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(to)) return { ...none, status: "no_email" };
  const mine = o.account?.auto_mail_day === o.day ? Number(o.account?.auto_mails || 0) : 0;
  if (mine >= L.emailsPerUserPerDay) return { ...none, status: "cap_user" };
  const gday = mailDay(o.now);
  if (o.meter.globalSent === undefined) {
    try {
      const doc = await db.get(mailCounterPath(gday), ["sent"]);
      o.meter.globalSent = Number(doc?.data?.sent || 0);
    } catch {
      return { ...none, status: "failed" }; // can't check the cap → don't risk it
    }
  }
  if (o.meter.globalSent >= L.emailsPerDayTotal) return { ...none, status: "cap_global" };
  const mail = buildAutomationEmail({ title: o.job.title, content: o.content, sources: o.sources, lang: o.lang, url: appUrl(env) });
  try {
    await sendMailHtml(env, to, mail.subject, mail.text, mail.html);
  } catch (err) {
    console.error("Automation email failed", o.job.id, String(err).slice(0, 120));
    return { ...none, status: "failed" };
  }
  o.meter.emails++;
  o.meter.globalSent++;
  return {
    status: "sent",
    userFields: { auto_mail_day: o.day, auto_mails: mine + 1 },
    writes: [
      {
        // increment (not a read-modify-write), so a cron tick and a ▶️ Run now at the same moment both count
        update: { name: db.docName(mailCounterPath(gday)), fields: toFields({ day: gday }) },
        updateMask: { fieldPaths: ["day"] },
        updateTransforms: [{ fieldPath: "sent", increment: { integerValue: "1" } }],
      },
    ],
  };
}
