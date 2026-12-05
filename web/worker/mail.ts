// Sends Rosen's code emails through Gmail SMTP (port 465, TLS), using the same
// rosen.ai.noreply@gmail.com address and app password as the Streamlit app.
import { connect } from "cloudflare:sockets";
import type { Env } from "./firestore";

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(s: string) {
  const bytes = enc.encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export async function sendMail(env: Env, to: string, subject: string, body: string): Promise<void> {
  const from = env.ROSEN_EMAIL_ADDRESS || "rosen.ai.noreply@gmail.com";
  const pass = env.ROSEN_EMAIL_APP_PASSWORD;
  if (!pass) throw new Error("ROSEN_EMAIL_APP_PASSWORD is not set");
  if (/[\r\n]/.test(to) || /[\r\n]/.test(subject)) throw new Error("Bad header");

  const socket = connect({ hostname: "smtp.gmail.com", port: 465 }, { secureTransport: "on", allowHalfOpen: false });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  let buffer = "";

  async function readReply(): Promise<{ code: number; text: string }> {
    // Reads one full (possibly multi-line) SMTP reply.
    while (true) {
      const lines = buffer.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const text = lines.slice(0, i + 1).join("\n");
          buffer = lines.slice(i + 1).join("\r\n");
          return { code: Number(lines[i].slice(0, 3)), text };
        }
      }
      const { value, done } = await reader.read();
      if (done) throw new Error("SMTP connection closed");
      buffer += dec.decode(value, { stream: true });
    }
  }
  async function cmd(line: string, expect: number[]) {
    await writer.write(enc.encode(line + "\r\n"));
    const reply = await readReply();
    if (!expect.includes(reply.code)) throw new Error(`SMTP ${reply.code} after ${line.split(" ")[0]}`);
    return reply;
  }

  try {
    const greet = await readReply();
    if (greet.code !== 220) throw new Error(`SMTP greeting ${greet.code}`);
    await cmd("EHLO rosen-ai.workers.dev", [250]);
    await cmd("AUTH LOGIN", [334]);
    await cmd(b64(from), [334]);
    await cmd(b64(pass), [235]);
    await cmd(`MAIL FROM:<${from}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd("DATA", [354]);
    const safeBody = body.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    const message =
      `From: Rosen AI <${from}>\r\n` +
      `To: <${to}>\r\n` +
      `Subject: ${subject}\r\n` +
      `Date: ${new Date().toUTCString()}\r\n` +
      `Message-ID: <${crypto.randomUUID()}@rosen-ai>\r\n` +
      "MIME-Version: 1.0\r\n" +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      "Content-Transfer-Encoding: 8bit\r\n\r\n" +
      safeBody +
      "\r\n.";
    await cmd(message, [250]);
    await cmd("QUIT", [221]).catch(() => {});
  } finally {
    try { await socket.close(); } catch { /* ignore */ }
  }
}
