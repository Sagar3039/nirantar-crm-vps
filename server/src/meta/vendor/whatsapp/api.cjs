/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/api.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * `whatsapp` callable: everything the app does with the WhatsApp Business Platform, one function (ops) so the
 * feature adds one callable instead of a dozen Cloud Run services. Tokens and secrets never reach a browser.
 *
 *   op                  who                                    what
 *   status              anyone in the sub-account              provider, connection (names / ids / status), whether
 *                                                              Embedded Signup is available, Twilio fallback, canManage
 *   set_provider        sub-account admin                      { provider: "meta" | "twilio" }
 *   connect_embedded    sub-account admin                      { code, phone_number_id?, waba_id?, business_id?, pin? }
 *   connect_manual      sub-account admin                      { phone_number_id, waba_id?, access_token, app_secret?, pin? }
 *   refresh             sub-account admin                      re-reads the number from Meta, re-subscribes webhooks
 *   disconnect          sub-account admin                      unsubscribes, removes the token, back to Twilio
 *   templates           anyone in the sub-account              stored templates + variables / sendable / preview
 *   sync_templates      sub-account admin                      pulls the account's templates from Meta
 *   create_template     sub-account admin                      { draft } -> submitted to Meta for approval
 *   delete_template     sub-account admin                      { templateId }
 *   send_template       Conversations > "Send SMS messages"    { contactId, templateId, values, headerMediaUrl }
 *   app_status          platform admin                         webhook URL, verify token, Embedded Signup config id
 *   save_app_config     platform admin                         { embedded_signup_config_id }
 */
const { onCall, HttpsError } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const guard = require("../../../apps/fb/guard.cjs") /* VPS: was ../../lib/guard */;
const { directFunctionUrl } = require("../../../apps/fb/functionUrl.cjs") /* VPS: was ../../lib/functionUrl */;
const config = require("../meta/config.cjs") /* VPS: was ../meta/config */;
const store = require("./store.cjs") /* VPS: was ./store */;
const cloud = require("./cloud.cjs") /* VPS: was ./cloud */;
const tpl = require("./templates.cjs") /* VPS: was ./templates */;
const send = require("./send.cjs") /* VPS: was ./send */;
const { SECRETS } = require("./secrets.cjs") /* VPS: was ./secrets */;

const str = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const numeric = (v) => /^\d{5,30}$/.test(String(v || ""));

const byNameOf = (caller) => caller.profile?.display_name || [caller.profile?.first_name, caller.profile?.last_name].filter(Boolean).join(" ") || caller.profile?.email || null;

async function requireMeta() {
  const cfg = await config.loadAppConfig();
  if (!config.isConfigured(cfg)) {
    throw new HttpsError("failed-precondition", "The WhatsApp Business Platform isn't available yet: the platform admin needs to set up the Meta app first (Platform Settings → Meta app).");
  }
  return cfg;
}

/** A Graph error while connecting -> HttpsError with Meta's reason in plain words. */
function connectError(err, what = "Meta") {
  if (err instanceof HttpsError) return err;
  if (err?.code === 190) return new HttpsError("failed-precondition", `${what} says the sign-in or token expired. Start again.`);
  if (err?.timeout || err?.network) return new HttpsError("unavailable", `${what} didn't respond. Try again in a moment.`);
  return new HttpsError("failed-precondition", `${what} refused: ${String(err?.message || "unknown error").slice(0, 240)}`);
}

// ---- status / provider --------------------------------------------------------------------------

