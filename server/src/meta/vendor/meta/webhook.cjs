/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/meta/webhook.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * metaWebhook (HTTPS): Meta's webhook for Facebook Messenger (object "page") and Instagram DMs (object "instagram").
 *
 *   GET  hub.mode=subscribe + hub.verify_token == our token  -> echo hub.challenge (Meta's subscription check)
 *   POST X-Hub-Signature-256 = HMAC-SHA256(raw body, app secret), checked timing-safe; anything else is refused (403)
 *
 * Each customer message (or button tap) becomes an inbound Activity on the matching contact (see ../channels.js),
 * creating the contact when the sender is new. Echoes of our own messages, reads, deliveries and reactions are
 * skipped. Message ids are claimed in MetaSeen so Meta's retries never duplicate a message. MetaThread keeps the time
 * of the customer's last message for Meta's 24-hour rule (used by send()).
 *
 * Always answers 200 quickly (bad payloads included) except a failed signature check (403).
 *
 * Lead Ads: Page `leadgen` changes in the same POST go to functions/src/leadAds/webhook.js (see processPayload).
 */
const crypto = require("node:crypto");
const { onRequest } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const graph = require("./graph.cjs") /* VPS: was ./graph */;
const config = require("./config.cjs") /* VPS: was ./config */;
const store = require("./store.cjs") /* VPS: was ./store */;

const SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PROCESS_BUDGET_MS = 15000; // stop starting new events after this
const RESPONSE_CAP_MS = 18000; // answer Meta by then whatever happens
const PROFILE_TIMEOUT_MS = 5000;
const LABEL = { facebook: "Facebook", instagram: "Instagram" };

// ---- signature ----------------------------------------------------------------------------------

/** `header` is "sha256=<hex>". True only for an exact HMAC-SHA256 match of the raw body bytes. */
function verifySignature(rawBody, header, appSecret) {
  if (!rawBody || !header || !appSecret) return false;
  const m = /^sha256=([a-f0-9]{64})$/i.exec(String(header).trim());
  if (!m) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const expected = crypto.createHmac("sha256", String(appSecret)).update(body).digest();
  const got = Buffer.from(m[1], "hex");
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---- payload parsing ----------------------------------------------------------------------------

const CONTENT_TYPE = { image: "image/jpeg", video: "video/mp4", audio: "audio/mpeg", file: "application/octet-stream" };
const TYPE_LABEL = { image: "Photo", video: "Video", audio: "Voice message", file: "File", share: "Shared post", story_mention: "Story mention", ig_reel: "Reel", reel: "Reel" };

function attachmentName(type, url) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    if (/^[^/\\]{1,120}\.[A-Za-z0-9]{2,5}$/.test(last)) return last;
  } catch { /* fall through */ }
  return TYPE_LABEL[type] || "Attachment";
}

/** message.attachments -> [{ url, name, content_type, size }] (https URLs only, at most 10). */
function mapAttachments(list) {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const url = a?.payload?.url;
    if (typeof url !== "string" || !/^https:\/\//i.test(url)) continue;
    const type = String(a.type || "file");
    out.push({ url, name: attachmentName(type, url), content_type: CONTENT_TYPE[type] || "", size: 0 });
    if (out.length >= 10) break;
  }
  return out;
}

function eventTimeMs(ts, now = Date.now()) {
  let n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return now;
  if (n < 1e12) n *= 1000; // seconds
  return n > now + 60 * 1000 ? now : n;
}

/**
 * One messaging event -> { senderId, recipientId, mid, text, attachments, kind, timeMs } or { skip: reason }.
 */
function parseEvent(ev, now = Date.now()) {
  const senderId = ev?.sender?.id ? String(ev.sender.id) : "";
  const recipientId = ev?.recipient?.id ? String(ev.recipient.id) : "";
  if (!senderId || !store.safeId(senderId)) return { skip: "invalid" };
  const timeMs = eventTimeMs(ev.timestamp, now);
  if (ev.message) {
    const m = ev.message;
    if (m.is_echo) return { skip: "echo" };
    if (m.is_deleted) return { skip: "deleted" };
    if (!m.mid) return { skip: "invalid" };
    const attachments = mapAttachments(m.attachments);
    let text = typeof m.text === "string" ? m.text.slice(0, 5000) : "";
    if (!text && !attachments.length) {
      if (m.is_unsupported || (Array.isArray(m.attachments) && m.attachments.length)) text = "(Sent something that can't be shown here. Open the app to see it.)";
      else return { skip: "empty" };
    }
    return { senderId, recipientId, mid: String(m.mid), text, attachments, kind: "message", timeMs };
  }
  if (ev.postback) {
    const p = ev.postback;
    const text = String(p.title || p.payload || "Tapped a button").slice(0, 1000);
    const mid = p.mid ? String(p.mid) : `postback:${senderId}:${ev.timestamp || ""}:${String(p.payload || "").slice(0, 100)}`;
    return { senderId, recipientId, mid, text, attachments: [], kind: "postback", timeMs };
  }
  if (ev.read) return { skip: "read" };
  if (ev.delivery) return { skip: "delivery" };
  if (ev.reaction) return { skip: "reaction" };
  return { skip: "unsupported" };
}

