// 🔀 AI provider mix (19 Dec 2026, Max: "Build it with Groq as overflow").
// Groq's free plan was cut on 14 Dec 2026 to ~10 requests/min and ~100 requests/day per model (org-wide), so
// Google's Gemini API (same GOOGLE_API_KEY that already reads PDFs) is now the main provider and Groq is the overflow.
//
// Every AI task has an ordered chain of models. A request falls through to the next model on a 429, a 5xx, a
// timeout, a network error, an empty reply, or when Rosen's own meter says the model's (approximate) daily
// allowance is used up. Only when every model fails does the user see an error.
//
//   chat (normal)   gemini-3.5-flash-lite → gemini-3.1-flash-lite → groq openai/gpt-oss-120b
//   chat (hard)     groq openai/gpt-oss-120b → gemini-3.5-flash-lite → gemini-3.1-flash-lite   (maths / code / long)
//   vision          groq qwen/qwen3.8-27b → gemini-3.1-flash-lite → gemini-3.5-flash-lite
//   background      gemma-4-26b-a4b-it → gemma-4-31b-it → gemini-3.1-flash-lite → groq openai/gpt-oss-20b
//   transcription   Workers AI @cf/openai/whisper-large-v3-turbo → groq whisper-large-v3 / -turbo (alternating)
//
// Model IDs checked on 20 Dec 2026 against ai.google.dev/gemini-api/docs/models, ai.google.dev/gemma/docs/core/
// gemma_on_gemini_api and developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo. Daily limits below
// are APPROXIMATE (third-party snapshots of the free tiers; Google and Groq don't guarantee them).
//
// Meter: one Firestore increment per AI call on stats/ai_pt_<Pacific day> (Google + Groq reset at midnight
// Pacific) or stats/ai_utc_<UTC day> (Workers AI resets at 00:00 UTC). Each Worker isolate re-reads those two
// docs at most every 5 minutes to skip models that are (nearly) used up.
import { Firestore, type Env } from "./firestore";
import { keepAlive } from "./statsAdmin";

export type Provider = "gemini" | "groq" | "cf";
export type Task = "chat" | "chat_hard" | "vision" | "background" | "router" | "search_google";
export type Override = "auto" | "gemini" | "groq";
export const OVERRIDES: Override[] = ["auto", "gemini", "groq"];
export const OVERRIDE_FIELD = "ai_override"; // users/{uid} — honoured for admins only

export interface ModelInfo {
  key: string; // Firestore-safe counter name
  id: string; // the provider's model id
  provider: Provider;
  limit: number; // approximate free allowance per day (requests, or audio seconds for cf_whisper)
  unit: "requests" | "seconds";
  reset: "pt" | "utc";
  label: string;
}

const m = (key: string, id: string, provider: Provider, limit: number, label: string, unit: ModelInfo["unit"] = "requests", reset: ModelInfo["reset"] = "pt"): ModelInfo => ({
  key,
  id,
  provider,
  limit,
  unit,
  reset,
  label,
});

export const MODELS = {
  flash35: m("gemini_flash_lite_35", "gemini-3.5-flash-lite", "gemini", 500, "Gemini 3.5 Flash-Lite"),
  flash31: m("gemini_flash_lite_31", "gemini-3.1-flash-lite", "gemini", 500, "Gemini 3.1 Flash-Lite"),
  gemma26: m("gemma_4_26b", "gemma-4-26b-a4b-it", "gemini", 14_400, "Gemma 4 26B A4B"),
  gemma31: m("gemma_4_31b", "gemma-4-31b-it", "gemini", 14_400, "Gemma 4 31B"),
  groq120: m("groq_gpt_oss_120b", "openai/gpt-oss-120b", "groq", 100, "Groq gpt-oss-120b"),
  groq20: m("groq_gpt_oss_20b", "openai/gpt-oss-20b", "groq", 100, "Groq gpt-oss-20b"),
  qwen: m("groq_qwen3", "qwen/qwen3.8-27b", "groq", 100, "Groq Qwen3"),
  whisper: m("groq_whisper_v3", "whisper-large-v3", "groq", 100, "Groq Whisper v3"),
  whisperTurbo: m("groq_whisper_v3_turbo", "whisper-large-v3-turbo", "groq", 100, "Groq Whisper v3 Turbo"),
  // ~200 audio minutes a day (10,000 free neurons ÷ 46.63 per audio minute, shared with Flux images) — metered in seconds.
  cfWhisper: m("cf_whisper_seconds", "@cf/openai/whisper-large-v3-turbo", "cf", 12_000, "Workers AI Whisper Turbo", "seconds", "utc"),
} as const satisfies Record<string, ModelInfo>;
export const ALL_MODELS: ModelInfo[] = Object.values(MODELS);
export const byId = (id: string): ModelInfo | undefined => ALL_MODELS.find((x) => x.id === id);

