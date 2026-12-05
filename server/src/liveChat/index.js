/**
 * Website chat (live chat widget) on the VPS (docs/vps/APPS.md). functions/src/conversations/liveChat.js and its
 * helpers are vendored unchanged in ./vendor and run against the apps document store (ChatWidget, ChatSession,
 * ChatSession/<id>/messages: 954_apps_live_chat.sql); contacts and the inbox entries (Activity type live_chat) go to
 * the typed VPS tables through the store's write adapters (src/apps/store.js), so the conversations inbox, workflow
 * triggers (inbound message) and last activity work as for SMS.
 *
 * Visitor sessions: Firebase custom tokens cannot be minted on the VPS (no Admin credentials, DECISIONS.md #8/#9), so
 * the `auth` dependency is the VPS's own HMAC-signed visitor token ("vc1.<payload>.<sig>", 30 days, uid chat_<id>,
 * claims chat_session / chat_account), signed with CHAT_TOKEN_SECRET (else STREAM_SECRET). The resume key re-mints it.
 *
 * Public (no sign-in; the chat window's origin = APP_ORIGIN / PUBLIC_BASE_URL / CORS_ORIGINS / CHAT_WIDGET_FRAME_ORIGINS):
 *   GET  /v1/public/chat/config?w=   GET /v1/public/chat/site?account=   POST /start | /message | /identify | /seen
 *   GET  /v1/public/chat/messages?after=<iso>   (Bearer visitor token; VPS addition: Firestore listeners are not on the VPS)
 * Staff:
 *   GET/POST /v1/accounts/:a/chat-widgets, PATCH/DELETE /:id     (firestore.rules ChatWidget: account_tools integrations)
 *   GET  /v1/accounts/:a/chat-sessions/:id(/messages)            conversations view
 *   POST /v1/accounts/:a/chat/reply { contactId, text }          conversations edit: agent reply (+ email when away)
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { appStore, registerCollections } from "../apps/store.js";
import { withTx } from "../db/tx.js";
import { hit } from "../lib/rateLimit.js";
import { isId, newId } from "../lib/ids.js";
import { checkLocks } from "../auth/permissions.js";
import { createMarketingContext } from "../email/register.js";
import { mergeContacts } from "../repo/merge.js";
import { normalizePhoneWithDefault, hasOwnCountryCode } from "../lib/phoneDefault.js";
import { insertActivity } from "../conversations/repo.js";
import { runExpressHandler } from "../documents/index.js";

const require = createRequire(import.meta.url);
const { createLiveChat } = require("./vendor/liveChat.cjs");

registerCollections({
  ChatWidget: "app_chat_widgets",
  ChatSession: { table: "app_chat_sessions", subcollections: { messages: "app_chat_messages" } },
});

const TOKEN_TTL_S = 30 * 24 * 3600;

/** The VPS visitor-token issuer (stands in for admin.auth() createCustomToken / verifyIdToken). */
export function chatAuth(secret, { now = () => Date.now() } = {}) {
  if (!secret) return { async createCustomToken() { throw new Error("CHAT_TOKEN_SECRET is not set."); }, async verifyIdToken() { throw new Error("no secret"); } };
  const sign = (p) => createHmac("sha256", secret).update(`chat:${p}`).digest("base64url");
  return {
    async createCustomToken(uid, claims = {}) {
      const p = Buffer.from(JSON.stringify({ uid, ...claims, exp: Math.floor(now() / 1000) + TOKEN_TTL_S })).toString("base64url");
      return `vc1.${p}.${sign(p)}`;
    },
    async verifyIdToken(token) {
      const [v, p, s] = String(token || "").split(".");
      if (v !== "vc1" || !p || !s) throw new Error("bad token");
      const want = Buffer.from(sign(p));
      const got = Buffer.from(s);
      if (want.length !== got.length || !timingSafeEqual(want, got)) throw new Error("bad token");
      const t = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
      if (!(t.exp * 1000 > now())) throw new Error("expired");
      return t;
    },
  };
}

const services = new WeakMap();

