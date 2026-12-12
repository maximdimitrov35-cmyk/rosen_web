// 4.4w fixes: automatic translation of chat titles and chat messages into the app language.
// Model: openai/gpt-oss-20b (its own Groq limits, so it doesn't eat into chat's gpt-oss-120b budget).
// Each translation is cached in Firestore, so a message/title is translated once per language.
import { Firestore, toFields, type Env } from "./firestore";
import { TITLE_MODEL } from "./rosen";
import { countGroq } from "./statsAdmin"; // 📊
import { LANG_NAMES, contentHash, needsTranslation, protect, restore, translatable, type TLang } from "../src/translateText";

/** Max characters of message text sent in one call (≈ 1–2K tokens in, about the same out). */
export const CHAR_BUDGET = 2400;
/** Messages longer than this are left in the original (one message must fit a call). */
export const MAX_MESSAGE_CHARS = 6000;
/** Max message ids per request. */
export const MAX_IDS = 20;

export interface TrEntry {
  h: string; // hash of the original content when translated
  t?: string; // translated text
  same?: true; // already in this language: nothing to translate
}

export class BusyError extends Error {}

type Item = { id: string; text: string };

/** One Groq call: translates every item into `lang`. Returns id → text (missing ids = failed). */
export async function translateItems(env: Env, items: Item[], lang: TLang, kind: "messages" | "titles"): Promise<Record<string, string>> {
  if (!items.length) return {};
  const name = LANG_NAMES[lang];
  const system =
    `Translate each item's "text" into ${name}. ` +
    (kind === "titles" ? "These are short chat titles: keep them short (2-6 words), no quotes. " : "Keep Markdown, emoji, line breaks, names, numbers and formatting. ") +
    "Copy placeholders like ⟦0⟧ exactly, once each. If an item is already in " + name + ", return it unchanged. " +
    'Reply with JSON only: {"items":[{"id":"…","text":"…"}]} with every id.';
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: TITLE_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: JSON.stringify({ items }) },
      ],
      temperature: 0.2,
      reasoning_effort: "low",
      response_format: { type: "json_object" },
      max_completion_tokens: Math.min(6000, 600 + Math.ceil(items.reduce((n, i) => n + i.text.length, 0) * 1.2)),
    }),
  });
  if (res.status === 429) throw new BusyError("busy");
  if (!res.ok) {
    console.error("Translate error", res.status, (await res.text().catch(() => "")).slice(0, 300));
    throw new Error(`translate ${res.status}`);
  }
  const data = (await res.json()) as any;
  countGroq(env, data); // 📊
  const raw = String(data.choices?.[0]?.message?.content || "");
  return parseItems(raw, new Set(items.map((i) => i.id)));
}

/** Reads {"items":[{id,text}]} leniently (code fences, extra text around the JSON). */
export function parseItems(raw: string, ids: Set<string>): Record<string, string> {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return {};
  let obj: any;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  const list = Array.isArray(obj?.items) ? obj.items : [];
  for (const it of list) {
    const id = String(it?.id ?? "");
    const text = typeof it?.text === "string" ? it.text : "";
    if (ids.has(id) && text.trim()) out[id] = text;
  }
  return out;
}

/** The cached translation of a message for `lang`, if it still matches the content. */
export function cachedEntry(i18n: unknown, lang: TLang, content: string): TrEntry | null {
  const e = (i18n as Record<string, TrEntry> | undefined)?.[lang];
  if (!e || typeof e !== "object" || e.h !== contentHash(content)) return null;
  if (e.same) return { h: e.h, same: true };
  return typeof e.t === "string" && e.t ? { h: e.h, t: e.t } : null;
}

// ---------------------------------------------------------------------------
// Messages

/**
 * POST /api/chats/:id/translate {lang, ids} — translates the given messages (the browser sends the
 * newest visible ones first). Returns what's done; anything left over goes in `left` for the next call.
 */
