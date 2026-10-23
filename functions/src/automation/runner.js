/**
 * Workflow runner - executes matched workflows against real CRM data.
 *
 * Tenant isolation (enforced here, server-side, not just in the UI):
 *   - Only Automation docs whose sub_account_id equals the event's
 *     sub_account_id are ever loaded.
 *   - The contact, email template and SMS template used by an action must
 *     all belong to that same sub-account, otherwise the step fails.
 *   - Emails are sent from the workflow owner's synchronized mailbox, and
 *     only while that owner is still active and still has access to the
 *     sub-account.
 *
 * Idempotency: each (event, workflow) pair gets a deterministic
 * AutomationRun doc id created with create(), so a redelivered Firestore
 * event can never send the same email / SMS twice.
 */

const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const engine = require("./engine");
const { renderTemplate } = require("../lib/templateRender");
const { enforceRateLimit } = require("../lib/rateLimit");
const { isPlatformAdmin, isAgencyOwner, assignedSubaccountsOf } = require("../lib/guard");
const { deliverSms } = require("../twilioMessaging");
const { resolveSendingMailbox, sendFromMailbox } = require("../mailbox");

const EMAIL_RATE_LIMIT_PER_MINUTE = 60;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CUSTOM_FIELD_PATH = /^custom_fields\.[A-Za-z0-9_-]{1,128}$/;

async function loadDoc(coll, id) {
  if (!id || typeof id !== "string") return null;
  const snap = await db.collection(coll).doc(id).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

function displayName(profile) {
  const email = profile?.email || "";
  return profile?.display_name || profile?.name || profile?.full_name || (email ? email.split("@")[0] : "Automation");
}

function contactName(contact) {
  return `${contact?.first_name || ""} ${contact?.last_name || ""}`.trim() || contact?.email || contact?.phone || "Contact";
}

/** Same scope rules as guard.requireAccountAccess, for a stored uid. */
function userCanAccessSubAccount(profile, subAccount) {
  if (!profile || (profile.status || "active") !== "active" || !subAccount) return false;
  if (isPlatformAdmin(profile)) return true;
  const agencyId = subAccount.agency_id || null;
  if (!agencyId || profile.agency_id !== agencyId) return false;
  if (isAgencyOwner(profile)) return true;
  if (profile.role === "viewer") return false;
  return assignedSubaccountsOf(profile).includes(subAccount.id);
}

function failStep(message) {
  const err = new Error(message);
  err.isStepFailure = true;
  throw err;
}

function automationStamp(runId) {
  return { automation_meta: { last_run_id: runId, updated_at: new Date().toISOString() } };
}

// ---- Actions ---------------------------------------------------------------

async function actionSendEmail(cfg, run) {
  const { automation, contact, subAccount, runId } = run;
  const template = await loadDoc("EmailTemplate", cfg.template_id);
  if (!template || template.sub_account_id !== automation.sub_account_id) {
    failStep("Email template not found in this sub-account (it may have been deleted).");
  }
  const to = String(contact.email || "").trim();
  if (!EMAIL_REGEX.test(to)) failStep("Contact has no valid email address.");

  const owner = await loadDoc("Users", automation.owner_uid);
  if (!userCanAccessSubAccount(owner, subAccount)) {
    failStep("The workflow owner is inactive or no longer has access to this sub-account. Re-save the workflow as an active user.");
  }

  const mailbox = await resolveSendingMailbox(automation.owner_uid, cfg.mailbox_provider || null);
  if (!mailbox) {
    failStep(`${owner.email || "The workflow owner"} has no synchronized mailbox. Connect Gmail or Outlook in Settings → Email Synchronization.`);
  }

  await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);

  const subject = renderTemplate(template.subject, contact).trim() || template.name || "(no subject)";
  const body = renderTemplate(template.body, contact);
  const fromName = displayName(owner);
  const result = await sendFromMailbox(mailbox, { to, subject, text: body, fromName });

  await db.collection("Activity").add({
    type: "email",
    title: subject,
    description: body,
    contact_id: contact.id,
    contact_name: contactName(contact),
    sub_account_id: automation.sub_account_id,
    owner_email: owner.email || "",
    owner_name: fromName,
    sender_id: automation.owner_uid,
    sender_name: fromName,
    sender_email: owner.email || "",
    from_email: result.from || null,
    email_provider: result.provider,
    status: "sent",
    direction: "outbound",
    template_id: template.id,
    automation_id: automation.id,
    automation_name: automation.name || "",
    automation_run_id: runId,
    created_date: new Date().toISOString(),
  });

  return `Email "${subject}" sent to ${to} from ${result.from}.`;
}