async function statusView(accountId, canManage) {
  const cfg = await config.loadAppConfig();
  const platform = await store.loadPlatformConfig();
  const conn = await store.loadConnection(accountId);
  let twilioWhatsApp = false;
  try {
    twilioWhatsApp = Boolean((await require("../../../apps/fb/credentialsStore.cjs") /* VPS: was ../../lib/credentialsStore */.getTwilioCredDoc(accountId))?.whatsapp_number);
  } catch { twilioWhatsApp = false; }
  const configured = config.isConfigured(cfg);
  return {
    appConfigured: configured,
    embeddedSignup: configured && platform.embedded_signup_config_id
      ? { available: true, app_id: cfg.app_id, config_id: platform.embedded_signup_config_id, graph_version: cfg.graph_version }
      : { available: false },
    provider: conn?.provider === "meta" && conn?.phone_number_id ? "meta" : "twilio",
    connection: store.publicConnection(conn),
    twilio: { configured: twilioWhatsApp },
    canManage,
    // A number connected with the customer's own Meta app: that app's webhook must point here (admins only).
    ...(canManage && conn?.phone_number_id && conn.app_mode === "own" && configured
      ? { ownAppWebhook: { url: directFunctionUrl("whatsappWebhook"), verify_token: cfg.verify_token, fields: ["messages", "message_template_status_update"] } }
      : {}),
  };
}

async function setProvider(caller, provider) {
  if (provider !== "meta" && provider !== "twilio") throw new HttpsError("invalid-argument", 'provider must be "meta" or "twilio".');
  const conn = await store.loadConnection(caller.accountId);
  if (provider === "meta" && !conn?.phone_number_id) {
    throw new HttpsError("failed-precondition", "Connect a WhatsApp Business number first, then switch to the WhatsApp Business Platform.");
  }
  await db.collection(store.CONNECTIONS).doc(caller.accountId).set({
    sub_account_id: caller.accountId, agency_id: caller.subAccount?.agency_id || null, provider, updated_at: new Date().toISOString(),
  }, { merge: true });
  return { provider };
}

// ---- connecting ---------------------------------------------------------------------------------

/**
 * Shared end of both connect paths: checks the number belongs to the WhatsApp Business account, refuses a number
 * connected to another sub-account, subscribes webhooks, registers the number (when a PIN was given), saves the
 * connection (provider switches to Meta) and pulls the templates. Returns { connection, warnings, templates }.
 */
async function finishConnection(caller, { cfg, token, appMode, appId, ownAppSecret = null, wabaId, phoneNumberId, businessId = null, pin = "", via }) {
  const appSecret = appMode === "own" ? ownAppSecret : cfg.app_secret;
  let numbers;
  try {
    numbers = await cloud.phoneNumbers(cfg, { wabaId, token, appSecret });
  } catch (err) {
    throw connectError(err);
  }
  let number = phoneNumberId ? numbers.find((n) => n.id === String(phoneNumberId)) : numbers.length === 1 ? numbers[0] : null;
  if (!number) {
    if (phoneNumberId) throw new HttpsError("failed-precondition", "That phone number ID isn't in this WhatsApp Business account. Copy both IDs again from WhatsApp Manager → API Setup.");
    throw new HttpsError("failed-precondition", numbers.length ? "This WhatsApp Business account has several numbers: enter the phone number ID you want to use." : "This WhatsApp Business account has no phone number yet. Add one in WhatsApp Manager, then connect again.");
  }

  const warnings = [];
  let subscribed = false;
  try {
    await cloud.subscribeApp(cfg, { wabaId, token, appSecret });
    subscribed = true;
  } catch (err) {
    warnings.push(`Incoming messages may not arrive: Meta didn't turn on webhooks for this account (${String(err?.message || "unknown error").slice(0, 160)}). Click "Check connection" to try again.`);
  }
  let registered = false;
  if (pin) {
    try {
      await cloud.registerNumber(cfg, { phoneNumberId: number.id, pin, token, appSecret });
      registered = true;
    } catch (err) {
      warnings.push(`The number wasn't registered for sending: ${String(err?.message || "unknown error").slice(0, 200)}. If it already sends messages through the Cloud API you can ignore this; otherwise check the 6-digit PIN and connect again.`);
    }
  }

  const now = new Date().toISOString();
  const ref = db.collection(store.CONNECTIONS).doc(caller.accountId);
  const doc = {
    sub_account_id: caller.accountId,
    agency_id: caller.subAccount?.agency_id || null,
    provider: "meta",
    waba_id: String(wabaId),
    phone_number_id: number.id,
    display_phone_number: number.display_phone_number,
    verified_name: number.verified_name,
    quality_rating: number.quality_rating,
    business_id: businessId ? String(businessId) : null,
    app_mode: appMode,
    app_id: String(appId || cfg.app_id),
    token_enc: store.encrypt(token),
    app_secret_enc: appMode === "own" ? store.encrypt(ownAppSecret) : null,
    connected_via: via,
    status: "connected",
    last_error: null,
    webhook_subscribed: subscribed,
    registered,
    connected_by: caller.uid,
    connected_by_name: byNameOf(caller),
    updated_at: now,
  };
  await db.runTransaction(async (tx) => {
    const taken = await tx.get(db.collection(store.CONNECTIONS).where("phone_number_id", "==", number.id).limit(2));
    if (taken.docs.some((d) => d.id !== caller.accountId)) {
      throw new HttpsError("already-exists", `${number.display_phone_number || "This number"} is already connected to another sub-account. Disconnect it there first.`);
    }
    const cur = await tx.get(ref);
    tx.set(ref, { ...doc, connected_at: cur.exists && cur.data()?.phone_number_id === number.id && cur.data()?.connected_at ? cur.data().connected_at : now });
  });

  let templates = 0;
  try {
    templates = await syncTemplates(caller.accountId);
  } catch (err) {
    warnings.push(`Templates weren't loaded yet: ${err.message}. Use "Sync templates".`);
  }
  return { connection: store.publicConnection({ ...doc, connected_at: now }), warnings, templates };
}

