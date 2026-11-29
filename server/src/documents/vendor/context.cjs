/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/context.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - shared plumbing for the send / sign / sweep modules: dependencies (each replaceable in tests),
 * loading documents, the audit trail (DocumentEvent), delivery by email / SMS, in-app notifications, workflow events
 * and the payment step after completion.
 *
 * Dependencies (createContext(overrides)); missing ones come from the Admin SDK and the existing modules on first use:
 *   db                Firestore
 *   now()             ms clock
 *   sendEmail({ accountId, to, subject, html, text, replyTo, senderName })   email.js sendEmailInternal (the sub-account's
 *                                      sender; links exactly as given, because a signing link is a key to the document)
 *   sendSms({ accountId, to, message })                          twilioMessaging.deliverSms
 *   saveImage({ path, buffer })        -> download-token URL     drawn signatures in Cloud Storage
 *   loadImage(path)                    -> Buffer | null          the same files, inlined in GET /final (PDF capture)
 *   createInvoice({ accountId, docId, doc, draft, customer })    billing/payments.js (via the workflow wiring)
 *                                      -> { id, number, token, total_cents }
 *   emit(events, eventId)                                        automation/emit.js emitEvents (workflow triggers)
 *   mergeContext(args)                                           lib/templateRender.js loadMergeContext
 *   rateLimit(bucket, key, perMinute)                            lib/rateLimit.js enforceRateLimit
 *   appUrl()                                                     the app's base URL (workflow sends have no browser)
 */
const crypto = require("node:crypto");
const M = require("./model.cjs") /* VPS: was ./model */;
const messages = require("./messages.cjs") /* VPS: was ./messages */;
const { brandOf } = require("../../calendars/vendor/emailLayout.cjs") /* VPS: was ../lib/emailLayout */;
const { createNotifier } = require("../../apps/fb/notify.cjs") /* VPS: was ../lib/notify */;
const { contactRefuses, logNotSent } = require("../../apps/fb/transactionalEmail.cjs") /* VPS: was ../lib/transactionalEmail */;

const { DocError } = M;

