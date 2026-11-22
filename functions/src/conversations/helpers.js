/**
 * Conversations (unified inbox) - pure helpers shared by sendSms / sendEmail / the inbound webhooks / the
 * scheduled-send and mailbox-poll jobs. No Firebase imports here so everything is unit-tested
 * (functions/test/conversations-helpers.test.js).
 */
const crypto = require("node:crypto");

// ---- Do Not Disturb ---------------------------------------------------------

/** DND map of a contact. Older contacts written by the inbox panel used `dnd`; the rest of the app uses `dnd_settings`. */
function dndOf(contact) {
  return { ...(contact?.dnd || {}), ...(contact?.dnd_settings || {}) };
}

/**
 * Is `channel` ("sms" | "whatsapp" | "email" | "calls") blocked for this contact?
 * `all` is the contact's global DND switch and blocks every channel.
 */
function isChannelDnd(contact, channel) {
  const dnd = dndOf(contact);
  return Boolean(dnd.all || dnd[channel]);
}

const CHANNEL_LABEL = { sms: "SMS", whatsapp: "WhatsApp", email: "email", calls: "calls" };

/** The user-facing refusal text when DND blocks a manual send. */
function dndRefusalMessage(contact, channel) {
  const dnd = dndOf(contact);
  const name = [contact?.first_name, contact?.last_name].filter(Boolean).join(" ").trim() || contact?.name || "This contact";
  if (dnd.all) return `${name} has Do Not Disturb turned on for all channels. Turn it off on the contact's DND settings to message them.`;
  return `${name} has Do Not Disturb turned on for ${CHANNEL_LABEL[channel] || channel}. Turn it off on the contact's DND settings, or use another channel.`;
}

// ---- STOP / START keywords --------------------------------------------------

const STOP_WORDS = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"]);
const START_WORDS = new Set(["START", "UNSTOP"]);

