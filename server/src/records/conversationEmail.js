/**
 * The Conversations composer's e-mail on the VPS (functions/src/email.js sendEmail / sendTestEmail callables): a
 * sub-account on the VPS sent its e-mails through the Cloud Function, which wrote the message into Firestore. Here the
 * one SES send service (src/email/service.js: suppression list, quota, verified From, metering) sends it and the
 * message lands in `activities` (outbox message.created: inbox, workflows).
 *
 *   POST /accounts/:a/messages/email        { activityId, id, from, provider }
 *     body { to, subject, text?, html?, contactId?, from?, replyTo?, senderName?, senderPhoto?, attachments?, idempotencyKey? }
 *   POST /accounts/:a/email/test            { success, to }   body { to? }  (Settings > Email: a test to yourself)
 * Attachments [{ path, url, name, content_type, size }] (conversation files / Media Storage of this sub-account only,
 * conversations/model.js cleanAttachments; 10 MB in total) are mailed as real attachments: VPS files are read from the
 * file store, older Firebase Storage files are downloaded once.
 * Not here yet: sending from a connected Gmail / Outlook mailbox (mailboxProvider): the e-mail goes out on the
 * workspace's SES sender instead (the message records mailbox_skipped).
 */
import { withTx } from "../db/tx.js";
import { isId, newId } from "../lib/ids.js";
import { getContact } from "../repo/contacts.js";
import { sendRefusal } from "../conversations/access.js";
import * as repo from "../conversations/repo.js";
import { activityDoc, cleanAttachments, MAX_ATTACHMENT_BYTES } from "../conversations/model.js";
import { isValidEmail } from "../email/service.js";
import { readBuffer } from "../files/store.js";

const MAX_ATTACH = 10;
const clean = (v, n) => String(v ?? "").slice(0, n);

/** The bytes of the attachments for the mail transport ({ filename, contentType, content }). */
export async function attachmentBytes(list, { files = null, fetchImpl = fetch } = {}) {
  const out = [];
  for (const a of list) {
    let buf = files?.dir ? await readBuffer(files, a.path, { maxBytes: MAX_ATTACHMENT_BYTES }).catch(() => null) : null;
    if (!buf && /^https:\/\/(firebasestorage\.googleapis\.com|storage\.googleapis\.com|[^/]+\.firebasestorage\.app)\//i.test(a.url)) {
      const res = await fetchImpl(a.url).catch(() => null);
      if (res?.ok) {
        const ab = await res.arrayBuffer();
        if (ab.byteLength <= MAX_ATTACHMENT_BYTES) buf = Buffer.from(ab);
      }
    }
    if (!buf) throw Object.assign(new Error(`The attached file "${a.name}" could not be read. Attach it again.`), { missing: true });
    out.push({ filename: a.name, contentType: a.content_type, content: buf });
  }
  return out;
}