async function connectEmbedded(caller, data) {
  const cfg = await requireMeta();
  const platform = await store.loadPlatformConfig();
  if (!platform.embedded_signup_config_id) throw new HttpsError("failed-precondition", "Connecting with Facebook isn't set up on this platform yet. Use the manual connection, or ask your platform admin to add the Embedded Signup configuration ID.");
  const code = str(data?.code, 4000);
  if (!code) throw new HttpsError("invalid-argument", "Facebook didn't finish signing in. Click Connect again.");
  const pin = str(data?.pin, 10);
  if (pin && !/^\d{6}$/.test(pin)) throw new HttpsError("invalid-argument", "The PIN is 6 digits.");
  let token;
  try {
    token = await cloud.exchangeCode(cfg, code);
  } catch (err) {
    throw connectError(err, "Facebook");
  }
  let dbg = null;
  try { dbg = await cloud.debugToken(cfg, token); } catch { dbg = null; }
  if (dbg && dbg.scopes.size && !dbg.scopes.has("whatsapp_business_messaging")) {
    throw new HttpsError("failed-precondition", "Facebook didn't grant permission to send WhatsApp messages. Click Connect again and allow every permission.");
  }
  let wabaId = numeric(data?.waba_id) ? String(data.waba_id) : null;
  if (wabaId && dbg?.wabaIds?.length && !dbg.wabaIds.includes(wabaId)) {
    throw new HttpsError("failed-precondition", "That WhatsApp Business account wasn't shared with this app. Click Connect again.");
  }
  if (!wabaId) {
    if (dbg?.wabaIds?.length === 1) wabaId = dbg.wabaIds[0];
    else throw new HttpsError("failed-precondition", "Facebook didn't say which WhatsApp Business account to use. Click Connect again and finish every step.");
  }
  return finishConnection(caller, {
    cfg, token, appMode: "platform", appId: cfg.app_id, wabaId,
    phoneNumberId: numeric(data?.phone_number_id) ? String(data.phone_number_id) : null,
    businessId: numeric(data?.business_id) ? String(data.business_id) : null,
    pin, via: "embedded_signup",
  });
}

