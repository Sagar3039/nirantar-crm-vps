/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/webhook.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * whatsappWebhook (HTTPS): Meta's webhook for the WhatsApp Business Platform (object "whatsapp_business_account").
 * Set it in the Meta app: WhatsApp > Configuration > Callback URL = this function, Verify token = the platform's Meta
 * verify token; subscribe the fields `messages` and `message_template_status_update` (optionally
 * `message_template_quality_update`, `template_category_update`).
 *
 *   GET   hub.mode=subscribe + hub.verify_token == the platform verify token -> echo hub.challenge
 *   POST  X-Hub-Signature-256 = HMAC-SHA256(raw body, app secret), checked timing-safe. The platform app's secret first;
 *         a number connected with a token of the customer's OWN Meta app (manual connection) is signed with that
 *         app's secret. Each event is then applied only to connections of the app whose secret matched, so knowing
 *         one app's secret never lets anyone write into another customer's inbox. Anything unsigned: 403.
 *
 *   messages   -> contact (matched by phone, or created with the WhatsApp profile name) + inbound Activity
 *                 (type "whatsapp", the same model as Twilio WhatsApp, so the inbox shows it in the WhatsApp channel),
 *                 media saved to Cloud Storage, STOP / START keywords -> WhatsApp Do Not Disturb (like SMS),
 *                 WhatsAppThread.last_inbound_ms for the 24-hour window. Idempotent per message id (MetaSeen claim +
 *                 deterministic Activity id wa_<hash>).
 *   statuses   -> the outbound Activity (provider_sid = wamid): sent / delivered / read / failed (+ error code and a
 *                 plain reason); never moves backwards; bulk recipients get their delivery result.
 *   message_template_status_update / _quality_update / template_category_update -> WhatsAppTemplate docs.
 *
 * Answers 200 when everything was handled; 500 when an event failed or ran out of time, so Meta retries (safe: every
 * step above is idempotent).
 */
const crypto = require("node:crypto");
const { onRequest } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const config = require("../meta/config.cjs") /* VPS: was ../meta/config */;
const { verifySignature } = require("../meta/webhook.cjs") /* VPS: was ../meta/webhook */;
const { getPhoneSearchCandidates } = require("../../../apps/fb/guard.cjs") /* VPS: was ../../lib/guard */;
const store = require("./store.cjs") /* VPS: was ./store */;
const cloud = require("./cloud.cjs") /* VPS: was ./cloud */;
const model = require("./model.cjs") /* VPS: was ./model */;
const tpl = require("./templates.cjs") /* VPS: was ./templates */;

const SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PROCESS_BUDGET_MS = 25000; // stop starting new events after this (Meta retries what is left)
const STATUS_RETRY_MS = 1500;

/** Swappable in tests. */
const deps = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  saveFile: (...a) => require("../../../apps/fb/conversationsStorage.cjs") /* VPS: was ../storage */.saveInboundFile(...a),
  sendSystemText: (...a) => require("./send.cjs") /* VPS: was ./send */.sendSystemText(...a),
  optKeywords: () => require("../../../apps/fb/smsWebhooks.cjs") /* VPS: was ../../smsWebhooks */,
  recordBulkDelivery: (...a) => require("../../../apps/fb/smsWebhooks.cjs") /* VPS: was ../../smsWebhooks */.recordBulkDelivery(...a),
  recordBulkReply: (...a) => require("../../../apps/fb/smsWebhooks.cjs") /* VPS: was ../../smsWebhooks */.recordBulkReply(...a),
  billing: () => require("../../../apps/fb/billingHooks.cjs") /* VPS: was ../../billing/hooks */,
};

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

const contactName = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ").trim() || c?.name || "";
const isAlreadyExists = (err) => err?.code === 6 || err?.code === "already-exists" || /already exists/i.test(String(err?.message || ""));

// ---- which connections a verified payload may touch ---------------------------------------------

/** The phone number ids and WhatsApp Business account ids a payload talks about. */
function payloadIds(payload) {
  const phones = new Set();
  const wabas = new Set();
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    if (entry?.id) wabas.add(String(entry.id));
    for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) {
      const id = ch?.value?.metadata?.phone_number_id;
      if (id) phones.add(String(id));
    }
  }
  return { phones: [...phones].slice(0, 50), wabas: [...wabas].slice(0, 50) };
}

/**
 * Who signed the body: { mode: "platform" } or { mode: "own", appId } (a customer's own Meta app), or null.
 * Own-app secrets are looked up from the connections the payload names; only those are tried.
 */
