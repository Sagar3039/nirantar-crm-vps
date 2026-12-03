/**
 * Gmail / Outlook inbox sync on the VPS (functions/src/conversations/inboundEmail.js pollMailboxInbound): new inbox
 * mail of every connected mailbox that a contact sent lands in that contact's conversation, as the same inbound
 * "email" activity the reply-address path writes (src/email/inbound.js writeInboundEmailActivity, deduped by
 * Message-ID per sub-account).
 *
 * Worker job (startEmailWorker, src/email/register.js): every minute, mailboxes whose turn it is (not synced for 2
 * minutes, one worker per mailbox: sync_lease_until), one after the other for at most ~50 s. Per mailbox:
 *   Gmail     cursor = historyId. First run: the profile's historyId + inbox mail of the last day
 *             (messages.list in:inbox -from:me after:<1 day>); then users.history.list (messageAdded, INBOX) from the
 *             cursor; an expired cursor (404) starts again like a first run. The cursor moves to the newest history
 *             record handled, so a long backlog is worked through over several runs.
 *   Outlook   cursor = the Graph delta link of mailFolders/inbox/messages (first run: received in the last day);
 *             nextLink pages are followed (5 a run), an expired delta (410) starts again.
 * Who: the mailbox owner must be an active user; the sender must be a contact (by e-mail) of a sub-account the owner
 * can open (the same access rules as the API). Mail from the mailbox itself is skipped. Tokens: src/email/mailboxMail.js
 * (a revoked grant marks the mailbox "needs reconnect" and its sync stops until it is reconnected).
 * Settings: MAILBOX_SYNC_ENABLED=false switches the job off (on by default when an OAuth client is configured).
 */
import { createRequire } from "node:module";
import { getSubAccountDoc, getUserDoc } from "../repo/tenancy.js";
import { checkAccountAccess, checkActiveUser } from "../auth/permissions.js";
import { writeInboundEmailActivity } from "./inbound.js";
import { createMailboxMail, MailboxError } from "./mailboxMail.js";

const require = createRequire(import.meta.url);
const H = require("../liveChat/vendor/helpers.cjs");

const DAY = 24 * 3600 * 1000;
const MAX_MESSAGES = 100;
const READ_SCOPE = { google: /gmail\.(readonly|modify)|mail\.google\.com/, microsoft: /mail\.read/i };

const b64urlDecode = (s) => Buffer.from(String(s || ""), "base64url").toString("utf8");
const gmailHeader = (payload, name) => (payload?.headers || []).find((x) => String(x.name).toLowerCase() === name.toLowerCase())?.value || "";