/** The message as one upper-case keyword ("stop." -> "STOP"), or null when it is more than one word. */
function optKeywordToken(body) {
  const word = String(body || "").trim().replace(/[.!?,;:'"\s]+$/g, "").replace(/^[.!?,;:'"\s]+/g, "").toUpperCase();
  return !word || /\s/.test(word) ? null : word;
}

/**
 * The sub-account's extra opt-out keywords (Settings > Compliance, "Opt-out keywords": comma or space
 * separated). START words can't be turned into opt-out words.
 */
function customOptOutWords(value) {
  return String(value || "")
    .toUpperCase()
    .split(/[\s,;]+/)
    .filter((w) => /^[A-Z0-9]{2,20}$/.test(w) && !START_WORDS.has(w));
}

/**
 * "stop" | "start" | null. Only a message that is JUST the keyword counts ("stop." / " Stop " yes, "don't stop" no).
 * `stopWords` adds the sub-account's own opt-out keywords to the standard ones.
 */
function parseOptKeyword(body, { stopWords = [] } = {}) {
  const word = optKeywordToken(body);
  if (!word) return null;
  if (STOP_WORDS.has(word) || stopWords.includes(word)) return "stop";
  if (START_WORDS.has(word)) return "start";
  return null;
}

/** The new dnd_settings after an opt-out / opt-in keyword on `channel` ("sms" | "whatsapp"). */
function applyOptKeyword(dndSettings, channel, keyword) {
  const next = { ...(dndSettings || {}) };
  if (keyword === "stop") next[channel] = true;
  if (keyword === "start") {
    next[channel] = false;
    // A global DND switched on by a previous STOP-to-all is not ours to clear; only the channel flag.
  }
  return next;
}

function optConfirmationText(keyword, businessName) {
  const who = businessName ? ` from ${businessName}` : "";
  return keyword === "stop"
    ? `You have been unsubscribed and will not receive more messages${who}. Reply START to subscribe again.`
    : `You have been resubscribed to messages${who}. Reply STOP to unsubscribe.`;
}

function escapeXml(s) {
  return String(s || "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
}

function twimlMessage(text) {
  return text ? `<Response><Message>${escapeXml(text)}</Message></Response>` : "<Response></Response>";
}

// ---- Inbound MMS --------------------------------------------------------------

/** Twilio inbound webhook body -> attachments [{ url, content_type, name }] (NumMedia / MediaUrlN / MediaContentTypeN). */
function twilioMediaAttachments(body) {
  const n = Math.min(Number(body?.NumMedia || 0) || 0, 10);
  const out = [];
  for (let i = 0; i < n; i++) {
    const url = body[`MediaUrl${i}`];
    if (!url || !/^https:\/\//i.test(url)) continue;
    const type = String(body[`MediaContentType${i}`] || "application/octet-stream");
    out.push({ url, content_type: type, name: `attachment-${i + 1}.${(type.split("/")[1] || "bin").split(";")[0]}`, source: "twilio" });
  }
  return out;
}

// ---- Outbound attachments -------------------------------------------------------

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Storage prefix every conversation upload must live under (see the proposed storage.rules). */
function conversationStoragePrefix(accountId) {
  return `accounts/${accountId}/conversations/`;
}

/** Media Storage files of the sub-account (attached from the composer's "Choose from Media Storage"). */
function mediaStoragePrefix(accountId) {
  return `accounts/${accountId}/media/`;
}

/**
 * Validates client-supplied attachments [{ path, url, name, content_type, size }]. Only files in this sub-account's
 * conversations folder or its Media Storage library (not a replacement still waiting in media/_replace/) in our own
 * bucket are accepted, so a caller can never make us fetch or forward an arbitrary URL or another tenant's file.
 * Returns the cleaned list (throws Error with a user-facing message).
 */
function cleanAttachments(raw, accountId) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("attachments must be a list.");
  if (raw.length > MAX_ATTACHMENTS) throw new Error(`Attach at most ${MAX_ATTACHMENTS} files.`);
  const prefix = conversationStoragePrefix(accountId);
  const media = mediaStoragePrefix(accountId);
  let total = 0;
  return raw.map((a) => {
    const path = String(a?.path || "");
    const url = String(a?.url || "");
    const inLibrary = path.startsWith(media) && !path.startsWith(`${media}_replace/`);
    if (!(path.startsWith(prefix) || inLibrary) || path.includes("..")) throw new Error("Attachment is not in this sub-account's conversation files or Media Storage.");
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error("Attachment URL is invalid."); }
    const okHost = parsed.protocol === "https:" && (parsed.hostname === "firebasestorage.googleapis.com" || parsed.hostname.endsWith(".firebasestorage.app") || parsed.hostname === "storage.googleapis.com");
    if (!okHost) throw new Error("Attachment URL must be a Firebase Storage download URL.");
    const decoded = decodeURIComponent(parsed.pathname);
    if (!decoded.includes(path)) throw new Error("Attachment URL does not match its file path.");
    const size = Math.max(0, Number(a?.size) || 0);
    total += size;
    if (size > MAX_ATTACHMENT_BYTES || total > MAX_ATTACHMENT_BYTES) throw new Error("Attachments are limited to 10 MB in total.");
    return {
      path,
      url,
      name: String(a?.name || path.split("/").pop() || "file").slice(0, 200),
      content_type: String(a?.content_type || "application/octet-stream").slice(0, 100),
      size,
    };
  });
}

// ---- Reply-to routing for inbound email -----------------------------------------

function normalizeDomain(domain) {
  return String(domain || "").trim().toLowerCase().replace(/^@/, "");
}

/**
 * A short, lowercase, unguessable routing token for (sub-account, contact). Lowercase because mail systems may
 * lowercase the local part; the token maps back through the EmailReplyRoute collection (doc id = token).
 */
function replyRouteToken(accountId, contactId, secret = "") {
  const h = crypto.createHmac("sha256", String(secret || "nirantar-reply-route")).update(`${accountId}:${contactId}`).digest();
  // base32 (a-z2-7) of the first 15 bytes = 24 chars
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0, value = 0, out = "";
  for (const byte of h.subarray(0, 15)) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out;
}

function buildReplyToAddress(token, domain) {
  const d = normalizeDomain(domain);
  if (!d || !token) return null;
  return `reply+${token}@${d}`;
}

/** Pulls every address out of a header-ish string: 'A <a@x.com>, b@y.com' -> ['a@x.com', 'b@y.com'] (lowercased). */
function extractAddresses(value) {
  const out = [];
  const re = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  for (const v of Array.isArray(value) ? value : [value]) {
    const m = String(v || "").match(re);
    if (m) out.push(...m.map((x) => x.toLowerCase()));
  }
  return Array.from(new Set(out));
}

/** The routing token in any `reply+<token>@<domain>` recipient, or null. */
function findReplyToken(addresses, domain) {
  const d = normalizeDomain(domain);
  for (const addr of addresses || []) {
    const [local, host] = String(addr).toLowerCase().split("@");
    if (d && host !== d) continue;
    const m = /^reply\+([a-z2-7]{16,40})$/.exec(local || "");
    if (m) return m[1];
  }
  return null;
}

// ---- multipart/form-data (SendGrid Inbound Parse) --------------------------------

function boundaryFrom(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ""));
  return m ? (m[1] || m[2]).trim() : null;
}