async function verifyRequest(raw, header, cfg, payload) {
  if (cfg?.app_secret && verifySignature(raw, header, cfg.app_secret)) return { mode: "platform" };
  if (!payload) return null;
  const { phones, wabas } = payloadIds(payload);
  const conns = [];
  for (const id of phones) { const c = await store.connectionByPhoneNumberId(id); if (c) conns.push(c); }
  for (const id of wabas) conns.push(...(await store.connectionsByWaba(id)));
  const tried = new Set();
  for (const c of conns) {
    if (c.app_mode !== "own" || !c.app_id || tried.has(c.app_id)) continue;
    tried.add(c.app_id);
    const secret = store.appSecretFor(c, cfg);
    if (secret && verifySignature(raw, header, secret)) return { mode: "own", appId: String(c.app_id) };
  }
  return null;
}

/** May an event signed by `who` change this connection? */
function allowedFor(conn, who) {
  if (!conn || !who) return false;
  if (who.mode === "platform") return conn.app_mode !== "own";
  return conn.app_mode === "own" && String(conn.app_id) === who.appId;
}

// ---- contacts -----------------------------------------------------------------------------------

async function loadContactIn(contactId, accountId) {
  if (!contactId) return null;
  const snap = await db.collection("Contact").doc(String(contactId)).get();
  if (!snap.exists) return null;
  const data = snap.data();
  return data?.sub_account_id === accountId ? { id: snap.id, ...data } : null;
}

function splitName(profileName, waId) {
  const full = String(profileName || "").trim();
  if (!full) return { first_name: `+${waId}`, last_name: "" };
  const [first, ...rest] = full.split(/\s+/);
  return { first_name: first.slice(0, 100), last_name: rest.join(" ").slice(0, 100) };
}

/**
 * How a contact's phone may be written for this WhatsApp number: the shared candidates (E.164, national, "+91 ...")
 * plus the grouped forms people type ("+91 98765 43210", "98765 43210", "+91-98765-43210").
 */
function phoneCandidates(waId) {
  const out = new Set(getPhoneSearchCandidates(`+${waId}`));
  if (waId.length > 10) {
    const cc = waId.slice(0, waId.length - 10);
    const a = waId.slice(-10, -5);
    const b = waId.slice(-5);
    for (const v of [`+${cc} ${a} ${b}`, `${a} ${b}`, `+${cc}-${a}-${b}`, `+${cc} ${a}-${b}`, `0${a} ${b}`]) out.add(v);
  }
  return [...out].slice(0, 30);
}

/** The contact for this number in the connection's sub-account: thread link, then phone match, else a new contact. */
async function resolveContact({ conn, waId, profileName, threadSnap }) {
  const accountId = conn.sub_account_id;
  const tRef = store.threadRef(accountId, waId);
  let contact = threadSnap?.exists ? await loadContactIn(threadSnap.data()?.contact_id, accountId) : null;
  if (!contact) {
    const byWa = await db.collection("Contact").where("sub_account_id", "==", accountId).where("whatsapp_wa_id", "==", waId).limit(1).get();
    if (!byWa.empty) contact = { id: byWa.docs[0].id, ...byWa.docs[0].data() };
  }
  if (!contact) {
    const candidates = phoneCandidates(waId);
    if (candidates.length) {
      const q = await db.collection("Contact").where("sub_account_id", "==", accountId).where("phone", "in", candidates).limit(1).get();
      if (!q.empty) contact = { id: q.docs[0].id, ...q.docs[0].data() };
    }
  }
  if (contact) {
    const patch = {};
    if (contact.whatsapp_wa_id !== waId) patch.whatsapp_wa_id = waId;
    if (!contact.phone) patch.phone = `+${waId}`;
    if (Object.keys(patch).length) {
      patch.updated_date = new Date().toISOString();
      await db.collection("Contact").doc(contact.id).set(patch, { merge: true });
      Object.assign(contact, patch);
    }
    return contact;
  }
  // New sender: the thread doc is the lock, so two messages racing for one new number end up on one contact.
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
      ...splitName(profileName, waId),
      phone: `+${waId}`,
      whatsapp_wa_id: waId,
      status: "lead",
      source: "WhatsApp",
      sub_account_id: accountId,
      agency_id: conn.agency_id || null,
      created_date: now,
      updated_date: now,
    };
    tx.set(cRef, doc);
    tx.set(tRef, { contact_id: cRef.id, sub_account_id: accountId, agency_id: conn.agency_id || null, wa_id: waId, updated_at: now }, { merge: true });
    return { id: cRef.id, ...doc, created: true };
  });
}

