/**
 * Sending through a person's connected Gmail / Outlook mailbox on the VPS, and its access tokens
 * (functions/src/mailbox.js getValidAccessToken, resolveSendingMailbox, sendFromMailbox).
 *
 *   createMailboxMail({ pool, cfg, fetchImpl, now })
 *     .resolve(uid, provider?)   the mailbox to send from: the chosen provider (which must be connected, else a
 *                                MailboxError "failed-precondition"), else the person's default connected mailbox,
 *                                else any connected one, else null (the caller uses the workspace's SES sender)
 *     .accessToken(row)          a valid access token: the stored one while it has 5 minutes left, else refreshed with
 *                                the sealed refresh token (Microsoft rotates it: the new one is stored). invalid_grant /
 *                                unauthorized_client / interaction_required -> the mailbox is marked status 'error'
 *                                ("needs_reauth" in My Profile) and a MailboxError asks the person to reconnect.
 *     .send(row, { to, cc, bcc, subject, text, html, replyTo, fromName, attachments, headers })
 *                                Gmail users.messages.send (raw RFC 5322; with attachments the media upload endpoint) or
 *                                Microsoft Graph /me/sendMail (attachments inline, 3 MB). -> { id, threadId?, from, to, provider }
 * Tokens live sealed with CREDENTIALS_KEY in email_mailboxes.token_enc: { refresh_token, access_token, expires_at }.
 */
import { randomBytes } from "node:crypto";
import { createSecretBox } from "../lib/secretBox.js";

export class MailboxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = code === "failed-precondition" ? 412 : code === "invalid-argument" ? 400 : 503;
  }
}

const LABEL = { google: "Gmail", microsoft: "Outlook" };
const REAUTH = new Set(["invalid_grant", "unauthorized_client", "interaction_required"]);
const GRAPH_INLINE_ATTACHMENT_LIMIT = 3 * 1024 * 1024;

const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const stripCrlf = (v) => String(v || "").replace(/[\r\n]+/g, " ").trim();
const encodeHeaderValue = (v) => {
  const s = stripCrlf(v);
  return PRINTABLE_ASCII.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
};
function formatAddress(email, name) {
  const addr = stripCrlf(email);
  const display = stripCrlf(name).replace(/["\\]/g, "");
  if (!display) return addr;
  return PRINTABLE_ASCII.test(display) ? `"${display}" <${addr}>` : `${encodeHeaderValue(display)} <${addr}>`;
}
const wrap64 = (buf) => (Buffer.from(buf).toString("base64").match(/.{1,76}/g) || [""]).join("\r\n");

export function htmlToText(html) {
  return String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6])>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}
export function textToHtml(text) {
  const escaped = String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");
  return `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${escaped}</div>`;
}

const RESERVED_MIME_HEADER = /^(from|to|cc|bcc|subject|reply-to|sender|date|message-id|mime-version|content-.*|return-path|received|dkim-signature)$/i;
/** Extra headers (List-Unsubscribe, ...): safe names, no CR / LF, no core headers. */
export function extraHeaderLines(headers) {
  if (!headers || typeof headers !== "object") return [];
  const lines = [];
  for (const [k, v] of Object.entries(headers).slice(0, 20)) {
    const key = String(k || "").trim();
    if (!/^[A-Za-z0-9-]{1,76}$/.test(key) || RESERVED_MIME_HEADER.test(key)) continue;
    const value = stripCrlf(String(v ?? "")).slice(0, 2000);
    if (value) lines.push(`${key}: ${value}`);
  }
  return lines;
}

/** RFC 5322 message: multipart/alternative (text + html), wrapped in multipart/mixed with the attachments. */
export function buildMimeMessage({ fromEmail, fromName, to, cc = [], bcc = [], replyTo, subject, text, html, attachments = [], headers = null, now = Date.now() }) {
  const alt = `nirantar_${randomBytes(12).toString("hex")}`;
  const altPart = [
    `--${alt}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap64(Buffer.from(String(text || ""), "utf8")),
    `--${alt}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap64(Buffer.from(String(html || ""), "utf8")),
    `--${alt}--`,
  ];
  const head = [
    `From: ${formatAddress(fromEmail, fromName)}`,
    `To: ${to.map(stripCrlf).join(", ")}`,
    ...(cc.length ? [`Cc: ${cc.map(stripCrlf).join(", ")}`] : []),
    ...(bcc.length ? [`Bcc: ${bcc.map(stripCrlf).join(", ")}`] : []), // Gmail delivers to these and takes the line out
    ...(replyTo ? [`Reply-To: ${stripCrlf(replyTo)}`] : []),
    `Subject: ${encodeHeaderValue(subject)}`,
    `Date: ${new Date(now).toUTCString()}`,
    ...extraHeaderLines(headers),
    "MIME-Version: 1.0",
  ];
  if (!attachments.length) return [...head, `Content-Type: multipart/alternative; boundary="${alt}"`, "", ...altPart, ""].join("\r\n");
  const mixed = `nirantar_mixed_${randomBytes(12).toString("hex")}`;
  const lines = [...head, `Content-Type: multipart/mixed; boundary="${mixed}"`, "", `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "", ...altPart];
  for (const a of attachments) {
    const name = encodeHeaderValue(String(a.filename || "file").replace(/["\\]/g, ""));
    lines.push(`--${mixed}`, `Content-Type: ${stripCrlf(a.content_type || a.contentType || "application/octet-stream")}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", wrap64(a.data || a.content));
  }
  lines.push(`--${mixed}--`, "");
  return lines.join("\r\n");
}