export function conversationEmailRoutes(api, { pool, guard, HttpError, email, files = null, fetchImpl = fetch }) {
  const fail = (status, code, message) => { throw new HttpError(status, code, message); };
  const fileOrigins = files?.publicApiUrl ? [`${files.publicApiUrl}/v1/files`] : [];
  const VIEW = { module: "conversations", action: "view" };

  api.post("/accounts/:accountId/messages/email", async (req, reply) => {
    const b = req.body || {};
    const ctx = await guard(req, req.params.accountId, VIEW);
    const why = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, "email", ctx.subAccount);
    if (why) fail(403, "permission-denied", why);
    if (ctx.profile?.role === "viewer") fail(403, "permission-denied", "Viewers can't send messages.");
    if (!email) fail(503, "unavailable", "E-mail sending isn't set up on the server yet.");
    const to = clean(Array.isArray(b.to) ? b.to[0] : b.to, 320).trim();
    if (!isValidEmail(to)) fail(400, "invalid-argument", "Enter a valid email address.");
    const subject = clean(b.subject, 998).replace(/[\r\n]+/g, " ").trim();
    if (!subject) fail(400, "invalid-argument", "Add a subject.");
    const text = clean(b.text, 200000);
    const html = clean(b.html, 500000);
    if (!text.trim() && !html.trim()) fail(400, "invalid-argument", "Write a message.");
    const contactId = b.contactId && isId(String(b.contactId)) ? String(b.contactId) : null;
    const contact = contactId ? await getContact(pool, ctx.accountId, contactId) : null;
    if (contactId && !contact) fail(404, "not-found", "Contact not found.");
    if (contact && (contact.dnd || contact.dnd_settings?.all || contact.dnd_settings?.email)) fail(400, "failed-precondition", "This contact has Do Not Disturb on for email.");
    let attachments;
    try {
      attachments = cleanAttachments((Array.isArray(b.attachments) ? b.attachments : []).slice(0, MAX_ATTACH).filter((a) => a && typeof a.url === "string"), ctx.accountId, { fileOrigins });
    } catch (err) {
      fail(400, "invalid-argument", err.message);
    }
    let mailed = [];
    try {
      mailed = await attachmentBytes(attachments, { files, fetchImpl });
    } catch (err) {
      fail(400, "failed-precondition", err.message);
    }
    const activityId = newId();
    const senderName = clean(b.senderName, 200) || ctx.profile?.display_name || ctx.profile?.full_name || ctx.token?.email || "";
    const senderEmail = ctx.token?.email || ctx.profile?.email || "";
    let result;
    try {
      result = await email.send({
        accountId: ctx.accountId, to, subject, text: text || null, html: html || null, from: b.from || null, replyTo: b.replyTo || null, fromName: senderName || undefined,
        category: "conversation", tags: { message_ref: activityId }, attachments: mailed,
        idempotencyKey: b.idempotencyKey ? `conv:${ctx.accountId}:${clean(b.idempotencyKey, 200)}` : null,
      });
    } catch (err) {
      fail(400, err.quota ? "resource-exhausted" : "failed-precondition", err.message || "The email could not be sent.");
    }
    const name = contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || to : to;
    const row = await withTx(pool, ctx.actor, (db) => repo.insertActivity(db, {
      id: activityId, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: contact?.id || null, type: "email", direction: "outbound",
      status: "sent", title: subject, body: text || html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), sender_id: ctx.uid,
      data: {
        contact_name: name, contact_email: to, owner_email: senderEmail, owner_name: senderName, sender_name: senderName, sender_email: senderEmail,
        sender_photo: clean(b.senderPhoto, 500), from_email: result?.from || null, email_provider: result?.provider || "ses",
        ...(result?.id ? { provider_message_id: String(result.id) } : {}), ...(b.replyTo ? { reply_to: clean(b.replyTo, 320) } : {}),
        ...(attachments.length ? { attachments } : {}), ...(b.mailboxProvider ? { mailbox_skipped: clean(b.mailboxProvider, 20) } : {}),
      },
    }));
    reply.code(201);
    return { success: true, id: result?.id || null, from: result?.from || null, to, provider: result?.provider || "ses", activityId, message: activityDoc(row) };
  });

  api.post("/accounts/:accountId/email/test", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!email) fail(503, "unavailable", "E-mail sending isn't set up on the server yet.");
    const to = clean(req.body?.to || ctx.token?.email || ctx.profile?.email, 320).trim();
    if (!isValidEmail(to)) fail(400, "invalid-argument", "Enter a valid email address for the test.");
    let r = null;
    try {
      r = await email.send({ accountId: ctx.accountId, to, subject: "Test email from your CRM", text: "This is a test email. Your email settings work.", category: "test", skipSuppression: true });
    } catch (err) {
      fail(400, "failed-precondition", err.message || "The test email could not be sent.");
    }
    // provider: "ses" (the platform's or the workspace's own AWS account) | "sendgrid" (its own key)
    return { success: true, sent: true, to, provider: r?.provider || "ses", from: r?.from || null };
  });
}
