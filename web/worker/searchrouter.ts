// 12 Dec 2026: automatic web search, second opinion.
// worker/detect.ts catches the obvious questions instantly. When it says no (and shouldAskRouter says the message
// is worth checking), this asks a small, fast Groq model one question: does this need the web? SEARCH or NO.
//
// Model: qwen/qwen3.8-27b in instruct mode (reasoning_effort "none"). On Groq's free plan it has its own allowance,
// separate from gpt-oss-120b / gpt-oss-20b (Groq docs, 12 Dec 2026: 30 requests/min, 1,000 requests/day,
// 8K tokens/min, 200K tokens/day). llama-3.1-8b-instant is Enterprise-only on Groq now, so it can't be used.
// Optional Cloudflare text variables: SEARCH_ROUTER_MODEL (another model id) and SEARCH_ROUTER=off (turns it off).
//
// It never blocks chat: a timeout, a 429, an error or an odd answer all mean "no search".
import type { Env } from "./firestore";
import { count, groqTokens } from "./statsAdmin";
import { AllFailed, byId, chainFor, completeText } from "./ai"; // 🔀 provider mix

export const ROUTER_MODEL = "qwen/qwen3.8-27b";
export const ROUTER_TIMEOUT_MS = 1500;

/** After a 429 this Worker instance stops asking for a while (Groq says how long; capped at an hour). */
let pausedUntil = 0;
export function _resetRouterForTests() {
  pausedUntil = 0;
}

function today(): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "America/New_York" }).format(new Date());
}

export function routerPrompt(): string {
  return (
    "You decide whether a chat message needs a live web search before it can be answered well. " +
    "Reply with exactly one word: SEARCH or NO.\n" +
    "SEARCH only when the answer depends on current or recent information: news and events, sports results, prices, " +
    "product or game releases and release dates, whether something is out or announced, who currently holds a job or title, " +
    "live facts that change, or anything that may have changed since 2024.\n" +
    "NO for general knowledge, definitions, history, science, homework or study explanations, maths, coding, writing help, " +
    "advice, opinions, jokes, small talk, and anything about the user's own life, schedule, tasks or notes.\n" +
    "The message may be in English, Bulgarian, French or Russian. Today is " +
    today() +
    "."
  );
}

/**
 * true = search the web for this message. `lastReply` is Rosen's previous answer (for follow-ups like
 * "and when does it come out?"); only its first 300 characters are sent.
 */
export async function askSearchRouter(
  env: Env,
  message: string,
  lastReply = "",
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (String(env.SEARCH_ROUTER || "").toLowerCase() === "off" || (!env.GROQ_API_KEY && !env.GOOGLE_API_KEY)) return false;
  if (Date.now() < pausedUntil) return false;
  const context = lastReply.trim() ? `Rosen's previous reply (for context): ${lastReply.trim().slice(0, 300)}\n\n` : "";
  // 🔀 Provider mix: Gemma 4 → Flash-Lite → Groq Qwen3 (worker/ai.ts), all inside the same 1.5 s budget.
  // SEARCH_ROUTER_MODEL (optional text variable) still puts one specific model id first.
  const custom = String(env.SEARCH_ROUTER_MODEL || "").trim();
  const chain = chainFor("router");
  const first = custom ? byId(custom) : undefined;
  const ordered = first ? [first, ...chain.filter((x) => x.key !== first.key)] : chain;
  try {
    const r = await completeText(
      env,
      ordered,
      [
        { role: "system", content: routerPrompt() },
        { role: "user", content: `${context}Message: ${message.slice(0, 600)}` },
      ],
      { temperature: 0, maxTokens: 16, timeoutMs: ROUTER_TIMEOUT_MS },
      fetcher,
    );
    const yes = /^\W*search\b/i.test(r.text);
    const tokens = r.model.provider === "groq" ? groqTokens(r.data) : 0;
    void count(env, { router_calls: 1, router_tokens: tokens, ...(yes ? { router_searches: 1 } : {}) }); // 📊
    return yes;
  } catch (err) {
    if (err instanceof AllFailed && err.status === 429) pausedUntil = Date.now() + 60_000;
    return false;
  }
}
