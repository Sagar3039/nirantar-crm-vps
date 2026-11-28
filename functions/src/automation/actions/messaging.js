/**
 * Message content of Send SMS / Send email / Send WhatsApp: a saved template, or a message written in the step itself
 * (the builder's inline composer), plus files from Media Storage.
 *
 *   SMS / WhatsApp  { mode: "template" | "inline", template_id, body, from, attachments: [{ media_id, name, ... }] }
 *   Email           { mode, template_id, subject, body, body_format: "text" | "html", from_name, from_email, attachments }
 *
 * Steps saved before the composer existed only have template_id: they keep using the template. Attachments are
 * MediaFile docs (accounts/{sub}/media/...) of the workflow's own sub-account: SMS / WhatsApp send their https URL
 * (MMS / WhatsApp media), email downloads them (10 MB in total) and attaches them.
 */
const { renderTemplate } = require("../../lib/templateRender");

const MAX_MEDIA = 10;
const MAX_EMAIL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const deps = {
  deliverSms: (...a) => require("../../twilioMessaging").deliverSms(...a),
  download: async (path) => {
    const [data] = await require("../../lib/admin").admin.storage().bucket().file(path).download();
    return data;
  },
};

/** Is the message written in the step (not a saved template)? */
function isInline(cfg = {}) {
  if (cfg.mode === "inline") return true;
  if (cfg.mode === "template") return false;
  return !cfg.template_id && typeof cfg.body === "string" && cfg.body.trim() !== "";
}

/** The step's Media Storage files, checked against the sub-account: { files } or { error }. */
async function mediaFor(attachments, run, H) {
  const list = (Array.isArray(attachments) ? attachments : []).filter((a) => a && (a.media_id || a.id));
  if (!list.length) return { files: [] };
  if (list.length > MAX_MEDIA) return { error: `Attach at most ${MAX_MEDIA} files.` };
  const files = [];
  for (const a of list) {
    const doc = await H.loadDoc("MediaFile", String(a.media_id || a.id));
    if (!doc || doc.sub_account_id !== run.automation.sub_account_id || !/^https:\/\//.test(String(doc.url || ""))) {
      return { error: `The attachment "${a.name || "file"}" is no longer in this sub-account's Media Storage - choose it again.` };
    }
    // Only objects of this sub-account's own library are ever downloaded (firestore.rules mediaPathOk; older records too).
    const own = `accounts/${run.automation.sub_account_id}/media/`;
    const storagePath = String(doc.storage_path || "");
    const safePath = storagePath.startsWith(own) && !storagePath.includes("..") ? storagePath : "";
    files.push({ id: doc.id, url: doc.url, name: doc.name || a.name || "file", content_type: doc.content_type || "application/octet-stream", size: Number(doc.size ?? doc.size_bytes) || 0, storage_path: safePath });
  }
  return { files };
}

/** Download the email attachments: [{ filename, content_type, data }] (the shape sendEmailInternal / sendFromMailbox take). */
async function loadEmailAttachments(files, H) {
  if (!files.length) return [];
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_EMAIL_ATTACHMENT_BYTES) H.failStep("Email attachments are limited to 10 MB in total - remove a file or share it as a link.");
  const out = [];
  let bytes = 0;
  for (const f of files) {
    if (!f.storage_path) H.failStep(`The attachment "${f.name}" has no stored file - upload it to Media Storage again.`);
    let data;
    try {
      data = await deps.download(f.storage_path);
    } catch (err) {
      const e = new Error(`Could not read the attachment "${f.name}": ${err?.message || "storage error"}.`);
      e.isStepFailure = true;
      e.retryable = !/no such object|not found|404/i.test(String(err?.message || err?.code || ""));
      throw e;
    }
    bytes += data.length;
    if (bytes > MAX_EMAIL_ATTACHMENT_BYTES) H.failStep("Email attachments are limited to 10 MB in total - remove a file or share it as a link.");
    out.push({ filename: f.name, content_type: f.content_type, data });
  }
  return out;
}

/** SMS / WhatsApp text for the run's contact: { message, templateId, mediaUrls } or { error }. */
async function resolveTextMessage(cfg, run, H, { channel = "sms" } = {}) {
  const what = channel === "whatsapp" ? "WhatsApp message" : "SMS";
  let raw;
  let templateId = null;
  const inline = isInline(cfg);
  if (inline) {
    raw = String(cfg.body || "");
  } else {
    const template = (await H.loadDoc("Snippet", cfg.template_id)) || (await H.loadDoc("SmsTemplate", cfg.template_id));
    if (!template || template.sub_account_id !== run.automation.sub_account_id) return { error: "Snippet or SMS template not found in this sub-account (it may have been deleted)." };
    raw = template.body;
    templateId = template.id;
  }
  const media = await mediaFor(cfg.attachments, run, H);
  if (media.error) return media;
  const message = (await H.renderFor(run, raw)).trim();
  if (!message && !media.files.length) return { error: inline ? `The ${what} is empty - write the message in the step.` : "SMS template renders to an empty message." };
  if (message.length > 1600) return { error: `The ${what} is ${message.length} characters long after filling in merge tags - the limit is 1600.` };
  return { message, templateId, mediaUrls: media.files.map((f) => f.url), files: media.files };
}

