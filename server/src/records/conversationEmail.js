/**
 * The Conversations composer's e-mail on the VPS (functions/src/email.js sendEmail / sendTestEmail callables): a
 * sub-account on the VPS sent its e-mails through the Cloud Function, which wrote the message into Firestore. Here the
 * one SES send service (src/email/service.js: suppression list, quota, verified From, metering) sends it and the
 * message lands in `activities` (outbox message.created: inbox, workflows).
 *
 *   POST /accounts/:a/messages/email        { activityId, id, from, provider }
 *     body { to, cc?, bcc?, subject, text?, html?, contactId?, from?, replyTo?, senderName?, senderPhoto?, attachments?, idempotencyKey? }
 *     cc / bcc: "a@x.com, b@y.com" or a list, up to 10 addresses each (email/service.js copyRecipients)
 *   createConversationEmailSender(deps) -> send(ctx, body, { scheduledMessageId })   the same send, for the worker's
 *     scheduled emails (conversations/scheduler.js). Errors: SendError, .retryable when trying later can help.
 *   POST /accounts/:a/email/test            { success, to }   body { to? }  (Settings > Email: a test to yourself)
 *   GET  /accounts/:a/messages/email/from-options  { defaultFrom, saved, domains, name, own }: the workspace From
 *     addresses the composer offers (besides the person's own Gmail / Outlook). A `from` on a send must be one of
 *     them (any address on a verified domain); anything else is refused, never silently swapped.
 * Attachments [{ path, url, name, content_type, size }] (conversation files / Media Storage of this sub-account only,
 * conversations/model.js cleanAttachments; 10 MB in total) are mailed as real attachments: VPS files are read from the
 * file store, older Firebase Storage files are downloaded once.
 * Sender (functions/src/email.js): the person's connected Gmail / Outlook mailbox (src/email/mailboxMail.js) - the
 * chosen `mailboxProvider`, else their default mailbox - unless `transport` is "workspace" / "sendgrid"; without one,
 * the workspace's sender. Workspace e-mail to a contact carries Reply-To reply+<token>@<inbound domain> when inbound
 * e-mail is set up (src/email/inbound.js), so the answer comes back into this conversation; mailbox e-mail is answered
 * into the mailbox, where the inbox sync picks it up.
 */
import { withTx } from "../db/tx.js";
import { isId, newId } from "../lib/ids.js";
import { getContact } from "../repo/contacts.js";
import { sendRefusal } from "../conversations/access.js";
import * as repo from "../conversations/repo.js";
import { activityDoc, cleanAttachments, MAX_ATTACHMENT_BYTES } from "../conversations/model.js";
import { SendError } from "../conversations/send.js";
import { absolutizeFileLinks, copyRecipients, firstSuppressed, isValidEmail, suppressedError } from "../email/service.js";
import { readBuffer } from "../files/store.js";
import { replyToForContact } from "../email/inbound.js";
import { cleanComposerHtml, composerPlainText } from "../email/composerHtml.js";
import { mergeContext, renderHtml, renderPlain, renderSubject } from "../email/render.js";
import { conversationMergeExtras } from "../conversations/mergeExtras.js";

/** {{user.*}} of the person sending: their own profile. */
export function senderMergeUser(profile = {}, token = {}) {
  const name = profile.full_name || profile.display_name || [profile.first_name, profile.last_name].filter(Boolean).join(" ").trim() || "";
  return {
    id: profile.id || token.uid || "", name, full_name: name, first_name: profile.first_name || name.split(" ")[0] || "",
    last_name: profile.last_name || name.split(" ").slice(1).join(" ") || "", email: profile.email || token.email || "", phone: profile.phone || "",
  };
}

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