/** Skip a model once Rosen's meter says it has used this share of its approximate daily allowance. */
export const BUDGET_SHARE = 0.97;

export function chainFor(task: Task, override: Override = "auto"): ModelInfo[] {
  const M = MODELS;
  const google = (list: ModelInfo[]) => list.filter((x) => x.provider === "gemini");
  const groq = (list: ModelInfo[]) => list.filter((x) => x.provider === "groq");
  const base: Record<Task, ModelInfo[]> = {
    chat: [M.flash35, M.flash31, M.groq120],
    chat_hard: [M.groq120, M.flash35, M.flash31],
    vision: [M.qwen, M.flash31, M.flash35],
    background: [M.gemma26, M.gemma31, M.flash31, M.groq20],
    router: [M.gemma26, M.flash31, M.qwen],
    search_google: [M.flash31, M.flash35],
  };
  const list = base[task];
  if (override === "gemini" && (task === "chat" || task === "chat_hard" || task === "vision")) return google(base.chat.concat(list)).filter(uniq());
  if (override === "groq" && (task === "chat" || task === "chat_hard")) return [M.groq120];
  if (override === "groq" && task === "vision") return groq(list);
  return list;
}
function uniq() {
  const seen = new Set<string>();
  return (x: ModelInfo) => (seen.has(x.key) ? false : (seen.add(x.key), true));
}

// ------------------------------------------------------------------ "hard" messages (no AI call)