function parsePartHeaders(text) {
  const headers = {};
  for (const line of text.split("\r\n")) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return headers;
}

function dispositionParam(disposition, name) {
  const m = new RegExp(`${name}\\*?=(?:"([^"]*)"|([^;]+))`, "i").exec(String(disposition || ""));
  return m ? (m[1] ?? m[2]).trim() : null;
}

/**
 * Minimal multipart/form-data parser (no dependency). Returns { fields: {name: string}, files: [{ field, filename,
 * contentType, data: Buffer }] }. Caps: 60 parts, which is plenty for SendGrid's payload.
 */
function parseMultipart(buffer, contentType) {
  const boundary = boundaryFrom(contentType);
  if (!boundary || !Buffer.isBuffer(buffer)) return { fields: {}, files: [] };
  const delim = Buffer.from(`--${boundary}`);
  const fields = {};
  const files = [];
  let pos = buffer.indexOf(delim);
  let parts = 0;
  while (pos !== -1 && parts < 60) {
    let start = pos + delim.length;
    if (buffer.slice(start, start + 2).toString() === "--") break; // closing boundary
    if (buffer.slice(start, start + 2).toString() === "\r\n") start += 2;
    const next = buffer.indexOf(delim, start);
    if (next === -1) break;
    let part = buffer.slice(start, next);
    if (part.slice(-2).toString() === "\r\n") part = part.slice(0, -2);
    const sep = part.indexOf("\r\n\r\n");
    if (sep !== -1) {
      const headers = parsePartHeaders(part.slice(0, sep).toString("utf8"));
      const body = part.slice(sep + 4);
      const name = dispositionParam(headers["content-disposition"], "name");
      const filename = dispositionParam(headers["content-disposition"], "filename");
      if (name) {
        if (filename !== null) files.push({ field: name, filename, contentType: headers["content-type"] || "application/octet-stream", data: body });
        else fields[name] = body.toString("utf8");
      }
    }
    parts++;
    pos = next;
  }
  return { fields, files };
}

/** First Message-ID-ish value from a raw headers block. */
function headerValue(rawHeaders, name) {
  const re = new RegExp(`^${name}:\\s*(.+(?:\\r?\\n[ \\t].+)*)`, "im");
  const m = re.exec(String(rawHeaders || ""));
  return m ? m[1].replace(/\r?\n[ \t]+/g, " ").trim() : null;
}

function stableId(prefix, value) {
  return `${prefix}_${crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 32)}`;
}

function htmlToPlain(html) {
  return String(html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Strips the quoted history ("On Mon, X wrote:" / "> ..." / Outlook's "From:" block) from a reply's text. */
function stripQuotedReply(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (/^On .+wrote:\s*$/i.test(line.trim())) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())) break;
    if (/^From:\s.+/i.test(line.trim()) && out.length > 0) break;
    if (/^>/.test(line)) continue;
    out.push(line);
  }
  const result = out.join("\n").trim();
  return result || String(text || "").trim();
}

// ---- Scheduled messages ------------------------------------------------------------

const SCHEDULE_CHANNELS = new Set(["sms", "whatsapp", "email"]);
const MIN_LEAD_MS = 60 * 1000;
const MAX_LEAD_MS = 366 * 24 * 3600 * 1000;