/** Messaging events in one entry: `messaging[]`, plus the `changes[]` form Meta's dashboard "Test" button sends. */
function entryEvents(entry) {
  const events = Array.isArray(entry?.messaging) ? [...entry.messaging] : [];
  for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) {
    if (ch?.field === "messages" && ch.value && typeof ch.value === "object") events.push(ch.value);
  }
  return events;
}

// ---- contacts -----------------------------------------------------------------------------------

async function fetchProfile(channel, userId, conn, cfg) {
  try {
    return await graph.graphRequest({
      version: cfg.graph_version,
      path: userId,
      token: conn.page_token,
      appSecret: cfg.app_secret,
      query: { fields: channel === "facebook" ? "first_name,last_name,profile_pic" : "name,username,profile_pic" },
      timeoutMs: PROFILE_TIMEOUT_MS,
    });
  } catch (err) {
    console.warn(`[metaWebhook] ${channel} profile lookup failed (code ${err?.code ?? "?"}); using a placeholder name.`);
    return null;
  }
}

function nameFromProfile(channel, profile) {
  if (channel === "facebook") {
    const first = String(profile?.first_name || "").trim().slice(0, 100);
    const last = String(profile?.last_name || "").trim().slice(0, 100);
    return first || last ? { first_name: first, last_name: last } : { first_name: "Facebook user", last_name: "" };
  }
  const full = String(profile?.name || "").trim();
  if (full) {
    const [first, ...rest] = full.split(/\s+/);
    return { first_name: first.slice(0, 100), last_name: rest.join(" ").slice(0, 100) };
  }
  const username = String(profile?.username || "").trim();
  return { first_name: username ? username.slice(0, 100) : "Instagram user", last_name: "" };
}

const contactName = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || c?.name || "";

async function loadContactIn(contactId, accountId) {
  if (!contactId) return null;
  const snap = await db.collection("Contact").doc(String(contactId)).get();
  if (!snap.exists) return null;
  const data = snap.data();
  return data?.sub_account_id === accountId ? { id: snap.id, ...data } : null;
}

/**
 * Which of our Pages / Instagram accounts the contact talks to, for the conversation panel (lib/conversationChannels.js
 * socialIdentity reads facebook_page_name / instagram_account_username; nothing wrote them, so it always said "Your
 * connected page"). From the connection doc (meta/store.js: page_name, ig_username).
 */
function connectionLabel(channel, conn) {
  if (channel === "facebook") return conn?.page_name ? { facebook_page_name: String(conn.page_name).slice(0, 200) } : {};
  return conn?.ig_username ? { instagram_account_username: String(conn.ig_username).replace(/^@/, "").slice(0, 100) } : {};
}