async function connectManual(caller, data, now = Date.now()) {
  const cfg = await requireMeta();
  const phoneNumberId = str(data?.phone_number_id, 40);
  if (!numeric(phoneNumberId)) throw new HttpsError("invalid-argument", "Enter the phone number ID (a long number from WhatsApp Manager → API Setup, not the phone number itself).");
  const wabaIn = str(data?.waba_id, 40);
  if (wabaIn && !numeric(wabaIn)) throw new HttpsError("invalid-argument", "The WhatsApp Business account ID is a long number (WhatsApp Manager → API Setup).");
  const token = str(data?.access_token, 2000);
  if (!/^[A-Za-z0-9_|-]{40,2000}$/.test(token)) throw new HttpsError("invalid-argument", "Paste the permanent access token of a system user (Business Settings → System users → Generate token).");
  const secretIn = str(data?.app_secret, 100);
  if (secretIn && !/^[A-Za-z0-9]{16,64}$/.test(secretIn)) throw new HttpsError("invalid-argument", "That App Secret doesn't look right. Copy it again from your Meta app (App settings → Basic).");
  const pin = str(data?.pin, 10);
  if (pin && !/^\d{6}$/.test(pin)) throw new HttpsError("invalid-argument", "The PIN is 6 digits.");

  let dbg;
  try {
    dbg = await cloud.debugToken(cfg, token);
  } catch (err) {
    throw connectError(err);
  }
  if (!dbg.valid) throw new HttpsError("failed-precondition", "Meta says this access token isn't valid any more. Generate a new one.");
  if (dbg.expiresAt && dbg.expiresAt * 1000 < now + 3 * 24 * 60 * 60 * 1000) {
    throw new HttpsError("failed-precondition", "This is a temporary token (it expires within days). Create a permanent token for a system user in Business Settings → System users, with the whatsapp_business_messaging and whatsapp_business_management permissions.");
  }
  for (const scope of ["whatsapp_business_messaging", "whatsapp_business_management"]) {
    if (dbg.scopes.size && !dbg.scopes.has(scope)) throw new HttpsError("failed-precondition", `This token is missing the ${scope} permission. Generate it again with that permission ticked.`);
  }
  let wabaId = wabaIn || null;
  if (!wabaId) {
    if (dbg.wabaIds.length === 1) wabaId = dbg.wabaIds[0];
    else throw new HttpsError("invalid-argument", "Enter the WhatsApp Business account ID too (WhatsApp Manager → API Setup).");
  }
  const own = Boolean(dbg.appId && dbg.appId !== cfg.app_id);
  if (own) {
    if (!secretIn) {
      throw new HttpsError("failed-precondition", `This token belongs to your own Meta app (ID ${dbg.appId}). Enter that app's App Secret so incoming messages can be checked, or connect with Facebook instead.`);
    }
    try {
      await cloud.checkAppSecret(cfg, dbg.appId, secretIn);
    } catch {
      throw new HttpsError("invalid-argument", `Meta didn't accept that App Secret for app ${dbg.appId}.`);
    }
  }
  const out = await finishConnection(caller, {
    cfg, token, appMode: own ? "own" : "platform", appId: own ? dbg.appId : cfg.app_id, ownAppSecret: own ? secretIn : null,
    wabaId, phoneNumberId, pin, via: "manual",
  });
  if (own) {
    out.webhook = { url: directFunctionUrl("whatsappWebhook"), verify_token: cfg.verify_token, fields: ["messages", "message_template_status_update"] };
  }
  return out;
}

async function refresh(caller) {
  const ctx = await send.usableConnection(caller.accountId).catch(async (err) => {
    // needs_reconnect still lets an admin re-check: the token may work again (e.g. the system user was fixed).
    const cfg = await requireMeta();
    const conn = await store.loadConnection(caller.accountId);
    if (!conn?.token_enc) throw err;
    return { cfg, conn, token: store.accessToken(conn), appSecret: store.appSecretFor(conn, cfg) };
  });
  let numbers;
  try {
    numbers = await cloud.phoneNumbers(ctx.cfg, { wabaId: ctx.conn.waba_id, token: ctx.token, appSecret: ctx.appSecret });
  } catch (err) {
    const message = connectError(err).message;
    await store.markStatus(caller.accountId, err?.code === 190 ? "needs_reconnect" : "error", message);
    throw connectError(err);
  }
  const number = numbers.find((n) => n.id === ctx.conn.phone_number_id);
  if (!number) {
    await store.markStatus(caller.accountId, "error", "The number isn't in the WhatsApp Business account any more.");
    throw new HttpsError("failed-precondition", "The connected number isn't in this WhatsApp Business account any more. Disconnect and connect it again.");
  }
  let subscribed = true;
  let warning = null;
  try {
    await cloud.subscribeApp(ctx.cfg, { wabaId: ctx.conn.waba_id, token: ctx.token, appSecret: ctx.appSecret });
  } catch (err) {
    subscribed = false;
    warning = `Meta didn't turn on webhooks: ${String(err?.message || "unknown error").slice(0, 200)}`;
  }
  const patch = {
    display_phone_number: number.display_phone_number, verified_name: number.verified_name, quality_rating: number.quality_rating,
    webhook_subscribed: subscribed, status: subscribed ? "connected" : "error", last_error: warning, updated_at: new Date().toISOString(),
  };
  await db.collection(store.CONNECTIONS).doc(caller.accountId).set(patch, { merge: true });
  return { connection: store.publicConnection({ ...ctx.conn, ...patch }), warning };
}

