// 4.3w Rosen Pro Phase 2 — 🧩 Templates API (signed-in only; auth + moderation are checked in index.ts first).
//   GET /api/templates  → { templates, custom, limit, pro }   everyone signed in (free users see them read-only)
//   PUT /api/templates  {templates}  Pro only: replaces the whole list (≤ 30)
// Losing Pro never deletes templates: GET still lists them (the app shows them locked), PUT is blocked.
// Rosen's AI never sees this list: using a template just sends the filled text as a normal message.
import { Firestore, serverTime, toFields } from "./firestore";
import { STARTER_TEMPLATES, TEMPLATES_DOC, TEMPLATE_LIMITS, cleanTemplates, readTemplates } from "../src/templates";

type Reply = { status: number; body: unknown };

export async function handleTemplates(db: Firestore, uid: string, method: string, body: any, pro: boolean): Promise<Reply> {
  const path = TEMPLATES_DOC(uid);
  if (method === "GET") {
    const doc = await db.get(path, ["templates"]);
    if (!doc) return { status: 200, body: { templates: STARTER_TEMPLATES, custom: false, limit: TEMPLATE_LIMITS.templates, pro } };
    return { status: 200, body: { templates: readTemplates(doc.data.templates), custom: true, limit: TEMPLATE_LIMITS.templates, pro } };
  }
  if (method === "PUT") {
    if (!pro) return { status: 403, body: { error: "Templates are a Rosen Pro feature.", pro: true } };
    const c = cleanTemplates(body?.templates);
    if (!c.ok) return { status: 400, body: { error: c.message } };
    await db.commit([
      { update: { name: db.docName(path), fields: toFields({ templates: c.value as any }) }, updateTransforms: [serverTime("updated_at")] },
    ]);
    return { status: 200, body: { templates: c.value, custom: true, limit: TEMPLATE_LIMITS.templates, pro } };
  }
  return { status: 404, body: { error: "Not found" } };
}