/** Validates a schedule request; returns { channel, sendAtIso, body, subject } or throws Error(user message). */
function validateSchedule(input, nowMs = Date.now()) {
  const channel = String(input?.channel || "").toLowerCase();
  if (!SCHEDULE_CHANNELS.has(channel)) throw new Error("channel must be sms, whatsapp or email.");
  const sendAt = new Date(input?.send_at || input?.sendAt || "");
  if (isNaN(sendAt.getTime())) throw new Error("Pick a valid date and time to send.");
  if (sendAt.getTime() < nowMs + MIN_LEAD_MS) throw new Error("Pick a time at least 1 minute from now.");
  if (sendAt.getTime() > nowMs + MAX_LEAD_MS) throw new Error("Messages can be scheduled up to a year ahead.");
  const body = String(input?.body ?? "").trim();
  const hasAttachments = Array.isArray(input?.attachments) && input.attachments.length > 0;
  if (!body && !hasAttachments) throw new Error("Write a message to schedule.");
  if (channel !== "email" && body.length > 1600) throw new Error("Message is too long (max 1600 characters).");
  if (channel === "email" && body.length > 100000) throw new Error("Email is too long.");
  const subject = String(input?.subject ?? "").trim();
  if (channel === "email" && !subject) throw new Error("Email subject is required.");
  if (subject.length > 200) throw new Error("Subject is too long (max 200 characters).");
  return { channel, sendAtIso: sendAt.toISOString(), body, subject };
}

const PLATFORM_ROLES = new Set(["platform_admin", "platformAdmin"]);
const AGENCY_OWNER_ROLES = new Set(["agency_owner", "agency_admin", "admin", "owner"]);
const SUB_ACCOUNT_ADMIN_ROLES = new Set(["sub_account_admin", "sub_account_owner", "subaccount_admin"]);

/**
 * Can the user (Users doc) act in this sub-account? Mirrors guard.requireAccountAccess without throwing. Used when a
 * job acts for a person later (scheduled send) or for a mailbox owner (inbox poll). `forSending` also refuses viewers
 * and people whose messaging permission was switched off - after the admins of the sub-account (as
 * guard.requirePermission), so a stale account-wide switch from an earlier staff role never blocks an admin.
 */
function userCanAccessSubAccount(profile, subAccount, uid, { forSending = false } = {}) {
  // Explicit "active" only (as guard.requireActiveUser): a profile with no status was never approved.
  if (!profile || profile.status !== "active" || !subAccount) return false;
  if (PLATFORM_ROLES.has(profile.role)) return true;
  const agencyId = subAccount.agency_id || null;
  const ownsAgency = AGENCY_OWNER_ROLES.has(profile.role) && Boolean(agencyId) && profile.agency_id === agencyId;
  const isOwner = Boolean(subAccount.owner_uid && subAccount.owner_uid === uid);
  const scoped = profile.subaccount_access?.[subAccount.id];
  // Disabled in this sub-account (My Staff > Disable): nothing here, as guard.isSuspendedInSubAccount.
  if (scoped?.status === "suspended" && !ownsAgency) return false;
  const role = scoped?.role || profile.role;
  if (forSending && !ownsAgency && !isOwner && !SUB_ACCOUNT_ADMIN_ROLES.has(role)) {
    if (role === "viewer") return false;
    if (profile.permissions?.conversations?.send === false) return false;
  }
  if (isOwner) return true;
  if (scoped) return true;
  if (!agencyId || profile.agency_id !== agencyId) return false;
  if (ownsAgency) return true;
  return Array.isArray(profile.assigned_subaccounts) && profile.assigned_subaccounts.includes(subAccount.id);
}

module.exports = {
  dndOf,
  isChannelDnd,
  dndRefusalMessage,
  parseOptKeyword,
  optKeywordToken,
  customOptOutWords,
  applyOptKeyword,
  optConfirmationText,
  twimlMessage,
  escapeXml,
  twilioMediaAttachments,
  MAX_ATTACHMENT_BYTES,
  conversationStoragePrefix,
  cleanAttachments,
  normalizeDomain,
  replyRouteToken,
  buildReplyToAddress,
  extractAddresses,
  findReplyToken,
  boundaryFrom,
  parseMultipart,
  headerValue,
  stableId,
  htmlToPlain,
  stripQuotedReply,
  validateSchedule,
  userCanAccessSubAccount,
};