/**
 * Email subject / body for the run's contact: { subject, body (text), html, templateId, template, files } or { error }.
 * Template mode keeps runner.renderWorkflowEmail (block-builder templates are HTML).
 */
async function resolveEmailContent(cfg, run, H) {
  const media = await mediaFor(cfg.attachments, run, H);
  if (media.error) return media;
  if (!isInline(cfg)) {
    const template = await H.loadDoc("EmailTemplate", cfg.template_id);
    if (!template || template.sub_account_id !== run.automation.sub_account_id) return { error: "Email template not found in this sub-account (it may have been deleted)." };
    const out = await H.renderWorkflowEmail(run, template);
    return { ...out, templateId: template.id, template, files: media.files };
  }
  const subjectRaw = String(cfg.subject || "");
  const bodyRaw = String(cfg.body || "");
  if (!subjectRaw.trim()) return { error: "Enter the email subject." };
  if (!bodyRaw.trim()) return { error: "Write the email." };
  const ctx = await H.mergeContextFor(run, [subjectRaw, bodyRaw]);
  const subject = renderTemplate(subjectRaw, ctx).replace(/[\r\n]+/g, " ").trim() || "(no subject)";
  if (cfg.body_format === "html") {
    const { renderHtml, htmlToText } = require("../../marketing");
    const html = renderHtml(bodyRaw, ctx);
    return { subject, body: htmlToText(html), html, templateId: null, template: null, files: media.files };
  }
  return { subject, body: renderTemplate(bodyRaw, ctx), html: null, templateId: null, template: null, files: media.files };
}

// ---- Send WhatsApp ---------------------------------------------------------------------

/**
 * Free-form WhatsApp through the sub-account's provider (Settings → WhatsApp): its Twilio WhatsApp sender, or the WhatsApp
 * Business Platform (deliverSms routes it; Meta refuses free-form text outside the 24-hour window - use a template step).
 */
async function runWhatsApp(cfg, run, H) {
  const { automation, contact, runId } = run;
  if (H.isDnd(contact, "whatsapp")) H.failStep("Contact has Do Not Disturb enabled for WhatsApp - not sent.");
  const phone = String(contact.phone || "").trim();
  if (phone.replace(/\D/g, "").length < 7) H.failStep("Contact has no valid phone number.");
  const content = await resolveTextMessage(cfg, run, H, { channel: "whatsapp" });
  if (content.error) H.failStep(content.error);
  let res;
  try {
    res = await deps.deliverSms(automation.sub_account_id, {
      to: `whatsapp:${phone.replace(/^whatsapp:/, "")}`, message: content.message, mediaUrls: content.mediaUrls, fallbackFrom: true, contactId: contact.id,
    });
  } catch (err) {
    throw H.providerError(err);
  }
  const to = String(res.formattedTo || phone).replace("whatsapp:", "");
  const label = `Automation: ${automation.name || "Workflow"}`;
  // The message is out: failing to record it must not make the step retry (that would send it twice).
  const record = H.db.collection("Activity").add({
    type: "whatsapp", title: `WhatsApp Sent to ${to}`, description: content.message,
    ...(content.files.length ? { attachments: content.files.map(({ url, name, content_type, size }) => ({ url, name, content_type, size })) } : {}),
    contact_id: contact.id, contact_name: H.contactName(contact), sub_account_id: automation.sub_account_id,
    owner_email: "", owner_name: label, sender_id: automation.owner_uid || null, sender_name: label, sender_email: "",
    status: "sent", provider_sid: res.sid, direction: "outbound", automated: true,
    ...(res.formattedTo ? { to_number: res.formattedTo } : {}), ...(res.formattedFrom ? { from_number: res.formattedFrom } : {}),
    template_id: content.templateId, automation_id: automation.id, automation_name: automation.name || "", automation_run_id: runId,
    created_date: new Date().toISOString(),
  });
  const recorded = H.recordAfterSend ? await H.recordAfterSend(record, `Workflow WhatsApp to ${contact.id}`) : (await record, true);
  return `WhatsApp message sent to ${to}.${recorded ? "" : H.NOT_RECORDED || ""}`;
}

async function previewWhatsApp(cfg, run, H) {
  const c = run.contact;
  if (H.isDnd(c, "whatsapp")) return { outcome: "would_fail", detail: "Contact has Do Not Disturb enabled for WhatsApp - it would not be sent." };
  const phone = String(c.phone || "").trim();
  if (phone.replace(/\D/g, "").length < 7) return { outcome: "would_fail", detail: "Contact has no valid phone number." };
  const content = await resolveTextMessage(cfg, run, H, { channel: "whatsapp" });
  if (content.error) return { outcome: "would_fail", detail: content.error };
  const short = content.message.length > 160 ? `${content.message.slice(0, 157)}...` : content.message;
  return { outcome: "would_run", detail: `Would send a WhatsApp message to ${phone}: "${short}"${content.files.length ? ` with ${content.files.length} attachment${content.files.length > 1 ? "s" : ""}` : ""}`, preview: { to: phone, message: content.message } };
}

module.exports = {
  deps, isInline, mediaFor, loadEmailAttachments, resolveTextMessage, resolveEmailContent, runWhatsApp, previewWhatsApp,
  MAX_EMAIL_ATTACHMENT_BYTES,
};