/** Contact for this sender in the connection's sub-account: thread link, then the psid / igsid field, else a new one. */
async function resolveContact({ channel, conn, ownerId, userId, cfg, threadSnap }) {
  const accountId = conn.sub_account_id;
  const idField = channel === "facebook" ? "facebook_psid" : "instagram_igsid";
  const tRef = store.threadRef(channel, ownerId, userId);

  let contact = threadSnap?.exists ? await loadContactIn(threadSnap.data()?.contact_id, accountId) : null;
  if (!contact) {
    const q = await db.collection("Contact").where("sub_account_id", "==", accountId).where(idField, "==", userId).limit(1).get();
    if (!q.empty) contact = { id: q.docs[0].id, ...q.docs[0].data() };
  }
  if (contact) {
    // Fill in the channel fields the contact is missing (e.g. a contact linked by hand).
    const patch = {};
    const label = connectionLabel(channel, conn);
    if (channel === "facebook") {
      if (contact.facebook_psid !== userId) patch.facebook_psid = userId;
      if (contact.facebook_page_id !== ownerId) patch.facebook_page_id = ownerId;
      if (label.facebook_page_name && contact.facebook_page_name !== label.facebook_page_name) patch.facebook_page_name = label.facebook_page_name;
    } else {
      if (contact.instagram_igsid !== userId) patch.instagram_igsid = userId;
      if (contact.instagram_account_id !== ownerId) patch.instagram_account_id = ownerId;
      if (label.instagram_account_username && contact.instagram_account_username !== label.instagram_account_username) patch.instagram_account_username = label.instagram_account_username;
    }
    if (Object.keys(patch).length) {
      patch.updated_date = new Date().toISOString();
      await db.collection("Contact").doc(contact.id).set(patch, { merge: true });
      Object.assign(contact, patch);
    }
    return contact;
  }

  // New sender: look the person up (outside the transaction), then create the contact once - the thread doc is the
  // lock, so two deliveries racing for the same new sender end up on one contact.
  const profile = await fetchProfile(channel, userId, conn, cfg);
  const names = nameFromProfile(channel, profile);
  const now = new Date().toISOString();
  return db.runTransaction(async (tx) => {
    const t = await tx.get(tRef);
    const linked = t.exists ? t.data()?.contact_id : null;
    if (linked) {
      const c = await tx.get(db.collection("Contact").doc(String(linked)));
      if (c.exists && c.data()?.sub_account_id === accountId) return { id: c.id, ...c.data() };
    }
    const cRef = db.collection("Contact").doc();
    const doc = {
      ...names,
      status: "lead",
      source: LABEL[channel],
      sub_account_id: accountId,
      agency_id: conn.agency_id || null,
      ...(channel === "facebook"
        ? { facebook_psid: userId, facebook_page_id: ownerId }
        : { instagram_igsid: userId, instagram_account_id: ownerId, ...(profile?.username ? { instagram_username: String(profile.username).slice(0, 100) } : {}) }),
      ...connectionLabel(channel, conn),
      created_date: now,
      updated_date: now,
    };
    tx.set(cRef, doc);
    tx.set(tRef, { contact_id: cRef.id, channel, sub_account_id: accountId, user_id: userId, updated_at: now }, { merge: true });
    return { id: cRef.id, ...doc, created: true };
  });
}

// ---- one event ----------------------------------------------------------------------------------

const isAlreadyExists = (err) => err?.code === 6 || err?.code === "already-exists" || /already exists/i.test(String(err?.message || ""));

async function handleEvent(channel, entry, ev, cfg, now = Date.now()) {
  const parsed = parseEvent(ev, now);
  if (parsed.skip) return parsed.skip;
  const ownerId = String(entry?.id || parsed.recipientId || "");
  if (!store.safeId(ownerId)) return "invalid";
  if (parsed.senderId === ownerId) return "echo"; // the business itself

  const conn = channel === "facebook" ? await store.loadConnectionByPage(ownerId) : await store.loadConnectionByIg(ownerId);
  if (!conn || !conn.sub_account_id) return "no_connection";

  const key = store.midKey(parsed.mid);
  const seenRef = db.collection(store.SEEN).doc(key);
  try {
    await seenRef.create({ channel, created_at: new Date(now).toISOString(), expires_at: new Date(now + SEEN_TTL_MS) });
  } catch (err) {
    if (isAlreadyExists(err)) return "duplicate";
    throw err;
  }

  try {
    const userId = parsed.senderId;
    const tRef = store.threadRef(channel, ownerId, userId);
    const threadSnap = await tRef.get();
    const contact = await resolveContact({ channel, conn, ownerId, userId, cfg, threadSnap });
    const at = new Date(parsed.timeMs).toISOString();
    const nowIso = new Date(now).toISOString();

    await db.collection("Activity").doc(`meta_${key}`).set({
      type: channel,
      direction: "inbound",
      title: `${LABEL[channel]} message received`,
      description: parsed.text,
      ...(parsed.attachments.length ? { attachments: parsed.attachments } : {}),
      ...(parsed.kind === "postback" ? { meta_event: "postback" } : {}),
      contact_id: contact.id,
      contact_name: contactName(contact) || (channel === "facebook" ? "Facebook user" : "Instagram user"),
      sub_account_id: conn.sub_account_id,
      agency_id: conn.agency_id || null,
      owner_email: "",
      status: "completed",
      provider_message_id: parsed.mid,
      channel_thread_id: `${ownerId}:${userId}`,
      created_date: at,
      updated_date: nowIso,
    });

    const prevMs = Number(threadSnap.exists ? threadSnap.data()?.last_inbound_ms : 0) || 0;
    await tRef.set({
      channel,
      sub_account_id: conn.sub_account_id,
      agency_id: conn.agency_id || null,
      page_id: conn.page_id || conn.id,
      ig_account_id: channel === "instagram" ? ownerId : null,
      user_id: userId,
      contact_id: contact.id,
      ...(parsed.timeMs >= prevMs ? { last_inbound_ms: parsed.timeMs, last_inbound_at: at } : {}),
      updated_at: nowIso,
    }, { merge: true });
    return contact.created ? "saved_new_contact" : "saved";
  } catch (err) {
    await seenRef.delete().catch(() => {}); // let a redelivery try again
    throw err;
  }
}