async function disconnect(caller) {
  const conn = await store.loadConnection(caller.accountId);
  if (!conn?.phone_number_id) throw new HttpsError("not-found", "No WhatsApp Business number is connected to this sub-account.");
  const cfg = await config.loadAppConfig();
  if (config.isConfigured(cfg) && conn.token_enc) {
    // Only unsubscribe when no other sub-account still uses this WhatsApp Business account.
    const others = (await store.connectionsByWaba(conn.waba_id)).filter((c) => c.id !== caller.accountId && c.app_id === conn.app_id);
    if (!others.length) {
      try {
        await cloud.unsubscribeApp(cfg, { wabaId: conn.waba_id, token: store.accessToken(conn), appSecret: store.appSecretFor(conn, cfg) });
      } catch (err) {
        console.warn("[whatsapp] unsubscribe failed while disconnecting:", err?.code || "", String(err?.message || "").slice(0, 120));
      }
    }
  }
  await db.collection(store.CONNECTIONS).doc(caller.accountId).set({
    sub_account_id: caller.accountId, agency_id: conn.agency_id || null, provider: "twilio", updated_at: new Date().toISOString(),
  });
  const templates = await store.listTemplates(caller.accountId);
  for (const t of templates) await db.collection(store.TEMPLATES).doc(t.id).delete();
  return { ok: true, provider: "twilio" };
}

// ---- templates ----------------------------------------------------------------------------------

/** Pulls every template of the connected account from Meta; removes the ones Meta no longer has. Returns the count. */
async function syncTemplates(accountId) {
  const ctx = await send.usableConnection(accountId);
  let list;
  try {
    list = await cloud.listTemplates(ctx.cfg, { wabaId: ctx.conn.waba_id, token: ctx.token, appSecret: ctx.appSecret });
  } catch (err) {
    throw await send.mapSendError(err, { accountId });
  }
  const now = new Date().toISOString();
  const seen = new Set();
  for (const raw of list) {
    const t = tpl.normalizeTemplate(raw);
    if (!t.template_id || !store.safeId(t.template_id)) continue;
    seen.add(t.template_id);
    await db.collection(store.TEMPLATES).doc(store.templateDocId(accountId, t.template_id)).set({
      ...t, sub_account_id: accountId, agency_id: ctx.conn.agency_id || null, waba_id: ctx.conn.waba_id, needs_sync: false, synced_at: now, updated_at: now,
    });
  }
  for (const old of await store.listTemplates(accountId)) {
    if (!seen.has(old.template_id)) await db.collection(store.TEMPLATES).doc(old.id).delete();
  }
  await db.collection(store.CONNECTIONS).doc(accountId).set({ templates_synced_at: now }, { merge: true });
  return seen.size;
}

function templateView(t) {
  const s = tpl.sendability(t);
  return {
    id: t.template_id, name: t.name, language: t.language, status: t.status, category: t.category,
    rejected_reason: t.rejected_reason || null, quality_score: t.quality_score || null, parameter_format: t.parameter_format,
    components: t.components || [], variables: tpl.templateVariables(t), needs_header_media: tpl.needsHeaderMedia(t),
    header_format: (t.components || []).find((c) => c.type === "HEADER")?.format || null,
    sendable: s.ok, not_sendable_reason: s.reason, preview: tpl.renderPreview(t, {}), needs_sync: t.needs_sync === true,
    updated_at: t.updated_at || t.synced_at || null,
  };
}

