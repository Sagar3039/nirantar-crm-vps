/**
 * Inbound e-mail -> Conversations on the VPS (functions/src/conversations/inboundEmail.js + sesInbound.js).
 *
 * Workspace e-mail a person sends to a contact carries Reply-To reply+<token>@<inbound domain> (replyToForContact,
 * src/records/conversationEmail.js); email_reply_routes maps the token to the sub-account + contact. Mail that comes
 * back to that domain lands in the contact's conversation, whatever received it:
 *
 *   POST /hooks/ses-inbound      AWS SES email receiving -> SNS (Caddy: /webhooks/ses-inbound). Only notifications
 *                                signed by Amazon SNS from SES_INBOUND_TOPIC_ARN, only mail for the inbound domain.
 *                                S3 action (normal: the raw message is read from SES_INBOUND_BUCKET with the platform's
 *                                AWS credentials, up to 40 MB) or SNS action (the raw message in the notification).
 *                                Spam / virus verdicts are dropped, unverified senders kept and marked. Each SES message
 *                                is claimed once (email_inbound_seen): a repeat during the work gets 503, after it 200.
 *   POST /hooks/email-inbound    SendGrid Inbound Parse (multipart, "raw" off; Caddy: /webhooks/email-inbound). When
 *                                INBOUND_EMAIL_WEBHOOK_KEY is set the Parse URL must carry ?key=<it>.
 *
 * recordInboundEmail writes one inbound "email" activity per conversation (id email_in_<sha256(account:Message-ID)>,
 * the Firebase id, so the same email is never stored twice, also next to the imported Firestore copy); the
 * activities outbox trigger does the rest (inbox, unread, "Customer replied" workflows, the bell). Attachments go to
 * the file store under accounts/<a>/conversations/inbound/<message>/ (10 files / 10 MB). Out-of-office replies and
 * bounces are stored with automated: true + auto_reply, which the triggers leave alone.
 *
 * Settings: SES_INBOUND_DOMAIN (or INBOUND_EMAIL_DOMAIN), SES_INBOUND_TOPIC_ARN, SES_INBOUND_BUCKET, SES_REGION (the
 * bucket's region when the topic ARN does not say it), INBOUND_EMAIL_WEBHOOK_KEY (route tokens + the Parse ?key=; keep
 * the value the Cloud Functions had so their reply addresses keep working), AWS credentials as for sending.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { withTx } from "../db/tx.js";
import * as repo from "../conversations/repo.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { hit } from "../lib/rateLimit.js";
import { envCredentials, signingKey } from "../workflows/ses.js";
import { parseTopicArn, verifySnsSignature, snsDeps as defaultSnsDeps } from "./events.js";
import * as S from "../files/store.js";
import { findMatchingContact } from "../repo/contactMatch.js";
import { matchSupportRecipient, supportInbox } from "../support/desk/inbox.js";

const require = createRequire(import.meta.url);
const H = require("../liveChat/vendor/helpers.cjs");
const { parseInboundMime } = require("./vendor/inboundMime.cjs");

const MAX_TEXT = 50000;
const MAX_FILES = 10;
const MAX_ROUTES = 5;
const MAX_RAW_BYTES = 40 * 1024 * 1024;
const LEASE_MS = 75 * 1000;
const SYSTEM = { type: "system", id: "email-inbound", name: "Inbound email", source: "webhook" };

const clip = (value, max) => String(value ?? "").slice(0, max).toWellFormed();
const domainOf = (address) => String(address || "").toLowerCase().split("@")[1] || "";
const cleanDomain = (d) => String(d || "").trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");

export function inboundConfig(env = process.env, { files = null } = {}) {
  const topicArn = String(env.SES_INBOUND_TOPIC_ARN || "").trim();
  return {
    domain: cleanDomain(env.SES_INBOUND_DOMAIN || env.INBOUND_EMAIL_DOMAIN),
    topicArn,
    bucket: String(env.SES_INBOUND_BUCKET || "").trim(),
    region: parseTopicArn(topicArn)?.region || env.SES_REGION || "ap-southeast-2",
    routeSecret: String(env.INBOUND_EMAIL_WEBHOOK_KEY || ""),
    webhookKey: String(env.INBOUND_EMAIL_WEBHOOK_KEY || ""),
    credentials: envCredentials(env),
    files,
    // Email-to-case: mail to the support inbox (SUPPORT_INBOX_ADDRESS, default support@<inbound domain>) becomes a case
    // of the support desk (src/support/desk/email.js), not a conversation.
    support: supportInbox(env, { domain: cleanDomain(env.SES_INBOUND_DOMAIN || env.INBOUND_EMAIL_DOMAIN) }),
  };
}

/** The support desk takes this e-mail (loaded on first use). -> { outcome } */
async function toSupportDesk(pool, cfg, email) {
  const { receiveDeskEmail } = await import("../support/deskApi.js");
  return receiveDeskEmail(pool, cfg.support, email);
}