const CODE_RE =
  /```|`[^`\n]{2,}\(`?|Traceback \(most recent call last\)|\bat \S+ \(\S+:\d+:\d+\)|\b(?:SyntaxError|TypeError|ReferenceError|NullPointerException|IndexError|KeyError|segmentation fault)\b|\b(?:def|function|const|var|let)\s+\w+\s*[=(]|#include\s*<|console\.log\(|System\.out\.print|\bprint\(|<\/?(?:div|span|html|script|body)\b|\bSELECT\b[\s\S]{1,80}\bFROM\b|=>\s*[{(]|[{};]\s*\n\s*[}\w]/;
const CODE_WORDS =
  /\b(?:code|coding|debug|debugging|bug|python|javascript|typescript|java|c\+\+|c#|html|css|sql|regex|algorithm|compile|compiler|function|recursion|api endpoint|stack trace|programming|script)\b|\b(?:код|програм\w*|функци\w*|алгоритъм|алгоритм\w*)|\b(?:programme|programmer|fonction)\b/i;
const MATH_RE =
  /[∫∑∏√π≤≥≠±∞∂∆θ]|\d\s*[+*×÷^=]\s*\(?-?\d|\b\d*[a-z]\s*\^\s*\d|\b[a-z]\s*[=<>]\s*-?\d|\b\d+[a-z]\s*[+\-=]\s*\d|\b(?:sin|cos|tan|log|ln|sqrt|lim)\s*\(|\\(?:frac|int|sum|sqrt)\b/i;
const MATH_WORDS =
  /\b(?:solve|equation|equations|integral|integrate|derivative|differentiate|prove|proof|calculate|factori[sz]e|simplify|quadratic|polynomial|theorem|probability|matrix|matrices|logarithm|trigonometry|geometry proof|inequality|calculus|algebra)\b|\b(?:реши|уравнени\w*|производн\w*|интеграл\w*|докажи|докажете|вероятност\w*|решить|решите|доказать|résou\w*|équation\w*|dérivée|intégrale|démontre\w*|probabilité)/i;
const LONG_WORDS = /\b(?:step[- ]by[- ]step|explain (?:in detail|why)|prove that|derive)\b|стъпка по стъпка|шаг за шагом|étape par étape/i;
export const HARD_LENGTH = 1500;

/** True for maths, code, a code Canvas, or long reasoning — those go to Groq gpt-oss-120b first. Cheap: regex only. */
export function isHardMessage(text: string, opts: { canvasKind?: string | null } = {}): boolean {
  const t = String(text || "");
  if (opts.canvasKind === "code") return true;
  if (t.length > HARD_LENGTH) return true;
  return CODE_RE.test(t) || CODE_WORDS.test(t) || MATH_RE.test(t) || MATH_WORDS.test(t) || LONG_WORDS.test(t);
}

/** "Thanks!" → no AI title needed. Returns a title from the first message, or null when an AI title reads better. */
export function quickTitle(first: string): string | null {
  const t = String(first || "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 48 || /[`{}<>\n]|https?:\/\//.test(t)) return null;
  const words = t.split(" ");
  if (words.length < 2 || words.length > 7) return null;
  const clean = t.replace(/[\s.?!…,;:]+$/u, "").replace(/^["'«“]+|["'»”]+$/gu, "");
  if (clean.length < 4) return null;
  return clean.charAt(0).toLocaleUpperCase() + clean.slice(1);
}

// ------------------------------------------------------------------ days, cooldowns, budgets

export function pacificDay(now = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}
export function utcDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}
/** ms timestamp of the next midnight in America/Los_Angeles. */
export function nextPacificMidnight(now = Date.now()): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now))
    .reduce((a, p) => ((a[p.type] = Number(p.value)), a), {} as Record<string, number>);
  const into = ((parts.hour || 0) * 3600 + (parts.minute || 0) * 60 + (parts.second || 0)) * 1000 + (((now % 1000) + 1000) % 1000);
  return now - into + 86_400_000;
}
export function nextUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}
export const usageDocPath = (reset: "pt" | "utc", day: string) => `stats/ai_${reset}_${day}`;

const cooldown = new Map<string, number>(); // model key → ms until which this isolate skips it
let usage: { at: number; pt: string; utc: string; remote: Record<string, number>; local: Record<string, number> } | null = null;
export const USAGE_REFRESH_MS = 5 * 60_000;

export function _resetAiForTests() {
  cooldown.clear();
  usage = null;
  whisperTurn = 0;
}
export function coolingDown(key: string, now = Date.now()): boolean {
  return (cooldown.get(key) || 0) > now;
}

/** After a 429: a daily-quota message parks the model until its reset; otherwise retry-after / ~60 s. */
export function noteRateLimit(model: ModelInfo, retryAfter: string | null, body: string, now = Date.now()) {
  const daily = /per[ _-]?day|\bRPD\b|PerDay|daily|requests per day/i.test(body);
  let until: number;
  if (daily) until = model.reset === "utc" ? nextUtcMidnight(now) : nextPacificMidnight(now);
  else {
    const header = Number(retryAfter);
    const google = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
    const secs = Number.isFinite(header) && header > 0 ? header : google ? Number(google[1]) : 60;
    until = now + Math.min(3600, Math.max(5, secs)) * 1000;
  }
  cooldown.set(model.key, until);
}
function noteFailure(model: ModelInfo, now = Date.now()) {
  // 5xx / timeout / network: a short pause so the next message doesn't wait on the same broken model.
  cooldown.set(model.key, Math.max(cooldown.get(model.key) || 0, now + 20_000));
}

async function refreshUsage(env: Env, now = Date.now()) {
  const pt = pacificDay(now);
  const utc = utcDay(now);
  if (usage && usage.pt === pt && usage.utc === utc && now - usage.at < USAGE_REFRESH_MS) return;
  const fresh = { at: now, pt, utc, remote: {} as Record<string, number>, local: {} as Record<string, number> };
  usage = fresh; // set first so parallel calls don't all read
  try {
    const db = new Firestore(env);
    const [a, b] = await Promise.all([db.get(usageDocPath("pt", pt)).catch(() => null), db.get(usageDocPath("utc", utc)).catch(() => null)]);
    for (const d of [a, b]) for (const [k, v] of Object.entries(d?.data || {})) if (typeof v === "number") fresh.remote[k] = v;
  } catch {
    /* no meter → no budget skipping, the chain still falls through on 429s */
  }
}
export function usedToday(key: string): number {
  return (usage?.remote[key] || 0) + (usage?.local[key] || 0);
}
export function overBudget(model: ModelInfo): boolean {
  return usedToday(model.key) >= model.limit * BUDGET_SHARE;
}
/** Why a model can't be used right now: "nokey" (not set up), "limit" (cooling down / over its daily share), or null = go. */
export async function blocked(env: Env, model: ModelInfo, now = Date.now()): Promise<"nokey" | "limit" | null> {
  if (model.provider === "gemini" && !env.GOOGLE_API_KEY) return "nokey";
  if (model.provider === "groq" && !env.GROQ_API_KEY) return "nokey";
  if (model.provider === "cf" && !(env as any).AI) return "nokey";
  if (coolingDown(model.key, now)) return "limit";
  await refreshUsage(env, now);
  return overBudget(model) ? "limit" : null;
}
/** Model is worth trying now (not cooling down, not over its daily share, key present). */
export async function available(env: Env, model: ModelInfo, now = Date.now()): Promise<boolean> {
  return (await blocked(env, model, now)) === null;
}

/** One increment on the meter doc (fire-and-forget, never throws). `n` = requests, or audio seconds for cf_whisper. */
export function recordUse(env: Env, model: ModelInfo, n = 1, now = Date.now()): Promise<void> {
  if (!(n > 0)) return Promise.resolve();
  if (usage) usage.local[model.key] = (usage.local[model.key] || 0) + n;
  const day = model.reset === "utc" ? utcDay(now) : pacificDay(now);
  const p = (async () => {
    try {
      const db = new Firestore(env);
      await db.commit([
        {
          update: { name: db.docName(usageDocPath(model.reset, day)), fields: { day: { stringValue: day } } },
          updateMask: { fieldPaths: ["day"] },
          updateTransforms: [{ fieldPath: model.key, increment: { integerValue: String(Math.max(1, Math.round(n))) } }],
        },
      ]);
    } catch {
      /* best effort */
    }
  })();
  keepAlive(p);
  return p;
}

// ------------------------------------------------------------------ admin meter (GET /api/admin/stats)

export interface AiMeterRow {
  key: string;
  label: string;
  provider: Provider;
  used: number;
  limit: number;
  unit: "requests" | "minutes"; // audio seconds are shown as minutes
  resetAt: number; // ms
  resetZone: "America/Los_Angeles" | "UTC";
  cooling: boolean;
}
export async function aiMeter(db: Firestore, now = Date.now()): Promise<AiMeterRow[]> {
  const [a, b] = await Promise.all([db.get(usageDocPath("pt", pacificDay(now))).catch(() => null), db.get(usageDocPath("utc", utcDay(now))).catch(() => null)]);
  return ALL_MODELS.map((x) => {
    const doc = x.reset === "utc" ? b : a;
    const v = doc?.data?.[x.key];
    const used = typeof v === "number" ? v : 0;
    const secs = x.unit === "seconds";
    return {
      key: x.key,
      label: x.label,
      provider: x.provider,
      used: secs ? Math.round(used / 60) : used,
      limit: secs ? Math.round(x.limit / 60) : x.limit,
      unit: secs ? "minutes" : "requests",
      resetAt: x.reset === "utc" ? nextUtcMidnight(now) : nextPacificMidnight(now),
      resetZone: x.reset === "utc" ? "UTC" : "America/Los_Angeles",
      cooling: coolingDown(x.key, now),
    };
  });
}

// ------------------------------------------------------------------ calls

/** Per-model waits for a streamed reply: response headers, then the first real text (thinking models are quiet first). */
export const TIMEOUTS = { headerMs: 12_000, firstTokenMs: 25_000 };
const GROQ_CHAT = "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_OPENAI = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const geminiNative = (id: string) => `https://generativelanguage.googleapis.com/v1beta/models/${id}:generateContent`;

type Msg = { role: string; content: unknown };

/** Body for an OpenAI-style chat call. Groq-only options are dropped / renamed for Gemini. */
export function chatBody(model: ModelInfo, messages: Msg[], extra: Record<string, unknown>, stream: boolean): Record<string, unknown> {
  const e = { ...extra };
  if (model.provider === "gemini") {
    const max = e.max_completion_tokens ?? e.max_tokens;
    delete e.max_completion_tokens;
    delete e.reasoning_effort;
    delete e.include_reasoning;
    delete e.tools;
    delete e.tool_choice;
    if (max != null) e.max_tokens = max;
    // Thinking can't be turned off on Gemini 3; "low" is documented for 3.1 Flash-Lite. 3.5 keeps its default.
    if (model.id === "gemini-3.1-flash-lite") e.reasoning_effort = "low";
  }
  return { model: model.id, messages, ...(stream ? { stream: true, stream_options: { include_usage: true } } : { stream: false }), ...e };
}

function headersFor(env: Env, model: ModelInfo): Record<string, string> {
  const key = model.provider === "gemini" ? env.GOOGLE_API_KEY : env.GROQ_API_KEY;
  return { authorization: `Bearer ${key || ""}`, "content-type": "application/json" };
}

export interface StreamPick {
  model: ModelInfo;
  body: ReadableStream<Uint8Array>;
  tried: string[];
}
export class AllFailed extends Error {
  constructor(public status: number, public tried: string[]) {
    super(`all AI providers failed (${tried.join(", ")})`);
  }
}

/**
 * Opens a streamed chat reply on the first model in `chain` that answers. A model only "wins" once its stream has
 * produced real text (so an empty or blocked Gemini stream still falls through to the next one). The returned
 * body replays the bytes already read and then the rest of the stream (OpenAI-style SSE either way).
 */
export async function openChatStream(env: Env, chain: ModelInfo[], messages: Msg[], extra: Record<string, unknown> = {}, fetcher: typeof fetch = fetch): Promise<StreamPick> {
  const tried: string[] = [];
  let saw429 = false;
  for (const model of chain) {
    const why = await blocked(env, model);
    if (why) {
      tried.push(`${model.id}: ${why === "limit" ? "at limit" : "not set up"}`);
      if (why === "limit") saw429 = true;
      continue;
    }
    const ctl = new AbortController();
    let timer = setTimeout(() => ctl.abort(), TIMEOUTS.headerMs);
    try {
      const res = await fetcher(model.provider === "gemini" ? GEMINI_OPENAI : GROQ_CHAT, {
        method: "POST",
        headers: headersFor(env, model),
        body: JSON.stringify(chatBody(model, messages, extra, true)),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => "");
        tried.push(`${model.id}: ${res.status}`);
        if (res.status === 429) {
          saw429 = true;
          noteRateLimit(model, res.headers.get("retry-after"), text);
        } else if (res.status >= 500) noteFailure(model);
        console.error("AI provider error", model.id, res.status, text.replace(/key=[^&\s"]+/gi, "key=…").slice(0, 200));
        clearTimeout(timer);
        continue;
      }
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(), TIMEOUTS.firstTokenMs);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const seen: Uint8Array[] = [];
      let text = "";
      let ended = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          ended = true;
          break;
        }
        seen.push(value);
        text += decoder.decode(value, { stream: true });
        if (hasContent(text)) break;
      }
      clearTimeout(timer);
      if (ended && !hasContent(text)) {
        tried.push(`${model.id}: empty`);
        noteFailure(model);
        continue;
      }
      void recordUse(env, model);
      tried.push(`${model.id}: ok`);
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          for (const v of seen) c.enqueue(v);
          if (ended) c.close();
        },
        async pull(c) {
          if (ended) return;
          try {
            const { done, value } = await reader.read();
            if (done) c.close();
            else c.enqueue(value);
          } catch (err) {
            c.error(err);
          }
        },
        cancel(reason) {
          reader.cancel(reason).catch(() => {});
        },
      });
      return { model, body, tried };
    } catch (err) {
      clearTimeout(timer);
      tried.push(`${model.id}: ${ctl.signal.aborted ? "timeout" : "error"}`);
      noteFailure(model);
      if (!ctl.signal.aborted) console.error("AI provider fetch failed", model.id, String(err).slice(0, 160));
    }
  }
  throw new AllFailed(saw429 ? 429 : 502, tried);
}
function hasContent(sse: string): boolean {
  for (const line of sse.split("\n")) {
    const d = line.trim().replace(/^data:\s*/, "");
    if (!d || d === "[DONE]") continue;
    try {
      if (JSON.parse(d)?.choices?.[0]?.delta?.content) return true;
    } catch {
      /* partial */
    }
  }
  return false;
}

