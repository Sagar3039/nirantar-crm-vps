/**
 * Inbound email -> Conversations.
 *
 * 1. emailInbound (HTTPS): SendGrid Inbound Parse webhook (multipart/form-data, "raw" OFF). Outgoing SendGrid mail
 *    carries Reply-To reply+<token>@INBOUND_EMAIL_DOMAIN (email.js); EmailReplyRoute/<token> maps the token to the
 *    sub-account + contact, so a reply lands in the right conversation. Writes an inbound "email" Activity (subject,
 *    text, attachments stored in Storage). Optional shared secret: INBOUND_EMAIL_WEBHOOK_KEY must then be passed as
 *    ?key=... in the Inbound Parse URL. Without INBOUND_EMAIL_DOMAIN the endpoint accepts and ignores posts.
 *
 * 2. pollMailboxInbound (every 5 min): for every connected Gmail / Outlook mailbox that granted read access, fetches
 *    new inbox messages and records the ones sent by a contact the mailbox owner can access, deduped by Message-ID.
 *
 * Both write Activity ids derived from `${accountId}:${Message-ID}` so the same email is never stored twice.
 */
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const crypto = require("node:crypto");
const { db } = require("../lib/admin");
const { loadSubAccount } = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const mailbox = require("../mailbox");
const H = require("./helpers");

const MAX_BODY_BYTES = 30 * 1024 * 1024;
const MAX_TEXT = 50000;