async function actionSendSms(cfg, run) {
  const { automation, contact, runId } = run;
  let template = await loadDoc("Snippet", cfg.template_id);
  if (!template) {
    template = await loadDoc("SmsTemplate", cfg.template_id);
  }
  if (!template || template.sub_account_id !== automation.sub_account_id) {
    failStep("Snippet or SMS template not found in this sub-account (it may have been deleted).");
  }
  const phone = String(contact.phone || "").trim();
  if (phone.replace(/\D/g, "").length < 7) failStep("Contact has no valid phone number.");

  const message = renderTemplate(template.body, contact).trim();
  if (!message) failStep("SMS template renders to an empty message.");

  const { sid, formattedTo, isWhatsApp } = await deliverSms(automation.sub_account_id, {
    to: phone,
    from: cfg.from || undefined,
    message,
  });

  const label = `Automation: ${automation.name || "Workflow"}`;
  await db.collection("Activity").add({
    type: isWhatsApp ? "whatsapp" : "sms",
    title: `SMS Sent to ${formattedTo.replace("whatsapp:", "")}`,
    description: message,
    contact_id: contact.id,
    contact_name: contactName(contact),
    sub_account_id: automation.sub_account_id,
    owner_email: "",
    owner_name: label,
    sender_id: automation.owner_uid || null,
    sender_name: label,
    sender_email: "",
    status: "sent", // updated by smsStatusCallback
    provider_sid: sid,
    direction: "outbound",
    template_id: template.id,
    automation_id: automation.id,
    automation_name: automation.name || "",
    automation_run_id: runId,
    created_date: new Date().toISOString(),
  });

  return `SMS sent to ${formattedTo}.`;
}

async function actionTag(cfg, run, add) {
  const tag = String(cfg.tag || "").trim();
  if (!tag) failStep("No tag configured.");
  const { changed, tags } = engine.applyTagChange(run.contact.tags, tag, add);
  if (!changed) return add ? `Contact already has tag "${tag}".` : `Contact did not have tag "${tag}".`;
  await db.collection("Contact").doc(run.contact.id).update({ tags, ...automationStamp(run.runId) });
  run.contact.tags = tags;
  return add ? `Tag "${tag}" added.` : `Tag "${tag}" removed.`;
}

async function actionUpdateField(cfg, run) {
  const field = String(cfg.field || "");
  const isCustom = CUSTOM_FIELD_PATH.test(field);
  if (!isCustom && !engine.UPDATABLE_CONTACT_FIELDS.includes(field)) {
    failStep(`Field "${field}" cannot be updated by a workflow.`);
  }
  const value = cfg.value === undefined || cfg.value === null ? "" : String(cfg.value);
  const current = isCustom ? run.contact.custom_fields?.[field.split(".")[1]] : run.contact[field];
  if (String(current ?? "") === value) return `"${field}" already set to "${value}".`;

  await db.collection("Contact").doc(run.contact.id).update({ [field]: value, ...automationStamp(run.runId) });
  if (isCustom) {
    run.contact.custom_fields = { ...(run.contact.custom_fields || {}), [field.split(".")[1]]: value };
  } else {
    run.contact[field] = value;
  }
  return `"${field}" set to "${value}".`;
}

async function executeAction(action, run) {
  if (!run.contact) failStep("This event has no linked contact.");
  const cfg = action?.config || {};
  switch (action?.type) {
    case engine.ACTION_TYPES.SEND_EMAIL:
      return actionSendEmail(cfg, run);
    case engine.ACTION_TYPES.SEND_SMS:
      return actionSendSms(cfg, run);
    case engine.ACTION_TYPES.ADD_TAG:
      return actionTag(cfg, run, true);
    case engine.ACTION_TYPES.REMOVE_TAG:
      return actionTag(cfg, run, false);
    case engine.ACTION_TYPES.UPDATE_CONTACT_FIELD:
      return actionUpdateField(cfg, run);
    default:
      return failStep(`Unsupported action "${action?.type}".`);
  }
}