/** ctx: { uid, profile, token, accountId, subAccount, actor } of the person it is from (their access already checked). */
export function createConversationEmailSender({ pool, email, files = null, fetchImpl = fetch, mailbox = null, inbound = null }) {
  const fail = (status, code, message, more = null) => { throw Object.assign(new SendError(status, code, message), more || {}); };
  const fileOrigins = files?.publicApiUrl ? [`${files.publicApiUrl}/v1/files`] : [];

  return async function sendConversationEmail(ctx, b, { scheduledMessageId = null } = {}) {
    const why = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, "email", ctx.subAccount);
    if (why) fail(403, "permission-denied", why);
    if (ctx.profile?.role === "viewer") fail(403, "permission-denied", "Viewers can't send messages.");
    let box = null;
    if (mailbox && b.transport !== "workspace" && b.transport !== "sendgrid") {
      try {
        box = await mailbox.resolve(ctx.uid, b.mailboxProvider ? clean(b.mailboxProvider, 20) : null);
      } catch (err) {
        fail(err.status || 412, err.code || "failed-precondition", err.message);
      }
    }
    if (!box && !email) fail(503, "unavailable", "E-mail sending isn't set up on the server yet.");
    if (!box && b.from && email?.fromRefusal) {
      const no = await email.fromRefusal(ctx.accountId, clean(b.from, 320));
      if (no === "invalid") fail(400, "invalid-argument", "Enter a valid From address.");
      if (no) fail(400, "invalid-argument", "This From address is not on a verified domain of this sub-account. Pick one from the list.");
    }
    const to = clean(Array.isArray(b.to) ? b.to[0] : b.to, 320).trim();
    if (!isValidEmail(to)) fail(400, "invalid-argument", "Enter a valid email address.");
    let copies;
    try {
      copies = copyRecipients({ to, cc: b.cc, bcc: b.bcc });
    } catch (err) {
      fail(400, "invalid-argument", err.message);
    }
    const { cc, bcc } = copies;
    if (box) { // the workspace path checks the list itself
      const blocked = await firstSuppressed(pool, ctx.accountId, [...cc, ...bcc]);
      if (blocked) fail(400, "failed-precondition", suppressedError(blocked).message);
    }
    let subject = clean(b.subject, 998).replace(/[\r\n]+/g, " ").trim();
    if (!subject) fail(400, "invalid-argument", "Add a subject.");
    let text = clean(b.text, 200000);
    // rich text from the composer: rewritten to a safe subset; the plain-text alternative is made from it when missing
    let html = b.html ? cleanComposerHtml(clean(b.html, 500000)) : "";
    if (html && !composerPlainText(html).trim() && !/<img\b/i.test(html)) html = "";
    if (html && !text.trim()) text = composerPlainText(html);
    if (!text.trim() && !html.trim()) fail(400, "invalid-argument", "Write a message.");
    const contactId = b.contactId && isId(String(b.contactId)) ? String(b.contactId) : null;
    const contact = contactId ? await getContact(pool, ctx.accountId, contactId) : null;
    if (contactId && !contact) fail(404, "not-found", "Contact not found.");
    // merge fields ({{contact.first_name|there}}, {{user.name}}, {{location.name}}, custom values ...) are filled in here
    if ([subject, text, html].some((v) => v.includes("{{"))) {
      const mergeContact = contact ? { ...(contact.extra || {}), ...contact, company: contact.company_name || contact.company } : { email: to };
      // {{user.*}}: the contact's assigned user, else the person sending (as SMS replies do)
      const mctx = await mergeContext(pool, ctx.accountId, mergeContact, { texts: [subject, text, html], fallbackUser: senderMergeUser(ctx.profile || {}, ctx.token || {}) });
      mctx.extra = await conversationMergeExtras(pool, ctx.accountId, mergeContact, [subject, text, html]);
      subject = renderSubject(subject, mctx) || subject;
      text = renderPlain(text, mctx);
      if (html) html = cleanComposerHtml(renderHtml(html, mctx));
    }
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
    let replyTo = b.replyTo ? clean(b.replyTo, 320) : null;
    if (!box && !replyTo && contact && inbound?.domain) replyTo = await replyToForContact(pool, inbound, ctx.accountId, contact.id).catch(() => null);
    let result;
    try {
      // images uploaded in the composer: signed links a Gmail / Outlook mail can show (the SES path signs them itself)
      if (box && html && files) html = absolutizeFileLinks(html, files);
      result = box
        ? await mailbox.send(box, { to: [to], cc, bcc, subject, text: text || null, html: html || null, replyTo, fromName: senderName || undefined,
          attachments: mailed.map((a) => ({ filename: a.filename, content_type: a.contentType, data: a.content })) })
        : await email.send({
          accountId: ctx.accountId, to, cc, bcc, subject, text: text || null, html: html || null, from: b.from || null, replyTo, fromName: senderName || undefined,
          category: "conversation", tags: { message_ref: activityId }, attachments: mailed,
          idempotencyKey: b.idempotencyKey ? `conv:${ctx.accountId}:${clean(b.idempotencyKey, 200)}` : null,
        });
    } catch (err) {
      if (box) fail(err.status || 503, err.code || "unavailable", err.message || "The email could not be sent.");
      fail(400, err.quota ? "resource-exhausted" : "failed-precondition", err.message || "The email could not be sent.", { retryable: Boolean(err.retryable && !err.uncertain) });
    }
    const name = contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || to : to;
    const row = await withTx(pool, ctx.actor, (db) => repo.insertActivity(db, {
      id: activityId, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: contact?.id || null, type: "email", direction: "outbound",
      status: "sent", title: subject, body: text || html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), sender_id: ctx.uid,
      data: {
        contact_name: name, contact_email: to, owner_email: senderEmail, owner_name: senderName, sender_name: senderName, sender_email: senderEmail,
        sender_photo: clean(b.senderPhoto, 500), from_email: result?.from || null, email_provider: result?.provider || "ses",
        ...(result?.id ? { provider_message_id: String(result.id) } : {}), ...(replyTo ? { reply_to: replyTo } : {}),
        ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}), ...(scheduledMessageId ? { scheduled_message_id: scheduledMessageId } : {}),
        ...(attachments.length ? { attachments } : {}), ...(html ? { html } : {}), ...(box ? { mailbox_id: box.id } : b.mailboxProvider ? { mailbox_skipped: clean(b.mailboxProvider, 20) } : {}),
      },
    }));
    return { success: true, id: result?.id || null, from: result?.from || null, to, provider: result?.provider || "ses", activityId, message: activityDoc(row) };
  };
}

export function conversationEmailRoutes(api, { pool, guard, HttpError, email, files = null, fetchImpl = fetch, mailbox = null, inbound = null }) {
  const fail = (status, code, message) => { throw new HttpError(status, code, message); };
  const VIEW = { module: "conversations", action: "view" };
  const send = createConversationEmailSender({ pool, email, files, fetchImpl, mailbox, inbound });

  api.post("/accounts/:accountId/messages/email", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const sent = await send(ctx, req.body || {});
    reply.code(201);
    return sent;
  });

  api.get("/accounts/:accountId/messages/email/from-options", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!email?.fromChoices) return { defaultFrom: null, saved: null, domains: [], name: null, own: false };
    return email.fromChoices(ctx.accountId);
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