function defaultDeps() {
  const { admin, db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
  return {
    db,
    now: () => Date.now(),
    sendEmail: ({ accountId, to, subject, html, text, replyTo, senderName }) =>
      require("../../apps/fb/unavailable.cjs") /* VPS: was ../email */.sendEmailInternal({
        to, subject, html, text, subAccountId: accountId, category: "document", disableTracking: true,
        ...(replyTo ? { replyTo } : {}), ...(senderName ? { senderName } : {}),
      }),
    sendSms: ({ accountId, to, message }) => require("../../apps/fb/unavailable.cjs") /* VPS: was ../twilioMessaging */.deliverSms(accountId, { to, message }),
    async saveImage({ path, buffer }) {
      const bucket = admin.storage().bucket();
      const token = crypto.randomUUID();
      await bucket.file(path).save(buffer, {
        resumable: false,
        metadata: { contentType: "image/png", cacheControl: "private, max-age=31536000", metadata: { firebaseStorageDownloadTokens: token } },
      });
      return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
    },
    async loadImage(path) {
      const [data] = await admin.storage().bucket().file(path).download();
      return data;
    },
    async createInvoice({ accountId, docId, doc, draft, customer }) {
      // The Payments service exactly as the "Send invoice" workflow step wires it (sub-account sender, Twilio).
      const svc = require("../../apps/fb/unavailable.cjs") /* VPS: was ../automation/actions/commerce */.deps.payments();
      const today = new Date().toISOString().slice(0, 10);
      const inv = await svc.save("invoice", accountId, {
        customer_name: customer.name, customer_email: customer.email, customer_phone: customer.phone, contact_id: customer.contact_id,
        title: String(doc.name || "Document").slice(0, 120), items: draft.items, discount_percent: draft.discount_percent, tax_percent: draft.tax_percent,
        issue_date: today, due_date: today, notes: `Payment for "${String(doc.name || "your signed document").slice(0, 200)}".`,
      });
      // Marked sent through the Payments service (no email / SMS: the signer gets the pay link from the document flow),
      // so a GST seller's invoice takes its number now. A direct status write left GST invoices numberless for good:
      // "Sent", then "Paid", with no number, outside the GST series and GSTR-1.
      const sent = await svc.invoiceAction(accountId, inv.id, "send", { channels: { email: false, sms: false } });
      await db.collection("PayInvoice").doc(inv.id).update({ source: "document", document_id: docId });
      return { id: inv.id, number: sent?.number || inv.number || "", token: inv.public_token, total_cents: inv.total_cents };
    },
    emit: (events, eventId) => require("../../apps/fb/unavailable.cjs") /* VPS: was ../automation/emit */.emitEvents(events, eventId),
    mergeContext: (args) => require("../../workflows/vendor/templateRender.cjs") /* VPS: was ../lib/templateRender */.loadMergeContext(args),
    rateLimit: (...a) => require("../../apps/fb/unavailable.cjs") /* VPS: was ../lib/rateLimit */.enforceRateLimit(...a),
    appUrl: () => require("../../apps/fb/unavailable.cjs") /* VPS: was ../lib/appUrls */.appOrigin(),
  };
}

const PAYMENT_CLAIM_MS = 2 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createContext(overrides = {}) {
  let defaults = null;
  const dep = (name) => {
    if (overrides[name] !== undefined) return overrides[name];
    if (!defaults) defaults = defaultDeps();
    return defaults[name];
  };
  const db = () => dep("db");
  const nowMs = () => dep("now")();
  const iso = (ms = nowMs()) => new Date(ms).toISOString();
  const docRef = (id) => db().collection("Document").doc(String(id));

  const notFound = () => new DocError("not-found", "Document not found.", { status: 404 });
  const pre = (msg, reason = null) => new DocError("failed-precondition", msg, { status: 409, reason });
  const bad = (msg) => new DocError("invalid-argument", msg, { status: 400 });

  /** A sub-account's e-signature document: { ref, id, doc }. Contact files share the collection (no blocks). */
  async function loadOwned(accountId, documentId) {
    if (typeof documentId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(documentId)) throw bad("documentId is required.");
    const ref = docRef(documentId);
    const snap = await ref.get();
    const doc = snap.exists ? snap.data() : null;
    if (!doc || doc.sub_account_id !== accountId || !Array.isArray(doc.blocks)) throw notFound();
    return { ref, id: documentId, doc };
  }

  async function loadDoc(coll, id) {
    if (!id) return null;
    const snap = await db().collection(coll).doc(String(id)).get().catch(() => null);
    return snap && snap.exists ? { id: String(id), ...snap.data() } : null;
  }
  const loadSub = (accountId) => loadDoc("SubAccount", accountId);
  async function loadContact(accountId, contactId) {
    const c = await loadDoc("Contact", contactId);
    return c && c.sub_account_id === accountId ? c : null;
  }
  const companyName = (sub) => String(sub?.name || sub?.friendly_business_name || sub?.business_name || "").trim();
  /** What the signing page shows about the sender: { name, logo_url }. */
  const companyOf = (sub) => ({ name: companyName(sub), logo_url: sub?.logo_url || sub?.logo || null });

  // ---- audit trail ---------------------------------------------------------------------------------------------------
  function eventRow(type, { accountId, docId, recipient = null, actorUid = null, ip = null, userAgent = null, detail = null, at = null }) {
    return {
      document_id: docId,
      sub_account_id: accountId,
      type,
      ...(recipient ? { recipient_id: recipient.id, recipient_name: recipient.name || "" } : {}),
      ...(actorUid ? { actor_uid: actorUid } : {}),
      ...(ip ? { ip: String(ip).slice(0, 64) } : {}),
      ...(userAgent ? { user_agent: String(userAgent).slice(0, 300) } : {}),
      ...(detail ? { detail } : {}),
      at: at || iso(),
    };
  }
  /** Writes one DocumentEvent (inside a transaction when `tx` is given). */
  function addEvent(row, tx = null) {
    const ref = db().collection("DocumentEvent").doc();
    if (tx) tx.set(ref, row);
    else return ref.set(row).catch((err) => console.warn("[documents] event not written:", err?.message));
    return null;
  }

  // ---- delivery ------------------------------------------------------------------------------------------------------
  const smsDnd = (contact) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.sms);

  /**
   * Email and / or text one recipient (their channel). kind: request | reminder | completed | voided.
   * -> { recipient_id, name, ok, email?: { ok, error? }, sms?: { ok, error? } }. Never throws.
   */
  async function deliver({ accountId, doc, recipient, url = null, kind, sub = null, senderName = "", replyTo = null, contactCache = null, forSender = false }) {
    const out = { recipient_id: recipient.id, name: recipient.name || "", ok: false };
    const observer = !M.isSigner(doc, recipient);
    const company = companyName(sub);
    const brand = brandOf(sub);
    const msg = kind === "completed" ? messages.completed({ company, docName: doc.name, recipientName: recipient.name, url, forSender, brand })
      : kind === "voided" ? messages.voided({ company, docName: doc.name, recipientName: recipient.name, reason: doc.void_reason, brand })
        : messages.signRequest({
          company, senderName, docName: doc.name, recipientName: recipient.name, url, message: doc.message, kind, observer, expiresAt: doc.expires_at, brand, timeZone: sub?.timezone || null,
        });
    let contact = null;
    if (recipient.contact_id) {
      const cache = contactCache || new Map();
      if (!cache.has(recipient.contact_id)) cache.set(recipient.contact_id, await loadContact(accountId, recipient.contact_id).catch(() => null));
      contact = cache.get(recipient.contact_id);
    }
    const channel = recipient.channel || "email";
    if (channel === "email" || channel === "both") {
      const to = String(recipient.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(to)) out.email = { ok: false, error: "No valid email address." };
      // A document is not marketing: an unsubscribe does not stop it, "Do Not Disturb on all channels" does (until it is
      // signed: the signed copy is theirs).
      else if (contactRefuses(contact, { asked: kind === "completed" })) out.email = { ok: false, error: "Do Not Disturb is on for this contact." };
      else {
        try {
          await dep("sendEmail")({ accountId, to, subject: msg.subject, html: msg.html, text: msg.text, replyTo: replyTo && EMAIL_RE.test(replyTo) ? replyTo : null, senderName: company });
          out.email = { ok: true };
        } catch (err) {
          logNotSent(`documents ${kind}`, err);
          // Plain words ("the email service isn't available right now..."), never the provider's raw answer.
          out.email = { ok: false, error: require("../../apps/fb/deliveryReason.cjs") /* VPS: was ../lib/deliveryReason */.emailFailureReason(err) };
        }
      }
    }
    if (channel === "sms" || channel === "both") {
      const to = String(recipient.phone || "").trim();
      if (!to) out.sms = { ok: false, error: "No phone number." };
      else if (smsDnd(contact)) out.sms = { ok: false, error: "Do Not Disturb is on for text messages." };
      else {
        try {
          await dep("sendSms")({ accountId, to, message: msg.sms });
          out.sms = { ok: true };
        } catch (err) {
          out.sms = { ok: false, error: require("../../apps/fb/deliveryReason.cjs") /* VPS: was ../lib/deliveryReason */.smsFailureReason(err) };
        }
      }
    }
    out.ok = Boolean(out.email?.ok || out.sms?.ok);
    return out;
  }

  /** Short "who could not be reached" summary for logs / events. */
  const failures = (results) => results.filter((r) => !r.ok).map((r) => ({
    recipient_id: r.recipient_id, name: r.name, error: [r.email && !r.email.ok ? `Email: ${r.email.error}` : "", r.sms && !r.sms.ok ? `Text message: ${r.sms.error}` : ""].filter(Boolean).join(" "),
  }));

  /** What one deliver() result means for the recipient row: { status: sent | failed, kind, at, channels, reason }. */
  function deliveryOf(result, kind, at) {
    const channels = {};
    const reasons = [];
    for (const ch of ["email", "sms"]) {
      if (!result[ch]) continue;
      channels[ch] = result[ch].ok ? "sent" : "failed";
      if (!result[ch].ok && result[ch].error) reasons.push(`${ch === "email" ? "Email" : "Text message"}: ${result[ch].error}`);
    }
    return { status: result.ok ? "sent" : "failed", kind, at, channels, reason: result.ok ? null : reasons.join(" ") || "It couldn't be delivered." };
  }

  /**
   * Records the real outcome of sending a document to its recipients (send, reminder, the next signer's turn) on each
   * recipient as `delivery`, so the detail panel says "Not delivered" with the reason instead of "Sent". Transaction:
   * the recipients array may change meanwhile (someone signs). Never throws.
   */
  async function recordDelivery(ref, results, kind, at = iso()) {
    const byId = new Map((results || []).filter((r) => r && r.recipient_id && r.recipient_id !== "sender").map((r) => [r.recipient_id, deliveryOf(r, kind, at)]));
    if (!byId.size) return 0;
    try {
      return await db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return 0;
        const cur = snap.data();
        let n = 0;
        const recipients = (cur.recipients || []).map((r) => {
          if (!byId.has(r.id)) return r;
          n += 1;
          return { ...r, delivery: byId.get(r.id) };
        });
        if (n) tx.update(ref, { recipients });
        return n;
      });
    } catch (err) {
      console.warn("[documents] delivery outcome not recorded:", err?.message);
      return 0;
    }
  }

  // ---- in-app bell -----------------------------------------------------------------------------------------------------
  const notifier = createNotifier(() => db());

  /**
   * The document's creator and the person who sent it: bell, and email when their switches say so (lib/notify.js).
   * `emailed`: the person who already got their own email about it. Never throws.
   */
  async function notifyTeam({ accountId, docId, doc, kind, title, body, sub = null, emailed = null }) {
    const uids = Array.from(new Set([doc.created_by, doc.sent_by].filter((u) => typeof u === "string" && u)));
    if (!uids.length) return 0;
    const subAccount = sub || (await loadSub(accountId).catch(() => null));
    let n = 0;
    for (const uid of uids) {
      const written = await notifier.writeNotification(uid, {
        type: "document", title: String(title), body: String(body), link: `/account/${accountId}/documents/${docId}`,
        sub_account_id: accountId, sub_account_name: subAccount?.name || "", agency_id: subAccount?.agency_id || doc.agency_id || null,
        record_id: docId, contact_id: doc.contact_id || null,
      }, `doc_${docId}_${kind}_${uid}`, uid === emailed ? { email: false } : {});
      if (written) n += 1;
    }
    return n;
  }

  // ---- workflow events -------------------------------------------------------------------------------------------------
  /** Sent / viewed / signed / completed / declined is the linked contact's last activity (lib/lastActivity.js). */
  async function touchContact(type, contactId, doc) {
    const LA = require("../../apps/fb/lastActivity.cjs") /* VPS: was ../lib/lastActivity */;
    if (!contactId || !doc?.sub_account_id || !LA.DOCUMENT_EVENT_TYPES.has(type)) return;
    try {
      await LA.touchLastActivity(db(), { contactId, subAccountId: doc.sub_account_id, type: "document", at: nowMs(), now: nowMs() });
    } catch (err) {
      console.warn(`[documents] ${type}: contact last activity not updated:`, err?.message);
    }
  }

  /**
   * document_sent / _viewed / _signed / _completed / _declined. The contact is the recipient's contact (per-recipient
   * events) or the document's. One event id per type + document (+ recipient), so a retry never enrolls twice.
   */
  async function emitDocEvent(type, docId, doc, recipient = null, extra = {}) {
    const contactId = (recipient && recipient.contact_id) || doc.contact_id || (doc.recipients || []).find((r) => r.contact_id)?.contact_id || null;
    // No linked contact: the recipient's email finds one (emit.js), for document-level events the first recipient's.
    const fallbackEmail = String(recipient?.email || (doc.recipients || [])[0]?.email || "").trim().toLowerCase();
    const event = {
      subAccountId: doc.sub_account_id,
      contactId,
      ...(contactId ? {} : fallbackEmail ? { contactEmail: fallbackEmail } : {}),
      type,
      collection: "Document",
      recordId: docId,
      sourceAutomationId: doc.automation_id || null,
      payload: {
        document_id: docId,
        document_name: doc.name || "",
        template_id: doc.template_id || "",
        kind: doc.kind || "",
        status: doc.status || "",
        ...(recipient ? { recipient_id: recipient.id, recipient_name: recipient.name || "", role_id: recipient.role_id || "" } : {}),
        ...extra,
      },
    };
    await touchContact(type, contactId, doc);
    try {
      return await dep("emit")([event], `${type}_${docId}${recipient ? `_${recipient.id}` : ""}`);
    } catch (err) {
      console.warn(`[documents] ${type} not reported to workflows:`, err?.message);
      return [];
    }
  }

  // ---- signing links -------------------------------------------------------------------------------------------------
  /** The document a signing token opens: { ref, id, doc, recipient, hash } (generic error otherwise). */
  async function findByToken(token) {
    if (!M.isToken(token)) throw M.invalidLink();
    const hash = M.hashToken(token);
    const snap = await db().collection("Document").where("token_hashes", "array-contains", hash).limit(2).get();
    if (snap.docs.length !== 1) throw M.invalidLink();
    const d = snap.docs[0];
    const doc = d.data();
    if (!doc || !Array.isArray(doc.blocks) || !doc.sub_account_id || ["draft", "voided"].includes(doc.status)) throw M.invalidLink();
    const recipient = M.recipientForHash(doc, hash);
    if (!recipient) throw M.invalidLink();
    return { ref: docRef(d.id), id: d.id, doc, recipient, hash };
  }

  /** Marks an open document past expires_at as expired (transaction). Returns the doc as stored afterwards. */
  async function expireIfDue(ref, docId) {
    let changed = false;
    const doc = await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || !M.OPEN_STATUSES.includes(cur.status) || !M.isExpired(cur, nowMs())) return cur;
      const at = iso();
      tx.update(ref, { status: "expired", expired_at: at, updated_at: at });
      addEvent(eventRow("expired", { accountId: cur.sub_account_id, docId, at }), tx);
      changed = true;
      return { ...cur, status: "expired", expired_at: at };
    });
    return { doc, changed };
  }

  // ---- payment after signing -------------------------------------------------------------------------------------------
  /** The person who pays: the document's contact among the recipients, else the first signer. */
  function payer(doc) {
    const signers = M.signersOf(doc);
    const r = signers.find((x) => x.contact_id && x.contact_id === doc.contact_id) || signers.find((x) => x.role_id === "client") || signers[0] || (doc.recipients || [])[0] || {};
    const phone = String(r.phone || "").trim();
    return {
      name: String(r.name || "Customer").slice(0, 200),
      email: EMAIL_RE.test(String(r.email || "")) ? String(r.email).toLowerCase() : "",
      phone: /^\+?[\d\s().-]{6,30}$/.test(phone) ? phone : "",
      contact_id: doc.contact_id || r.contact_id || null,
    };
  }

  /**
   * Completed document with payment: creates (once) the invoice through the Payments module and returns the public pay
   * link (`<origin>/pay/invoice/<token>`), or null (nothing to pay / not ready / failed - the daily job retries).
   */
  async function settlePayment(docId) {
    const ref = docRef(docId);
    const claim = await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      // Only e-signature documents the server completed (contact files share the collection and have no blocks).
      if (!cur || !Array.isArray(cur.blocks) || !cur.final_hash || cur.status !== "completed" || cur.payment?.enabled !== true) return { skip: true, cur };
      if (cur.payment?.invoice_token) return { done: true, cur };
      if (cur.payment_claim_until && Date.parse(cur.payment_claim_until) > nowMs()) return { skip: true, cur };
      tx.update(ref, { payment_claim_until: iso(nowMs() + PAYMENT_CLAIM_MS) });
      return { cur };
    });
    const cur = claim.cur;
    if (claim.done) return M.payUrlFor(cur.signing_origin, cur.payment.invoice_token);
    if (claim.skip) {
      if (cur && cur.payment_pending === true && Array.isArray(cur.blocks) && (cur.status !== "completed" || cur.payment?.enabled !== true)) {
        await ref.update({ payment_pending: false }).catch(() => null); // nothing to collect any more
      }
      return null;
    }
    const draft = M.invoiceDraftFor(cur);
    if (!draft) {
      await ref.update({ payment_pending: false, payment_claim_until: null });
      return null;
    }
    let inv;
    try {
      inv = await dep("createInvoice")({ accountId: cur.sub_account_id, docId, doc: cur, draft, customer: payer(cur) });
    } catch (err) {
      console.error(`[documents] invoice for ${docId} not created:`, err?.message);
      await ref.update({ payment_claim_until: null, payment_error: String(err?.message || "Invoice not created.").slice(0, 300) }).catch(() => null);
      return null;
    }
    await ref.update({
      payment: { ...(cur.payment || {}), invoice_id: inv.id, invoice_number: inv.number || "", invoice_token: inv.token, invoice_total_cents: inv.total_cents ?? draft.total_cents },
      payment_pending: false, payment_claim_until: null, payment_error: null, updated_at: iso(),
    });
    return M.payUrlFor(cur.signing_origin, inv.token);
  }

  return {
    dep, db, nowMs, iso, docRef, notFound, pre, bad,
    loadOwned, loadDoc, loadSub, loadContact, companyName, companyOf,
    eventRow, addEvent, deliver, failures, deliveryOf, recordDelivery, notifyTeam, emitDocEvent,
    findByToken, expireIfDue, settlePayment, payer,
  };
}

module.exports = { createContext, defaultDeps };