// ---- media --------------------------------------------------------------------------------------

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/3gpp": "3gp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/amr": "amr", "application/pdf": "pdf" };

/** Downloads one inbound file into the sub-account's conversation folder. Returns an attachment (no url on failure). */
async function saveMedia({ cfg, conn, media, contactId, deadline }) {
  const mime = String(media.mime_type || "application/octet-stream").split(";")[0].trim();
  const name = media.filename || `${media.label || "File"}.${EXT[mime] || mime.split("/")[1] || "bin"}`.replace(/\s+/g, "-");
  const failed = { name, content_type: mime, size: 0, wa_media_id: media.id };
  if (Date.now() > deadline - 10000) return failed; // not enough time left to download safely
  try {
    const token = store.accessToken(conn);
    const appSecret = store.appSecretFor(conn, cfg);
    const info = await cloud.mediaInfo(cfg, { mediaId: media.id, token, appSecret, phoneNumberId: conn.phone_number_id });
    if (Number(info?.file_size) > cloud.MAX_MEDIA_BYTES) return failed;
    const data = await cloud.downloadMedia(info?.url, token);
    const saved = await deps.saveFile(conn.sub_account_id, `whatsapp/${contactId}`, name, info?.mime_type || mime, data);
    return { path: saved.path, url: saved.url, name: saved.name, content_type: saved.content_type, size: saved.size };
  } catch (err) {
    console.warn(`[whatsappWebhook] media ${media.kind} not saved: ${String(err?.message || err).slice(0, 160)}`);
    return failed;
  }
}

// ---- one inbound message ------------------------------------------------------------------------

async function handleMessage({ cfg, conn, value, m, deadline, now = Date.now() }) {
  const parsed = model.parseInbound(m, now);
  if (parsed.skip) return parsed.skip;
  const accountId = conn.sub_account_id;
  const key = store.seenKey(parsed.wamid);
  const seenRef = db.collection(store.SEEN).doc(key);
  try {
    await seenRef.create({ channel: "whatsapp", created_at: new Date(now).toISOString(), expires_at: new Date(now + SEEN_TTL_MS) });
  } catch (err) {
    if (isAlreadyExists(err)) return "duplicate";
    throw err;
  }

  try {
    const waId = parsed.waId;
    const profileName = (Array.isArray(value?.contacts) ? value.contacts : []).find((c) => String(c?.wa_id || "") === waId)?.profile?.name || "";
    const tRef = store.threadRef(accountId, waId);
    const threadSnap = await tRef.get();
    const contact = await resolveContact({ conn, waId, profileName, threadSnap });
    const name = contactName(contact) || `+${waId}`;

    // STOP / START first: DND must already be on when the Activity below starts "Customer replied" workflows.
    let optKeyword = null;
    let optReply = null;
    if (parsed.keywordText) {
      try {
        const kw = deps.optKeywords();
        let sub;
        const loadSub = async () => {
          if (sub === undefined) { const s = await db.collection("SubAccount").doc(accountId).get(); sub = s.exists ? s.data() : null; }
          return sub;
        };
        optKeyword = await kw.resolveOptKeyword(parsed.keywordText, loadSub);
        if (optKeyword) optReply = await kw.handleOptKeyword({ accountId, contactId: contact.id, contactName: name, body: parsed.keywordText, isWhatsApp: true, keyword: optKeyword,
          waId, sender: String(value?.metadata?.display_phone_number || conn.display_phone_number || "") /* VPS: the number that wrote + our number, for the opt event */ });
      } catch (err) {
        console.error("[whatsappWebhook] STOP/START handling failed:", err?.message || err);
      }
    }

    const attachments = [];
    let description = parsed.text;
    if (!description && parsed.mediaLabel) description = parsed.mediaLabel;
    if (parsed.media) {
      const a = await saveMedia({ cfg, conn, media: parsed.media, contactId: contact.id, deadline });
      attachments.push(a);
      if (!a.url) description += "\n(The file couldn't be saved here. Open WhatsApp to see it.)";
    }

    const at = new Date(parsed.timeMs).toISOString();
    const nowIso = new Date(now).toISOString();
    const display = String(value?.metadata?.display_phone_number || conn.display_phone_number || "").replace(/\D/g, "");
    await db.collection("Activity").doc(`wa_${key}`).set({
      ...(optKeyword ? { opt_keyword: optKeyword } : {}),
      type: "whatsapp",
      direction: "inbound",
      title: `WhatsApp Received from +${waId}`,
      description: description || "(empty message)",
      ...(attachments.length ? { attachments } : {}),
      contact_id: contact.id,
      contact_name: name,
      sub_account_id: accountId,
      agency_id: conn.agency_id || null,
      owner_email: "",
      status: "completed",
      provider: "meta",
      provider_sid: parsed.wamid,
      from_number: `whatsapp:+${waId}`,
      to_number: display ? `whatsapp:+${display}` : null,
      whatsapp_kind: parsed.kind,
      ...(parsed.replyTo ? { whatsapp_reply_to: parsed.replyTo } : {}),
      ...(parsed.interactive ? { whatsapp_interactive: parsed.interactive } : {}),
      created_date: at,
      updated_date: nowIso,
    });

    const prevMs = Number(threadSnap.exists ? threadSnap.data()?.last_inbound_ms : 0) || 0;
    await tRef.set({
      sub_account_id: accountId,
      agency_id: conn.agency_id || null,
      wa_id: waId,
      contact_id: contact.id,
      phone_number_id: conn.phone_number_id,
      ...(parsed.timeMs >= prevMs ? { last_inbound_ms: parsed.timeMs, last_inbound_at: at } : {}),
      updated_at: nowIso,
    }, { merge: true });

    if (!optKeyword) await deps.recordBulkReply({ accountId, contactId: contact.id, channel: "whatsapp", now });
    await deps.billing().recordInboundSms(accountId, { sid: parsed.wamid, body: description, isWhatsApp: true, account: "customer" });
    if (optReply) await deps.sendSystemText(accountId, waId, optReply);
    return contact.created ? "saved_new_contact" : "saved";
  } catch (err) {
    await seenRef.delete().catch(() => {}); // let Meta's retry try again
    throw err;
  }
}

