// 4.3w — automatic memory saving (Streamlit used to do this; 5.0w never did).
// After a signed-in normal chat reply is saved, and ONLY when the user's message looks like it tells Rosen
// something lasting about themselves, a small gpt-oss-20b call (low reasoning) pulls out short facts and
// appends them to users/{uid}/memory/profile.items (same string list Streamlit wrote and the chat reads).
// Runs in ctx.waitUntil, so it never delays the reply. Fails silently (429, bad JSON, Firestore race).
// Never adds: when memory is paused, when the list is full (30 free / 60 Pro — nothing is evicted),
// duplicates, or anything that looks like a secret / password / code / money / card number.
import { Firestore, toFields, type Env } from "./firestore";
import { MEMORY_DOC, readMemoryItems } from "./memory";
import { MEMORY_ITEM_MAX } from "../src/pro";
import { readProjectMemory } from "../src/projects";
import { TITLE_MODEL } from "./rosen";
import { countGroq } from "./statsAdmin"; // 📊

/** Most messages skip the AI call entirely: only first-person "about me" statements go through. */
const PATTERNS: RegExp[] = [
  // English
  /\b(i am|i'm|im|i've been|my name|call me|my (?:favou?rite|birthday|mom|mum|dad|brother|sister|dog|cat|school|job|hobby|pc|computer|phone)|i (?:like|love|hate|prefer|enjoy|live|work|study|go to|play|have|want|plan|don't like|dislike|usually|always|never))\b/i,
  // Bulgarian
  /(^|[^\p{L}])(аз съм|казвам се|наричай ме|името ми|моят|моята|моето|моите|харесвам|обичам|мразя|предпочитам|живея|уча|работя|играя|имам)(?=[^\p{L}]|$)/iu,
  // French
  /(^|[^\p{L}])(je suis|j'ai|je m'appelle|appelle-moi|mon|ma|mes|j'aime|j'adore|je déteste|je préfère|j'habite|je vis|je travaille|j'étudie|je joue)(?=[^\p{L}]|$)/iu,
  // Russian
  /(^|[^\p{L}])(я|меня зовут|зови меня|мой|моя|моё|мои|люблю|ненавижу|предпочитаю|живу|учусь|работаю|играю|у меня)(?=[^\p{L}]|$)/iu,
];

export function mightHaveMemory(text: string): boolean {
  const t = String(text || "").trim();
  if (t.length < 6 || t.length > 4000) return false;
  return PATTERNS.some((re) => re.test(t));
}

/** Things never worth remembering (or dangerous to): secrets, codes, money and long digit strings. */
const SECRET_RE =
  /(password|passcode|parol|пароль|парола|mot de passe|hash ?pass|\bpin\b|\botp\b|verification code|api[ _-]?key|token|secret|ssn|social security|credit card|card number|iban|cvv|bank|\$\s?\d|€\s?\d|\d+\s?(?:usd|eur|bgn|лв|dollars?|euros?)|\d{6,}|private note)/i;

export function isSafeMemory(s: string): boolean {
  return !!s && !SECRET_RE.test(s);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\b(the|a|an|user|max|is|are|has|their|his|her)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Near-duplicate: same words after cleanup, or one contains the other. */
export function isDuplicate(candidate: string, existing: string[]): boolean {
  const c = norm(candidate);
  if (!c) return true;
  return existing.some((e) => {
    const n = norm(e);
    return n === c || (n.length >= 8 && c.includes(n)) || (c.length >= 8 && n.includes(c));
  });
}

export function cleanCandidates(raw: unknown, existing: string[], room: number): string[] {
  if (room <= 0 || !Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const r of raw) {
    if (typeof r !== "string") continue;
    const s = r.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
    if (!s || Array.from(s).length > MEMORY_ITEM_MAX) continue;
    if (!isSafeMemory(s)) continue;
    if (isDuplicate(s, [...existing, ...out])) continue;
    out.push(s);
    if (out.length >= Math.min(room, 3)) break;
  }
  return out;
}

const SYSTEM =
  "You decide what a chat assistant should remember long-term about the user. Read the user's message. " +
  'Return ONLY JSON: {"add":["..."]}. Add at most 3 short facts (under 200 characters each), written in third person ' +
  '(e.g. "Likes basketball", "Lives in Sofia", "Wants to be called Max"), only lasting personal facts or preferences the user ' +
  "clearly stated about themselves. Never add: passwords, codes, keys, money amounts, bank or card details, health details, " +
  "anything about other people's private data, one-off requests, questions, or anything already in the existing list. " +
  'If nothing is worth remembering, return {"add":[]}. Keep the language the user wrote in.';

/**
 * 4.3w Pro Phase 2: in a project chat (Pro), new memories go to the PROJECT's memory list instead
 * (users/{uid}/projects/{pid}.memory, max 30). The account's "Pause memory" still stops it, and facts already
 * in the account memory aren't copied into the project.
 */
export interface ProjectMemoryTarget {
  projectPath: string; // users/{uid}/projects/{pid}
  limit: number;
}

export async function saveMemoriesFrom(
  db: Firestore,
  env: Env,
  uid: string,
  userMessage: string,
  limit: number,
  project?: ProjectMemoryTarget,
): Promise<string[]> {
  try {
    if (!mightHaveMemory(userMessage)) return [];
    const accountDoc = await db.get(MEMORY_DOC(uid), ["items", "paused"]);
    if (accountDoc?.data.paused === true) return [];
    const accountItems = readMemoryItems(accountDoc?.data.items);
    const projectDoc = project ? await db.get(project.projectPath, ["memory"]) : null;
    if (project && !projectDoc) return []; // project deleted meanwhile
    const doc = project ? projectDoc : accountDoc;
    const path = project ? project.projectPath : MEMORY_DOC(uid);
    const field = project ? "memory" : "items";
    const items = project ? readProjectMemory(projectDoc!.data.memory) : accountItems;
    if (project) limit = project.limit;
    if (items.length >= limit) return []; // full: never evict
    const known = project ? [...accountItems, ...items] : items; // what the model sees as "already remembered"
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: TITLE_MODEL,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: "Existing memories:\n" + known.map((m) => "- " + m).join("\n") + "\n\nUser message:\n" + userMessage.slice(0, 2000) },
        ],
        temperature: 0,
        max_tokens: 300,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
      }),
    });
    if (!res.ok) return []; // 429 / errors: silently skip
    const data = (await res.json().catch(() => ({}))) as any;
    countGroq(env, data); // 📊
    let parsed: any = {};
    try {
      parsed = JSON.parse(String(data.choices?.[0]?.message?.content || "{}"));
    } catch {
      return [];
    }
    const add = cleanCandidates(parsed?.add, known, limit - items.length);
    if (!add.length) return [];
    const next = [...items, ...add];
    // Only write if the doc didn't change meanwhile (Memory Manager edit on another device wins).
    await db.commit([
      {
        update: { name: db.docName(path), fields: toFields({ [field]: next }) },
        updateMask: { fieldPaths: [field] },
        ...(doc ? { currentDocument: { updateTime: doc.updateTime } } : { currentDocument: { exists: false } }),
      },
    ]);
    return add;
  } catch (err) {
    console.error("Memory save skipped", String(err).slice(0, 200));
    return [];
  }
}
