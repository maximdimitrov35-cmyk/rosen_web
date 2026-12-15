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

/** RFC 2047 encoded-word for non-ASCII header text (subjects with "—", Cyrillic…). ASCII stays as it is. */
export function encodeHeader(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (enc.encode(cur + ch).length > 45) {
      words.push(cur);
      cur = "";
    }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${b64(w)}?=`).join("\r\n ");
}

/** base64 in 76-character lines (safe for SMTP's line limit; never starts a line with "."). */
function b64Lines(s: string) {
  return (b64(s).match(/.{1,76}/g) || []).join("\r\n");
}

/** Plain-text email (sign-in / reset codes). The message is built exactly as before 4.3w automations email. */
export async function sendMail(env: Env, to: string, subject: string, body: string): Promise<void> {
  if (/[\r\n]/.test(to) || /[\r\n]/.test(subject)) throw new Error("Bad header");
  const from = env.ROSEN_EMAIL_ADDRESS || "rosen.ai.noreply@gmail.com";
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
    safeBody;
  await smtpSend(env, to, message);
}

export interface MailAttachment {
  filename: string;
  contentType: string; // e.g. "text/calendar; method=REQUEST; charset=utf-8"
  content: string;
}

/** Text + HTML email. Both parts base64, subject RFC 2047. Calendar invites add a Reply-To
 *  (the organizer) and an .ics attachment (multipart/mixed around the alternative part). */
export async function sendMailHtml(
  env: Env,
  to: string,
  subject: string,
  text: string,
  html: string,
  opts: { replyTo?: string; attachments?: MailAttachment[] } = {},
): Promise<void> {
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(to) || /[\r\n]/.test(subject)) throw new Error("Bad header");
  const replyTo = opts.replyTo && /^[^\s<>@]+@[^\s<>@]+$/.test(opts.replyTo) ? opts.replyTo : "";
  const from = env.ROSEN_EMAIL_ADDRESS || "rosen.ai.noreply@gmail.com";
  const boundary = `rosen-${crypto.randomUUID()}`;
  const alternative =
    `Content-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n` +
    `--${boundary}\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
    b64Lines(text.replace(/\r?\n/g, "\r\n")) +
    `\r\n--${boundary}\r\n` +
    "Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
    b64Lines(html) +
    `\r\n--${boundary}--`;
  const atts = (opts.attachments || []).slice(0, 3);
  let body = alternative;
  if (atts.length) {
    const outer = `rosen-mixed-${crypto.randomUUID()}`;
    body =
      `Content-Type: multipart/mixed; boundary="${outer}"\r\n\r\n` +
      `--${outer}\r\n${alternative}\r\n` +
      atts
        .map(
          (a) =>
            `--${outer}\r\nContent-Type: ${a.contentType.replace(/[\r\n]/g, "")}\r\n` +
            `Content-Disposition: attachment; filename="${a.filename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)}"\r\n` +
            `Content-Transfer-Encoding: base64\r\n\r\n${b64Lines(a.content.replace(/\r?\n/g, "\r\n"))}\r\n`,
        )
        .join("") +
      `--${outer}--`;
  }
  const message =
    `From: Rosen AI <${from}>\r\n` +
    `To: <${to}>\r\n` +
    (replyTo ? `Reply-To: <${replyTo}>\r\n` : "") +
    `Subject: ${encodeHeader(subject)}\r\n` +
    `Date: ${new Date().toUTCString()}\r\n` +
    `Message-ID: <${crypto.randomUUID()}@rosen-ai>\r\n` +
    "MIME-Version: 1.0\r\n" +
    body;
  await smtpSend(env, to, message);
}

/** One SMTP transaction: Gmail over TLS (one socket = one subrequest), AUTH LOGIN, send `message`, QUIT. */
async function smtpSend(env: Env, to: string, message: string): Promise<void> {
  const from = env.ROSEN_EMAIL_ADDRESS || "rosen.ai.noreply@gmail.com";
  const pass = env.ROSEN_EMAIL_APP_PASSWORD;
  if (!pass) throw new Error("ROSEN_EMAIL_APP_PASSWORD is not set");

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
  // `label` names the step in errors, so a failed login never puts the (base64) address or password in a log line.
  async function cmd(line: string, expect: number[], label = line.split(" ")[0].slice(0, 12)) {
    await writer.write(enc.encode(line + "\r\n"));
    const reply = await readReply();
    if (!expect.includes(reply.code)) throw new Error(`SMTP ${reply.code} after ${label}`);
    return reply;
  }

  try {
    const greet = await readReply();
    if (greet.code !== 220) throw new Error(`SMTP greeting ${greet.code}`);
    await cmd("EHLO rosen-ai.workers.dev", [250]);
    await cmd("AUTH LOGIN", [334]);
    await cmd(b64(from), [334], "AUTH user");
    await cmd(b64(pass), [235], "AUTH password");
    await cmd(`MAIL FROM:<${from}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd("DATA", [354]);
    await cmd(message + "\r\n.", [250], "message");
    await cmd("QUIT", [221]).catch(() => {});
  } finally {
    try { await socket.close(); } catch { /* ignore */ }
  }
}