// ---- Orchestration ---------------------------------------------------------

async function buildContext(event) {
  let contact = event.contactId ? await loadDoc("Contact", event.contactId) : null;
  // A record may only act on a contact of its own sub-account.
  if (contact && contact.sub_account_id !== event.subAccountId) contact = null;
  return {
    contact,
    opportunity: event.collection === "Deal" ? event.record || null : null,
    appointment: event.collection === "Appointment" ? event.record || null : null,
  };
}

async function runAutomation(automation, event, ctx, runId, subAccount) {
  if (!engine.evaluateConditions(automation.conditions, automation.condition_match, ctx)) return null;

  const runRef = db.collection("AutomationRun").doc(runId);
  const startedAt = new Date().toISOString();
  try {
    await runRef.create({
      sub_account_id: automation.sub_account_id,
      automation_id: automation.id,
      automation_name: automation.name || "",
      trigger_type: event.type,
      trigger_payload: event.payload || {},
      contact_id: ctx.contact?.id || event.contactId || null,
      contact_name: ctx.contact ? contactName(ctx.contact) : "",
      record_id: event.recordId || null,
      status: "running",
      steps: [],
      created_at: startedAt,
    });
  } catch (err) {
    if (err?.code === 6 || /already exists/i.test(err?.message || "")) return null; // duplicate delivery
    throw err;
  }

  const run = { automation, contact: ctx.contact ? { ...ctx.contact } : null, subAccount, runId };
  const actions = Array.isArray(automation.actions) ? automation.actions : [];
  const steps = [];
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    try {
      const message = await executeAction(action, run);
      steps.push({ index: i, type: action?.type || "unknown", status: "success", message });
    } catch (err) {
      console.warn(`[automation] ${automation.id} step ${i} (${action?.type}) failed:`, err?.message);
      steps.push({ index: i, type: action?.type || "unknown", status: "failed", message: err?.message || "Failed" });
    }
  }

  const ok = steps.filter((s) => s.status === "success").length;
  const status = !steps.length ? "skipped" : ok === steps.length ? "success" : ok === 0 ? "failed" : "partial";
  const finishedAt = new Date().toISOString();
  await runRef.update({ status, steps, finished_at: finishedAt });
  await db
    .collection("Automation")
    .doc(automation.id)
    .update({ run_count: FieldValue.increment(1), last_run_at: finishedAt, last_run_status: status })
    .catch((err) => console.warn(`[automation] could not update stats for ${automation.id}:`, err?.message));
  return status;
}

/**
 * Entry point used by the Firestore triggers. `eventId` is the Cloud
 * Event id (stable across redeliveries).
 */
async function processEvents(events, eventId) {
  if (!Array.isArray(events) || !events.length) return [];
  const automationsBySub = new Map();
  const subAccounts = new Map();
  const results = [];

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const subId = event.subAccountId;
    if (!subId) continue;

    if (!automationsBySub.has(subId)) {
      const snap = await db
        .collection("Automation")
        .where("sub_account_id", "==", subId)
        .where("status", "==", "active")
        .get();
      automationsBySub.set(subId, snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    }
    const matching = automationsBySub
      .get(subId)
      .filter((a) => a.sub_account_id === subId && engine.triggerMatches(a.trigger, event));
    if (!matching.length) continue;

    if (!subAccounts.has(subId)) subAccounts.set(subId, await loadDoc("SubAccount", subId));
    const ctx = await buildContext(event);

    for (const automation of matching) {
      try {
        const status = await runAutomation(automation, event, ctx, `${eventId}_${i}_${automation.id}`, subAccounts.get(subId));
        if (status) results.push({ automationId: automation.id, type: event.type, status });
      } catch (err) {
        console.error(`[automation] workflow ${automation.id} crashed on ${event.type}:`, err);
      }
    }
  }
  return results;
}

module.exports = { processEvents, userCanAccessSubAccount, executeAction };
