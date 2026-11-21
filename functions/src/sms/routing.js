/**
 * SMS provider routing. twilioMessaging.deliverSms - the one place every outbound SMS goes through (Conversations,
 * workflows, bulk SMS, booking reminders, review requests, AI agents, invoices, staff alerts ...) - asks
 * routeOutboundSms first:
 *   - provider "twilio" (the default, and whenever nothing is saved): returns null and Twilio sends exactly as before.
 *   - provider "msg91": the message is sent through MSG91 and NEVER falls back to Twilio. It must match one of the
 *     sub-account's approved DLT templates (sms/dlt.js); otherwise it is refused with the reason. Promotional templates
 *     outside 10:00-21:00 IST are queued (SmsQueue) and sms/queue.js sends them when the window opens.
 *
 * Who pays (billing/whoPays.js, owner decision D3): the agency's own MSG91 account pays MSG91, so every message is
 * recorded as usage with charge 0 (account "customer"); the send still waits on the account locks (checkCanSend).
 * Do Not Disturb is checked by the callers before they send (and again by the queue before a queued message goes out).
 */
const crypto = require("node:crypto");
const { HttpsError } = require("firebase-functions/v2/https");
const { db } = require("../lib/admin");
const { normalizePhoneNumber } = require("../lib/guard");
const dlt = require("./dlt");
const msg91 = require("./msg91");
const store = require("./store");

/** Swappable in tests. */
const deps = {
  fetch: (...a) => globalThis.fetch(...a),
  now: () => new Date(),
  billing: () => require("../billing/hooks"),
  smsSegments: (text) => require("../billing/core").smsSegments(text),
};

const SETTINGS_HINT = "Settings → Compliance → India (DLT)";

function refuse(message, code = "dlt_refused") {
  return new HttpsError("failed-precondition", message, { code });
}

/**
 * The approved template a text will be sent with, after every DLT check (entity ID saved, template matched, linked to
 * MSG91, header registered). Throws a failed-precondition HttpsError with the reason otherwise.
 * `draft`: the text may still contain {{merge tags}} (bulk / workflow pre-checks).
 * Returns { template, values, rendered, category, header }.
 */
async function planDltSend(accountId, text, { draft = false } = {}) {
  const [registry, templates] = await Promise.all([store.registryForSend(accountId), store.templatesForSend(accountId)]);
  if (!registry?.entity_id) {
    throw refuse(`Not sent: add your DLT entity (PE) ID in ${SETTINGS_HINT} before sending SMS through MSG91.`, "dlt_no_entity");
  }
  const r = dlt.findTemplate(text, templates, { draft });
  if (!r.ok) throw refuse(`Not sent: ${r.message}`, r.code === "no_templates" ? "dlt_no_templates" : "dlt_no_match");
  const t = r.template;
  const name = t.name || t.template_id;
  if (!t.msg91_template_id) {
    throw refuse(`Not sent: the text matches DLT template "${name}", but that template is not linked to an MSG91 template yet. Add its MSG91 template ID in ${SETTINGS_HINT}.`, "dlt_not_linked");
  }
  const registered = Array.isArray(registry.headers) ? registry.headers : [];
  const own = Array.isArray(t.headers) ? t.headers : [];
  if (registered.length && own.length && !own.some((h) => registered.includes(h))) {
    throw refuse(`Not sent: template "${name}" uses sender header ${own.join(", ")}, which is not one of your registered headers (${registered.join(", ")}). Fix it in ${SETTINGS_HINT}.`, "dlt_header");
  }
  return {
    template: t,
    values: r.values,
    rendered: r.rendered,
    category: dlt.normalizeCategory(t.category) || "service_implicit",
    header: own.find((h) => registered.includes(h)) || own[0] || registered[0] || null,
  };
}

/** What deliverSms callers and Activities get to know about the template used. */
const dltSummary = (plan) => ({
  template_id: plan.template.template_id, template_name: plan.template.name || "", category: plan.category, header: plan.header,
});

function providerError(err) {
  const status = Number(err?.status) || null;
  const retry = status === 429 || (status >= 500 && status <= 599);
  return new HttpsError(retry ? "unavailable" : "failed-precondition", err?.message || "MSG91 did not send the message.", { status, code: err?.code ?? null });
}

/**
 * Sends one already-planned message through MSG91 and records it (message log + usage at charge 0).
 * Returns the deliverSms result shape.
 */