async function createTemplate(caller, draft) {
  const ctx = await send.usableConnection(caller.accountId);
  let payload;
  try {
    payload = tpl.buildCreatePayload(draft || {});
  } catch (err) {
    throw new HttpsError("invalid-argument", err.message);
  }
  let res;
  try {
    res = await cloud.createTemplate(ctx.cfg, { wabaId: ctx.conn.waba_id, token: ctx.token, appSecret: ctx.appSecret, payload });
  } catch (err) {
    if (err?.code === 100 || err?.status === 400) throw new HttpsError("invalid-argument", `Meta didn't accept the template: ${String(err.message || "invalid template").slice(0, 300)}`);
    throw await send.mapSendError(err, { accountId: caller.accountId });
  }
  const id = String(res?.id || "");
  if (!store.safeId(id)) throw new HttpsError("unknown", "Meta didn't return the new template's id. Use \"Sync templates\" to see it.");
  const now = new Date().toISOString();
  const t = { ...tpl.normalizeTemplate({ ...payload, id, status: res?.status || "PENDING", category: res?.category || payload.category }) };
  await db.collection(store.TEMPLATES).doc(store.templateDocId(caller.accountId, id)).set({
    ...t, sub_account_id: caller.accountId, agency_id: ctx.conn.agency_id || null, waba_id: ctx.conn.waba_id, needs_sync: false,
    created_by: caller.uid, created_at: now, synced_at: now, updated_at: now,
  });
  return { template: templateView(t) };
}

async function deleteTemplate(caller, templateId) {
  const t = await store.loadTemplate(caller.accountId, str(templateId, 60));
  if (!t) throw new HttpsError("not-found", "That template isn't in this sub-account.");
  const ctx = await send.usableConnection(caller.accountId);
  try {
    await cloud.deleteTemplate(ctx.cfg, { wabaId: ctx.conn.waba_id, token: ctx.token, appSecret: ctx.appSecret, name: t.name, templateId: t.template_id });
  } catch (err) {
    if (!(err?.code === 100 && /not found|does not exist/i.test(String(err?.message)))) throw await send.mapSendError(err, { accountId: caller.accountId });
  }
  await db.collection(store.TEMPLATES).doc(t.id).delete();
  return { ok: true };
}

// ---- sending a template from the inbox ----------------------------------------------------------

async function sendTemplateFromInbox(request, accountId, data) {
  const caller = await guard.requireActiveUser(request);
  const msgPerm = caller.profile?.permissions?.conversations; // legacy shape
  if (msgPerm && msgPerm.send === false) throw new HttpsError("permission-denied", "Outbound messaging is disabled for your user account. Contact your administrator.");
  guard.assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "conversations", "send_sms", "send messages", await guard.loadSubAccount(accountId));

  const snap = await db.collection("Contact").doc(str(data?.contactId, 128) || "-").get();
  const contact = snap.exists ? { id: snap.id, ...snap.data() } : null;
  if (!contact || contact.sub_account_id !== accountId) throw new HttpsError("not-found", "Contact not found.");
  const values = send.cleanValues(data?.values);
  const senderEmail = caller.profile?.email || request.auth?.token?.email || "";
  const senderName = caller.profile?.display_name || caller.profile?.name || [caller.profile?.first_name, caller.profile?.last_name].filter(Boolean).join(" ") || (senderEmail ? senderEmail.split("@")[0] : "Agent");
  const texts = Object.values(values);
  let params = values;
  if (texts.some((t) => t.includes("{{"))) {
    const { renderTemplate, loadMergeContext } = require("../../../apps/fb/templateRender.cjs") /* VPS: was ../../lib/templateRender */;
    const ctx = await loadMergeContext({ subAccountId: accountId, contact, fallbackUser: { ...(caller.profile || {}), name: senderName, email: senderEmail }, texts });
    params = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, renderTemplate(v, ctx)]));
  }
  const res = await send.sendTemplateMessage({
    accountId, contact, templateId: str(data?.templateId, 60), params, headerMediaUrl: str(data?.headerMediaUrl, 2000),
    activity: {
      owner_email: senderEmail, owner_name: senderName, sender_id: caller.uid, sender_name: senderName, sender_email: senderEmail,
      sender_photo: caller.profile?.photo_url || request.auth?.token?.picture || "",
    },
  });
  return { success: true, activityId: res.activityId, wamid: res.wamid, preview: res.preview };
}

