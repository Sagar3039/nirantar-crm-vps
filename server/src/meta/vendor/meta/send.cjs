/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/meta/send.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * send() for Facebook Messenger and Instagram DMs (called by channels.deliverOutbound; see ../channels.js).
 *
 * Meta's 24-hour rule: a business may reply freely within 24 hours of the customer's last message
 * (messaging_type RESPONSE). After that, a person on the team (never a workflow) may still reply for up to 7 days with
 * the HUMAN_AGENT tag (messaging_type MESSAGE_TAG). Past that nothing can be sent until the customer writes again.
 * The customer's last message time comes from MetaThread (written by the webhook).
 *
 * Errors are HttpsErrors with a plain explanation; `retryable` is set so the workflow engine retries only rate limits
 * and Meta outages (resource-exhausted / unavailable / deadline-exceeded).
 */
const { HttpsError } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const graph = require("./graph.cjs") /* VPS: was ./graph */;
const config = require("./config.cjs") /* VPS: was ./config */;
const store = require("./store.cjs") /* VPS: was ./store */;

const HOUR = 60 * 60 * 1000;
const RESPONSE_WINDOW_MS = 24 * HOUR;
const HUMAN_AGENT_WINDOW_MS = 7 * 24 * HOUR;
const IG_TEXT_LIMIT = 1000;
const LABEL = { facebook: "Facebook", instagram: "Instagram" };

function httpsError(code, message, retryable = false) {
  const e = new HttpsError(code, message);
  e.retryable = retryable;
  return e;
}

const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || c?.name || "This contact";