export const inboundActivityId = (accountId, messageId) => H.stableId("email_in", `${accountId}:${messageId}`);

/** reply+<token>@<domain> for (sub-account, contact), remembering the route; null without an inbound domain. */
export async function replyToForContact(db, cfg, accountId, contactId) {
  if (!cfg?.domain || !accountId || !contactId) return null;
  const token = H.replyRouteToken(accountId, contactId, cfg.routeSecret);
  await db.query("INSERT INTO email_reply_routes (token, sub_account_id, contact_id) VALUES ($1, $2, $3) ON CONFLICT (token) DO NOTHING", [token, accountId, contactId]);
  return H.buildReplyToAddress(token, cfg.domain);
}

async function contactById(db, accountId, id) {
  const { rows } = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, String(id || "_")]);
  return rows[0] || null;
}
/** The sender's contact by the duplicate rule (repo/contactMatch.js: email first, then phone; an email has no phone). */
async function contactByEmail(db, accountId, email) {
  if (!email) return null;
  return (await findMatchingContact(db, accountId, { email })).contact;
}

/**
 * Whose conversations an email belongs to: one { accountId, contact } per reply+<token> recipient. A token without a
 * row (a reply to mail the Cloud Functions sent) is found from the sender's address: the contacts with that address
 * whose route token is that token. -> { routes, reason } (reason: no_route | unknown_route | contact_gone)
 */
export async function findInboundRoutes(db, cfg, recipients, fromEmail) {
  const tokens = [...new Set((recipients || []).map((a) => H.findReplyToken([a], cfg.domain)).filter(Boolean))].slice(0, MAX_ROUTES);
  const routes = [];
  let reason = "no_route";
  for (const token of tokens) {
    let route = (await db.query("SELECT sub_account_id, contact_id FROM email_reply_routes WHERE token = $1", [token])).rows[0] || null;
    if (!route && fromEmail) {
      const { rows } = await db.query("SELECT id, sub_account_id FROM contacts WHERE email_key = $1 AND deleted_at IS NULL LIMIT 50", [String(fromEmail).toLowerCase()]);
      const hitRow = rows.find((c) => H.replyRouteToken(c.sub_account_id, c.id, cfg.routeSecret) === token);
      if (hitRow) {
        route = { sub_account_id: hitRow.sub_account_id, contact_id: hitRow.id };
        await db.query("INSERT INTO email_reply_routes (token, sub_account_id, contact_id) VALUES ($1, $2, $3) ON CONFLICT (token) DO NOTHING", [token, route.sub_account_id, route.contact_id]);
      }
    }
    if (!route) { if (reason === "no_route") reason = "unknown_route"; continue; }
    const contact = (await contactById(db, route.sub_account_id, route.contact_id)) || (await contactByEmail(db, route.sub_account_id, fromEmail));
    if (!contact) { reason = "contact_gone"; continue; }
    if (!routes.some((r) => r.accountId === route.sub_account_id && r.contact.id === contact.id)) routes.push({ accountId: route.sub_account_id, contact });
  }
  return { routes, reason };
}

