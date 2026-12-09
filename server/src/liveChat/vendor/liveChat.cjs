/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/liveChat.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Website chat widget (GoHighLevel "Chat Widget"): the public endpoint the chat window talks to, and `send()` for
 * agent replies from the inbox (called by ./channels.js deliverOutbound). See ./channels.js for the message contract.
 *
 *  chatWidgetApi  HTTPS (us-east1, set in code: index.js does not allow onRequest functions in functionRegions.json)
 *    GET  /config?w=<widgetId>      public widget look + online status. CORS: the chat window's origin, or a website
 *                                   the widget may run on (allowed_domains; verified site domains when show_on_sites)
 *    GET  /site?account=<id>        { widget_id } of the sub-account's widget shown on its sites and funnels
 *    POST /start                    { widgetId, page: { url, title, origin }, visitor?, resume?: { sessionId, key } }
 *                                   -> { session_id, token, resume_key }  (token = Firebase custom token for
 *                                   uid "chat_<sessionId>" with claims { chat_session, chat_account })
 *    POST /message   (Bearer)       { text, clientId? } -> ChatSession/{id}/messages + Activity type "live_chat"
 *    POST /identify  (Bearer)       { name?, email?, phone? } -> updates / matches / merges the contact
 *    POST /seen      (Bearer)       {} -> the visitor has the chat open (agent replies are emailed when they don't)
 *  The POST routes only answer the chat window's own origin (public/widget/frame.html).
 *
 * Collections (client writes denied; see firestore.rules):
 *   ChatSession/{id}  { sub_account_id, agency_id, widget_id, contact_id, visitor: { name, email, phone },
 *                       visitor_name, visitor_email, visitor_phone, page_url, page_title, referrer, origin_host,
 *                       status: "open", resume_hash, ip_hash, user_agent, message_count, last_message_preview,
 *                       created_at, started_at, updated_at, last_message_at, last_inbound_at, last_outbound_at,
 *                       last_seen_at (= visitor_last_seen_at: last visitor activity), visitor_read_at?, identified_at? }
 *   Agent replies show sender.name to the visitor (the person's name; workflows pass the sub-account name).
 *   ChatSession/{id}/messages/{msgId}  { direction: "inbound"|"outbound", sender: "visitor"|"agent", text,
 *                       attachments?, agent_name?, agent_avatar_url?, sent_by_uid?, emailed?, sub_account_id, created_at }
 */
const Attribution = require("../../lib/attribution.cjs");
require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */; // sets up the Firebase app: a function deployed from this module loads only this module
const crypto = require("node:crypto");
const { onRequest, HttpsError } = require("../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const H = require("./liveChatHelpers.cjs") /* VPS: was ./liveChatHelpers */;
const { lastActivityPatch } = require("../../apps/fb/lastActivity.cjs") /* VPS: was ../lib/lastActivity */;
const appUrls = require("../../apps/fb/appUrls.cjs") /* VPS: was ../lib/appUrls */;
const { cleanAttachments, replyRouteToken, buildReplyToAddress } = require("./helpers.cjs") /* VPS: was ./helpers */;
const { brandOf } = require("../../calendars/vendor/emailLayout.cjs") /* VPS: was ../lib/emailLayout */;
const { contactRefuses, logNotSent } = require("../../apps/fb/transactionalEmail.cjs") /* VPS: was ../lib/transactionalEmail */;

const LIMITS = {
  startPerIp: 10,
  startPerWidget: 300,
  messagePerSession: 20,
  messagePerIp: 60,
  identifyPerSession: 6,
  seenPerSession: 12,
  bodyBytes: 16 * 1024,
  widgetCacheMs: 30 * 1000,
};

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function defaultDeps() {
  const { admin, db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
  const email = () => require("../../apps/fb/unavailable.cjs") /* VPS: was ../email */;
  return {
    db,
    auth: admin.auth(),
    rateLimit: require("../../apps/fb/rateLimit.cjs") /* VPS: was ../lib/rateLimit */.enforceRateLimit,
    sendEmail: (msg) => email().sendEmailInternal(msg),
    inboundEmailDomain: () => email().inboundEmailDomain(),
    mergeContacts: (args) => require("../../apps/fb/unavailable.cjs") /* VPS: was ../wave/crmModel */.runMergeContacts(db, args),
    normalizePhone: (p) => require("../../apps/fb/guard.cjs") /* VPS: was ../lib/guard */.normalizePhoneNumber(p),
    now: () => Date.now(),
    env: process.env,
  };
}

/**
 * Builds the chat service. Every dependency can be replaced (tests pass an in-memory Firestore and stubs);
 * missing ones come from the real Admin SDK on first use.
 */
function createLiveChat(overrides = {}) {
  let defaults = null;
  const dep = (name) => {
    if (overrides[name] !== undefined) return overrides[name];
    if (!defaults) defaults = defaultDeps();
    return defaults[name];
  };
  const db = () => dep("db");
  const nowMs = () => dep("now")();
  const iso = () => new Date(nowMs()).toISOString();
  const env = () => dep("env") || {};

  const projectId = () => appUrls.projectId(env());
  const listEnv = (k) => String(env()[k] || "").split(",").map((s) => s.trim()).filter(Boolean);
  const isFrameOrigin = (origin) =>
    H.isFrameOrigin(origin, {
      projectId: projectId(),
      extraOrigins: [...appUrls.configuredAppOrigins(env()), ...listEnv("CHAT_WIDGET_FRAME_ORIGINS")],
      emulator: env().FUNCTIONS_EMULATOR === "true",
    });
  const ipHash = (ip) => H.sha256(`${env().CHAT_IP_SALT || "nirantar-chat"}|${ip || "unknown"}`).slice(0, 32);

  // ---- widget loading (short in-memory cache for the hot public reads)
  const widgetCache = new Map();
  async function loadWidget(widgetId, { cached = false } = {}) {
    if (!H.isId(widgetId)) return null;
    const hit = widgetCache.get(widgetId);
    if (cached && hit && nowMs() - hit.at < LIMITS.widgetCacheMs) return hit.widget;
    const snap = await db().collection("ChatWidget").doc(widgetId).get();
    const raw = snap.exists ? snap.data() : null;
    const widget = raw && raw.sub_account_id ? { ...H.normalizeWidget(raw), id: widgetId } : null;
    widgetCache.set(widgetId, { at: nowMs(), widget });
    if (widgetCache.size > 500) widgetCache.delete(widgetCache.keys().next().value);
    return widget;
  }

  /** May a page on `host` show this widget? allowed_domains, or (show_on_sites) a verified site domain of the account. */
  async function domainOk(widget, host) {
    if (!host) return false;
    if (H.domainAllowed(widget.allowed_domains, host)) return true;
    if (!widget.show_on_sites) return false;
    const snap = await db().collection("SiteDomain").doc(host).get().catch(() => null);
    const rec = snap && snap.exists ? snap.data() : null;
    return Boolean(rec && rec.verified === true && rec.sub_account_id === widget.sub_account_id);
  }

  async function limit(bucket, key, perMinute) {
    try {
      await dep("rateLimit")(bucket, key, perMinute);
    } catch (err) {
      if (err instanceof HttpsError || err?.code === "resource-exhausted") {
        throw new HttpError(429, "You're sending messages too quickly. Wait a moment and try again.");
      }
      console.warn(`[liveChat] rate limit ${bucket} notice:`, err?.message);
    }
  }

  async function mintToken(sessionId, accountId) {
    try {
      return await dep("auth").createCustomToken(`chat_${sessionId}`, { chat_session: sessionId, chat_account: accountId });
    } catch (err) {
      // Same requirement as otp.js: the functions service account needs "Service Account Token Creator".
      console.error("[liveChat] custom token error:", err?.message);
      throw new HttpError(503, "Chat is unavailable right now. Try again in a few minutes.");
    }
  }

  // ---- contacts
  async function findContact(accountId, email, phone) {
    const contacts = db().collection("Contact");
    if (email) {
      const snap = await contacts.where("sub_account_id", "==", accountId).where("email", "==", email.toLowerCase()).limit(1).get();
      if (!snap.empty) return { id: snap.docs[0].id, ...snap.docs[0].data() };
    }
    if (phone) {
      const candidates = [...new Set([phone.trim(), dep("normalizePhone")(phone)].filter(Boolean))];
      for (const candidate of candidates) {
        const snap = await contacts.where("sub_account_id", "==", accountId).where("phone", "==", candidate).limit(1).get();
        if (!snap.empty) return { id: snap.docs[0].id, ...snap.docs[0].data() };
      }
    }
    return null;
  }

  /** Flat copies of the visitor's details (the inbox contact panel reads these). */
  const visitorFields = (v = {}) => ({ visitor_name: v.name || "", visitor_email: v.email || "", visitor_phone: v.phone || "" });

  const contactName = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(" ") || c?.name || c?.email || c?.phone || "Website visitor";
  const isPlaceholderName = (c) => !c?.last_name && (!c?.first_name || c.first_name === "Website visitor");

  /** Only fills what the contact does not have yet (a visitor never overwrites what the team stored). */
  function blankFill(contact, visitor) {
    const patch = {};
    if (visitor.name && isPlaceholderName(contact)) Object.assign(patch, H.splitName(visitor.name));
    if (visitor.email && !contact.email) patch.email = visitor.email;
    if (visitor.phone && !contact.phone) patch.phone = dep("normalizePhone")(visitor.phone) || visitor.phone;
    return patch;
  }

  /** The session's contact: the linked one, else a match by email / phone, else a new "Website chat" contact. */
  async function ensureContact(sessionId, session) {
    const accountId = session.sub_account_id;
    const now = iso();
    if (session.contact_id) {
      const snap = await db().collection("Contact").doc(session.contact_id).get();
      const c = snap.exists ? snap.data() : null;
      if (c && c.sub_account_id === accountId) return { id: snap.id, ...c };
    }
    const v = session.visitor || {};
    const existing = await findContact(accountId, v.email, v.phone);
    // Attribution (lib/attribution.cjs): the page the chat started on (its UTMs / click ids) and its referrer.
    const touch = Attribution.buildAttribution({ page: { url: session.page_url, referrer: session.referrer }, channel: "live_chat", now: new Date(now) });
    let contact;
    if (existing) {
      const patch = { ...blankFill(existing, v), chat_session_id: sessionId, updated_date: now, last_activity: now, ...lastActivityPatch(existing, now, "chat_inbound"), ...Attribution.attributionPatch(existing, touch) };
      await db().collection("Contact").doc(existing.id).update(patch);
      contact = { ...existing, ...patch };
    } else {
      const name = v.name ? H.splitName(v.name) : { first_name: "Website visitor", last_name: "" };
      const doc = {
        ...name,
        email: v.email || "",
        phone: v.phone ? dep("normalizePhone")(v.phone) || v.phone : "",
        tags: [],
        status: "lead",
        source: "Website chat",
        created_source: "live_chat",
        chat_created_session: sessionId,
        chat_session_id: sessionId,
        sub_account_id: accountId,
        ...(session.agency_id ? { agency_id: session.agency_id } : {}),
        created_date: now,
        updated_date: now,
        last_activity: now,
        ...lastActivityPatch(null, now, "chat_inbound"),
        ...Attribution.attributionPatch({}, touch),
      };
      const ref = await db().collection("Contact").add(doc);
      contact = { id: ref.id, ...doc };
    }
    await db().collection("ChatSession").doc(sessionId).update({ contact_id: contact.id, updated_at: now });
    session.contact_id = contact.id;
    return contact;
  }

  // ---- visitor auth
  async function requireVisitor(authorization) {
    const m = /^Bearer\s+(\S+)$/i.exec(String(authorization || ""));
    if (!m) throw new HttpError(401, "Your chat session has expired. Reload the page to continue.");
    let decoded;
    try {
      decoded = await dep("auth").verifyIdToken(m[1]);
    } catch {
      throw new HttpError(401, "Your chat session has expired. Reload the page to continue.");
    }
    const sessionId = decoded?.chat_session;
    const accountId = decoded?.chat_account;
    if (!H.isId(sessionId) || !H.isId(accountId) || decoded.uid !== `chat_${sessionId}`) {
      throw new HttpError(403, "This chat session isn't valid.");
    }
    const ref = db().collection("ChatSession").doc(sessionId);
    const snap = await ref.get();
    const session = snap.exists ? snap.data() : null;
    if (!session || session.sub_account_id !== accountId) throw new HttpError(403, "This chat session isn't valid.");
    return { sessionId, accountId, ref, session };
  }

  // ---- routes
  async function getConfig({ widgetId, origin }) {
    const widget = await loadWidget(String(widgetId || ""), { cached: true });
    if (!widget || !widget.enabled) return { status: 404, body: { error: "This chat isn't available." } };
    if (origin && !isFrameOrigin(origin) && !(await domainOk(widget, H.hostOf(origin)))) {
      return { status: 403, body: { error: "This website isn't allowed to show this chat." } };
    }
    return { status: 200, cors: true, cache: "public, max-age=60", body: { widget: H.publicWidgetView(widget, widget.id, new Date(nowMs())) } };
  }

  const siteCache = new Map();
  async function siteWidget(accountId) {
    if (!H.isId(accountId)) return { status: 400, body: { error: "account is required." } };
    const hit = siteCache.get(accountId);
    let widgetId = hit && nowMs() - hit.at < LIMITS.widgetCacheMs ? hit.widgetId : undefined;
    if (widgetId === undefined) {
      const snap = await db().collection("ChatWidget")
        .where("sub_account_id", "==", accountId).where("show_on_sites", "==", true).where("enabled", "==", true).limit(1).get();
      widgetId = snap.empty ? null : snap.docs[0].id;
      siteCache.set(accountId, { at: nowMs(), widgetId });
      if (siteCache.size > 500) siteCache.delete(siteCache.keys().next().value);
    }
    if (!widgetId) return { status: 404, cache: "public, max-age=60", body: { error: "No chat on these sites." } };
    return { status: 200, cache: "public, max-age=60", body: { widget_id: widgetId } };
  }

  async function start(body, { ip = "", userAgent = "" } = {}) {
    await limit("chat_start_ip", ipHash(ip), LIMITS.startPerIp);
    const widgetId = String(body.widgetId || "");
    const widget = await loadWidget(widgetId);
    if (!widget || !widget.enabled) throw new HttpError(404, "This chat isn't available.");
    const page = H.cleanPage(body.page);
    if (!isFrameOrigin(page.origin) && !(await domainOk(widget, H.hostOf(page.origin)))) {
      throw new HttpError(403, "This website isn't allowed to show this chat.");
    }

    // Returning visitor whose sign-in was lost: a fresh token for their own session.
    const resume = body.resume && typeof body.resume === "object" ? body.resume : null;
    if (resume) {
      const sid = String(resume.sessionId || "");
      const snap = H.isId(sid) ? await db().collection("ChatSession").doc(sid).get() : null;
      const s = snap && snap.exists ? snap.data() : null;
      if (!s || s.widget_id !== widgetId || !H.sameSecret(H.sha256(resume.key || ""), s.resume_hash)) {
        throw new HttpError(404, "That chat has ended. Start a new one.", { code: "resume_failed" });
      }
      return { status: 200, body: { session_id: sid, token: await mintToken(sid, s.sub_account_id), resumed: true } };
    }

    await limit("chat_start_widget", widgetId, LIMITS.startPerWidget);
    const { ok, errors, visitor } = H.validateVisitor(body.visitor, widget.collect, { enforceRequired: widget.ask_mode === "before" });
    if (!ok) throw new HttpError(400, "Check the highlighted details.", { errors });

    const subSnap = await db().collection("SubAccount").doc(widget.sub_account_id).get();
    if (!subSnap.exists) throw new HttpError(404, "This chat isn't available.");
    const agencyId = subSnap.data().agency_id || null;
    const resumeKey = crypto.randomBytes(24).toString("hex");
    const now = iso();
    const ref = db().collection("ChatSession").doc();
    const session = {
      sub_account_id: widget.sub_account_id,
      agency_id: agencyId,
      widget_id: widgetId,
      contact_id: null,
      visitor,
      ...visitorFields(visitor),
      page_url: page.url,
      page_title: page.title,
      referrer: page.referrer,
      origin_host: H.hostOf(page.origin),
      status: "open",
      resume_hash: H.sha256(resumeKey),
      ip_hash: ipHash(ip),
      user_agent: H.cleanLine(userAgent, 300),
      message_count: 0,
      last_message_preview: "",
      created_at: now,
      started_at: now,
      updated_at: now,
      last_message_at: null,
      last_seen_at: now,
      visitor_last_seen_at: now,
    };
    await ref.set(session);
    const token = await mintToken(ref.id, widget.sub_account_id);
    // A pre-chat form with an email or phone makes the lead visible right away, before the first message.
    if (visitor.email || visitor.phone) {
      await ensureContact(ref.id, session).catch((err) => console.warn("[liveChat] start contact notice:", err.message));
    }
    return { status: 200, body: { session_id: ref.id, token, resume_key: resumeKey } };
  }

  async function message(v, body, { ip = "" } = {}) {
    const text = H.cleanMessage(body.text);
    if (!text) throw new HttpError(400, "Type a message first.");
    if (text.length > H.MAX_MESSAGE) throw new HttpError(400, "Messages are limited to 2,000 characters.");
    await limit("chat_msg_session", v.sessionId, LIMITS.messagePerSession);
    await limit("chat_msg_ip", ipHash(ip), LIMITS.messagePerIp);
    const widget = await loadWidget(v.session.widget_id, { cached: true });
    if (!widget || !widget.enabled) throw new HttpError(403, "This chat has been turned off.");

    const clientId = typeof body.clientId === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(body.clientId) ? body.clientId : "";
    const messages = v.ref.collection("messages");
    const msgRef = clientId ? messages.doc(`v_${clientId}`) : messages.doc();
    if (clientId && (await msgRef.get()).exists) return { status: 200, body: { ok: true, message_id: msgRef.id, duplicate: true } };

    const contact = await ensureContact(v.sessionId, v.session);
    const now = iso();
    await msgRef.set({ direction: "inbound", sender: "visitor", text, sub_account_id: v.accountId, created_at: now });
    await db().collection("Activity").doc(`lc_${v.sessionId}_${msgRef.id}`).set({
      type: "live_chat",
      direction: "inbound",
      title: "Chat message received",
      description: text,
      contact_id: contact.id,
      contact_name: contactName(contact),
      sub_account_id: v.accountId,
      agency_id: v.session.agency_id || contact.agency_id || null,
      owner_email: "",
      status: "completed",
      provider_message_id: msgRef.id,
      channel_thread_id: v.sessionId,
      widget_id: v.session.widget_id || null,
      page_url: v.session.page_url || "",
      created_date: now,
      updated_date: now,
    });
    await v.ref.update({
      last_message_at: now,
      last_inbound_at: now,
      last_seen_at: now,
      visitor_last_seen_at: now,
      updated_at: now,
      last_message_preview: text.slice(0, 140),
      message_count: (Number(v.session.message_count) || 0) + 1,
    });
    return { status: 200, body: { ok: true, message_id: msgRef.id } };
  }

  async function identify(v, body) {
    await limit("chat_identify", v.sessionId, LIMITS.identifyPerSession);
    const widget = await loadWidget(v.session.widget_id, { cached: true });
    if (!widget || !widget.enabled) throw new HttpError(403, "This chat has been turned off.");
    const { ok, errors, visitor } = H.validateVisitor(body, widget.collect, { enforceRequired: true });
    if (!ok) throw new HttpError(400, "Check the highlighted details.", { errors });
    if (!visitor.name && !visitor.email && !visitor.phone) throw new HttpError(400, "Add your name, email or phone number.");

    const prev = v.session.visitor || {};
    const merged = { name: visitor.name || prev.name || "", email: visitor.email || prev.email || "", phone: visitor.phone || prev.phone || "" };
    const now = iso();
    await v.ref.update({ visitor: merged, ...visitorFields(merged), identified_at: now, last_seen_at: now, visitor_last_seen_at: now, updated_at: now });
    const session = { ...v.session, visitor: merged };

    if (!session.contact_id) {
      await ensureContact(v.sessionId, session);
      return { status: 200, body: { ok: true } };
    }
    const contacts = db().collection("Contact");
    const cSnap = await contacts.doc(session.contact_id).get();
    const current = cSnap.exists && cSnap.data().sub_account_id === v.accountId ? { id: cSnap.id, ...cSnap.data() } : null;
    if (!current) {
      await ensureContact(v.sessionId, { ...session, contact_id: null });
      return { status: 200, body: { ok: true } };
    }
    const match = await findContact(v.accountId, visitor.email, visitor.phone);
    if (match && match.id !== current.id) {
      if (current.chat_created_session === v.sessionId) {
        // The anonymous contact this chat created is the same person as an existing contact: fold it in (the existing
        // contact's details win; the chat's messages, deals, tasks... move over) and continue the chat there.
        await dep("mergeContacts")({ accountId: v.accountId, primaryId: match.id, duplicateIds: [current.id], actor: { name: "Website chat" } });
        const after = await contacts.doc(match.id).get();
        const survivor = after.exists ? { id: after.id, ...after.data() } : match;
        await contacts.doc(match.id).update({ ...blankFill(survivor, merged), chat_session_id: v.sessionId, updated_date: now });
        await v.ref.update({ contact_id: match.id, updated_at: now });
        return { status: 200, body: { ok: true } };
      }
      // A contact the team already had: never re-link it on the visitor's word. Only the name can still be filled.
      const patch = blankFill(current, { name: merged.name });
      if (Object.keys(patch).length) await contacts.doc(current.id).update({ ...patch, updated_date: now });
      return { status: 200, body: { ok: true } };
    }
    const patch = blankFill(current, merged);
    if (Object.keys(patch).length) await contacts.doc(current.id).update({ ...patch, updated_date: now });
    return { status: 200, body: { ok: true } };
  }

  async function seen(v) {
    await limit("chat_seen", v.sessionId, LIMITS.seenPerSession);
    const now = iso();
    await v.ref.update({ last_seen_at: now, visitor_last_seen_at: now, visitor_read_at: now });
    return { status: 200, body: { ok: true } };
  }

  // ---- HTTP plumbing
  function parseBody(req) {
    let b = req.body;
    if (Buffer.isBuffer(b)) b = b.toString("utf8");
    if (typeof b === "string") {
      if (b.length > LIMITS.bodyBytes) return null;
      try { b = b ? JSON.parse(b) : {}; } catch { return null; }
    }
    if (b === undefined || b === null) b = {};
    if (typeof b !== "object" || Array.isArray(b)) return null;
    if (JSON.stringify(b).length > LIMITS.bodyBytes) return null;
    return b;
  }

  function clientIp(req) {
    const fwd = String(req.get?.("x-forwarded-for") || req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
    return fwd || req.ip || req.socket?.remoteAddress || "unknown";
  }

  function cors(res, origin) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Max-Age", "3600");
  }

  function reply(res, out) {
    res.set("Cache-Control", out.cache || "no-store");
    res.status(out.status).json(out.body);
  }

  async function handle(req, res) {
    const path = String(req.path || "/").replace(/^\/(widget\/api|chatWidgetApi)(?=\/|$)/, "").replace(/\/+$/, "") || "/";
    const origin = String(req.headers?.origin || "");
    const frame = origin ? isFrameOrigin(origin) : false;
    res.set("Vary", "Origin");
    if (req.method === "OPTIONS") {
      if (origin && (frame || path === "/site")) {
        cors(res, frame ? origin : "*");
        return res.status(204).send("");
      }
      return res.status(403).send("");
    }
    try {
      if (req.method === "GET" && path === "/config") {
        const out = await getConfig({ widgetId: req.query?.w, origin });
        if (origin && out.cors) cors(res, origin);
        else if (frame) cors(res, origin);
        return reply(res, out);
      }
      if (req.method === "GET" && path === "/site") {
        res.set("Access-Control-Allow-Origin", "*");
        return reply(res, await siteWidget(String(req.query?.account || "")));
      }
      if (req.method === "POST" && ["/start", "/message", "/identify", "/seen"].includes(path)) {
        if (origin && !frame) return reply(res, { status: 403, body: { error: "This request must come from the chat window." } });
        if (origin) cors(res, origin);
        const body = parseBody(req);
        if (!body) return reply(res, { status: 400, body: { error: "Invalid request." } });
        const ip = clientIp(req);
        if (path === "/start") return reply(res, await start(body, { ip, userAgent: req.headers?.["user-agent"] }));
        const v = await requireVisitor(req.headers?.authorization);
        if (path === "/message") return reply(res, await message(v, body, { ip }));
        if (path === "/identify") return reply(res, await identify(v, body));
        return reply(res, await seen(v));
      }
      return reply(res, { status: 404, body: { error: "Not found." } });
    } catch (err) {
      if (err instanceof HttpError) return reply(res, { status: err.status, body: { error: err.message, ...err.extra } });
      console.error("[chatWidgetApi]", err);
      return reply(res, { status: 500, body: { error: "Something went wrong. Try again." } });
    }
  }

  // ---- agent replies (channels.deliverOutbound)
  async function replyToFor(accountId, contactId) {
    const domain = String((await dep("inboundEmailDomain")()) || "");
    if (!domain) return null;
    const token = replyRouteToken(accountId, contactId, env().INBOUND_EMAIL_WEBHOOK_KEY || "");
    await db().collection("EmailReplyRoute").doc(token).set({ sub_account_id: accountId, contact_id: contactId, updated_at: iso() }, { merge: true });
    return buildReplyToAddress(token, domain);
  }

  async function send({ accountId, contactId, contact, text = "", attachments = [], sender = null }) {
    const sessionId = String(contact?.chat_session_id || "");
    if (!H.isId(sessionId)) {
      throw new HttpsError("failed-precondition", "This contact hasn't chatted with you on your website yet, so there's no chat to reply to.");
    }
    const sessionRef = db().collection("ChatSession").doc(sessionId);
    const snap = await sessionRef.get();
    const session = snap.exists ? snap.data() : null;
    if (!session || session.sub_account_id !== accountId) {
      throw new HttpsError("failed-precondition", "This contact's website chat is no longer available.");
    }
    let files;
    try {
      files = cleanAttachments(attachments, accountId);
    } catch (err) {
      throw new HttpsError("invalid-argument", err.message);
    }
    const widget = await loadWidget(session.widget_id, { cached: true });
    const agentName = H.cleanLine(sender?.name, 80) || widget?.agent_name || "Team";
    const body = H.cleanMessage(text);
    const now = iso();
    const msgRef = sessionRef.collection("messages").doc();
    await msgRef.set({
      direction: "outbound",
      sender: "agent",
      agent_name: agentName,
      agent_avatar_url: widget?.agent_avatar_url || "",
      text: body,
      ...(files.length ? { attachments: files.map(({ url, name, content_type, size }) => ({ url, name, content_type, size })) } : {}),
      sub_account_id: accountId,
      sent_by_uid: sender?.uid || null,
      created_at: now,
    });

    // GoHighLevel-style fallback: a visitor who has left the chat also gets the reply by email. They asked the question,
    // so an unsubscribe from the business's emails does not stop the answer; Do Not Disturb on all channels does.
    let emailed = false;
    if (H.visitorAway(session, nowMs()) && H.isEmail(String(contact.email || "").toLowerCase()) && !contactRefuses(contact)) {
      try {
        const subSnap = await db().collection("SubAccount").doc(accountId).get();
        const brand = brandOf(subSnap.exists ? subSnap.data() : null);
        const mail = H.replyEmail({ businessName: brand.name, agentName, text: body, attachments: files, pageUrl: session.page_url, brand });
        const replyTo = await replyToFor(accountId, contactId).catch(() => null);
        await dep("sendEmail")({ to: String(contact.email).toLowerCase(), ...mail, subAccountId: accountId, senderName: brand.name || undefined, category: "chat", disableTracking: true, ...(replyTo ? { replyTo } : {}) });
        emailed = true;
      } catch (err) {
        logNotSent("live chat reply", err);
      }
    }
    await sessionRef.update({
      last_message_at: now,
      last_outbound_at: now,
      updated_at: now,
      last_message_preview: (body || (files[0] ? files[0].name : "")).slice(0, 140),
      ...(emailed ? { last_reply_emailed_at: now } : {}),
    });
    if (emailed) await msgRef.update({ emailed: true }).catch(() => {});
    return { providerMessageId: msgRef.id, threadId: sessionId };
  }

  return { handle, send, routes: { getConfig, siteWidget, start, message, identify, seen, requireVisitor }, isFrameOrigin };
}

let service = null;
const getService = () => (service ||= createLiveChat());

/** Inbox / workflow replies on website chat (see ./channels.js). */
const send = (args) => getService().send(args);

const chatWidgetApi = onRequest(
  // region set here, not in functionRegions.json: index.js keeps listed functions to callables / schedulers only.
  { region: "us-east1", cors: false, timeoutSeconds: 30, maxInstances: 5 },
  (req, res) => getService().handle(req, res)
);

module.exports = { send, createLiveChat, HttpError, LIMITS, cloudFunctions: { chatWidgetApi } };