/** Processes a verified webhook body. Returns counts by outcome. Never throws. */
async function processPayload(payload, cfg, { budgetMs = PROCESS_BUDGET_MS } = {}) {
  const outcomes = {};
  const add = (k) => { outcomes[k] = (outcomes[k] || 0) + 1; };
  const object = payload?.object;
  if (object !== "page" && object !== "instagram") {
    add("ignored_object");
    return outcomes;
  }
  const channel = object === "page" ? "facebook" : "instagram";
  const stopAt = Date.now() + budgetMs;
  for (const entry of Array.isArray(payload.entry) ? payload.entry.slice(0, 100) : []) {
    for (const ev of entryEvents(entry).slice(0, 200)) {
      if (Date.now() > stopAt) {
        add("out_of_time");
        continue;
      }
      try {
        add(await handleEvent(channel, entry, ev, cfg));
      } catch (err) {
        console.error(`[metaWebhook] ${channel} event failed:`, err?.code || "", String(err?.message || err).slice(0, 200));
        add("error");
      }
    }
  }
  if (outcomes.out_of_time) console.warn(`[metaWebhook] ran out of time; ${outcomes.out_of_time} event(s) not processed.`);
  // Facebook Lead Ads: `leadgen` changes on Page entries (functions/src/leadAds/webhook.js, never throws). Leads it has
  // no time left for are recorded and finished by leadAdsSweep.
  if (object === "page") {
    const leads = await require("../../../apps/fb/leadAdsWebhook.cjs") /* VPS: was ../../leadAds/webhook */.processLeadgen(payload, cfg, { stopAt });
    for (const [k, n] of Object.entries(leads)) outcomes[k] = (outcomes[k] || 0) + n;
  }
  return outcomes;
}

function queryParam(q, name) {
  const flat = q?.[`hub.${name}`];
  if (flat !== undefined) return flat;
  return q?.hub && typeof q.hub === "object" ? q.hub[name] : undefined;
}

/** Express-style handler (exported for tests). */
async function handleWebhookRequest(req, res) {
  if (req.method === "GET") {
    let cfg = null;
    try { cfg = await config.loadAppConfig({ fresh: true }); } catch { cfg = null; }
    const q = req.query || {};
    if (queryParam(q, "mode") === "subscribe" && cfg?.verify_token && safeEqual(queryParam(q, "verify_token"), cfg.verify_token)) {
      res.status(200).type("text/plain").send(String(queryParam(q, "challenge") ?? ""));
      return;
    }
    res.status(403).send("Forbidden");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).send("Method not allowed");
    return;
  }

  let cfg = null;
  try { cfg = await config.loadAppConfig(); } catch { cfg = null; }
  const raw = req.rawBody;
  if (!config.isConfigured(cfg) || !verifySignature(raw, req.get ? req.get("x-hub-signature-256") : req.headers?.["x-hub-signature-256"], cfg.app_secret)) {
    res.status(403).send("Invalid signature");
    return;
  }

  let payload = null;
  try {
    payload = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
  } catch {
    payload = null;
  }
  if (payload) {
    let timer;
    const cap = new Promise((resolve) => { timer = setTimeout(() => resolve({ capped: true }), RESPONSE_CAP_MS); });
    try {
      await Promise.race([processPayload(payload, cfg), cap]);
    } finally {
      clearTimeout(timer);
    }
  }
  res.status(200).send("EVENT_RECEIVED");
}

const metaWebhook = onRequest({ timeoutSeconds: 60 }, handleWebhookRequest);

module.exports = {
  verifySignature,
  parseEvent,
  mapAttachments,
  nameFromProfile,
  connectionLabel,
  handleEvent,
  processPayload,
  handleWebhookRequest,
  cloudFunctions: { metaWebhook },
};
