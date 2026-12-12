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
  if (String(env.SEARCH_ROUTER || "").toLowerCase() === "off" || !env.GROQ_API_KEY) return false;
  if (Date.now() < pausedUntil) return false;
  const model = String(env.SEARCH_ROUTER_MODEL || "").trim() || ROUTER_MODEL;
  const context = lastReply.trim() ? `Rosen's previous reply (for context): ${lastReply.trim().slice(0, 300)}\n\n` : "";
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ROUTER_TIMEOUT_MS);
  try {
    const res = await fetcher("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: routerPrompt() },
          { role: "user", content: `${context}Message: ${message.slice(0, 600)}` },
        ],
        temperature: 0,
        max_tokens: 3,
        reasoning_effort: "none",
      }),
      signal: ctl.signal,
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after"));
      pausedUntil = Date.now() + Math.min(3600, Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000;
      return false;
    }
    if (!res.ok) {
      console.error("Search router failed", res.status);
      return false;
    }
    const data = (await res.json()) as any;
    const text = String(data?.choices?.[0]?.message?.content || "");
    const yes = /^\W*search\b/i.test(text);
    void count(env, { router_calls: 1, router_tokens: groqTokens(data), ...(yes ? { router_searches: 1 } : {}) }); // 📊
    return yes;
  } catch (err) {
    if (!ctl.signal.aborted) console.error("Search router error", String(err).slice(0, 120));
    return false;
  } finally {
    clearTimeout(timer);
  }
}