export function createMailboxMail({ pool, cfg, fetchImpl = fetch, now = () => Date.now() }) {
  const box = () => createSecretBox(cfg.credentialsKey);

  async function markNeedsReauth(row, message) {
    await pool.query("UPDATE email_mailboxes SET status = 'error', last_error = $2, updated_at = now() WHERE id = $1 AND status = 'connected'", [row.id, String(message).slice(0, 300)]);
  }

  async function accessToken(row) {
    const p = cfg.providers[row.provider];
    if (!p?.configured) throw new MailboxError("failed-precondition", `${LABEL[row.provider] || "Mailbox"} synchronization is not set up on this server.`);
    let t = {};
    try { t = JSON.parse(box().open(row.token_enc)); } catch { t = {}; }
    if (t.access_token && Number(t.expires_at || 0) > now() + 5 * 60 * 1000) return t.access_token;
    if (!t.refresh_token) {
      await markNeedsReauth(row, "No refresh token stored.");
      throw new MailboxError("failed-precondition", `${p.label} needs to be reconnected from My Profile → Email Synchronization.`);
    }
    const params = new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: p.clientId, client_secret: p.clientSecret });
    if (row.provider === "microsoft") params.set("scope", p.scopes.join(" "));
    let res;
    let body = {};
    try {
      res = await fetchImpl(p.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: params, signal: AbortSignal.timeout(15000) });
      body = await res.json().catch(() => ({}));
    } catch (err) {
      throw new MailboxError("unavailable", `${p.label}: could not refresh access token (${err.message}).`);
    }
    if (!res.ok || !body.access_token) {
      const msg = String(body?.error_description || body?.error?.message || body?.error || `HTTP ${res.status}`).slice(0, 300);
      if (REAUTH.has(body?.error)) {
        await markNeedsReauth(row, msg);
        throw new MailboxError("failed-precondition", `Your ${p.label} connection (${row.email}) has expired or was revoked. Reconnect it from My Profile → Email Synchronization.`);
      }
      throw new MailboxError("unavailable", `${p.label}: could not refresh access token (${msg}).`);
    }
    const next = { refresh_token: body.refresh_token || t.refresh_token, access_token: body.access_token, expires_at: now() + Math.max(60, Number(body.expires_in || 3600) - 60) * 1000 };
    await pool.query("UPDATE email_mailboxes SET token_enc = $2, status = 'connected', last_error = NULL, updated_at = now() WHERE id = $1", [row.id, box().seal(JSON.stringify(next))]);
    return body.access_token;
  }

  async function resolve(uid, requestedProvider = null) {
    if (!uid) return null;
    if (requestedProvider) {
      if (!LABEL[requestedProvider]) throw new MailboxError("invalid-argument", "mailboxProvider must be \"google\" or \"microsoft\".");
      const { rows } = await pool.query("SELECT * FROM email_mailboxes WHERE user_id = $1 AND provider = $2 AND status IN ('connected', 'error') ORDER BY updated_at DESC LIMIT 1", [uid, requestedProvider]);
      if (!rows[0]) throw new MailboxError("failed-precondition", `${LABEL[requestedProvider]} is not synchronized for your user. Connect it from My Profile → Email Synchronization.`);
      return rows[0];
    }
    const { rows } = await pool.query("SELECT * FROM email_mailboxes WHERE user_id = $1 AND status = 'connected' ORDER BY is_default DESC, created_at", [uid]);
    return rows.find((r) => cfg.providers[r.provider]?.configured) || null; // a provider switched off on this server: the workspace sender
  }

  async function sendViaGmail(row, token, msg) {
    const mime = buildMimeMessage({ ...msg, fromEmail: row.email, now: now() });
    const res = msg.attachments.length
      ? await fetchImpl("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "message/rfc822" }, body: mime, signal: AbortSignal.timeout(60000) })
      : await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ raw: Buffer.from(mime, "utf8").toString("base64url") }), signal: AbortSignal.timeout(30000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const m = body?.error?.message || `HTTP ${res.status}`;
      if (res.status === 401) await markNeedsReauth(row, m);
      if (res.status === 401 || res.status === 403) throw new MailboxError("failed-precondition", `Gmail rejected the send (${m}). Reconnect Gmail from My Profile.`);
      throw new MailboxError("unavailable", `Gmail API: ${m}`);
    }
    return { id: body.id || null, threadId: body.threadId || null };
  }

  async function sendViaGraph(row, token, msg) {
    const bytes = msg.attachments.reduce((n, a) => n + ((a.data || a.content)?.length || 0), 0);
    if (bytes > GRAPH_INLINE_ATTACHMENT_LIMIT) throw new MailboxError("invalid-argument", "Outlook accepts up to 3 MB of attachments per message. Remove a file or share it as a link.");
    // Microsoft Graph only accepts custom "x-" headers
    const xs = extraHeaderLines(msg.headers).map((l) => l.split(/:\s(.*)/s)).filter(([name]) => /^x-/i.test(name)).slice(0, 5);
    const payload = {
      message: {
        subject: stripCrlf(msg.subject),
        body: { contentType: "HTML", content: msg.html },
        toRecipients: msg.to.map((address) => ({ emailAddress: { address } })),
        ...(msg.cc.length ? { ccRecipients: msg.cc.map((address) => ({ emailAddress: { address } })) } : {}),
        ...(msg.bcc.length ? { bccRecipients: msg.bcc.map((address) => ({ emailAddress: { address } })) } : {}),
        ...(msg.replyTo ? { replyTo: [{ emailAddress: { address: msg.replyTo } }] } : {}),
        ...(xs.length ? { internetMessageHeaders: xs.map(([name, value]) => ({ name, value })) } : {}),
        ...(msg.attachments.length ? {
          attachments: msg.attachments.map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.filename, contentType: a.content_type || a.contentType || "application/octet-stream", contentBytes: Buffer.from(a.data || a.content).toString("base64") })),
        } : {}),
      },
      saveToSentItems: true,
    };
    const res = await fetchImpl("https://graph.microsoft.com/v1.0/me/sendMail", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60000) });
    if (res.status !== 202 && !res.ok) {
      const body = await res.json().catch(() => ({}));
      const m = body?.error?.message || `HTTP ${res.status}`;
      if (res.status === 401) await markNeedsReauth(row, m);
      if (res.status === 401 || res.status === 403) throw new MailboxError("failed-precondition", `Outlook rejected the send (${m}). Reconnect Outlook from My Profile.`);
      throw new MailboxError("unavailable", `Microsoft Graph: ${m}`);
    }
    return { id: res.headers?.get?.("request-id") || null };
  }

  async function send(row, { to, cc = [], bcc = [], subject, text, html, replyTo, fromName, attachments, headers }) {
    const recipients = Array.isArray(to) ? to : [to];
    const msg = {
      to: recipients, cc, bcc, subject: String(subject || "").trim(), text: text || htmlToText(html), html: html || textToHtml(text), replyTo: replyTo || null, fromName,
      attachments: attachments || [], headers: headers || null,
    };
    const token = await accessToken(row);
    const r = row.provider === "google" ? await sendViaGmail(row, token, msg) : await sendViaGraph(row, token, msg);
    return { success: true, id: r.id || null, ...(r.threadId ? { threadId: r.threadId } : {}), from: row.email, to: recipients, provider: row.provider, mailbox_id: row.id };
  }

  return { resolve, accessToken, send };
}

/**
 * The workflow "email" service with the mailbox in front (functions/src/automation/runner.js resolveWorkflowSender):
 * a step whose workflow owner still has access gets the owner's connected mailbox (the chosen provider, else their
 * default) unless the step picked a service transport; a chosen mailbox that is gone falls back to the sub-account's
 * sender. Everything else is the email service as it was.
 */
const SERVICE_TRANSPORTS = new Set(["sendgrid", "ses", "service"]);
export function withMailboxSender(email, mail) {
  if (!email || !mail) return email;
  return {
    ...email,
    idempotent: email.idempotent,
    async send(args) {
      const { mailboxOwner = null, mailboxProvider = null, transport = null, ...rest } = args || {};
      if (mailboxOwner && !SERVICE_TRANSPORTS.has(transport)) {
        let row = null;
        try {
          row = await mail.resolve(mailboxOwner, mailboxProvider || null);
        } catch (err) {
          if (!mailboxProvider) throw err;
          row = null;
        }
        if (row) return mail.send(row, { to: rest.to, subject: rest.subject, text: rest.text, html: rest.html, replyTo: rest.replyTo, fromName: rest.fromName, headers: rest.headers, attachments: rest.attachments });
      }
      return email.send(rest);
    },
  };
}