// ---- platform settings --------------------------------------------------------------------------

async function appStatus() {
  const cfg = await config.loadAppConfig({ fresh: true });
  const platform = await store.loadPlatformConfig();
  return {
    meta_configured: config.isConfigured(cfg),
    app_id: cfg?.app_id || "",
    graph_version: cfg?.graph_version || config.DEFAULT_GRAPH_VERSION,
    verify_token: cfg?.verify_token || "",
    webhook_url: directFunctionUrl("whatsappWebhook"),
    webhook_fields: ["messages", "message_template_status_update", "message_template_quality_update", "template_category_update"],
    permissions: ["whatsapp_business_management", "whatsapp_business_messaging", "business_management"],
    embedded_signup_config_id: platform.embedded_signup_config_id,
    updated_at: platform.updated_at,
  };
}

async function saveAppConfig(uid, data) {
  const id = str(data?.embedded_signup_config_id, 40);
  if (id && !/^\d{5,30}$/.test(id)) throw new HttpsError("invalid-argument", "The configuration ID is a number (Facebook Login for Business → Configurations).");
  await store.savePlatformConfig({ embedded_signup_config_id: id, updated_at: new Date().toISOString(), updated_by: uid || null });
  return appStatus();
}

// ---- dispatch -----------------------------------------------------------------------------------

const ADMIN_OPS = new Set(["set_provider", "connect_embedded", "connect_manual", "refresh", "disconnect", "sync_templates", "create_template", "delete_template"]);

async function handle(request) {
  const data = request.data || {};
  const op = String(data.op || "");
  if (op === "app_status" || op === "save_app_config") {
    const caller = await guard.requirePlatformAdmin(request);
    return op === "app_status" ? appStatus() : saveAppConfig(caller.uid, data);
  }
  if (ADMIN_OPS.has(op)) {
    const caller = await guard.requireSubAccountAdmin(request, data.accountId);
    switch (op) {
      case "set_provider": return setProvider(caller, data.provider);
      case "connect_embedded": return connectEmbedded(caller, data);
      case "connect_manual": return connectManual(caller, data);
      case "refresh": return refresh(caller);
      case "disconnect": return disconnect(caller);
      case "sync_templates": return { count: await syncTemplates(caller.accountId) };
      case "create_template": return createTemplate(caller, data.draft);
      case "delete_template": return deleteTemplate(caller, data.templateId);
      default: break;
    }
  }
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  if (op === "status") {
    let canManage = false;
    try { await guard.requireSubAccountAdmin(request, accountId); canManage = true; } catch { canManage = false; }
    return statusView(accountId, canManage);
  }
  if (op === "templates") {
    const conn = await store.loadConnection(accountId);
    const list = conn?.phone_number_id ? await store.listTemplates(accountId) : [];
    return { templates: list.map(templateView), synced_at: conn?.templates_synced_at || null };
  }
  if (op === "send_template") return sendTemplateFromInbox(request, accountId, data);
  throw new HttpsError("invalid-argument", "Unknown WhatsApp operation.");
}

const whatsapp = onCall({ secrets: SECRETS, timeoutSeconds: 120 }, handle);

module.exports = {
  handle, statusView, setProvider, finishConnection, connectEmbedded, connectManual, refresh, disconnect, syncTemplates,
  templateView, createTemplate, deleteTemplate, appStatus, saveAppConfig,
  cloudFunctions: { whatsapp },
};