export function liveChatService(pool, config = {}, env = process.env) {
  const byConfig = services.get(pool) || new WeakMap();
  services.set(pool, byConfig);
  if (byConfig.has(config)) return byConfig.get(config);
  const mk = createMarketingContext({ pool, config, env });
  const deps = {
    db: appStore(pool),
    auth: chatAuth(env.CHAT_TOKEN_SECRET || config.chatTokenSecret || config.streamSecret || env.STREAM_SECRET || "", { now: config.clock || (() => Date.now()) }),
    async rateLimit(bucket, key, perMinute) {
      const r = await hit(pool, bucket, key, perMinute);
      if (!r.ok) throw Object.assign(new Error("Too many requests."), { code: "resource-exhausted" });
    },
    async sendEmail(msg) {
      if (!mk.email) throw new Error("Email sending is not set up on the VPS (SES).");
      return mk.email.send({ accountId: msg.subAccountId, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text, replyTo: msg.replyTo, fromName: msg.senderName, category: msg.category || "chat", tags: { category: "chat" }, skipSuppression: true });
    },
    inboundEmailDomain: async () => "", // inbound email replies are not on the VPS yet: replies carry no reply-to route
    mergeContacts: ({ accountId, primaryId, duplicateIds }) => withTx(pool, { type: "system", source: "live_chat" }, (tx) => mergeContacts(tx, { accountId, primaryId, duplicateIds, actorUid: "system:live_chat" })),
    // Only a number with its own "+" is rewritten here; one without is stored as typed and the contact write gives it
    // the SUB-ACCOUNT's calling code (repo/contacts.js withPhoneDefault, lib/phoneDefault.js).
    normalizePhone: (p) => (hasOwnCountryCode(p) ? normalizePhoneWithDefault(p, "") : ""),
    now: config.clock || (() => Date.now()),
    env: { ...env, ...(config.chatEnv || {}), APP_ORIGIN: env.APP_ORIGIN || config.publicBaseUrl || "" },
    ...(config.liveChatDeps || {}),
  };
  const svc = createLiveChat(deps);
  svc.deps = deps;
  byConfig.set(config, svc);
  return svc;
}

/* ---- public ----------------------------------------------------------------------------------------------------- */

export function liveChatPublicRoutes(app, { pool, config = {} }) {
  const svc = () => liveChatService(pool, config);
  app.get("/v1/public/chat/messages", async (req, reply) => {
    reply.header("cache-control", "no-store");
    let v;
    try {
      v = await svc().routes.requireVisitor(req.headers.authorization);
    } catch (err) {
      return reply.code(err.status || 401).send({ error: err.message });
    }
    const after = typeof req.query?.after === "string" && !Number.isNaN(Date.parse(req.query.after)) ? req.query.after : "";
    const { rows } = await pool.query(
      `SELECT id, doc FROM app_chat_messages WHERE parent_id = $1 AND ($2 = '' OR doc->>'created_at' > $2) ORDER BY doc->>'created_at', id LIMIT 100`,
      [v.sessionId, after],
    );
    return { messages: rows.map((r) => ({ id: r.id, ...r.doc, sent_by_uid: undefined })) };
  });
  const handler = (req, reply) => runExpressHandler(svc().handle, req, reply, `/${req.params.op}`);
  app.get("/v1/public/chat/:op", handler);
  app.post("/v1/public/chat/:op", handler);
}

/* ---- staff ------------------------------------------------------------------------------------------------------ */

const WIDGET_KEYS_SERVER = ["id", "sub_account_id", "agency_id"];

