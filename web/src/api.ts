import { initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";

export interface Config {
  apiKey: string;
  authDomain: string;
  projectId: string;
  configured: boolean;
}

let app: FirebaseApp | null = null;
export let auth: Auth | null = null;

export async function loadConfig(): Promise<Config> {
  const res = await fetch("/api/config");
  const config = (await res.json()) as Config;
  if (config.apiKey && config.projectId && !app) {
    app = initializeApp({ apiKey: config.apiKey, authDomain: config.authDomain, projectId: config.projectId });
    auth = getAuth(app);
  }
  return config;
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public data: any) {
    super(message);
  }
}

async function headers(): Promise<Record<string, string>> {
  const token = await auth?.currentUser?.getIdToken();
  return { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...(await headers()), ...(init.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || "Something went wrong.", res.status, data);
  return data as T;
}

/** POST without sign-in (account creation, codes, guest mode). */
export async function publicPost<T = any>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || data.message || "Something went wrong.", res.status, data);
  return data as T;
}

async function streamPost(path: string, body: unknown, hdrs: Record<string, string>, onDelta: (text: string) => void): Promise<any> {
  const res = await fetch(path, { method: "POST", headers: hdrs, body: JSON.stringify(body) });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || "Rosen couldn't answer this time.", res.status, data);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: any = {};
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.t) onDelta(msg.t);
      if (msg.done) result = msg;
      if (msg.error) throw new ApiError(msg.error, 500, msg);
    }
  }
  return result;
}

/** Sends a message and calls onDelta for each streamed piece of Rosen's reply. */
export async function sendMessage(chatId: string, content: string, onDelta: (text: string) => void): Promise<{ seconds?: number }> {
  return streamPost(`/api/chats/${chatId}/send`, { content }, await headers(), onDelta);
}

/** Guest message: nothing is saved, so the recent turns are sent along. */
export async function sendGuestMessage(
  token: string,
  history: { role: string; content: string }[],
  content: string,
  onDelta: (text: string) => void,
): Promise<{ used?: number; limit?: number }> {
  return streamPost("/api/guest/send", { token, history, content }, { "content-type": "application/json" }, onDelta);
}
