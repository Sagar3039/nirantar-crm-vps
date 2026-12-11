/**
 * What happened to an email after it was sent, on PostgreSQL. Ports of functions/src/growth/snsVerify.js (SNS
 * signatures), growth/sesEvents.js (normalizeSesEvent), growth/emailEvents.js (mapEvent / applyEvent) and the
 * bookkeeping half of tracking.js (opens, clicks, unsubscribes).
 *
 * Effects of one event, in ONE transaction (the recipient row is locked, the event id is a receipt, so an event SNS
 * delivers twice or out of order changes nothing the second time):
 *   recipient row   delivered / bounced (hard: final) / spam_reported / unsubscribed / rejected / opened / clicked
 *   counters        the campaign's *_count columns, or the bulk job's stats (opened, clicked, bounced, ...)
 *   contact         permanent bounce, complaint, unsubscribe -> dnd_settings.email = true (+ email_bounced ...)
 *   suppression     the same three -> email_suppressions (the address stays blocked for the sub-account)
 *   timeline        first open / first click / bounce / spam report -> contact_activities (type email_event)
 *   workflows       opened / clicked / bounced flipping on the row -> outbox campaign_recipient.updated
 *                   (502_email.sql trigger) -> "email opened / clicked / bounced" triggers
 * Email without a recipient row (one-to-one, workflow, notifications) updates its email_messages row and the contact.
 */
import crypto from "node:crypto";
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { emailKey } from "./service.js";
import { isImageProxy, isScannerAgent } from "./tracking.js";

/* ---- SNS signatures (snsVerify.js) ------------------------------------------------------------------------------- */

const REGION = "[a-z]{2,5}(?:-[a-z]{2,12}){1,2}-[0-9]{1,2}";
const TOPIC_ARN = new RegExp(`^arn:aws(?:-cn|-us-gov)?:sns:(${REGION}):([0-9]{12}):([A-Za-z0-9_-]{1,256})$`);
const SNS_HOST = new RegExp(`^sns\\.(${REGION})\\.amazonaws\\.com(\\.cn)?$`);
const CERT_PATH = /^\/SimpleNotificationService-[A-Za-z0-9]{1,128}\.pem$/;
const MAX_BODY = 64 * 1024;
const CERT_TTL_MS = 60 * 60 * 1000;
const certCache = new Map();

export function parseTopicArn(arn) {
  const m = TOPIC_ARN.exec(String(arn || ""));
  return m ? { arn: m[0], region: m[1], accountId: m[2], name: m[3] } : null;
}

function snsUrl(value, region = null) {
  let u;
  try { u = new URL(String(value || "")); } catch { return null; }
  const host = SNS_HOST.exec(u.hostname);
  if (!host || u.protocol !== "https:" || u.port || u.username || u.password || u.hash) return null;
  if (Boolean(host[2]) !== host[1].startsWith("cn-")) return null;
  if (region && host[1] !== region) return null;
  return u;
}

export function isValidSigningCertUrl(value, region = null) {
  const u = snsUrl(value, region);
  return Boolean(u) && !u.search && CERT_PATH.test(u.pathname);
}

/** GET without following redirects (SNS certificate, subscription confirmation). */
async function plainGet(url, { timeoutMs = 5000 } = {}) {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.text();
  if (body.length > MAX_BODY) throw new Error("Answer too large");
  return { status: res.status, body };
}

export const snsDeps = {
  get: plainGet,
  async getCertificate(url) {
    const cached = certCache.get(url);
    if (cached && Date.now() - cached.at < CERT_TTL_MS) return cached.pem;
    const { status, body } = await snsDeps.get(url);
    if (status !== 200) throw new Error(`SNS certificate not available (HTTP ${status})`);
    const cert = new crypto.X509Certificate(body);
    const now = Date.now();
    if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) throw new Error("SNS certificate is out of date");
    if (certCache.size >= 50) certCache.clear();
    certCache.set(url, { pem: body, at: now });
    return body;
  },
};