/** Lenient JSON: the whole text, else the first {...} / [...] block inside it (code fences allowed). */
export function parseJsonLoose(text: string): any {
  const t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    /* fall through */
  }
  for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
    const a = t.indexOf(open);
    const b = t.lastIndexOf(close);
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        /* next */
      }
    }
  }
  return null;
}

export interface CompleteOpts {
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number; // whole call, all models
  reasoning?: "low" | "none";
}
export interface CompleteResult {
  text: string;
  model: ModelInfo;
  data: any; // raw provider body (Groq: for token counting)
}

/** Background one-shot text. Google models use the native generateContent API; Groq uses chat completions. */
export async function completeText(env: Env, chain: ModelInfo[], messages: { role: string; content: string }[], opts: CompleteOpts = {}, fetcher: typeof fetch = fetch): Promise<CompleteResult> {
  const tried: string[] = [];
  let saw429 = false;
  const deadline = opts.timeoutMs ? Date.now() + opts.timeoutMs : 0;
  for (const model of chain) {
    if (deadline && Date.now() >= deadline) break;
    const why = await blocked(env, model);
    if (why) {
      tried.push(`${model.id}: ${why === "limit" ? "at limit" : "not set up"}`);
      if (why === "limit") saw429 = true;
      continue;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), deadline ? Math.max(50, deadline - Date.now()) : 30_000);
    try {
      let res: Response;
      if (model.provider === "gemini") {
        const system = messages.filter((x) => x.role === "system").map((x) => x.content).join("\n\n");
        const contents = messages
          .filter((x) => x.role !== "system")
          .map((x) => ({ role: x.role === "assistant" ? "model" : "user", parts: [{ text: String(x.content) }] }));
        const gen: Record<string, unknown> = { temperature: opts.temperature ?? 0.3, maxOutputTokens: opts.maxTokens ?? 800 };
        if (model.id.startsWith("gemma-")) gen.thinkingConfig = { thinkingLevel: "minimal" };
        else if (model.id === "gemini-3.1-flash-lite") gen.thinkingConfig = { thinkingLevel: "minimal" };
        if (opts.json && !model.id.startsWith("gemma-")) gen.responseMimeType = "application/json";
        res = await fetcher(geminiNative(model.id), {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_API_KEY || "" },
          body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents, generationConfig: gen }),
          signal: ctl.signal,
        });
      } else {
        res = await fetcher(GROQ_CHAT, {
          method: "POST",
          headers: headersFor(env, model),
          body: JSON.stringify(
            chatBody(
              model,
              messages,
              {
                temperature: opts.temperature ?? 0.3,
                // gpt-oss reasons first, so its cap is max_completion_tokens; Qwen (router, no reasoning) keeps max_tokens.
                [model.id === MODELS.qwen.id ? "max_tokens" : "max_completion_tokens"]: opts.maxTokens ?? 800,
                reasoning_effort: model.id === MODELS.qwen.id ? "none" : opts.reasoning || "low",
                ...(opts.json ? { response_format: { type: "json_object" } } : {}),
              },
              false,
            ),
          ),
          signal: ctl.signal,
        });
      }
      const raw = await res.text().catch(() => "");
      clearTimeout(timer);
      let data: any = {};
      try {
        data = JSON.parse(raw);
      } catch {
        /* not JSON */
      }
      if (!res.ok) {
        // Groq's json_object mode refuses imperfect JSON but hands back what the model wrote.
        const failed = String(data?.error?.failed_generation || "");
        if (failed) {
          void recordUse(env, model);
          return { text: failed, model, data };
        }
        tried.push(`${model.id}: ${res.status}`);
        if (res.status === 429) {
          saw429 = true;
          noteRateLimit(model, res.headers.get("retry-after"), raw);
        } else if (res.status >= 500) noteFailure(model);
        continue;
      }
      let text = "";
      if (model.provider === "gemini") {
        const parts = (data?.candidates?.[0]?.content?.parts || []) as any[];
        text = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
      } else text = String(data?.choices?.[0]?.message?.content || "").trim();
      void recordUse(env, model);
      if (!text) {
        tried.push(`${model.id}: empty`);
        continue;
      }
      return { text, model, data };
    } catch (err) {
      clearTimeout(timer);
      tried.push(`${model.id}: ${ctl.signal.aborted ? "timeout" : "error"}`);
      if (!ctl.signal.aborted) noteFailure(model);
    }
  }
  throw new AllFailed(saw429 ? 429 : 502, tried);
}