// ---- one delivery status ------------------------------------------------------------------------

async function findOutbound(wamid) {
  const snap = await db.collection("Activity").where("provider_sid", "==", wamid).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

async function handleStatus({ conn, st, now = Date.now() }) {
  const wamid = typeof st?.id === "string" ? st.id : "";
  const status = String(st?.status || "");
  if (!wamid || !["sent", "delivered", "read", "failed"].includes(status)) return "status_ignored";
  let doc = await findOutbound(wamid);
  const atMs = model.eventTimeMs(st.timestamp, now);
  if (!doc && now - atMs < 2 * 60 * 1000) {
    // The send may still be writing its Activity (Meta can be faster than our write): look once more.
    await deps.sleep(STATUS_RETRY_MS);
    doc = await findOutbound(wamid);
  }
  if (!doc) return "status_unknown_message";
  if (doc.data().sub_account_id !== conn.sub_account_id) return "status_other_account";

  const err = Array.isArray(st.errors) && st.errors.length ? st.errors[0] : null;
  const reason = status === "failed"
    ? model.errorInfo(err?.code, { name: doc.data().contact_name || "This contact", detail: err?.error_data?.details || err?.message || err?.title }).message
    : null;
  const applied = await db.runTransaction(async (tx) => {
    const cur = await tx.get(doc.ref);
    if (!cur.exists || !model.shouldApplyStatus(cur.data().status, status)) return false;
    tx.set(doc.ref, {
      status,
      [`${status}_at`]: new Date(atMs).toISOString(),
      updated_date: new Date(now).toISOString(),
      ...(status === "failed" ? { error_code: err?.code ? String(err.code) : null, error_message: reason } : {}),
    }, { merge: true });
    return true;
  });
  if (!applied) return "status_stale";
  if (status === "failed") await deps.billing().refundFailedMessage(conn.sub_account_id, wamid, "failed");
  if (status !== "sent") await deps.recordBulkDelivery(doc.data(), status === "read" ? "delivered" : status, err?.code || null);
  return `status_${status}`;
}

// ---- template events ----------------------------------------------------------------------------

async function handleTemplateEvent({ conns, field, value }) {
  const templateId = String(value?.message_template_id || "");
  if (!/^\d{1,40}$/.test(templateId)) return "template_invalid";
  const now = new Date().toISOString();
  let patch;
  if (field === "message_template_status_update") {
    const reason = value.reason && String(value.reason).toUpperCase() !== "NONE" ? String(value.reason).slice(0, 300) : null;
    patch = { status: String(value.event || "PENDING").toUpperCase(), rejected_reason: reason };
  } else if (field === "message_template_quality_update") {
    patch = { quality_score: value.new_quality_score ? String(value.new_quality_score).toUpperCase() : null };
  } else if (field === "template_category_update") {
    if (!value.new_category) return "template_ignored";
    patch = { category: String(value.new_category).toUpperCase() };
  } else return "template_ignored";
  for (const conn of conns) {
    const ref = db.collection(store.TEMPLATES).doc(store.templateDocId(conn.sub_account_id, templateId));
    const snap = await ref.get();
    if (snap.exists) {
      await ref.set({ ...patch, updated_at: now }, { merge: true });
    } else {
      // Not synced yet (created in WhatsApp Manager): keep what Meta told us; "Sync templates" fills in the rest.
      await ref.set({
        ...tpl.normalizeTemplate({ id: templateId, name: value.message_template_name, language: value.message_template_language, status: "PENDING" }),
        ...patch, sub_account_id: conn.sub_account_id, agency_id: conn.agency_id || null, waba_id: conn.waba_id, needs_sync: true, updated_at: now,
      });
    }
  }
  return "template_updated";
}

// ---- payload ------------------------------------------------------------------------------------

/** Processes a verified payload. Returns counts by outcome. Never throws. */
async function processPayload(payload, cfg, who, { budgetMs = PROCESS_BUDGET_MS } = {}) {
  const outcomes = {};
  const add = (k) => { outcomes[k] = (outcomes[k] || 0) + 1; };
  if (payload?.object !== "whatsapp_business_account") {
    add("ignored_object");
    return outcomes;
  }
  const deadline = Date.now() + budgetMs;
  const run = async (fn) => {
    if (Date.now() > deadline) return add("out_of_time");
    try {
      add(await fn());
    } catch (err) {
      console.error("[whatsappWebhook] event failed:", err?.code || "", String(err?.message || err).slice(0, 200));
      add("error");
    }
  };
  for (const entry of Array.isArray(payload.entry) ? payload.entry.slice(0, 100) : []) {
    for (const ch of Array.isArray(entry?.changes) ? entry.changes.slice(0, 100) : []) {
      const value = ch?.value || {};
      if (ch?.field === "messages") {
        const conn = await store.connectionByPhoneNumberId(value?.metadata?.phone_number_id);
        if (!conn || !allowedFor(conn, who)) { add("no_connection"); continue; }
        for (const m of (Array.isArray(value.messages) ? value.messages : []).slice(0, 200)) await run(() => handleMessage({ cfg, conn, value, m, deadline }));
        for (const st of (Array.isArray(value.statuses) ? value.statuses : []).slice(0, 500)) await run(() => handleStatus({ conn, st }));
      } else if (["message_template_status_update", "message_template_quality_update", "template_category_update"].includes(ch?.field)) {
        const conns = (await store.connectionsByWaba(entry?.id)).filter((c) => allowedFor(c, who));
        if (!conns.length) { add("no_connection"); continue; }
        await run(() => handleTemplateEvent({ conns, field: ch.field, value }));
      } else {
        add("ignored_field");
      }
    }
  }
  if (outcomes.out_of_time) console.warn(`[whatsappWebhook] ran out of time; ${outcomes.out_of_time} event(s) left for Meta's retry.`);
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
  if (!config.isConfigured(cfg)) {
    res.status(403).send("Not configured");
    return;
  }
  const raw = req.rawBody;
  let payload = null;
  try {
    payload = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw || ""));
  } catch {
    payload = null;
  }
  const header = req.get ? req.get("x-hub-signature-256") : req.headers?.["x-hub-signature-256"];
  const who = raw ? await verifyRequest(raw, header, cfg, payload) : null;
  if (!who) {
    res.status(403).send("Invalid signature");
    return;
  }
  const outcomes = payload ? await processPayload(payload, cfg, who) : {};
  if (outcomes.error || outcomes.out_of_time) {
    res.status(500).send("RETRY");
    return;
  }
  res.status(200).send("EVENT_RECEIVED");
}

const whatsappWebhook = onRequest({ timeoutSeconds: 60, memory: "512MiB", secrets: require("./secrets.cjs") /* VPS: was ./secrets */.SECRETS }, handleWebhookRequest);

module.exports = {
  deps, payloadIds, verifyRequest, allowedFor, resolveContact, handleMessage, handleStatus, handleTemplateEvent,
  processPayload, handleWebhookRequest, cloudFunctions: { whatsappWebhook },
};