/** A Gmail payload tree -> { text, html, attachments: [{ name, content_type, size }] } (metadata only, as on Firebase). */
export function gmailParts(payload) {
  const out = { text: "", html: "", attachments: [] };
  const walk = (p) => {
    if (!p) return;
    if (p.filename) out.attachments.push({ name: p.filename, content_type: p.mimeType || "application/octet-stream", size: p.body?.size || 0, url: null, stored: false });
    else if (p.mimeType === "text/plain" && p.body?.data && !out.text) out.text = b64urlDecode(p.body.data);
    else if (p.mimeType === "text/html" && p.body?.data && !out.html) out.html = b64urlDecode(p.body.data);
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

class HttpFail extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createMailboxSync({ pool, cfg, fetchImpl = fetch, now = () => Date.now(), log = () => {}, mail = null }) {
  const mailer = mail || createMailboxMail({ pool, cfg, fetchImpl, now });
  const anyConfigured = Object.values(cfg.providers || {}).some((p) => p.configured);
  const enabled = cfg.enabled && anyConfigured;

  async function getJson(url, token, headers = {}) {
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json", ...headers }, signal: AbortSignal.timeout(20000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpFail(res.status, body?.error?.message || body?.error_description || `HTTP ${res.status}`);
    return body;
  }

  function gmailMessage(full) {
    const p = full.payload;
    const parts = gmailParts(p);
    const from = H.extractAddresses(gmailHeader(p, "From"))[0] || "";
    return {
      messageId: gmailHeader(p, "Message-ID") || `gmail:${full.id}`, from, to: gmailHeader(p, "To"), subject: gmailHeader(p, "Subject"),
      text: parts.text, html: parts.html, attachments: parts.attachments, inReplyTo: gmailHeader(p, "In-Reply-To"), references: gmailHeader(p, "References"),
      autoReply: H.autoReplyKind({ header: (n) => gmailHeader(p, n), subject: gmailHeader(p, "Subject"), from, contentType: gmailHeader(p, "Content-Type") }),
      receivedMs: Number(full.internalDate) || now(),
      labels: full.labelIds || [],
    };
  }

  /** Gmail: -> { messages, cursor } */
  async function gmailChanges(row, token) {
    const G = "https://gmail.googleapis.com/gmail/v1/users/me";
    const firstRun = async () => {
      const prof = await getJson(`${G}/profile`, token);
      const q = encodeURIComponent(`in:inbox -from:me after:${Math.floor((now() - DAY) / 1000)}`);
      const list = await getJson(`${G}/messages?q=${q}&maxResults=50`, token);
      return { ids: (list.messages || []).map((m) => m.id), cursor: String(prof.historyId || "") || null };
    };
    let ids = [];
    let cursor = row.sync_cursor;
    if (!cursor) ({ ids, cursor } = await firstRun());
    else {
      try {
        let pageToken = null;
        for (let page = 0; page < 5 && ids.length < MAX_MESSAGES; page++) {
          const q = new URLSearchParams({ startHistoryId: cursor, historyTypes: "messageAdded", labelId: "INBOX", maxResults: "100", ...(pageToken ? { pageToken } : {}) });
          const h = await getJson(`${G}/history?${q}`, token);
          for (const rec of h.history || []) {
            for (const a of rec.messagesAdded || []) if (a.message?.id && !(a.message.labelIds || []).includes("SENT")) ids.push(a.message.id);
            cursor = String(rec.id || cursor);
            if (ids.length >= MAX_MESSAGES) break;
          }
          if (ids.length < MAX_MESSAGES && h.historyId && !h.nextPageToken) cursor = String(h.historyId);
          pageToken = h.nextPageToken || null;
          if (!pageToken) break;
        }
      } catch (err) {
        if (err.status !== 404) throw err;
        ({ ids, cursor } = await firstRun()); // the history id is too old: start again
      }
    }
    const messages = [];
    for (const id of [...new Set(ids)].slice(0, MAX_MESSAGES)) {
      try {
        messages.push(gmailMessage(await getJson(`${G}/messages/${encodeURIComponent(id)}?format=full`, token)));
      } catch (err) {
        if (err.status !== 404) throw err; // deleted since
      }
    }
    return { messages: messages.filter((m) => m.labels.includes("INBOX") || !m.labels.length), cursor };
  }

  /** Outlook (Graph delta): -> { messages, cursor } */
  async function graphChanges(row, token) {
    const select = "id,internetMessageId,subject,from,toRecipients,receivedDateTime,body,hasAttachments";
    const start = () => `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$select=${select}&$filter=${encodeURIComponent(`receivedDateTime ge ${new Date(now() - DAY).toISOString()}`)}`;
    let url = row.sync_cursor && /^https:\/\/graph\.microsoft\.com\//.test(row.sync_cursor) ? row.sync_cursor : start();
    const items = [];
    let cursor = row.sync_cursor || null;
    const headers = { prefer: 'outlook.body-content-type="text", odata.maxpagesize=50' };
    for (let page = 0; page < 5; page++) {
      let body;
      try {
        body = await getJson(url, token, headers);
      } catch (err) {
        if (err.status === 410 && page === 0 && url !== start()) { url = start(); continue; } // the delta expired: start again
        throw err;
      }
      items.push(...(body.value || []).filter((m) => !m["@removed"]));
      if (body["@odata.deltaLink"]) { cursor = body["@odata.deltaLink"]; break; }
      if (!body["@odata.nextLink"]) break;
      url = body["@odata.nextLink"];
      cursor = url; // continue from here next run when the page budget runs out
    }
    const messages = [];
    for (const m of items.slice(0, MAX_MESSAGES)) {
      let attachments = [];
      if (m.hasAttachments) {
        try {
          const a = await getJson(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(m.id)}/attachments?$select=name,contentType,size`, token);
          attachments = (a.value || []).map((x) => ({ name: x.name, content_type: x.contentType || "application/octet-stream", size: x.size || 0, url: null, stored: false }));
        } catch { /* listed without its files */ }
      }
      const from = String(m.from?.emailAddress?.address || "").toLowerCase();
      messages.push({
        messageId: m.internetMessageId || `graph:${m.id}`, from, to: (m.toRecipients || []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
        subject: m.subject || "", text: m.body?.contentType === "text" ? m.body.content : "", html: m.body?.contentType === "html" ? m.body.content : "",
        attachments, autoReply: H.autoReplyKind({ subject: m.subject || "", from }), receivedMs: Date.parse(m.receivedDateTime) || now(),
      });
    }
    return { messages, cursor };
  }

  /** Contacts with this address in sub-accounts the owner can open. */
  async function contactsFor(email, owner, subCache) {
    const { rows } = await pool.query("SELECT * FROM contacts WHERE email_key = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 20", [String(email).toLowerCase()]);
    const out = [];
    for (const c of rows) {
      if (!subCache.has(c.sub_account_id)) subCache.set(c.sub_account_id, await getSubAccountDoc(pool, c.sub_account_id));
      const sub = subCache.get(c.sub_account_id);
      if (checkAccountAccess({ uid: owner.id, profile: owner, accountId: c.sub_account_id, subAccount: sub }).ok) out.push({ accountId: c.sub_account_id, contact: c });
    }
    return out;
  }

  /** One mailbox. -> activities written */
  async function syncMailbox(row) {
    const owner = await getUserDoc(pool, row.user_id);
    if (!checkActiveUser({ uid: row.user_id }, owner).ok) return 0; // explicit "active" only: messages are written for this person
    if (!READ_SCOPE[row.provider]?.test((row.scopes || []).join(" "))) return 0; // connected without read access
    const token = await mailer.accessToken(row);
    const { messages, cursor } = row.provider === "google" ? await gmailChanges(row, token) : await graphChanges(row, token);
    const self = String(row.email || "").toLowerCase();
    const subCache = new Map();
    let written = 0;
    for (const m of messages) {
      if (!m.from || m.from === self) continue;
      for (const { accountId, contact } of await contactsFor(m.from, { ...owner, id: row.user_id }, subCache)) {
        const ok = await writeInboundEmailActivity(pool, {
          accountId, contact, messageId: m.messageId, subject: m.subject, text: m.text, html: m.html, fromEmail: m.from, toEmail: m.to || row.email,
          attachments: m.attachments, provider: row.provider, receivedAt: new Date(m.receivedMs || now()).toISOString(), inReplyTo: m.inReplyTo,
          references: m.references, autoReply: m.autoReply, mailbox: { id: row.id, email: row.email },
        });
        if (ok) written++;
      }
    }
    await pool.query("UPDATE email_mailboxes SET sync_cursor = $2, last_synced_at = now(), sync_lease_until = NULL, last_error = CASE WHEN status = 'connected' THEN NULL ELSE last_error END WHERE id = $1", [row.id, cursor]);
    return written;
  }

  /** The next mailbox whose turn it is (claimed), or null. */
  async function claimNext() {
    const { rows } = await pool.query(
      `UPDATE email_mailboxes m SET sync_lease_until = now() + interval '5 minutes' FROM (
         SELECT id FROM email_mailboxes
          WHERE status = 'connected' AND (sync_lease_until IS NULL OR sync_lease_until < now()) AND (last_synced_at IS NULL OR last_synced_at < now() - interval '2 minutes')
          ORDER BY last_synced_at NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED) x
       WHERE m.id = x.id RETURNING m.*`,
    );
    return rows[0] || null;
  }

  /** Syncs one mailbox whose turn it is. -> 1 when one was synced (or failed), 0 when none is due. */
  async function runOnce() {
    if (!enabled) return 0;
    const row = await claimNext();
    if (!row) return 0;
    try {
      const n = await syncMailbox(row);
      if (n) log(`mailbox ${row.id} (${row.provider}): ${n} new email${n === 1 ? "" : "s"}`);
    } catch (err) {
      const msg = String(err?.message || err).slice(0, 300);
      if (!(err instanceof MailboxError)) log(`mailbox ${row.id} (${row.provider}) sync failed: ${msg}`);
      await pool.query("UPDATE email_mailboxes SET last_synced_at = now(), sync_lease_until = NULL, last_error = $2 WHERE id = $1", [row.id, msg]).catch(() => {});
    }
    return 1;
  }

  /** Every mailbox that is due, within `maxMs`. -> how many were handled */
  async function runDue({ maxMs = 50000 } = {}) {
    const started = Date.now();
    let n = 0;
    while (Date.now() - started < maxMs && (await runOnce())) n++;
    return n;
  }

  return { enabled, runOnce, runDue, syncMailbox };
}
