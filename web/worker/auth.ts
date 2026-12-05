// Verifies Firebase ID tokens (the same Firebase project the Streamlit app uses).
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "./firestore";

const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);

export interface User {
  uid: string;
  email: string;
  name: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

/** ROSEN_ADMIN_EMAILS, comma/semicolon/newline separated, lower-cased (same parsing as Streamlit). */
export function adminEmails(env: Env): string[] {
  return String(env.ROSEN_ADMIN_EMAILS || "")
    .split(/[,;\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export async function verifyUser(request: Request, env: Env): Promise<User | null> {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
    });
    const email = String(payload.email || "").trim().toLowerCase();
    const admins = adminEmails(env);
    return {
      uid: String(payload.sub),
      email,
      name: String(payload.name || ""),
      emailVerified: Boolean(payload.email_verified),
      isAdmin: Boolean(email && admins.includes(email)),
    };
  } catch {
    return null;
  }
}
