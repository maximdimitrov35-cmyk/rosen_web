// 5.0w web search: Groq's built-in browser_search on gpt-oss-20b. One lean, non-streamed request.
// No "no-tools fallback" call (that's what broke on Streamlit with "Tool choice is none, but model called a tool").
import type { Env } from "./firestore";
import { maskSecrets } from "./live";
import { countGroq } from "./statsAdmin"; // 📊
import type { HistoryMessage } from "./rosen";

export const SEARCH_MODEL = "openai/gpt-oss-20b";
export const SEARCH_SOURCE_LIMIT = 6;
export const SEARCH_HISTORY = 2;
export const SEARCH_HISTORY_CHARS = 600;

export interface Source {
  url: string;
  title: string;
}

export class SearchError extends Error {
  constructor(public status: number, public detail: string) {
    super(detail);
  }
  get rateLimited() {
    return this.status === 429;
  }
}

/** Remove the model's internal source markers like 【2†L6-L10】 (same as Streamlit's clean_search_citations). */
export function cleanSearchCitations(text: string): string {
  return String(text || "")
    .replace(/【[^】]*】|〖[^〗]*〗/g, "")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Pages the search used, as [{url, title}] (http/https only, deduped, max 6). Reads Groq's shape defensively. */
export function extractSearchSources(message: any): Source[] {
  const out: Source[] = [];
  const seen = new Set<string>();
  const add = (url: unknown, title: unknown) => {
    const u = String(url || "").trim();
    if (!/^https?:\/\//i.test(u) || out.length >= SEARCH_SOURCE_LIMIT) return;
    const key = u.split("#")[0].replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ url: u, title: String(title || "").trim().slice(0, 200) });
  };
  const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  try {
    for (const tool of list(message?.executed_tools)) {
      for (const r of list(tool?.browser_results)) add(r?.url, r?.title);
      const sr = tool?.search_results;
      for (const r of list(Array.isArray(sr) ? sr : sr?.results)) add(r?.url, r?.title);
    }
    for (const a of list(message?.annotations)) {
      const c = a?.url_citation || a;
      add(c?.url, c?.title);
    }
  } catch (err) {
    console.error("Could not read search sources", String(err));
  }
  return out;
}

/** Last couple of turns, shortened, so a search stays well under Groq's free 8K tokens/minute. */
export function searchHistory(past: HistoryMessage[]): HistoryMessage[] {
  return past.slice(-SEARCH_HISTORY).map((m) => {
    const c = String(m.content || "");
    return {
      role: m.role === "assistant" ? "assistant" : "user",
      content: c.length > SEARCH_HISTORY_CHARS ? c.slice(0, SEARCH_HISTORY_CHARS).trimEnd() + " …[shortened]" : c,
    };
  });
}

/** Groq's error body → "413: Request too large…" (keys masked). */
export function groqErrorDetail(status: number, body: string): string {
  let msg = "";
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message || j?.message || "";
  } catch {
    msg = body;
  }
  msg = String(msg || "").replace(/\s+/g, " ").trim();
  if (status === 413 || /request too large|too many tokens|context length/i.test(msg))
    msg = `Request too large for Groq's limit${msg ? ` — ${msg}` : ""}`;
  return maskSecrets(`Groq ${status}${msg ? `: ${msg}` : ""}`).slice(0, 240);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSearch(
  env: Env,
  messages: { role: string; content: string }[],
  fetcher: typeof fetch = fetch,
): Promise<{ text: string; sources: Source[] }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetcher("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: SEARCH_MODEL,
          messages,
          tools: [{ type: "browser_search" }],
          tool_choice: "required",
          reasoning_effort: "low",
          max_completion_tokens: 1536,
          temperature: 1,
          stream: false,
        }),
      });
    } catch (err) {
      throw new SearchError(502, maskSecrets(`Couldn't reach Groq: ${err instanceof Error ? err.message : err}`));
    }
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as any;
      countGroq(env, data); // 📊
      const message = data?.choices?.[0]?.message;
      const text = cleanSearchCitations(message?.content || "");
      if (!text) {
        const why = data?.choices?.[0]?.finish_reason === "length" ? "the answer ran out of room" : "the answer came back empty";
        throw new SearchError(502, `Groq 200: ${why}`);
      }
      return { text, sources: extractSearchSources(message) };
    }
    const body = await res.text().catch(() => "");
    if ((res.status === 429 || res.status === 503) && attempt === 0) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(after > 0 && after <= 5 ? after * 1000 : 3000);
      continue;
    }
    console.error("Groq search error", res.status, maskSecrets(body).slice(0, 300));
    throw new SearchError(res.status, groqErrorDetail(res.status, body));
  }
  throw new SearchError(500, "Groq: search failed");
}