async function sendPlannedNow(accountId, config, plan, formattedTo, { agencyId = null } = {}) {
  const names = dlt.msg91VarNames(plan.template);
  const vars = {};
  names.forEach((n, i) => { vars[n] = plan.values[i] ?? ""; });
  let requestId;
  try {
    ({ requestId } = await msg91.sendFlow({ authKey: config.msg91_auth_key, templateId: plan.template.msg91_template_id, mobile: formattedTo, vars, fetchImpl: deps.fetch }));
  } catch (err) {
    throw providerError(err);
  }
  const nowIso = deps.now().toISOString();
  try {
    await db.collection(store.COLL.log).doc(store.logDocId(requestId)).set({
      sub_account_id: accountId, ...(agencyId ? { agency_id: agencyId } : {}),
      provider: "msg91", request_id: requestId, to: formattedTo,
      template_doc_id: plan.template.id || null, dlt_template_id: plan.template.template_id, msg91_template_id: plan.template.msg91_template_id,
      category: plan.category, header: plan.header, status: "sent", needs_activity_sync: false, created_at: nowIso, updated_at: nowIso,
    });
  } catch (err) {
    console.error(`[sms] MSG91 message ${requestId} sent but its log was not written:`, err?.message);
  }
  // Usage: the agency's own MSG91 account pays, so this is metered with charge 0 (whoPays: account "customer").
  await deps.billing().recordSms(accountId, { sid: `msg91:${requestId}`, body: plan.rendered, isWhatsApp: false, account: "customer" });
  return {
    sid: requestId, status: "sent", formattedTo, isWhatsApp: false, provider: "msg91", queued: false, body: plan.rendered, dlt: dltSummary(plan),
  };
}

/**
 * deliverSms hook. null = not an MSG91 sub-account (Twilio sends). Otherwise sends / queues through MSG91 or throws.
 * `mediaCount` > 0 is refused: MSG91 (and Indian SMS) carry text only.
 */
async function routeOutboundSms(accountId, { to, body, mediaCount = 0 }) {
  const route = await store.providerFor(accountId);
  if (route.provider !== "msg91") return null;
  const config = route.config || {};
  if (mediaCount > 0) {
    throw new HttpsError("invalid-argument", "This sub-account sends SMS through MSG91, which carries text only. Remove the picture or file, or send it by WhatsApp or email.");
  }
  if (!config.msg91_auth_key) {
    throw refuse("Not sent: MSG91 is chosen for SMS in this sub-account, but its auth key is missing. Add it in Settings → SMS Provider.", "msg91_not_configured");
  }
  const formattedTo = normalizePhoneNumber(String(to || ""), config.default_country_code || "91");
  if (!formattedTo) throw new HttpsError("invalid-argument", `"${to}" doesn't look like a valid phone number.`);

  const plan = await planDltSend(accountId, body);
  const units = deps.smsSegments(plan.rendered);
  // Locks only (paused / locked account): the agency's own MSG91 account pays, so the wallet is never charged.
  await deps.billing().checkCanSend(accountId, { service: "sms_outbound", account: "customer", units, originKey: `sms:${crypto.randomUUID()}` });

  const timing = dlt.sendTiming(plan.category, deps.now());
  if (!timing.now) return queueForWindow(accountId, plan, formattedTo, timing);
  return sendPlannedNow(accountId, config, plan, formattedTo, { agencyId: config.agency_id || null });
}

/** A promotional message outside 10:00-21:00 IST: kept in SmsQueue until the window opens. */
async function queueForWindow(accountId, plan, formattedTo, timing) {
  const ref = db.collection(store.COLL.queue).doc();
  const placeholder = `dltq_${ref.id}`;
  const nowIso = deps.now().toISOString();
  await ref.set({
    sub_account_id: accountId, provider: "msg91", to: formattedTo, body: plan.rendered,
    template_doc_id: plan.template.id || null, dlt_template_id: plan.template.template_id, category: plan.category, header: plan.header,
    send_after: timing.sendAfter.toISOString(), status: "queued", attempts: 0, placeholder_sid: placeholder,
    created_at: nowIso, updated_at: nowIso,
  });
  return {
    sid: placeholder, status: "queued", formattedTo, isWhatsApp: false, provider: "msg91", queued: true,
    send_after: timing.sendAfter.toISOString(), notice: timing.reason, body: plan.rendered, dlt: dltSummary(plan),
  };
}

/**
 * For checks before a send (workflow test runs, bulk SMS start): null when Twilio sends; otherwise
 *   { ok: true, provider: "msg91", template, category, queuedUntil? }   or   { ok: false, provider: "msg91", reason }
 */
async function checkSms(accountId, text, { draft = false } = {}) {
  const route = await store.providerFor(accountId);
  if (route.provider !== "msg91") return null;
  if (!route.config?.msg91_auth_key) return { ok: false, provider: "msg91", reason: "MSG91 is chosen for SMS in this sub-account, but its auth key is missing (Settings → SMS Provider)." };
  try {
    const plan = await planDltSend(accountId, text, { draft });
    const timing = dlt.sendTiming(plan.category, deps.now());
    return {
      ok: true, provider: "msg91", template: dltSummary(plan), category: plan.category,
      ...(timing.now ? {} : { queuedUntil: timing.sendAfter.toISOString(), notice: timing.reason }),
    };
  } catch (err) {
    return { ok: false, provider: "msg91", reason: String(err?.message || "").replace(/^Not sent: /, "") };
  }
}

module.exports = { deps, routeOutboundSms, planDltSend, sendPlannedNow, checkSms, providerError, dltSummary };