function contactName(c) {
  return `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || c.email || "";
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Date header -> ISO, only when sane (within a week of now); otherwise now. */
function receivedIso(dateHeader) {
  const t = Date.parse(dateHeader || "");
  if (Number.isFinite(t) && Math.abs(Date.now() - t) < 7 * 86400000) return new Date(t).toISOString();
  return new Date().toISOString();
}

/**
 * Writes one inbound email Activity (create-only: an existing id means we already have it).
 * Returns true when written, false when it was a duplicate.
 */
async function writeInboundEmailActivity({ accountId, contact, messageId, subject, text, html, fromEmail, toEmail, attachments, provider, receivedAt }) {
  const id = H.stableId("email_in", `${accountId}:${messageId}`);
  const plain = String(text || H.htmlToPlain(html) || "").slice(0, MAX_TEXT);
  try {
    await db.collection("Activity").doc(id).create({
      type: "email",
      title: String(subject || "(no subject)").slice(0, 300),
      description: H.stripQuotedReply(plain).slice(0, MAX_TEXT),
      email_text_full: plain,
      contact_id: contact.id,
      contact_name: contactName(contact),
      contact_email: fromEmail || contact.email || "",
      sub_account_id: accountId,
      from_email: fromEmail || null,
      to_email: toEmail || null,
      owner_email: "",
      status: "completed",
      read: false,
      direction: "inbound",
      email_provider: provider,
      provider_message_id: String(messageId).slice(0, 500),
      ...(attachments?.length ? { attachments } : {}),
      created_date: receivedAt || new Date().toISOString(),
      updated_date: new Date().toISOString(),
    });
    return true;
  } catch (err) {
    if (err?.code === 6 || /already exists/i.test(err?.message || "")) return false;
    throw err;
  }
}

// ---- 1. SendGrid Inbound Parse ------------------------------------------------------

const emailInbound = onRequest({ timeoutSeconds: 120, memory: "512MiB", maxInstances: 10 }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).send("POST only");
    return;
  }
  const domain = H.normalizeDomain(process.env.INBOUND_EMAIL_DOMAIN || "");
  if (!domain) {
    console.warn("[emailInbound] INBOUND_EMAIL_DOMAIN is not configured - ignoring post.");
    res.status(200).send("inbound email not configured");
    return;
  }
  const key = process.env.INBOUND_EMAIL_WEBHOOK_KEY || "";
  if (key && !safeEqual(req.query?.key, key)) {
    res.status(403).send("forbidden");
    return;
  }
  const raw = req.rawBody;
  if (raw && raw.length > MAX_BODY_BYTES) {
    res.status(413).send("too large");
    return;
  }

  let fields = {};
  let files = [];
  const ctype = String(req.headers["content-type"] || "");
  if (/multipart\/form-data/i.test(ctype) && raw) {
    ({ fields, files } = H.parseMultipart(raw, ctype));
  } else if (req.body && typeof req.body === "object") {
    fields = req.body;
  }

  let envelope = {};
  try { envelope = JSON.parse(fields.envelope || "{}"); } catch { envelope = {}; }
  const recipients = H.extractAddresses([envelope.to, fields.to, fields.cc]);
  const token = H.findReplyToken(recipients, domain);
  if (!token) {
    console.log("[emailInbound] no reply+ routing address in", recipients.join(", "));
    res.status(200).send("no route");
    return;
  }

  const route = await db.collection("EmailReplyRoute").doc(token).get();
  if (!route.exists) {
    res.status(200).send("unknown route");
    return;
  }
  const { sub_account_id: accountId, contact_id: contactId } = route.data();
  const cSnap = await db.collection("Contact").doc(String(contactId || "_")).get();
  if (!cSnap.exists || cSnap.data().sub_account_id !== accountId) {
    res.status(200).send("contact gone");
    return;
  }
  const contact = { id: cSnap.id, ...cSnap.data() };

  try {
    await enforceRateLimit("email_inbound", accountId, 120);
  } catch {
    res.status(429).send("slow down"); // SendGrid retries later
    return;
  }

  const fromEmail = H.extractAddresses(fields.from)[0] || H.extractAddresses(envelope.from)[0] || "";
  const messageId = H.headerValue(fields.headers, "Message-ID") ||
    `${fromEmail}|${fields.subject || ""}|${H.headerValue(fields.headers, "Date") || ""}|${crypto.createHash("sha1").update(String(fields.text || fields.html || "")).digest("hex")}`;

  // Attachments: store up to 10 files / 10 MB in Storage; anything beyond is kept as metadata only.
  const attachments = [];
  let stored = 0;
  const folder = crypto.createHash("sha1").update(messageId).digest("hex").slice(0, 16);
  for (const f of files.filter((x) => /^attachment\d+$/.test(x.field)).slice(0, 10)) {
    const meta = { name: f.filename || f.field, content_type: f.contentType, size: f.data.length };
    if (stored + f.data.length <= H.MAX_ATTACHMENT_BYTES) {
      try {
        attachments.push(await require("./storage").saveInboundFile(accountId, folder, meta.name, meta.content_type, f.data));
        stored += f.data.length;
        continue;
      } catch (err) {
        console.warn("[emailInbound] could not store attachment:", err.message);
      }
    }
    attachments.push({ ...meta, url: null, stored: false });
  }

  try {
    const written = await writeInboundEmailActivity({
      accountId,
      contact,
      messageId,
      subject: fields.subject,
      text: fields.text,
      html: fields.html,
      fromEmail,
      toEmail: recipients.join(", "),
      attachments,
      provider: "inbound_parse",
      receivedAt: receivedIso(H.headerValue(fields.headers, "Date")),
    });
    console.log(`[emailInbound] ${written ? "stored" : "duplicate"} reply from ${fromEmail} for ${accountId}/${contact.id}`);
  } catch (err) {
    console.error("[emailInbound] failed to store:", err);
    res.status(500).send("error"); // SendGrid retries
    return;
  }
  res.status(200).send("ok");
});

// ---- 2. Gmail / Outlook inbox poll ---------------------------------------------------

function b64urlDecode(s) {
  return Buffer.from(String(s || "").replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function gmailHeader(payload, name) {
  const h = (payload?.headers || []).find((x) => String(x.name).toLowerCase() === name.toLowerCase());
  return h ? h.value : "";
}

/** Walks a Gmail payload tree -> { text, html, attachments: [{name, content_type, size}] }. */
function gmailParts(payload) {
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

async function fetchJson(url, accessToken, extraHeaders = {}) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", ...extraHeaders } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body?.error?.message || `HTTP ${r.status}`);
  return body;
}

/** New inbox messages since `sinceMs` as normalized objects. */
async function fetchNewMessages(conn, accessToken, sinceMs) {
  const out = [];
  if (conn.provider === "google") {
    const q = encodeURIComponent(`in:inbox -from:me after:${Math.floor(sinceMs / 1000)}`);
    const list = await fetchJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=50`, accessToken);
    for (const m of list.messages || []) {
      const full = await fetchJson(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=full`, accessToken);
      const parts = gmailParts(full.payload);
      out.push({
        id: m.id,
        messageId: gmailHeader(full.payload, "Message-ID") || `gmail:${m.id}`,
        from: H.extractAddresses(gmailHeader(full.payload, "From"))[0] || "",
        to: gmailHeader(full.payload, "To"),
        subject: gmailHeader(full.payload, "Subject"),
        text: parts.text,
        html: parts.html,
        attachments: parts.attachments,
        receivedMs: Number(full.internalDate) || Date.now(),
      });
    }
    return out;
  }
  const since = new Date(sinceMs).toISOString();
  const url = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages" +
    `?$filter=${encodeURIComponent(`receivedDateTime gt ${since}`)}&$orderby=receivedDateTime%20asc&$top=50` +
    "&$select=id,internetMessageId,subject,from,toRecipients,receivedDateTime,body,hasAttachments";
  const list = await fetchJson(url, accessToken, { Prefer: 'outlook.body-content-type="text"' });
  for (const m of list.value || []) {
    let attachments = [];
    if (m.hasAttachments) {
      try {
        const a = await fetchJson(`https://graph.microsoft.com/v1.0/me/messages/${m.id}/attachments?$select=name,contentType,size`, accessToken);
        attachments = (a.value || []).map((x) => ({ name: x.name, content_type: x.contentType || "application/octet-stream", size: x.size || 0, url: null, stored: false }));
      } catch (err) {
        console.warn("[pollMailboxInbound] attachment list failed:", err.message);
      }
    }
    out.push({
      id: m.id,
      messageId: m.internetMessageId || `graph:${m.id}`,
      from: String(m.from?.emailAddress?.address || "").toLowerCase(),
      to: (m.toRecipients || []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
      subject: m.subject || "",
      text: m.body?.contentType === "text" ? m.body.content : "",
      html: m.body?.contentType === "html" ? m.body.content : "",
      attachments,
      receivedMs: Date.parse(m.receivedDateTime) || Date.now(),
    });
  }
  return out;
}