/** An email's files in the file store (real attachments before inline images; beyond 10 files / 10 MB: metadata only). */
async function storeFiles(files, accountId, messageId, list) {
  const folder = createHash("sha1").update(String(messageId)).digest("hex").slice(0, 16);
  const ordered = [...(list || [])].sort((a, b) => Number(Boolean(a.inline)) - Number(Boolean(b.inline))).slice(0, MAX_FILES);
  const out = [];
  let stored = 0;
  for (const f of ordered) {
    const meta = { name: clip(f.name || "file", 200), content_type: clip(f.contentType || f.content_type || "application/octet-stream", 100), size: f.data?.length || Number(f.size) || 0 };
    if (files?.dir && Buffer.isBuffer(f.data) && stored + f.data.length <= H.MAX_ATTACHMENT_BYTES) {
      const path = `accounts/${accountId}/conversations/inbound/${folder}/${S.uniqueObjectName(meta.name)}`;
      try {
        await S.writeBuffer(files, path, f.data, { maxBytes: H.MAX_ATTACHMENT_BYTES });
        out.push({ path, url: S.stableUrl(files, path, { absolute: true }), ...meta });
        stored += f.data.length;
        continue;
      } catch {
        /* kept as metadata */
      }
    }
    out.push({ ...meta, url: null, stored: false });
  }
  return out;
}

const contactName = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || "";
const threadIds = (v, max) => (String(v || "").match(/<[^<>\s]{1,400}>/g) || []).slice(-max).join(" ");

/** One inbound email activity (create-only). -> true when written, false for a duplicate. */
export async function writeInboundEmailActivity(pool, {
  accountId, contact, messageId, subject, text, html, fromEmail, toEmail, attachments, provider, receivedAt,
  inReplyTo = "", references = "", autoReply = "", senderVerified = null, mailbox = null,
}) {
  const plain = clip(text || H.htmlToPlain(html), MAX_TEXT);
  return withTx(pool, SYSTEM, async (db) => {
    const sub = await getSubAccountDoc(db, accountId);
    const row = await repo.insertActivity(db, {
      id: inboundActivityId(accountId, messageId), sub_account_id: accountId, agency_id: sub?.agency_id || null, contact_id: contact.id,
      type: "email", direction: "inbound", status: "completed", title: clip(subject || "(no subject)", 300), body: H.stripQuotedReply(plain).slice(0, MAX_TEXT),
      data: {
        email_text_full: plain, contact_name: contactName(contact), contact_email: fromEmail || contact.email || "", from_email: fromEmail || null,
        to_email: toEmail ? clip(toEmail, 1000) : null, owner_email: "", read: false, email_provider: provider, provider_message_id: clip(messageId, 500),
        ...(threadIds(inReplyTo, 1) ? { email_in_reply_to: threadIds(inReplyTo, 1) } : {}),
        ...(threadIds(references, 20) ? { email_references: threadIds(references, 20) } : {}),
        ...(autoReply ? { automated: true, auto_reply: autoReply } : {}),
        ...(senderVerified === false ? { sender_verified: false } : {}),
        ...(attachments?.length ? { attachments } : {}),
        ...(mailbox ? { mailbox_id: mailbox.id, mailbox_email: mailbox.email } : {}),
      },
      created_at: receivedAt || new Date().toISOString(),
    }, { onConflict: "nothing" });
    return Boolean(row);
  });
}

/**
 * Records one email received on the inbound domain in the conversation(s) its reply+ address points to.
 *   email { recipients, fromEmail, subject, text, html, messageId, inReplyTo, references, autoReply, senderVerified,
 *           files: [{ name, contentType, data, inline }], provider, receivedAt }
 * -> { outcome: stored | duplicate | loop | no_route | unknown_route | contact_gone | slow_down, stored }
 */