export function buildCanonicalString(payload) {
  const type = payload?.Type;
  const fields = type === "Notification"
    ? ["Message", "MessageId", ...(payload.Subject !== undefined && payload.Subject !== null ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
    : type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation"
      ? ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
      : null;
  if (!fields || fields.some((f) => typeof payload[f] !== "string")) return null;
  return `${fields.map((f) => `${f}\n${payload[f]}`).join("\n")}\n`;
}

const ALGORITHMS = { 1: "RSA-SHA1", 2: "RSA-SHA256" };

export async function verifySnsSignature(payload, deps = snsDeps) {
  if (!payload || typeof payload !== "object") return false;
  const topic = parseTopicArn(payload.TopicArn);
  const algorithm = Object.prototype.hasOwnProperty.call(ALGORITHMS, String(payload.SignatureVersion)) ? ALGORITHMS[payload.SignatureVersion] : null;
  if (!topic || !algorithm || typeof payload.Signature !== "string" || !payload.Signature) return false;
  if (!isValidSigningCertUrl(payload.SigningCertURL, topic.region)) return false;
  const text = buildCanonicalString(payload);
  if (!text) return false;
  try {
    return crypto.createVerify(algorithm).update(text, "utf8").verify(await deps.getCertificate(payload.SigningCertURL), payload.Signature, "base64");
  } catch {
    return false;
  }
}

export function confirmationUrl(payload) {
  const topic = parseTopicArn(payload?.TopicArn);
  const token = String(payload?.Token || "");
  const given = topic ? snsUrl(payload.SubscribeURL, topic.region) : null;
  if (!given || given.pathname !== "/" || !/^[A-Za-z0-9]{1,1024}$/.test(token)) return null;
  const q = given.searchParams;
  if (q.get("Action") !== "ConfirmSubscription" || q.get("TopicArn") !== topic.arn || q.get("Token") !== token) return null;
  return `https://${given.hostname}/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic.arn)}&Token=${token}`;
}

/* ---- SES event -> CRM words (sesEvents.js normalizeSesEvent) ----------------------------------------------------- */

const addressOf = (value) => {
  const s = String(value || "");
  return ((/<([^<>]+)>\s*$/.exec(s) || [])[1] || s).trim().toLowerCase();
};
const addressesOf = (list) => (Array.isArray(list) ? list.map((r) => addressOf(r?.emailAddress ?? r)).filter(Boolean) : []);
const NOT_A_COMPLAINT = new Set(["not-spam", "auth-failure"]);

function unsubscribedFromAll(subscription) {
  const prefs = subscription?.newTopicPreferences;
  if (!prefs) return false;
  if (prefs.unsubscribeAll === true) return true;
  const topics = Array.isArray(prefs.topicSubscriptionStatus) ? prefs.topicSubscriptionStatus : [];
  return topics.length > 0 && topics.every((t) => t?.subscriptionStatus === "OptOut");
}

/** Plain-words reason of a bounce (lib/deliveryReason.js emailBounceReason, shortened). */
function bounceReason({ permanent, subType, diagnostic }) {
  const d = String(diagnostic || "").slice(0, 200);
  if (permanent) {
    const what = { NoEmail: "The address does not exist.", Suppressed: "Amazon SES has this address on its suppression list.", OnAccountSuppressionList: "The address is on the account's suppression list." }[subType] || "The address rejected the email permanently.";
    return d ? `${what} (${d})` : what;
  }
  const what = { MailboxFull: "The mailbox is full.", MessageTooLarge: "The email is too large for this mailbox.", ContentRejected: "The receiving server rejected the content." }[subType] || "The email could not be delivered this time.";
  return d ? `${what} (${d})` : what;
}

export function normalizeSesEvent(message) {
  if (!message || typeof message !== "object") return null;
  const type = String(message.eventType || message.notificationType || "").replace(/\s+/g, "");
  const mail = message.mail;
  const messageId = String(mail?.messageId || "").trim();
  if (!type || !messageId) return null;
  const tags = {};
  for (const [k, v] of Object.entries(mail.tags || {})) tags[k.toLowerCase()] = String((Array.isArray(v) ? v[0] : v) ?? "");
  const detail = {
    Send: message.send, Delivery: message.delivery, DeliveryDelay: message.deliveryDelay, Bounce: message.bounce, Complaint: message.complaint,
    Reject: message.reject, RenderingFailure: message.failure, Open: message.open, Click: message.click, Subscription: message.subscription,
  }[type] || {};
  const at = [detail.timestamp, mail.timestamp].map((t) => Date.parse(t || "")).find(Number.isFinite) ?? Date.now();
  const key = [messageId, type, detail.feedbackId || detail.timestamp || "", detail.link || ""].join("|");
  const base = {
    provider: "ses",
    event_id: `ses_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 40)}`,
    message_id: messageId,
    recipient_id: tags.recipient_id || null,
    campaign_id: tags.campaign_id || null,
    sub_account_id: tags.sub_account_id || null,
    category: tags.category || null,
    message_ref: tags.message_ref || null,
    sending_account: mail.sendingAccountId ? String(mail.sendingAccountId) : null,
    sent_at: Date.parse(mail.timestamp || "") || null,
    at: new Date(at).toISOString(),
  };
  switch (type) {
    case "Send": return { ...base, kind: "sent" };
    case "Delivery": return { ...base, kind: "delivered", addresses: addressesOf(detail.recipients) };
    case "DeliveryDelay": return { ...base, kind: "delayed", reason: String(detail.delayedRecipients?.[0]?.diagnosticCode || detail.delayType || "").slice(0, 300) };
    case "Bounce": {
      const permanent = detail.bounceType === "Permanent";
      return {
        ...base, kind: "bounce", permanent, type: detail.bounceType || "Undetermined", sub_type: detail.bounceSubType || "",
        addresses: addressesOf(detail.bouncedRecipients),
        reason: bounceReason({ permanent, subType: detail.bounceSubType, diagnostic: detail.bouncedRecipients?.[0]?.diagnosticCode }),
      };
    }
    case "Complaint":
      if (NOT_A_COMPLAINT.has(String(detail.complaintFeedbackType || ""))) return null;
      return { ...base, kind: "complaint", addresses: addressesOf(detail.complainedRecipients), reason: String(detail.complaintFeedbackType || "abuse").slice(0, 100) };
    case "Reject": return { ...base, kind: "rejected", reason: `AWS SES refused to send this email${detail.reason ? ` (${String(detail.reason).slice(0, 200)})` : ""}.` };
    case "RenderingFailure": return { ...base, kind: "rejected", reason: `AWS SES could not build this email${detail.errorMessage ? ` (${String(detail.errorMessage).slice(0, 200)})` : ""}.` };
    case "Subscription": return unsubscribedFromAll(detail) ? { ...base, kind: "unsubscribe" } : null;
    case "Open": return { ...base, kind: "open", machine: isImageProxy(detail.userAgent) };
    case "Click": return isScannerAgent(detail.userAgent) ? null : { ...base, kind: "click", url: String(detail.link || "").slice(0, 2000) };
    default: return null;
  }
}

/* ---- one event on one recipient row (pure, emailEvents.js mapEvent) ---------------------------------------------- */

/**
 * -> { recipient: {column: value}, inc: {open_count: 1, ...}, counters: {campaign counter: change}, contact, suppress, first }
 * `inc` are row columns to add to (open_count, click_count). Every change depends on what the row already says.
 */
export function mapEvent(event, rec = {}) {
  const kind = event?.kind;
  const at = event.at || new Date().toISOString();
  const reason = String(event.reason || "").slice(0, 300);
  const out = { recipient: {}, inc: {}, counters: {}, contact: null, suppress: null, first: false };
  if (!kind) return null;
  if (event.provider === "ses" && kind !== "rejected" && rec.status !== "sent") {
    if (!rec.accepted_at) out.recipient.accepted_at = at;
    if (!rec.provider_message_id && event.message_id) out.recipient.provider_message_id = String(event.message_id);
    if (rec.status === "failed" && rec.interrupted) {
      Object.assign(out.recipient, { status: "sent", interrupted: false, error: null, sent_at: rec.sent_at || at });
      Object.assign(out.counters, { sent_count: 1, failed_count: -1 });
    }
  }
  switch (kind) {
    case "sent":
      return out;
    case "delivered":
      if (rec.hard_bounced || (rec.delivered && rec.delivered_at)) return out;
      Object.assign(out.recipient, { delivered: true, delivered_at: at, ...(rec.bounced ? { bounced: false } : {}) });
      if (!rec.delivered) out.counters.delivered_count = 1;
      if (rec.bounced) out.counters.bounce_count = -1;
      return out;
    case "delayed":
      if (!rec.delivered && !rec.bounced) out.recipient.delayed_at = at;
      return out;
    case "bounce": {
      const permanent = event.permanent !== false;
      if (rec.hard_bounced || (!permanent && (rec.delivered || rec.bounced))) return out;
      Object.assign(out.recipient, { bounced: true, hard_bounced: permanent, delivered: false, bounced_at: at, bounce_type: String(event.type || "bounce"), bounce_reason: reason, ...(event.sub_type ? { bounce_sub_type: String(event.sub_type).slice(0, 60) } : {}) });
      if (!rec.bounced) out.counters.bounce_count = 1;
      out.first = !rec.bounced;
      if (permanent) {
        out.counters.hard_bounce_count = 1;
        if (rec.delivered) out.counters.delivered_count = -1;
        out.contact = { dnd: { email: true }, extra: { email_bounced: true, email_bounced_at: at } };
        out.suppress = { reason: "hard_bounce", detail: reason };
      }
      return out;
    }
    case "rejected":
      if (rec.rejected) return out;
      Object.assign(out.recipient, { status: "failed", rejected: true, delivered: false, error: reason || "The email service refused this email." });
      if (rec.status === "sent") Object.assign(out.counters, { sent_count: -1, failed_count: 1 });
      return out;
    case "complaint":
      out.contact = { dnd: { email: true }, extra: { email_spam_reported_at: at } };
      out.suppress = { reason: "complaint", detail: reason };
      if (rec.spam_reported) return out;
      Object.assign(out.recipient, { spam_reported: true, spam_reported_at: at });
      out.counters.spam_count = 1;
      out.first = true;
      return out;
    case "unsubscribe":
      out.contact = { dnd: { email: true }, extra: { email_unsubscribed_at: at } };
      out.suppress = { reason: "unsubscribe", detail: event.source || "ses" };
      if (rec.unsubscribed) return out;
      Object.assign(out.recipient, { unsubscribed: true, unsubscribed_at: at });
      out.counters.unsubscribe_count = 1;
      return out;
    case "open":
      Object.assign(out.recipient, { opened: true, last_opened_at: at, ...(rec.opened ? {} : { opened_at: at }) });
      if (!(event.machine && rec.opened)) out.inc.open_count = 1;
      if (!rec.opened) out.counters.open_count = 1;
      out.first = !rec.opened;
      return out;
    case "click":
      Object.assign(out.recipient, { clicked: true, last_clicked_at: at, ...(rec.clicked ? {} : { clicked_at: at }), ...(rec.opened ? {} : { opened: true, opened_at: at }) });
      out.inc.click_count = 1;
      if (!rec.opened) out.inc.open_count = 1;
      if (!rec.clicked) out.counters.click_count = 1;
      if (!rec.opened) out.counters.open_count = 1;
      out.first = !rec.clicked;
      return out;
    default:
      return null;
  }
}

/* ---- applying ---------------------------------------------------------------------------------------------------- */

/** Campaign counter -> bulk job stats keys (tracking.js BULK_FIELDS). */
const BULK_FIELDS = {
  open_count: ["opened"], click_count: ["clicked"], unsubscribe_count: ["unsubscribed"], delivered_count: ["delivered"], bounce_count: ["bounced"],
  hard_bounce_count: ["hard_bounced"], spam_count: ["spam"], sent_count: ["sent", "succeeded", "processed"], failed_count: ["failed", "processed"],
  skipped_count: ["skipped", "processed"],
};
const CAMPAIGN_COUNTERS = new Set(["sent_count", "failed_count", "skipped_count", "delivered_count", "open_count", "click_count", "bounce_count", "hard_bounce_count", "spam_count", "unsubscribe_count"]);

export async function bumpParent(db, rec, counters) {
  const entries = Object.entries(counters || {}).filter(([, v]) => v);
  if (!entries.length || !rec?.campaign_id) return;
  if (rec.parent_collection === "Campaign") {
    const sets = entries.filter(([k]) => CAMPAIGN_COUNTERS.has(k)).map(([k, v]) => `${k} = greatest(0, ${k} + ${Number(v) | 0})`);
    if (sets.length) await db.query(`UPDATE campaigns SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, [rec.campaign_id]);
  } else if (rec.parent_collection === "BulkAction") {
    const inc = {};
    for (const [k, v] of entries) for (const f of BULK_FIELDS[k] || []) inc[f] = (inc[f] || 0) + v;
    if (!Object.keys(inc).length) return;
    await db.query(
      `UPDATE jobs SET stats = stats || (SELECT jsonb_object_agg(k, greatest(0, coalesce((stats ->> k)::int, 0) + v::int)) FROM jsonb_each_text($2::jsonb) AS x(k, v)), updated_at = now() WHERE id = $1`,
      [rec.campaign_id, JSON.stringify(inc)],
    );
  }
}

/** Contact Do Not Disturb (email) and flags, only for the contact of this sub-account whose address the event names. */
async function patchContact(db, accountId, contactId, email, patch, addresses) {
  if (!patch) return false;
  const values = [accountId, JSON.stringify(patch.dnd || {}), JSON.stringify(patch.extra || {})];
  let where;
  if (contactId) where = `id = $${values.push(contactId)}`;
  else if (email) where = `email_key = $${values.push(emailKey(email))}`;
  else return false;
  const list = Array.isArray(addresses) && addresses.length ? addresses : null;
  const { rowCount } = await db.query(
    `UPDATE contacts SET dnd_settings = coalesce(dnd_settings, '{}'::jsonb) || $2::jsonb, extra = coalesce(extra, '{}'::jsonb) || $3::jsonb,
            version = version + 1, updated_at = now()
      WHERE sub_account_id = $1 AND ${where} AND deleted_at IS NULL
        AND ($${values.push(list)}::text[] IS NULL OR email_key = ANY ($${values.length}::text[]))
        AND NOT (coalesce(dnd_settings, '{}'::jsonb) @> $2::jsonb AND coalesce(extra, '{}'::jsonb) @> $3::jsonb)`,
    values,
  );
  return rowCount > 0;
}

export async function addSuppression(db, { accountId, email, reason, source = null, detail = null, contactId = null, createdBy = null }) {
  const key = emailKey(email);
  if (!accountId || !key) return false;
  const { rowCount } = await db.query(
    `INSERT INTO email_suppressions (sub_account_id, email_key, reason, source, detail, contact_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (sub_account_id, email_key) DO NOTHING`,
    [accountId, key, reason, source, detail ? String(detail).slice(0, 300) : null, contactId, createdBy],
  );
  return rowCount > 0;
}

const TIMELINE = { open: "Opened", click: "Clicked a link in", bounce: "Bounced:", complaint: "Reported as spam:" };

async function timeline(db, kind, rec, { at, detail = "" } = {}) {
  if (!TIMELINE[kind] || !rec?.contact_id) return;
  const subject = String(rec.subject || "").slice(0, 150);
  const title = `${TIMELINE[kind]} ${subject ? `"${subject}"` : "an email"}`;
  await db.query(
    `INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body, data, created_at)
     SELECT $1, $2, $3, 'email_event', $4, $5, $6 WHERE EXISTS (SELECT 1 FROM contacts WHERE sub_account_id = $2 AND id = $3)`,
    [newId(), rec.sub_account_id, rec.contact_id, String(detail || "").slice(0, 300),
      { event: kind === "complaint" ? "spamreport" : kind, title, campaign_id: rec.campaign_id || null, recipient_id: rec.id, automated: true }, at || new Date().toISOString()],
  );
}

const COLS = new Set(["status", "interrupted", "error", "sent_at", "accepted_at", "provider_message_id", "delivered", "delivered_at", "delayed_at", "bounced", "hard_bounced", "bounced_at",
  "bounce_type", "bounce_sub_type", "bounce_reason", "rejected", "spam_reported", "spam_reported_at", "unsubscribed", "unsubscribed_at", "opened", "opened_at", "last_opened_at", "clicked", "clicked_at", "last_clicked_at"]);

/** Applies a mapped event to the (locked) row. -> the change list or null */
async function applyToRow(db, rec, event) {
  const m = mapEvent(event, rec);
  if (!m) return null;
  const sets = [];
  const values = [rec.id];
  for (const [k, v] of Object.entries(m.recipient)) if (COLS.has(k)) sets.push(`${k} = $${values.push(v)}`);
  for (const [k, v] of Object.entries(m.inc)) sets.push(`${k} = ${k} + ${Number(v) | 0}`);
  if (sets.length) await db.query(`UPDATE campaign_recipients SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, values);
  await bumpParent(db, rec, m.counters);
  if (m.contact) await patchContact(db, rec.sub_account_id, rec.contact_id, rec.email, m.contact, event.addresses);
  if (m.suppress && rec.email) await addSuppression(db, { accountId: rec.sub_account_id, email: rec.email, reason: m.suppress.reason, source: event.source || "ses", detail: m.suppress.detail, contactId: rec.contact_id });
  if (m.first) await timeline(db, event.kind, rec, { at: event.at, detail: event.kind === "click" ? event.url : event.reason });
  return m;
}

const SYSTEM = { type: "system", id: "email", name: "Email events", source: "email" };
const RETRY_WINDOW_MS = 2 * 60 * 1000;
export const RETRY_SOON = "retry_soon";

/**
 * One SES event (normalized). -> "applied" | "duplicate" | "no_change" | "unknown_recipient" | "account_mismatch" |
 * "message_mismatch" | RETRY_SOON (the record is not written yet: SNS should deliver it again)
 */
export async function applyEvent(pool, event) {
  if (!event?.kind || !event.event_id) return "ignored";
  return withTx(pool, SYSTEM, async (db) => {
    const seen = await db.query("SELECT 1 FROM email_events WHERE id = $1", [event.event_id]);
    if (seen.rows[0]) return "duplicate";
    let rec = null;
    if (event.recipient_id && /^[A-Za-z0-9_-]{6,128}$/.test(event.recipient_id)) rec = (await db.query("SELECT * FROM campaign_recipients WHERE id = $1 FOR UPDATE", [event.recipient_id])).rows[0] || null;
    if (!rec && event.message_id) rec = (await db.query("SELECT * FROM campaign_recipients WHERE provider_message_id = $1 LIMIT 1 FOR UPDATE", [event.message_id])).rows[0] || null;
    let outcome;
    if (rec) {
      if (event.sub_account_id && event.sub_account_id !== rec.sub_account_id) outcome = "account_mismatch";
      else if (rec.provider_message_id && event.message_id && rec.provider_message_id !== event.message_id) outcome = "message_mismatch";
      else if ((event.kind === "open" || event.kind === "click") && rec.unsub_token) outcome = "tracked_by_crm"; // our own pixel / links count these
      else outcome = (await applyToRow(db, rec, event)) ? "applied" : "no_change";
    } else {
      let msg = null;
      if (event.message_ref) msg = (await db.query("SELECT * FROM email_messages WHERE id = $1 FOR UPDATE", [event.message_ref])).rows[0] || null;
      if (!msg && event.message_id) msg = (await db.query("SELECT * FROM email_messages WHERE provider_message_id = $1 LIMIT 1 FOR UPDATE", [event.message_id])).rows[0] || null;
      if (msg && msg.provider_message_id && event.message_id && msg.provider_message_id !== event.message_id) outcome = "message_mismatch";
      else if (msg) {
        // what happened to a CC / BCC address says nothing about the contact the email was for
        const copyOnly = Boolean(event.addresses?.length) && Boolean(msg.to_email) && !event.addresses.some((a) => emailKey(a) === emailKey(msg.to_email));
        const status = copyOnly ? null : { delivered: "delivered", bounce: "bounced", complaint: "complained", rejected: "rejected" }[event.kind];
        const dead = ["bounced", "complained", "rejected"].includes(msg.status);
        if (status && !(dead && status === "delivered")) await db.query("UPDATE email_messages SET status = $2, error = coalesce($3, error), updated_at = now() WHERE id = $1", [msg.id, status, event.reason || null]);
        const m = mapEvent(event, {});
        if (msg.sub_account_id && m?.contact && copyOnly) {
          if (m.suppress) for (const a of event.addresses) await addSuppression(db, { accountId: msg.sub_account_id, email: a, reason: m.suppress.reason, source: "ses", detail: m.suppress.detail });
        } else if (msg.sub_account_id && m?.contact && (event.kind !== "bounce" || event.permanent !== false)) {
          await patchContact(db, msg.sub_account_id, null, msg.to_email, m.contact, event.addresses);
          if (m.suppress) await addSuppression(db, { accountId: msg.sub_account_id, email: msg.to_email, reason: m.suppress.reason, source: "ses", detail: m.suppress.detail });
        }
        outcome = "applied";
      } else {
        const recent = event.sent_at && Date.now() - event.sent_at < RETRY_WINDOW_MS;
        if (recent && ["bounce", "complaint", "rejected"].includes(event.kind) && event.sub_account_id) return RETRY_SOON;
        outcome = "unknown_recipient";
      }
    }
    await db.query(
      `INSERT INTO email_events (id, provider, kind, message_id, recipient_id, sub_account_id, outcome, data) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
      [event.event_id, event.provider || "ses", event.kind, event.message_id || null, rec?.id || event.recipient_id || null, rec?.sub_account_id || event.sub_account_id || null, outcome,
        { reason: event.reason || null, type: event.type || null, url: event.url || null }],
    );
    return outcome;
  });
}

/* ---- the CRM's own pixel / links / unsubscribe (tracking.js) ----------------------------------------------------- */

const PROXY_REPEAT_MS = 10 * 60 * 1000;

export async function recordOpen(pool, recipientId, ua) {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(String(recipientId || ""))) return false;
  return withTx(pool, SYSTEM, async (db) => {
    const rec = (await db.query("SELECT * FROM campaign_recipients WHERE id = $1 FOR UPDATE", [recipientId])).rows[0];
    if (!rec || rec.status !== "sent") return false;
    const proxied = isImageProxy(ua);
    if (proxied && rec.opened && Date.now() - new Date(rec.last_opened_at || 0).getTime() < PROXY_REPEAT_MS) return false;
    await applyToRow(db, rec, { kind: "open", at: new Date().toISOString(), machine: proxied, provider: "crm" });
    return true;
  });
}

/** -> the destination (or null: unknown row / link). Scanners get the redirect without a count. */
export async function recordClick(pool, recipientId, index, { count = true } = {}) {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(String(recipientId || ""))) return null;
  const n = Number(index);
  if (!Number.isInteger(n) || n < 0) return null;
  return withTx(pool, SYSTEM, async (db) => {
    const rec = (await db.query(`SELECT * FROM campaign_recipients WHERE id = $1${count ? " FOR UPDATE" : ""}`, [recipientId])).rows[0];
    const target = Array.isArray(rec?.links) ? rec.links[n] : null;
    let ok = false;
    try { const u = new URL(String(target)); ok = u.protocol === "http:" || u.protocol === "https:"; } catch { ok = false; }
    if (!ok) return null;
    if (count) await applyToRow(db, rec, { kind: "click", at: new Date().toISOString(), url: target, provider: "crm" });
    return target;
  });
}

export async function findByToken(pool, token) {
  if (!/^[a-f0-9]{20,64}$/.test(String(token || ""))) return null;
  return (await pool.query("SELECT * FROM campaign_recipients WHERE unsub_token = $1", [token])).rows[0] || null;
}

/** Email DND for the contact of this row (its own sub-account only), the suppression list, counted once. */
export async function unsubscribeByToken(pool, token, source = "link") {
  const found = await findByToken(pool, token);
  if (!found) return null;
  return withTx(pool, SYSTEM, async (db) => {
    const rec = (await db.query("SELECT * FROM campaign_recipients WHERE id = $1 FOR UPDATE", [found.id])).rows[0];
    await applyToRow(db, rec, { kind: "unsubscribe", at: new Date().toISOString(), provider: "crm", source });
    return rec;
  });
}