export function liveChatRoutes(api, { pool, guard, HttpError, config = {} }) {
  const svc = () => liveChatService(pool, config);
  const store = () => appStore(pool);
  const writer = async (req, accountId, need) => {
    const ctx = await guard(req, accountId, need);
    const l = checkLocks(ctx, { write: true });
    if (!l.ok) throw new HttpError(l.status, l.code, l.message);
    return ctx;
  };
  const INTEGRATIONS = { module: "account_tools", action: "view", boxes: [["account_tools", "integrations", "manage the chat widget"]] };
  const own = async (table, accountId, id) => {
    if (!isId(id)) throw new HttpError(400, "invalid-argument", "A valid id is required.");
    const { rows } = await pool.query(`SELECT doc FROM ${table} WHERE parent_id = '' AND id = $1 AND sub_account_id = $2`, [id, accountId]);
    if (!rows[0]) throw new HttpError(404, "not-found", "Not found.");
    return rows[0].doc;
  };
  const clean = (b) => {
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new HttpError(400, "invalid-argument", "A JSON object is required.");
    const out = { ...b };
    for (const k of WIDGET_KEYS_SERVER) delete out[k];
    return out;
  };

  api.get("/accounts/:accountId/chat-widgets", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "account_tools", action: "view" });
    const { rows } = await pool.query("SELECT id, doc FROM app_chat_widgets WHERE parent_id = '' AND sub_account_id = $1 ORDER BY created_at", [ctx.accountId]);
    return { widgets: rows.map((r) => ({ id: r.id, ...r.doc })) };
  });
  api.post("/accounts/:accountId/chat-widgets", async (req, reply) => {
    const ctx = await writer(req, req.params.accountId, INTEGRATIONS);
    const id = newId();
    const now = new Date().toISOString();
    await store().collection("ChatWidget").doc(id).set({ created_at: now, ...clean(req.body), sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, created_by: ctx.uid, updated_at: now });
    reply.code(201);
    return { id };
  });
  api.patch("/accounts/:accountId/chat-widgets/:id", async (req) => {
    const ctx = await writer(req, req.params.accountId, INTEGRATIONS);
    await own("app_chat_widgets", ctx.accountId, req.params.id);
    await store().collection("ChatWidget").doc(req.params.id).update({ ...clean(req.body), updated_at: new Date().toISOString() });
    return { ok: true };
  });
  api.delete("/accounts/:accountId/chat-widgets/:id", async (req) => {
    const ctx = await writer(req, req.params.accountId, { module: "account_tools", action: "view", admin: true });
    await own("app_chat_widgets", ctx.accountId, req.params.id);
    await store().collection("ChatWidget").doc(req.params.id).delete();
    return { ok: true };
  });

  api.get("/accounts/:accountId/chat-sessions/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "conversations", action: "view" });
    const { resume_hash: _r, ip_hash: _i, ...session } = await own("app_chat_sessions", ctx.accountId, req.params.id); // eslint-disable-line no-unused-vars
    return { session: { id: req.params.id, ...session } };
  });
  api.get("/accounts/:accountId/chat-sessions/:id/messages", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "conversations", action: "view" });
    await own("app_chat_sessions", ctx.accountId, req.params.id);
    const { rows } = await pool.query("SELECT id, doc FROM app_chat_messages WHERE parent_id = $1 ORDER BY doc->>'created_at', id LIMIT 500", [req.params.id]);
    return { messages: rows.map((r) => ({ id: r.id, ...r.doc })) };
  });

  /** Agent reply from the inbox (channels.deliverOutbound for live_chat): message + outbound Activity. */
  api.post("/accounts/:accountId/chat/reply", async (req) => {
    const ctx = await writer(req, req.params.accountId, { module: "conversations", action: "edit" });
    const b = req.body || {};
    const contactId = String(b.contactId || "");
    if (!isId(contactId)) throw new HttpError(400, "invalid-argument", "contactId is required.");
    const snap = await store().collection("Contact").doc(contactId).get();
    const contact = snap.exists && snap.data().sub_account_id === ctx.accountId ? { id: contactId, ...snap.data() } : null;
    if (!contact) throw new HttpError(404, "not-found", "Contact not found.");
    const text = String(b.text || "").trim();
    if (!text && !(Array.isArray(b.attachments) && b.attachments.length)) throw new HttpError(400, "invalid-argument", "Type a message first.");
    const name = ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || ctx.token?.email || "Team";
    let out;
    try {
      out = await svc().send({ accountId: ctx.accountId, contactId, contact, text, attachments: b.attachments || [], sender: { uid: ctx.uid, name } });
    } catch (err) {
      if (err?.code === "failed-precondition") throw new HttpError(409, "failed-precondition", err.message);
      if (err?.code === "invalid-argument") throw new HttpError(400, "invalid-argument", err.message);
      throw err;
    }
    const activity = await insertActivity(pool, {
      id: `lc_${out.threadId}_${out.providerMessageId}`, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: contactId, type: "live_chat",
      direction: "outbound", status: "sent", title: "Chat reply sent", body: text, sender_id: ctx.uid,
      data: { description: text, contact_name: [contact.first_name, contact.last_name].filter(Boolean).join(" "), sender_name: name, owner_email: ctx.token?.email || "", provider_message_id: out.providerMessageId, channel_thread_id: out.threadId },
    }, { onConflict: "nothing" });
    return { ok: true, message_id: out.providerMessageId, activity_id: activity?.id || null };
  });
}