export async function recordInboundEmail(pool, cfg, email, { routes = null } = {}) {
  if (H.findReplyToken([email.fromEmail], cfg.domain)) return { outcome: "loop", stored: 0 };
  const found = routes ? { routes, reason: "no_route" } : await findInboundRoutes(pool, cfg, email.recipients, email.fromEmail);
  if (!found.routes.length) return { outcome: found.reason, stored: 0 };
  let stored = 0;
  for (const { accountId, contact } of found.routes) {
    if (!(await hit(pool, "email_inbound", accountId, 120)).ok) return { outcome: "slow_down", stored };
    const { rows: known } = await pool.query("SELECT 1 FROM activities WHERE id = $1", [inboundActivityId(accountId, email.messageId)]);
    if (known[0]) continue; // webhooks are delivered more than once: no second copy of its files either
    const attachments = await storeFiles(cfg.files, accountId, email.messageId, email.files);
    const written = await writeInboundEmailActivity(pool, {
      accountId, contact, messageId: email.messageId, subject: email.subject, text: email.text, html: email.html, fromEmail: email.fromEmail,
      toEmail: (email.recipients || []).join(", "), attachments, provider: email.provider, receivedAt: email.receivedAt, inReplyTo: email.inReplyTo,
      references: email.references, autoReply: email.autoReply, senderVerified: email.senderVerified,
    });
    if (written) stored += 1;
  }
  return { outcome: stored ? "stored" : "duplicate", stored };
}

/** Date header -> ISO when sane (within a week), else now. */
function receivedIso(dateHeader) {
  const t = Date.parse(dateHeader || "");
  return Number.isFinite(t) && Math.abs(Date.now() - t) < 7 * 86400000 ? new Date(t).toISOString() : new Date().toISOString();
}

/** One SendGrid Inbound Parse post as recordInboundEmail wants it (inboundEmail.js sendgridEmail). */
export function sendgridEmail(fields, files) {
  let envelope = {};
  try { envelope = JSON.parse(fields.envelope || "{}"); } catch { envelope = {}; }
  const header = (name) => H.headerValue(fields.headers, name) || "";
  const fromEmail = H.extractAddresses(fields.from)[0] || H.extractAddresses(envelope?.from)[0] || "";
  return {
    recipients: H.extractAddresses([...[].concat(envelope?.to || []), fields.to, fields.cc]),
    fromEmail,
    subject: fields.subject,
    text: fields.text,
    html: fields.html,
    messageId: header("Message-ID") || `${fromEmail}|${fields.subject || ""}|${header("Date")}|${createHash("sha1").update(String(fields.text || fields.html || "")).digest("hex")}`,
    inReplyTo: header("In-Reply-To"),
    references: header("References"),
    autoReply: H.autoReplyKind({ header, subject: fields.subject, from: fromEmail, contentType: header("Content-Type") }),
    files: files.filter((f) => /^attachment\d+$/.test(f.field)).map((f) => ({ name: f.filename || f.field, contentType: f.contentType, data: f.data })),
    provider: "inbound_parse",
    receivedAt: receivedIso(header("Date")),
  };
}

/* ---- SES receiving ----------------------------------------------------------------------------------------------- */

const verdict = (receipt, name) => String(receipt?.[name]?.status || "").toUpperCase();

/** DMARC decides; without a DMARC policy a DKIM pass, or an SPF pass of the same domain (sesInbound.js senderVerified). */
export function senderVerified(receipt, fromEmail, envelopeFrom) {
  if (verdict(receipt, "dmarcVerdict") === "FAIL") return false;
  if (verdict(receipt, "dmarcVerdict") === "PASS" || verdict(receipt, "dkimVerdict") === "PASS") return true;
  const from = domainOf(fromEmail);
  const envelope = domainOf(envelopeFrom);
  if (verdict(receipt, "spfVerdict") !== "PASS" || !from || !envelope) return false;
  return from === envelope || from.endsWith(`.${envelope}`) || envelope.endsWith(`.${from}`);
}