export async function translateMessages(
  db: Firestore,
  env: Env,
  chatPath: string,
  lang: TLang,
  ids: string[],
): Promise<{ translations: Record<string, { t?: string; same?: true }>; left: string[]; busy?: boolean }> {
  const want = ids.filter((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id)).slice(0, MAX_IDS);
  const docs = await Promise.all(want.map((id) => db.get(`${chatPath}/messages/${id}`, ["role", "content", "type", "i18n"]).catch(() => null)));
  const translations: Record<string, { t?: string; same?: true }> = {};
  const writes: { id: string; entry: TrEntry }[] = [];
  const todo: { id: string; content: string; text: string; pieces: string[] }[] = [];

  docs.forEach((d, i) => {
    if (!d) return;
    const id = want[i];
    const content = String(d.data.content || "");
    if (!translatable({ role: d.data.role, type: d.data.type, content })) return void (translations[id] = { same: true });
    const cached = cachedEntry(d.data.i18n, lang, content);
    if (cached) return void (translations[id] = cached.same ? { same: true } : { t: cached.t });
    if (content.length > MAX_MESSAGE_CHARS || !needsTranslation(content, lang)) {
      translations[id] = { same: true };
      writes.push({ id, entry: { h: contentHash(content), same: true } });
      return;
    }
    const { text, pieces } = protect(content);
    if (!/\p{L}/u.test(text.replace(/⟦\d+⟧/g, ""))) {
      translations[id] = { same: true };
      writes.push({ id, entry: { h: contentHash(content), same: true } });
      return;
    }
    todo.push({ id, content, text, pieces });
  });

  // Fill one call up to the character budget (always at least one message), newest first as sent.
  const batch: typeof todo = [];
  let used = 0;
  for (const m of todo) {
    if (batch.length && used + m.text.length > CHAR_BUDGET) break;
    batch.push(m);
    used += m.text.length;
  }
  const left = todo.slice(batch.length).map((m) => m.id);

  let busy = false;
  if (batch.length) {
    try {
      const out = await translateItems(env, batch.map((m) => ({ id: m.id, text: m.text })), lang, "messages");
      for (const m of batch) {
        const tr = out[m.id];
        const full = tr ? restore(tr, m.pieces) : null;
        if (full == null) continue; // failed / broken placeholders: show the original, try again later
        const same = full.trim() === m.content.trim();
        const entry: TrEntry = same ? { h: contentHash(m.content), same: true } : { h: contentHash(m.content), t: full };
        translations[m.id] = same ? { same: true } : { t: full };
        writes.push({ id: m.id, entry });
      }
    } catch (err) {
      if (err instanceof BusyError) busy = true;
      else console.error("Translate failed", String(err));
      left.unshift(...batch.map((m) => m.id));
    }
  }

  if (writes.length) {
    await db
      .commit(
        writes.map((w) => ({
          update: { name: db.docName(`${chatPath}/messages/${w.id}`), fields: toFields({ i18n: { [lang]: w.entry as any } }) },
          updateMask: { fieldPaths: [`i18n.${lang}`] },
          currentDocument: { exists: true },
        })),
      )
      .catch((err) => console.error("Could not cache translations", String(err)));
  }
  return { translations, left, ...(busy ? { busy: true } : {}) };
}

// ---------------------------------------------------------------------------
// Chat titles

/** The title to show for `lang`: cached translation if it belongs to the current title. */
export function titleFor(title: string, i18n: unknown, lang: TLang): string | undefined {
  const m = i18n as Record<string, string> | undefined;
  if (!m || typeof m !== "object" || m.src !== title) return undefined;
  return typeof m[lang] === "string" && m[lang] ? m[lang] : undefined;
}

/**
 * POST /api/chats/translate-titles {lang} — translates every saved chat title that isn't cached for
 * `lang` yet, in one batched call. Returns chatId → title for `lang`.
 */
export async function translateTitles(
  db: Firestore,
  env: Env,
  chatsPath: string,
  lang: TLang,
): Promise<{ titles: Record<string, string>; busy?: boolean }> {
  const docs = await db.query(chatsPath, "chats", { select: ["title", "title_i18n"], limit: 50 });
  const titles: Record<string, string> = {};
  const writes: { id: string; map: Record<string, string> }[] = [];
  const todo: { id: string; title: string; base: Record<string, string> }[] = [];
  for (const d of docs) {
    const title = String(d.data.title || "");
    if (!title || title === "New Chat") continue;
    const old = d.data.title_i18n as Record<string, string> | undefined;
    const base: Record<string, string> = old && old.src === title ? { ...old } : { src: title };
    const cached = titleFor(title, base, lang);
    if (cached) {
      titles[d.id] = cached;
      continue;
    }
    if (!needsTranslation(title, lang)) {
      titles[d.id] = title;
      writes.push({ id: d.id, map: { ...base, [lang]: title } });
      continue;
    }
    todo.push({ id: d.id, title: title.slice(0, 80), base });
  }
  let busy = false;
  if (todo.length) {
    try {
      const out = await translateItems(env, todo.map((t) => ({ id: t.id, text: t.title })), lang, "titles");
      for (const t of todo) {
        const tr = out[t.id]?.trim().replace(/^["'«“]|["'»”]$/g, "").slice(0, 80);
        if (!tr) continue;
        titles[t.id] = tr;
        writes.push({ id: t.id, map: { ...t.base, [lang]: tr } });
      }
    } catch (err) {
      if (err instanceof BusyError) busy = true;
      else console.error("Title translate failed", String(err));
    }
  }
  if (writes.length) {
    await db
      .commit(
        writes.map((w) => ({
          update: { name: db.docName(`${chatsPath}/chats/${w.id}`), fields: toFields({ title_i18n: w.map }) },
          updateMask: { fieldPaths: ["title_i18n"] },
          currentDocument: { exists: true },
        })),
      )
      .catch((err) => console.error("Could not cache title translations", String(err)));
  }
  return { titles, ...(busy ? { busy: true } : {}) };
}