/** Contacts with this email in sub-accounts the mailbox owner can access. */
async function contactsForSender(email, profile, uid, subCache) {
  const variants = Array.from(new Set([email, email.toLowerCase()]));
  const snap = await db.collection("Contact").where("email", "in", variants).limit(20).get();
  const out = [];
  for (const d of snap.docs) {
    const accId = d.data().sub_account_id;
    if (!accId) continue;
    if (!subCache.has(accId)) subCache.set(accId, await loadSubAccount(accId));
    if (H.userCanAccessSubAccount(profile, subCache.get(accId), uid)) out.push({ accountId: accId, contact: { id: d.id, ...d.data() } });
  }
  return out;
}

/** Polls one connection. Returns the number of Activities written. Exported for tests. */
async function pollConnection(conn, { fetchMessages = fetchNewMessages, getToken = mailbox.getValidAccessToken } = {}) {
  const userSnap = await db.collection("Users").doc(conn.uid).get();
  const profile = userSnap.exists ? userSnap.data() : null;
  // Explicit "active" only: messages are written as this person, so they must be an approved member.
  if (!profile || profile.status !== "active") return 0;

  const lastSync = Date.parse(conn.inbound_synced_at || "") || 0;
  const sinceMs = Math.max(lastSync, Date.now() - 24 * 3600 * 1000); // first run: the last day only
  const token = await getToken(conn);
  const messages = await fetchMessages(conn, token, sinceMs);
  const subCache = new Map();
  let written = 0;
  let newest = sinceMs;
  for (const m of messages) {
    newest = Math.max(newest, m.receivedMs || 0);
    if (!m.from || m.from === String(conn.email || "").toLowerCase()) continue;
    const matches = await contactsForSender(m.from, profile, conn.uid, subCache);
    for (const { accountId, contact } of matches) {
      const ok = await writeInboundEmailActivity({
        accountId,
        contact,
        messageId: m.messageId,
        subject: m.subject,
        text: m.text,
        html: m.html,
        fromEmail: m.from,
        toEmail: m.to || conn.email,
        attachments: m.attachments,
        provider: conn.provider,
        receivedAt: new Date(m.receivedMs || Date.now()).toISOString(),
      });
      if (ok) written++;
    }
  }
  await db.collection(mailbox.CONNECTIONS).doc(conn.id).set(
    { inbound_synced_at: new Date(Math.max(newest, lastSync)).toISOString(), inbound_last_poll_at: new Date().toISOString(), inbound_error: null },
    { merge: true }
  );
  return written;
}

const pollMailboxInbound = onSchedule(
  { schedule: "every 5 minutes", timeoutSeconds: 300, secrets: mailbox.MAILBOX_SECRETS, retryCount: 0 },
  async () => {
    if (!mailbox.encKey()) {
      console.log("[pollMailboxInbound] mailbox sync is not configured (MAILBOX_TOKEN_ENCRYPTION_KEY missing).");
      return;
    }
    const snap = await db.collection(mailbox.CONNECTIONS).where("status", "==", "connected").limit(200).get();
    const started = Date.now();
    let total = 0;
    for (const d of snap.docs) {
      if (Date.now() - started > 240 * 1000) break; // stay inside the timeout; the rest go next run
      const conn = { id: d.id, ...d.data() };
      const cfg = mailbox.PROVIDERS[conn.provider];
      if (!cfg?.hasReadScope?.(conn.scopes)) continue; // connected before read access was requested
      try {
        total += await pollConnection(conn);
      } catch (err) {
        console.warn(`[pollMailboxInbound] ${conn.provider} ${conn.email}:`, err.message);
        await d.ref.set({ inbound_error: String(err.message || err).slice(0, 300), inbound_last_poll_at: new Date().toISOString() }, { merge: true }).catch(() => {});
      }
    }
    if (total) console.log(`[pollMailboxInbound] stored ${total} inbound emails`);
  }
);

module.exports = {
  cloudFunctions: { emailInbound, pollMailboxInbound },
  writeInboundEmailActivity,
  pollConnection,
  gmailParts,
};