const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const OBJECT_KEY = /^[A-Za-z0-9_\-./=+]{1,900}$/;
const finalError = (message) => Object.assign(new Error(message), { final: true });
const sha256hex = (b) => createHash("sha256").update(b).digest("hex");

/** S3 GetObject signed with SigV4 (x-amz-content-sha256 is required by S3). */
export async function s3Get({ bucket, key, region, credentials, fetchImpl = fetch, now = new Date() }) {
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const path = `/${key.split("/").map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/")}`;
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payloadHash = sha256hex("");
  const headers = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, ...(credentials.sessionToken ? { "x-amz-security-token": credentials.sessionToken } : {}) };
  const names = Object.keys(headers).sort();
  const canonical = ["GET", path, "", names.map((k) => `${k}:${headers[k]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${date}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(credentials.secretAccessKey, date, region, "s3")).update(toSign).digest("hex");
  const { host: _h, ...send } = headers;
  return fetchImpl(`https://${host}${path}`, { method: "GET", headers: { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` }, signal: AbortSignal.timeout(30000) });
}

async function rawMessage(msg, cfg, deps) {
  const action = msg.receipt?.action || {};
  if (String(action.type).toUpperCase() === "S3") {
    const bucket = String(action.bucketName || "");
    const key = String(action.objectKey || "");
    const prefix = String(action.objectKeyPrefix || "");
    const keys = [key, ...(prefix && !key.startsWith(prefix) ? [`${prefix.replace(/\/$/, "")}/${key}`] : [])];
    if (!BUCKET.test(bucket) || (cfg.bucket && bucket !== cfg.bucket) || keys.some((k) => !OBJECT_KEY.test(k) || k.includes(".."))) throw finalError("The notification names a bucket or file that isn't ours.");
    const credentials = cfg.credentials ? await cfg.credentials() : null;
    if (!credentials) throw new Error("The platform has no AWS credentials to read received mail with.");
    let res = null;
    for (const k of keys) {
      res = await deps.s3Get({ bucket, key: k, region: cfg.region, credentials });
      if (res.ok) break;
    }
    if (!res.ok) throw new Error(`Reading the received message from S3 failed (HTTP ${res.status}).`);
    if (Number(res.headers?.get?.("content-length")) > MAX_RAW_BYTES) throw finalError("The received message is too large.");
    return Buffer.from(await res.arrayBuffer());
  }
  if (typeof msg.content !== "string" || !msg.content) return null;
  return Buffer.from(msg.content, /^base64$/i.test(String(action.encoding || "")) ? "base64" : "utf8");
}

function sesEmail(raw, { msg, sesId, recipients }) {
  const parsed = parseInboundMime(raw);
  const envelopeFrom = H.extractAddresses(msg.mail?.source)[0] || "";
  const fromEmail = parsed.from?.address || envelopeFrom;
  const nullSender = typeof msg.mail?.source === "string" && !msg.mail.source.replace(/[<>\s]/g, "");
  const received = Date.parse(msg.mail?.timestamp || "");
  return {
    recipients, fromEmail, subject: parsed.subject, text: parsed.text, html: parsed.html, messageId: parsed.messageId || `ses:${sesId}`,
    inReplyTo: parsed.inReplyTo, references: parsed.references.join(" "),
    autoReply: H.autoReplyKind({ header: parsed.header, subject: parsed.subject, from: fromEmail, contentType: parsed.contentType }) || (nullSender ? "auto_reply" : ""),
    senderVerified: senderVerified(msg.receipt, fromEmail, envelopeFrom),
    files: parsed.attachments, provider: "ses",
    receivedAt: new Date(Number.isFinite(received) ? Math.min(received, Date.now()) : Date.now()).toISOString(),
  };
}

const seenId = (sesId) => `email_${createHash("sha256").update(sesId).digest("hex").slice(0, 40)}`;

/** "claimed" | "busy" | "done" */
async function claim(pool, sesId) {
  const { rows } = await pool.query(
    `INSERT INTO email_inbound_seen (id, state, lease_until) VALUES ($1, 'processing', now() + make_interval(secs => $2))
     ON CONFLICT (id) DO UPDATE SET state = 'processing', lease_until = EXCLUDED.lease_until
       WHERE email_inbound_seen.state <> 'done' AND (email_inbound_seen.lease_until IS NULL OR email_inbound_seen.lease_until < now())
     RETURNING state`,
    [seenId(sesId), LEASE_MS / 1000],
  );
  if (rows[0]) return "claimed";
  const { rows: cur } = await pool.query("SELECT state FROM email_inbound_seen WHERE id = $1", [seenId(sesId)]);
  return cur[0]?.state === "done" ? "done" : "busy";
}

/** One "Received" notification -> { status, outcome }. */
export async function receiveSes(pool, cfg, msg, deps) {
  const sesId = String(msg.mail?.messageId || "").trim().slice(0, 200);
  if (msg.notificationType !== "Received" || !sesId) return { status: 200, outcome: "ignored" };
  const envelope = H.extractAddresses(msg.receipt?.recipients);
  const recipients = envelope.length ? envelope : H.extractAddresses(msg.mail?.destination);
  if (!cfg.domain || !recipients.some((a) => domainOf(a) === cfg.domain)) return { status: 200, outcome: "not_our_domain" };
  if (verdict(msg.receipt, "virusVerdict") === "FAIL") return { status: 200, outcome: "virus" };
  if (verdict(msg.receipt, "spamVerdict") === "FAIL") return { status: 200, outcome: "spam" };
  const sender = H.extractAddresses(msg.mail?.commonHeaders?.from)[0] || H.extractAddresses(msg.mail?.source)[0] || "";
  const forSupport = Boolean(matchSupportRecipient(cfg.support, recipients));
  const { routes, reason } = forSupport ? { routes: [], reason: "support" } : await findInboundRoutes(pool, cfg, recipients, sender);
  if (!routes.length && !forSupport) return { status: 200, outcome: reason };
  const state = await claim(pool, sesId);
  if (state === "done") return { status: 200, outcome: "duplicate" };
  if (state === "busy") return { status: 503, outcome: "busy" };
  try {
    const raw = await rawMessage(msg, cfg, deps);
    const parsed = raw ? sesEmail(raw, { msg, sesId, recipients }) : null;
    const result = !parsed ? { outcome: "no_content" }
      : forSupport ? await toSupportDesk(pool, cfg, parsed)
        : await recordInboundEmail(pool, cfg, parsed, { routes });
    if (result.outcome === "slow_down") {
      await pool.query("DELETE FROM email_inbound_seen WHERE id = $1", [seenId(sesId)]);
      return { status: 429, outcome: "slow_down" };
    }
    await pool.query("UPDATE email_inbound_seen SET state = 'done', outcome = $2, lease_until = NULL WHERE id = $1", [seenId(sesId), result.outcome]);
    return { status: 200, outcome: result.outcome };
  } catch (err) {
    await pool.query("DELETE FROM email_inbound_seen WHERE id = $1", [seenId(sesId)]).catch(() => {});
    if (err?.final) return { status: 200, outcome: "refused" };
    throw err;
  }
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Public routes (root app). deps: { verify(payload), get(url), s3Get(args) } (tests inject fakes).
 */
export function inboundEmailRoutes(app, { pool, cfg, deps = {}, log = () => {} }) {
  const d = {
    verify: (p) => verifySnsSignature(p, deps.sns || defaultSnsDeps),
    get: (url) => (deps.sns || defaultSnsDeps).get(url, { timeoutMs: 10000 }),
    s3Get: (args) => s3Get({ ...args, fetchImpl: deps.fetch || fetch }),
    ...deps,
  };
  const REPLY = { no_route: "no route", unknown_route: "unknown route", contact_gone: "contact gone" };

  app.register(async (s) => {
    s.post("/hooks/ses-inbound", { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
      const answer = (status, outcome) => reply.code(status).send({ status: outcome });
      let payload = req.body;
      if (typeof payload === "string") { try { payload = JSON.parse(payload); } catch { payload = null; } }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return answer(400, "invalid_payload");
      if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(payload.Type)) return answer(400, "unsupported_type");
      if (!cfg.topicArn || payload.TopicArn !== cfg.topicArn) {
        log("[ses-inbound] refused: not the platform's inbound topic (SES_INBOUND_TOPIC_ARN).");
        return answer(403, "wrong_topic");
      }
      if ((await d.verify(payload)) !== true) {
        log("[ses-inbound] refused: invalid SNS signature.");
        return answer(403, "invalid_signature");
      }
      try {
        if (payload.Type === "UnsubscribeConfirmation") {
          log("[ses-inbound] the inbound topic was unsubscribed from this URL.");
          return answer(200, "unsubscribed");
        }
        if (payload.Type === "SubscriptionConfirmation") {
          let url = null;
          try { url = new URL(String(payload.SubscribeURL || "")); } catch { url = null; }
          const ok = url && url.protocol === "https:" && [`sns.${cfg.region}.amazonaws.com`, `sns.${cfg.region}.amazonaws.com.cn`].includes(url.hostname)
            && !url.port && !url.username && url.searchParams.get("Action") === "ConfirmSubscription" && url.searchParams.get("TopicArn") === cfg.topicArn;
          if (!ok) return answer(400, "invalid_subscribe_url");
          const r = await d.get(url.toString());
          if (r.status !== 200) throw new Error(`Confirming the SNS subscription failed (HTTP ${r.status}).`);
          log("[ses-inbound] subscription confirmed");
          return answer(200, "subscribed");
        }
        let msg = null;
        try { msg = JSON.parse(String(payload.Message || "")); } catch { msg = null; }
        if (!msg || typeof msg !== "object") return answer(200, "ignored");
        const r = await receiveSes(pool, cfg, msg, d);
        return answer(r.status, r.outcome);
      } catch (err) {
        log(`[ses-inbound] failed: ${err.message}`);
        return answer(500, "error");
      }
    });
  });

  app.register(async (s) => {
    s.addContentTypeParser("multipart/form-data", { parseAs: "buffer", bodyLimit: 30 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    s.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 30 * 1024 * 1024 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body)));
    });
    s.post("/hooks/email-inbound", { bodyLimit: 30 * 1024 * 1024 }, async (req, reply) => {
      if (!cfg.domain) {
        log("[email-inbound] SES_INBOUND_DOMAIN / INBOUND_EMAIL_DOMAIN is not set: post ignored.");
        return reply.code(200).send("inbound email not configured");
      }
      if (cfg.webhookKey && !safeEqual(req.query?.key, cfg.webhookKey)) return reply.code(403).send("forbidden");
      let fields = {};
      let files = [];
      const ctype = String(req.headers["content-type"] || "");
      if (Buffer.isBuffer(req.body) && /multipart\/form-data/i.test(ctype)) ({ fields, files } = H.parseMultipart(req.body, ctype));
      else if (req.body && typeof req.body === "object") fields = req.body;
      try {
        const parsed = sendgridEmail(fields, files);
        if (matchSupportRecipient(cfg.support, parsed.recipients)) {
          const r = await toSupportDesk(pool, cfg, parsed);
          return reply.code(200).send(r.outcome || "ok");
        }
        const { outcome } = await recordInboundEmail(pool, cfg, parsed);
        if (outcome === "slow_down") return reply.code(429).send("slow down");
        return reply.code(200).send(REPLY[outcome] || "ok");
      } catch (err) {
        log(`[email-inbound] failed to store: ${err.message}`);
        return reply.code(500).send("error"); // SendGrid retries
      }
    });
  });
}

/** Housekeeping: SES message claims older than a week. */
export const pruneInboundSeen = (pool) => pool.query("DELETE FROM email_inbound_seen WHERE created_at < now() - interval '7 days'").then((r) => r.rowCount);
