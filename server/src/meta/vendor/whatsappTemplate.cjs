/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/actions/whatsappTemplate.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * "Send WhatsApp template" workflow step: an approved WhatsApp Business Platform template (allowed any time, unlike the
 * free-form "Send WhatsApp" step which Meta only delivers within 24 hours of the contact's last message).
 *
 *   config { template_id, template_name, template_language, values: { "body.1": "{{contact.first_name}}", ... },
 *            header_media_url }
 *
 * Values may hold merge tags; they are filled in for the run's contact. The send, the DND check, the Activity and the
 * usage record are conversations/whatsapp/send.js sendTemplateMessage (the same path as the inbox and bulk sends).
 */
const deps = {
  send: (...a) => require("./whatsapp/send.cjs") /* VPS: was ../../conversations/whatsapp/send */.sendTemplateMessage(...a),
  loadTemplate: (...a) => require("./whatsapp/store.cjs") /* VPS: was ../../conversations/whatsapp/store */.loadTemplate(...a),
  resolveProvider: (...a) => require("./whatsapp/store.cjs") /* VPS: was ../../conversations/whatsapp/store */.resolveProvider(...a),
};
const tpl = require("./whatsapp/templates.cjs") /* VPS: was ../../conversations/whatsapp/templates */;

const PERMANENT = new Set(["failed-precondition", "invalid-argument", "not-found", "permission-denied"]);
const NOT_META = "WhatsApp templates need the WhatsApp Business Platform: connect a number in Settings → WhatsApp and choose it as the provider.";

async function renderValues(cfg, run, H) {
  const values = cfg.values && typeof cfg.values === "object" && !Array.isArray(cfg.values) ? cfg.values : {};
  const out = {};
  for (const [k, v] of Object.entries(values).slice(0, 40)) out[k] = String(await H.renderFor(run, String(v ?? ""))).trim();
  return out;
}

async function runWhatsAppTemplate(cfg, run, H) {
  const { automation, contact, runId } = run;
  if (H.isDnd(contact, "whatsapp")) H.failStep("Contact has Do Not Disturb enabled for WhatsApp - not sent.");
  if (String(contact.phone || "").replace(/\D/g, "").length < 7) H.failStep("Contact has no valid phone number.");
  if (!cfg.template_id) H.failStep("Choose a WhatsApp template in this step.");
  const { provider } = await deps.resolveProvider(automation.sub_account_id);
  if (provider !== "meta") H.failStep(NOT_META);
  const params = await renderValues(cfg, run, H);
  const headerMediaUrl = cfg.header_media_url ? String(await H.renderFor(run, String(cfg.header_media_url))).trim() : "";
  const label = `Automation: ${automation.name || "Workflow"}`;
  let res;
  try {
    res = await deps.send({
      accountId: automation.sub_account_id,
      contact: { ...contact, sub_account_id: contact.sub_account_id || automation.sub_account_id },
      templateId: String(cfg.template_id),
      params,
      headerMediaUrl,
      activity: {
        owner_email: "", owner_name: label, sender_id: automation.owner_uid || null, sender_name: label, sender_email: "",
        automated: true, automation_id: automation.id, automation_name: automation.name || "", automation_run_id: runId,
      },
    });
  } catch (err) {
    if (PERMANENT.has(err?.code)) H.failStep(err.message);
    throw H.providerError(err);
  }
  return `WhatsApp template "${cfg.template_name || cfg.template_id}" sent to ${res.to}.`;
}

async function previewWhatsAppTemplate(cfg, run, H) {
  const c = run.contact;
  const accountId = run.automation.sub_account_id;
  if (H.isDnd(c, "whatsapp")) return { outcome: "would_fail", detail: "Contact has Do Not Disturb enabled for WhatsApp - it would not be sent." };
  const phone = String(c.phone || "").trim();
  if (phone.replace(/\D/g, "").length < 7) return { outcome: "would_fail", detail: "Contact has no valid phone number." };
  if (!cfg.template_id) return { outcome: "would_fail", detail: "Choose a WhatsApp template in this step." };
  const { provider } = await deps.resolveProvider(accountId);
  if (provider !== "meta") return { outcome: "would_fail", detail: NOT_META };
  const template = await deps.loadTemplate(accountId, String(cfg.template_id));
  if (!template) return { outcome: "would_fail", detail: "The WhatsApp template no longer exists - sync templates in Settings → WhatsApp and choose it again." };
  const params = await renderValues(cfg, run, H);
  const headerMediaUrl = cfg.header_media_url ? String(await H.renderFor(run, String(cfg.header_media_url))).trim() : "";
  try {
    tpl.buildSendComponents(template, params, { headerMediaUrl });
  } catch (err) {
    return { outcome: "would_fail", detail: err.message };
  }
  const message = tpl.renderPreview(template, params);
  const short = message.length > 160 ? `${message.slice(0, 157)}...` : message;
  return { outcome: "would_run", detail: `Would send the WhatsApp template "${template.name}" (${template.language}) to ${phone}: "${short}"`, preview: { to: phone, message } };
}

module.exports = { deps, runWhatsAppTemplate, previewWhatsAppTemplate, renderValues };