function formatDate(ms) {
  try {
    return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** Splits text into chunks of at most `max` characters, preferring line / word breaks. */
function chunkText(text, max) {
  const out = [];
  let rest = String(text || "");
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * The Graph `message` objects to send, in order: the text first, then one message per attachment (Meta takes either
 * text or one attachment per message). Instagram takes images only; other files go as links in the text.
 */
function buildMessages(channel, text, attachments = []) {
  let body = String(text || "").trim();
  const parts = [];
  const atts = (Array.isArray(attachments) ? attachments : []).filter((a) => a && typeof a.url === "string" && /^https:\/\//i.test(a.url));
  const media = [];
  for (const a of atts) {
    const isImage = /^image\//i.test(String(a.content_type || "")) || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(a.url);
    if (channel === "facebook") {
      media.push({ attachment: { type: isImage ? "image" : "file", payload: { url: a.url, is_reusable: true } } });
    } else if (isImage) {
      media.push({ attachment: { type: "image", payload: { url: a.url } } });
    } else {
      body = `${body}${body ? "\n" : ""}${a.name || "File"}: ${a.url}`;
    }
  }
  if (body) {
    for (const chunk of channel === "instagram" ? chunkText(body, IG_TEXT_LIMIT) : [body]) parts.push({ text: chunk });
  }
  return [...parts, ...media];
}

/**
 * RESPONSE inside 24 hours; HUMAN_AGENT (a person replying) inside 7 days; otherwise a failed-precondition explaining
 * Meta's rule.
 */
function messagingMode({ channel, lastInboundMs, now = Date.now(), byPerson, contact }) {
  const label = LABEL[channel];
  const name = nameOf(contact);
  if (lastInboundMs && now - lastInboundMs < RESPONSE_WINDOW_MS) return { messaging_type: "RESPONSE" };
  if (lastInboundMs && now - lastInboundMs < HUMAN_AGENT_WINDOW_MS) {
    if (byPerson) return { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" };
    throw httpsError(
      "failed-precondition",
      `Meta only allows automated ${label} messages within 24 hours of the customer's last message. ${name} last messaged on ${formatDate(lastInboundMs)}. A team member can still reply by hand for up to 7 days.`
    );
  }
  if (!lastInboundMs) {
    throw httpsError(
      "failed-precondition",
      `Meta only lets businesses message people who have messaged them first. ${name} has no recent ${label} message, so this can't be sent until they message you.`
    );
  }
  throw httpsError(
    "failed-precondition",
    `Meta only lets businesses reply within 24 hours of a customer's last message (up to 7 days for replies typed by your team). ${name} last messaged on ${formatDate(lastInboundMs)}, so this can't be sent until they message you again.`
  );
}

const reconnectMessage = (conn, label) =>
  `The ${label} connection for "${conn?.page_name || "your Page"}" expired or was removed. Ask an admin to click Reconnect in Settings → Integrations.`;

/** Graph error -> HttpsError with a plain message. Marks the connection "needs_reconnect" on an expired token. */
async function mapSendError(err, { channel, conn, contact, mode }) {
  const label = LABEL[channel];
  const code = Number(err?.code);
  const sub = Number(err?.subcode);
  if (err?.timeout) return httpsError("deadline-exceeded", `${label} took too long to respond. The message may not have been sent; check before trying again.`, true);
  if (err?.network) return httpsError("unavailable", `Couldn't reach ${label}. Try again in a moment.`, true);
  if (code === 190) {
    try {
      await store.markConnectionStatus(conn.page_id || conn.id, "needs_reconnect", "Meta says the access token expired or was revoked.");
    } catch { /* still report the real problem */ }
    return httpsError("failed-precondition", reconnectMessage(conn, label));
  }
  if (code === 10 && (sub === 2018278 || sub === 2534022)) {
    return httpsError("failed-precondition", `Meta refused this message because it's outside the allowed reply window (24 hours, or 7 days for replies by your team). Wait until ${nameOf(contact)} messages you again.`);
  }
  // 2018027 / 2018028: the app can only message its admins / testers until Meta approves pages_messaging.
  const permissionSub = sub === 2018027 || sub === 2018028;
  if (code === 551 || sub === 1545041 || sub === 2534014 || (!permissionSub && sub >= 2018000 && sub < 2019000)) {
    return httpsError("failed-precondition", `${nameOf(contact)} can't receive ${label} messages from you right now (they may have blocked the account, deleted the conversation or deactivated their profile).`);
  }
  if (code === 10 || code === 200 || code === 230 || (code >= 200 && code < 300) || code === 3) {
    const tagNote = mode?.tag === "HUMAN_AGENT" ? " Replies after 24 hours also need Meta's Human Agent permission for the app." : "";
    return httpsError("failed-precondition", `Meta didn't allow this message: the app is missing a messaging permission for "${conn?.page_name || "this Page"}".${tagNote} Ask your platform admin to check the Meta app's permissions.`);
  }
  if (err?.status === 429 || [4, 17, 32, 613, 80006].includes(code)) {
    return httpsError("resource-exhausted", `${label} is limiting how fast messages can be sent. Try again in a few minutes.`, true);
  }
  if (err?.status >= 500 || code === 1 || code === 2) {
    return httpsError("unavailable", `${label} is having trouble right now. Try again shortly.`, true);
  }
  if (code === 100) {
    return httpsError("invalid-argument", `${label} rejected the message: ${String(err.message || "invalid request").slice(0, 200)}`);
  }
  return httpsError("unknown", `Couldn't send the ${label} message: ${String(err?.message || "unknown error").slice(0, 200)}`);
}

/**
 * send({ accountId, contactId, contact, channel, text, attachments, sender }) -> { providerMessageId, threadId }
 * `sender.uid` set = typed by a person (HUMAN_AGENT allowed); no sender = workflow / automation.
 */
async function send({ accountId, contact, channel, text, attachments = [], sender = null, now = Date.now() }) {
  if (channel !== "facebook" && channel !== "instagram") throw httpsError("invalid-argument", "Unknown channel.");
  const label = LABEL[channel];
  const userId = channel === "facebook" ? contact?.facebook_psid : contact?.instagram_igsid;
  const ownerId = channel === "facebook" ? contact?.facebook_page_id : contact?.instagram_account_id;
  if (!userId || !ownerId || !store.safeId(userId) || !store.safeId(ownerId)) {
    throw httpsError("failed-precondition", `${nameOf(contact)} hasn't messaged you on ${label} yet, so there's no ${label} conversation to reply to.`);
  }

  const cfg = await config.loadAppConfig();
  if (!config.isConfigured(cfg)) throw httpsError("failed-precondition", "Facebook and Instagram aren't set up on this platform yet.");
  const conn = channel === "facebook" ? await store.loadConnectionByPage(ownerId) : await store.loadConnectionByIg(ownerId);
  if (!conn || conn.sub_account_id !== accountId || !conn.page_token) {
    throw httpsError("failed-precondition", `The ${label} account this contact messaged isn't connected to this sub-account anymore. Connect it in Settings → Integrations.`);
  }
  if (conn.status === "needs_reconnect") throw httpsError("failed-precondition", reconnectMessage(conn, label));

  const threadSnap = await store.threadRef(channel, ownerId, userId).get();
  const lastInboundMs = threadSnap.exists ? Number(threadSnap.data()?.last_inbound_ms) || 0 : 0;
  const mode = messagingMode({ channel, lastInboundMs, now, byPerson: Boolean(sender?.uid), contact });

  const messages = buildMessages(channel, text, attachments);
  if (!messages.length) throw httpsError("invalid-argument", "Type a message first.");

  let providerMessageId = null;
  let sent = 0;
  for (const message of messages) {
    try {
      const res = await graph.graphRequest({
        method: "POST",
        version: cfg.graph_version,
        path: "me/messages",
        token: conn.page_token,
        appSecret: cfg.app_secret,
        body: { recipient: { id: userId }, message, ...mode },
      });
      if (!providerMessageId) providerMessageId = res?.message_id || null;
      sent += 1;
    } catch (err) {
      if (!sent) throw await mapSendError(err, { channel, conn, contact, mode });
      // The text already went out; record the message rather than fail it, and note the missing part in the log.
      console.warn(`[meta] ${channel} attachment ${sent + 1}/${messages.length} failed (code ${err?.code ?? "?"}).`);
      break;
    }
  }
  return { providerMessageId, threadId: `${ownerId}:${userId}` };
}

module.exports = { send, buildMessages, messagingMode, mapSendError, chunkText, RESPONSE_WINDOW_MS, HUMAN_AGENT_WINDOW_MS };