// ------------------------------------------------------------------ transcription

let whisperTurn = 0;
/** Groq order for this request: v3 and v3-turbo take turns going first (each has its own ~100/day). */
export function groqWhisperOrder(): ModelInfo[] {
  whisperTurn = (whisperTurn + 1) % 2;
  return whisperTurn ? [MODELS.whisper, MODELS.whisperTurbo] : [MODELS.whisperTurbo, MODELS.whisper];
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export type TranscribeResult = { text: string; model: ModelInfo } | { error: "busy" | "failed" | "empty"; tried: string[] };

/**
 * Workers AI Whisper turbo first (base64 audio, VAD on), then Groq Whisper. Cloudflare's docs show wav/mp3; if it
 * can't decode the browser's webm/m4a it throws or returns nothing, and Groq takes over.
 */
export async function transcribeAudio(env: Env, audio: ArrayBuffer, type: string, ext: string, fetcher: typeof fetch = fetch): Promise<TranscribeResult> {
  const tried: string[] = [];
  const cf = MODELS.cfWhisper;
  if (await available(env, cf)) {
    try {
      const out = (await (env as any).AI.run(cf.id, { audio: toBase64(audio), vad_filter: true, task: "transcribe" })) as any;
      const text = String(out?.text || "").trim();
      const secs = Number(out?.transcription_info?.duration);
      void recordUse(env, cf, Number.isFinite(secs) && secs > 0 ? Math.ceil(secs) : 10); // unknown length: assume ~10 s
      if (text) return { text, model: cf };
      // Cloudflare heard the file fine and found no words: that's silence, don't spend a Groq request on it.
      if (Number.isFinite(secs) && secs > 0) return { error: "empty", tried: [...tried, `${cf.id}: empty`] };
      tried.push(`${cf.id}: no text`);
    } catch (err) {
      const msg = String(err);
      tried.push(`${cf.id}: error`);
      if (/429|rate|neuron|quota|limit/i.test(msg)) noteRateLimit(cf, null, /neuron|daily|quota/i.test(msg) ? "daily" : "");
      else noteFailure(cf);
      console.error("Workers AI Whisper failed", msg.slice(0, 160));
    }
  } else tried.push(`${cf.id}: skipped`);
  let saw429 = false;
  for (const model of groqWhisperOrder()) {
    const why = await blocked(env, model);
    if (why) {
      tried.push(`${model.id}: ${why === "limit" ? "at limit" : "not set up"}`);
      if (why === "limit") saw429 = true;
      continue;
    }
    const form = new FormData();
    form.append("file", new File([audio], `voice.${ext}`, { type }));
    form.append("model", model.id);
    form.append("temperature", "0");
    form.append("response_format", "json");
    try {
      const res = await fetcher("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { authorization: `Bearer ${env.GROQ_API_KEY}` },
        body: form,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        tried.push(`${model.id}: ${res.status}`);
        if (res.status === 429) {
          saw429 = true;
          noteRateLimit(model, res.headers.get("retry-after"), body);
        } else if (res.status >= 500) noteFailure(model);
        continue;
      }
      void recordUse(env, model);
      const data = (await res.json().catch(() => ({}))) as { text?: string };
      const text = String(data.text || "").trim();
      if (!text) return { error: "empty", tried };
      return { text, model };
    } catch {
      tried.push(`${model.id}: error`);
      noteFailure(model);
    }
  }
  return { error: saw429 ? "busy" : "failed", tried };
}
