/**
 * Merge values only a reply in Conversations has (GoHighLevel's "Message" and "Client portal" custom values):
 *   {{message.body}} {{message.subject}} {{message.channel}}   the contact's last message to the sub-account
 *   {{client_portal.link}} {{client_portal.email}}             this sub-account's client portal and the contact's login
 * Read only when the text uses them (one indexed query); keys are the renderer's `extra` (full tag, lower case).
 */
const CHANNEL_NAMES = { sms: "SMS", whatsapp: "WhatsApp", email: "Email", facebook: "Facebook", instagram: "Instagram", chat: "Chat", call: "Call" };

export function appOrigin(env = process.env) {
  return String(env.APP_ORIGIN || env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
}

export async function conversationMergeExtras(db, accountId, contact, texts, { env = process.env } = {}) {
  const all = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t ?? "")).join("\n").toLowerCase();
  const extra = {};
  if (/\{\{\s*message\./.test(all) && contact?.id) {
    const { rows } = await db.query(
      `SELECT type, title, body FROM activities
        WHERE sub_account_id = $1 AND contact_id = $2 AND direction = 'inbound' AND type IN ('sms', 'whatsapp', 'email', 'facebook', 'instagram', 'chat')
        ORDER BY created_at DESC LIMIT 1`,
      [accountId, contact.id],
    ).catch(() => ({ rows: [] }));
    const m = rows[0];
    extra["message.body"] = m ? String(m.body || "").slice(0, 2000) : "";
    extra["message.subject"] = m && m.type === "email" ? String(m.title || "") : "";
    extra["message.channel"] = m ? CHANNEL_NAMES[m.type] || m.type : "";
  }
  if (/\{\{\s*client_portal\./.test(all)) {
    const origin = appOrigin(env);
    extra["client_portal.link"] = origin ? `${origin}/portal/${encodeURIComponent(accountId)}` : "";
    extra["client_portal.email"] = contact?.email ? String(contact.email) : "";
  }
  return extra;
}
