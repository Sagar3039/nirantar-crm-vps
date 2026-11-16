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

const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const engine = require("./engine");
const dealModel = require("../lib/dealModel");
const { renderTemplate, loadMergeContext, resolveAssignedUser } = require("../lib/templateRender");
const { enforceRateLimit } = require("../lib/rateLimit");
const { isPlatformAdmin, isAgencyOwner, assignedSubaccountsOf } = require("../lib/guard");
const { deliverSms } = require("../twilioMessaging");
const { resolveSendingMailbox, sendFromMailbox } = require("../mailbox");

const dns = require("node:dns").promises;
const net = require("node:net");

const EMAIL_RATE_LIMIT_PER_MINUTE = 60;
const MAX_STEPS_PER_PASS = 100;
const WEBHOOK_TIMEOUT_MS = 10000;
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

/** Contact "Do not disturb" (Contact → DND tab) blocks workflow messages, same as manual sends. */
function isDnd(contact, channel) {
  const dnd = contact?.dnd_settings || {};
  return Boolean(dnd.all || dnd[channel]);
}

function failStep(message) {
  const err = new Error(message);
  err.isStepFailure = true;
  throw err;
}

function automationStamp(runId) {
  return { automation_meta: { last_run_id: runId, write_id: crypto.randomUUID(), updated_at: new Date().toISOString() } };
}

/**
 * Stamp for a deal written by a workflow step: which workflow wrote it (that workflow is never re-triggered by the
 * write) and the hop count (the triggering event's hops + 1; engine.MAX_AUTOMATION_HOPS ends ping-pong chains).
 */
function dealStamp(run, extra = {}) {
  return {
    automation_meta: {
      last_run_id: run.runId, write_id: crypto.randomUUID(), automation_id: run.automation.id,
      hops: (Number(run.hops) || 0) + 1, updated_at: new Date().toISOString(), ...extra,
    },
  };
}

/** Firestore refuses `undefined`: drop those keys from a patch. */
function definedOnly(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

const isOpen = (deal) => String(deal?.status || "open").toLowerCase() === "open";
const newestFirst = (a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""));

/** All deals of one contact in one sub-account. */
async function contactDeals(subAccountId, contactId) {
  if (!subAccountId || !contactId) return [];
  const snap = await db.collection("Deal").where("sub_account_id", "==", subAccountId).where("contact_id", "==", contactId).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** The contact's "current" opportunity: the most recently updated open one, else the most recent of any status. */
async function latestDealOf(subAccountId, contactId) {
  const deals = (await contactDeals(subAccountId, contactId).catch(() => [])).sort(newestFirst);
  return deals.find(isOpen) || deals[0] || null;
}

/** Display name of a Users doc. */
function memberName(profile) {
  const full = `${profile?.first_name || ""} ${profile?.last_name || ""}`.trim();
  return profile?.display_name || full || profile?.full_name || profile?.name || profile?.email || "Team member";
}

/** A team member (uid or email) who can still work in the run's sub-account: { uid, name }, else null. */
async function teamMember(value, run) {
  const v = String(value || "").trim();
  if (!v) return null;
  let profile = null;
  if (v.includes("@")) {
    const snap = await db.collection("Users").where("email", "==", v.toLowerCase()).limit(1).get();
    if (!snap.empty) profile = { id: snap.docs[0].id, ...snap.docs[0].data() };
  } else {
    profile = await loadDoc("Users", v);
  }
  return profile && userCanAccessSubAccount(profile, run.subAccount) ? { uid: profile.id, name: memberName(profile) } : null;
}

/**
 * Owner chosen in an opportunity step: a team member uid, or "contact_owner" (the contact's assigned user, which the
 * Contacts page stores as a uid, an email or a name). Returns { uid, name } or { missing: reason }.
 */
async function resolveOwnerChoice(choice, run) {
  const value = String(choice || "").trim();
  if (!value) return null;
  if (value === "contact_owner") {
    if (!run.contact?.assigned_to) return { missing: "the contact has no assigned team member" };
    if (!run.mergeUsers) run.mergeUsers = new Map();
    const user = await resolveAssignedUser(run.contact, run.automation.sub_account_id, { cache: run.mergeUsers }).catch(() => null);
    return user && userCanAccessSubAccount(user, run.subAccount) ? { uid: user.id, name: memberName(user) } : { missing: "the contact's assigned team member no longer has access to this sub-account" };
  }
  return (await teamMember(value, run)) || { missing: "the chosen team member is no longer on this sub-account's team" };
}

/**
 * The opportunity {{opportunity.*}} tags describe: the one that triggered the run (or that a Create / update
 * opportunity step wrote), else the contact's latest one. Adds `pipeline_name`. Cached on the run.
 */
async function opportunityMergeFor(run, texts) {
  const wanted = (texts || []).some((t) => /\{\{\s*opportunity\./i.test(String(t ?? "")));
  if (!wanted) return null;
  let opp = run.opportunity || run.contextOpportunity || null;
  if (!opp && run.contact?.id) {
    if (run.latestOpportunity === undefined) run.latestOpportunity = await latestDealOf(run.automation.sub_account_id, run.contact.id);
    opp = run.latestOpportunity;
  }
  if (!opp) return null;
  if (!run.pipelineNames) run.pipelineNames = new Map();
  const pid = String(opp.pipeline_id || "");
  if (pid && !run.pipelineNames.has(pid)) {
    const pipeline = await loadDoc("Pipeline", pid).catch(() => null);
    run.pipelineNames.set(pid, pipeline && pipeline.sub_account_id === run.automation.sub_account_id ? pipeline.name || "" : "");
  }
  return { ...opp, pipeline_name: run.pipelineNames.get(pid) || "" };
}

/**
 * Merge context for the run's contact (shared renderer: contact + custom fields, custom values, location,
 * assigned user, trigger links, opportunity). Sub-account data is cached on the run, so a workflow loads it once per pass.
 */
async function mergeContextFor(run, texts) {
  if (!run.mergeAccount) run.mergeAccount = {};
  if (!run.mergeUsers) run.mergeUsers = new Map();
  return loadMergeContext({
    subAccountId: run.automation.sub_account_id, subAccount: run.subAccount, contact: run.contact,
    texts, account: run.mergeAccount, userCache: run.mergeUsers, opportunity: await opportunityMergeFor(run, texts),
  });
}

/** Render one text for the run's contact. */
async function renderFor(run, text) {
  const value = String(text ?? "");
  if (!value.includes("{{")) return value;
  return renderTemplate(value, await mergeContextFor(run, [value]));
}

// ---- Actions ---------------------------------------------------------------

async function actionSendEmail(cfg, run) {
  const { automation, contact, subAccount, runId } = run;
  const template = await loadDoc("EmailTemplate", cfg.template_id);
  if (!template || template.sub_account_id !== automation.sub_account_id) {
    failStep("Email template not found in this sub-account (it may have been deleted).");
  }
  const to = String(contact.email || "").trim();
  if (isDnd(contact, "email")) failStep("Contact has Do Not Disturb enabled for email - not sent.");
  if (!EMAIL_REGEX.test(to)) failStep("Contact has no valid email address.");

  const owner = await loadDoc("Users", automation.owner_uid);
  if (!userCanAccessSubAccount(owner, subAccount)) {
    failStep("The workflow owner is inactive or no longer has access to this sub-account. Re-save the workflow as an active user.");
  }

  // Transport: the owner's synchronized mailbox; without one, the sub-account's (or agency default) SendGrid sender.
  const mailbox = cfg.transport === "sendgrid" ? null : await resolveSendingMailbox(automation.owner_uid, cfg.mailbox_provider || null);
  // From name / address: the step's own, else the sub-account's configured sender, else the agency default.
  const cfgFromName = String(cfg.from_name || template.from_name || "").trim();
  const cfgFromEmail = String(cfg.from_email || template.from_email || "").trim().toLowerCase();
  const defaults = (!cfgFromName || !mailbox)
    ? await require("../email").resolveDefaultSender(automation.sub_account_id, { subAccount }).catch(() => null)
    : null;
  if (!mailbox && !defaults?.hasSendGrid) {
    failStep(`${owner.email || "The workflow owner"} has no synchronized mailbox and no email sending service is set up for this sub-account or agency. Connect Gmail or Outlook in Settings → Email Synchronization, or add SendGrid in Email Settings.`);
  }

  await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);
  // A locked account sends nothing (the platform sender also checks the wallet in sendEmailInternal).
  try { await require("../billing/hooks").checkNotLocked(automation.sub_account_id); } catch (err) { failStep(err.message || "Sending is paused for this account."); }

  const ctx = await mergeContextFor(run, [template.subject, template.body]);
  const subject = renderTemplate(template.subject, ctx).replace(/[\r\n]+/g, " ").trim() || template.name || "(no subject)";
  const fromName = cfgFromName || defaults?.name || displayName(owner);
  let body;
  let html;
  if (template.body_format === "html") {
    // Block-builder templates store email HTML; merge tags are escaped inside it (same as campaigns).
    const { renderHtml, htmlToText } = require("../marketing");
    html = renderHtml(template.body, ctx);
    body = htmlToText(html);
  } else {
    body = renderTemplate(template.body, ctx);
  }
  let result;
  if (mailbox) {
    result = await sendFromMailbox(mailbox, { to, subject, ...(html ? { html } : {}), text: body, fromName });
  } else {
    try {
      const sent = await require("../email").sendEmailInternal({
        to, subject, text: body, ...(html ? { html } : {}), subAccountId: automation.sub_account_id,
        from: cfgFromEmail || undefined, senderName: fromName,
      });
      result = { ...sent, provider: "sendgrid" };
    } catch (err) {
      failStep(`Email not sent: ${err?.message || "the sending service refused it"}.`);
    }
  }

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
    automated: true, // sent by a workflow, not typed by a person: it must not mark the customer's message as read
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
  if (isDnd(contact, "sms")) failStep("Contact has Do Not Disturb enabled for SMS - not sent.");
  if (phone.replace(/\D/g, "").length < 7) failStep("Contact has no valid phone number.");

  const message = (await renderFor(run, template.body)).trim();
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
    automated: true, // sent by a workflow, not typed by a person: it must not mark the customer's message as read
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
  if (field === "status" && !["lead", "prospect", "customer", "churned", "unqualified"].includes(value)) {
    failStep(`"${value}" is not a valid contact status.`);
  }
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

// ---- Task + webhook actions -----------------------------------------------

async function actionCreateTask(cfg, run) {
  const { automation, contact, runId } = run;
  const title = (await renderFor(run, cfg.title || "")).trim();
  if (!title) failStep("Task title is empty.");
  const description = (await renderFor(run, cfg.description || "")).trim();
  const dueDays = Number(cfg.due_in_days);
  const due = Number.isFinite(dueDays) && dueDays > 0 ? new Date(Date.now() + dueDays * 86400000).toISOString().slice(0, 10) : "";
  // Same shape as tasks created from the Tasks page (Activity, type "task").
  await db.collection("Activity").add({
    type: "task",
    title,
    description: description || title,
    contact_id: contact.id,
    contact_name: contactName(contact),
    sub_account_id: automation.sub_account_id,
    due_date: due,
    status: "pending",
    automation_id: automation.id,
    automation_name: automation.name || "",
    automation_run_id: runId,
    created_date: new Date().toISOString(),
  });
  return `Task "${title}" created${due ? ` (due ${due})` : ""}.`;
}

function isPrivateAddress(ip) {
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80")) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 || a === 127 || a === 0 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Webhook URLs must be public http(s) - workflows must not reach internal services / metadata endpoints. */
async function assertPublicUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    failStep("Webhook URL is not a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") failStep("Webhook URL must start with http:// or https://.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.includes("metadata.google")
  ) {
    failStep("Webhook URL points to a private or internal address, which is not allowed.");
  }
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) failStep(`Could not resolve ${host}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) failStep("Webhook URL points to a private or internal address, which is not allowed.");
  return url;
}

async function actionCustomWebhook(cfg, run) {
  const { automation, contact, runId } = run;
  const url = await assertPublicUrl(String(cfg.url || "").trim());
  const method = String(cfg.method || "POST").toUpperCase();
  if (!["POST", "PUT", "PATCH", "GET"].includes(method)) failStep(`Unsupported HTTP method "${method}".`);
  // Premium action: needs the Workflow Premium add-on and is metered at $0.01 per execution.
  await require("../billing/hooks").chargePremiumAction(automation.sub_account_id, `wf:${runId}:${automation.id}`).catch((e) => failStep(e.message));

  const headers = { "Content-Type": "application/json", "User-Agent": "Nirantar-Workflow/1.0" };
  for (const h of Array.isArray(cfg.headers) ? cfg.headers : []) {
    const key = String(h?.key || "").trim();
    if (key && /^[A-Za-z0-9-]+$/.test(key)) headers[key] = await renderFor(run, h.value || "");
  }
  const payload = {
    workflow: { id: automation.id, name: automation.name || "", run_id: runId },
    contact: {
      id: contact.id,
      first_name: contact.first_name || "",
      last_name: contact.last_name || "",
      email: contact.email || "",
      phone: contact.phone || "",
      company: contact.company || "",
      status: contact.status || "",
      tags: engine.normalizeTags(contact.tags),
    },
    trigger: { type: run.triggerType || "", ...(run.triggerPayload || {}) },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error", // a redirect could bounce us to an internal address
    });
    if (!res.ok) failStep(`Webhook responded with HTTP ${res.status}.`);
    return `Webhook ${method} ${url.host} returned HTTP ${res.status}.`;
  } catch (err) {
    if (err?.isStepFailure) throw err;
    failStep(err?.name === "AbortError" ? "Webhook timed out after 10 seconds." : `Webhook request failed: ${err?.message || "network error"}.`);
  } finally {
    clearTimeout(timer);
  }
  return "";
}

// ---- CRM actions: notes, assignment, opportunities, appointments, DND -------

const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "completed", "cancelled", "no_show"];
const DND_CHANNELS = ["all", "sms", "email", "calls", "inbound", "whatsapp"];

async function actionAddNote(cfg, run) {
  const { automation, contact, runId } = run;
  const body = (await renderFor(run, cfg.body || "")).trim();
  if (!body) failStep("Note is empty.");
  const label = `Automation: ${automation.name || "Workflow"}`;
  await db.collection("Activity").add({
    type: "note", title: "Workflow note", description: body,
    contact_id: contact.id, contact_name: contactName(contact), sub_account_id: automation.sub_account_id,
    owner_email: "", owner_name: label, visibility: "internal", direction: "internal", status: "completed",
    automation_id: automation.id, automation_name: automation.name || "", automation_run_id: runId,
    created_date: new Date().toISOString(),
  });
  return "Note added to the contact.";
}

async function actionAssignUser(cfg, run, assign) {
  const value = assign ? String(cfg.user || "").trim() : "";
  if (assign && !value) failStep("No team member selected.");
  if (String(run.contact.assigned_to || "") === value) return assign ? `Already assigned to ${value}.` : "Contact was not assigned.";
  await db.collection("Contact").doc(run.contact.id).update({ assigned_to: value, ...automationStamp(run.runId) });
  run.contact.assigned_to = value;
  return assign ? `Assigned to ${value}.` : "Assigned user removed.";
}

/** The step's pipeline (same sub-account only) and its stages as objects. */
async function stepPipeline(cfg, run) {
  const pipeline = await loadDoc("Pipeline", cfg.pipeline_id);
  if (!pipeline || pipeline.sub_account_id !== run.automation.sub_account_id) failStep("Pipeline not found in this sub-account (it may have been deleted).");
  const stages = (Array.isArray(pipeline.stages) ? pipeline.stages : []).filter(Boolean).map((s) => (typeof s === "string" ? { id: s, name: s } : s));
  if (!stages.length) failStep(`Pipeline "${pipeline.name || ""}" has no stages.`);
  return { pipeline, stages };
}

const stageIndex = (stages, stage) => (stage ? stages.findIndex((s) => String(s.name || "").trim().toLowerCase() === String(stage.name || "").trim().toLowerCase()) : -1);

/**
 * Create / update opportunity (GoHighLevel semantics).
 *   config: pipeline_id, stage_id (+ stage name; older workflows saved the name only), title, value, status,
 *           lost_reason, source, owner ("" | "contact_owner" | uid), allow_backward (default true), allow_duplicate.
 * Without "allow duplicate" the contact's opportunity in that pipeline is updated instead - whatever its status
 * (the triggering one first, then the newest open one, then the newest) - and renamed when a name is set.
 * Steps saved before these options existed (no `v: 2`) keep their old behaviour: only an OPEN opportunity is updated,
 * an empty stage means the first stage, the status defaults to open, and the name is not changed on update.
 * Every write goes through dealModel.dealWriteFields (stage_id + name, last_stage_change, won_at / lost_at, ...).
 */
async function actionUpsertOpportunity(cfg, run) {
  const { automation, contact, subAccount } = run;
  const modern = Number(cfg.v) >= 2;
  const { pipeline, stages } = await stepPipeline(cfg, run);
  const stageWanted = Boolean(cfg.stage_id || cfg.stage);
  const wanted = stageWanted ? dealModel.findStage({ stage_id: cfg.stage_id || null, stage: cfg.stage || "" }, stages) : null;
  if (stageWanted && !wanted) failStep(`Stage "${cfg.stage || cfg.stage_id}" does not exist in pipeline "${pipeline.name || ""}".`);
  const statusCfg = String(cfg.status || "").toLowerCase();
  const status = dealModel.DEAL_STATUSES.includes(statusCfg) ? statusCfg : modern ? null : "open";
  const hasValue = cfg.value !== "" && cfg.value !== undefined && cfg.value !== null && Number.isFinite(Number(cfg.value));
  const value = hasValue ? Number(cfg.value) : null;
  const source = (await renderFor(run, cfg.source || "")).trim();
  const lostReason = String(cfg.lost_reason || "").trim();
  const ownerPick = await resolveOwnerChoice(cfg.owner, run);
  const owner = ownerPick && !ownerPick.missing ? ownerPick : null;
  const ownerNote = ownerPick?.missing ? ` Owner not set: ${ownerPick.missing}.` : "";
  const currency = dealModel.currencyFor(subAccount);

  let existing = null;
  if (!cfg.allow_duplicate) {
    const inPipeline = (await contactDeals(automation.sub_account_id, contact.id)).filter((d) => d.pipeline_id === pipeline.id).sort(newestFirst);
    existing = modern
      ? inPipeline.find((d) => d.id === run.opportunity?.id) || inPipeline.find(isOpen) || inPipeline[0] || null
      : inPipeline.find(isOpen) || null;
  }

  if (existing) {
    const patch = {};
    let note = "";
    const target = wanted || (modern ? null : stages[0]);
    const current = dealModel.findStage(existing, stages);
    if (target && stageIndex(stages, current) !== stageIndex(stages, target)) {
      if (cfg.allow_backward === false && current && stageIndex(stages, current) > stageIndex(stages, target)) {
        note = ` Kept in "${current.name}" (moving back to "${target.name}" is turned off).`;
      } else {
        patch.stage_id = target.id ?? null;
        patch.stage = target.name;
      }
    }
    if (status && status !== String(existing.status || "open").toLowerCase()) patch.status = status;
    if ((patch.status || existing.status) === "lost" && lostReason && lostReason !== existing.lost_reason) patch.lost_reason = lostReason;
    if (hasValue && value !== Number(existing.value)) patch.value = value;
    if (source && source !== existing.source) patch.source = source;
    if (owner && owner.uid !== existing.owner_id) Object.assign(patch, { owner_id: owner.uid, owner_name: owner.name });
    if (modern && String(cfg.title || "").trim()) {
      const title = (await renderFor(run, cfg.title)).trim();
      if (title && title !== existing.title) patch.title = title;
    }
    const name = patch.title || existing.title || existing.id;
    if (!Object.keys(patch).length) {
      run.opportunity = existing;
      return `Opportunity "${name}" already up to date.${note}${ownerNote}`;
    }
    const write = definedOnly(dealModel.dealWriteFields(existing, patch, pipeline, { currency }));
    await db.collection("Deal").doc(existing.id).update({ ...write, ...dealStamp(run) });
    run.opportunity = { ...existing, ...write };
    const where = patch.stage ? ` moved to "${patch.stage}"` : " updated";
    return `Opportunity "${name}"${where}${patch.status ? ` (${patch.status})` : ""}.${note}${ownerNote}`;
  }

  const target = wanted || stages[0];
  const title = (await renderFor(run, String(cfg.title || "").trim() || "{{full_name}}")).trim() || contactName(contact);
  const deal = {
    title, value: value ?? 0, currency, pipeline_id: pipeline.id, stage_id: target.id ?? null, stage: target.name,
    status: status || "open", probability: null, close_date: null, notes: "", tags: [],
    source: source || null, lost_reason: status === "lost" && lostReason ? lostReason : null,
    owner_id: owner?.uid || null, owner_name: owner?.name || null, follower_ids: [], follower_names: [],
    contact_id: contact.id, contact_name: contactName(contact), contact_email: contact.email || null,
    contact_phone: contact.phone || null, contact_company: contact.company || null,
    sub_account_id: automation.sub_account_id, agency_id: subAccount?.agency_id || null,
    created_by_automation_id: automation.id,
  };
  const write = definedOnly(dealModel.dealWriteFields(null, deal, pipeline, { currency }));
  const ref = await db.collection("Deal").add({ ...write, ...dealStamp(run) });
  run.opportunity = { id: ref.id, ...write };
  return `Opportunity "${title}" created in "${target.name}"${write.status !== "open" ? ` (${write.status})` : ""}.${ownerNote}`;
}

/**
 * The opportunities an assign / follower step changes: the one the run is about (triggering opportunity, or the one a
 * Create / update opportunity step wrote) when it is in the chosen pipeline; otherwise the contact's OPEN
 * opportunities in that pipeline (cfg.pipeline_id: "" / "all" = any pipeline).
 */
async function stepTargetDeals(cfg, run) {
  const subId = run.automation.sub_account_id;
  const scope = cfg.pipeline_id && cfg.pipeline_id !== "all" ? String(cfg.pipeline_id) : null;
  const inScope = (d) => Boolean(d) && d.sub_account_id === subId && (!scope || d.pipeline_id === scope);
  if (run.opportunity?.id) {
    const fresh = await loadDoc("Deal", run.opportunity.id);
    if (inScope(fresh)) return [fresh];
  }
  if (!run.contact?.id) return [];
  return (await contactDeals(subId, run.contact.id)).filter((d) => inScope(d) && isOpen(d));
}

async function actionAssignOpportunityUser(cfg, run) {
  if (!String(cfg.user || "").trim()) failStep("Choose a team member.");
  const owner = await resolveOwnerChoice(cfg.user, run);
  if (!owner || owner.missing) failStep(`Not assigned: ${owner?.missing || "no team member"}.`);
  const deals = await stepTargetDeals(cfg, run);
  if (!deals.length) return "No open opportunity to assign.";
  let changed = 0;
  let kept = 0;
  for (const deal of deals) {
    if (cfg.only_unassigned && engine.dealOwner(deal)) { kept++; continue; }
    if (deal.owner_id === owner.uid) continue;
    const write = definedOnly(dealModel.dealWriteFields(deal, { owner_id: owner.uid, owner_name: owner.name }, null));
    await db.collection("Deal").doc(deal.id).update({ ...write, ...dealStamp(run) });
    if (run.opportunity?.id === deal.id) run.opportunity = { ...run.opportunity, ...write };
    changed++;
  }
  const keptNote = kept ? ` ${kept} already had an owner and ${kept === 1 ? "was" : "were"} left as is.` : "";
  return changed ? `${changed} opportunit${changed === 1 ? "y" : "ies"} assigned to ${owner.name}.${keptNote}` : `Nothing to change - already assigned.${keptNote}`;
}

async function actionOpportunityFollowers(cfg, run, add) {
  const ids = Array.from(new Set((Array.isArray(cfg.users) ? cfg.users : []).map((u) => String(u || "").trim()).filter(Boolean)));
  if (!ids.length) failStep("Choose at least one team member.");
  const members = [];
  if (add) {
    for (const id of ids) {
      const m = await teamMember(id, run);
      if (m) members.push(m);
    }
    if (!members.length) failStep("None of the chosen team members belong to this sub-account any more.");
  }
  const deals = await stepTargetDeals(cfg, run);
  if (!deals.length) return "No open opportunity to update.";
  let changed = 0;
  for (const deal of deals) {
    const current = Array.isArray(deal.follower_ids) ? deal.follower_ids.map(String) : [];
    const names = Array.isArray(deal.follower_names) && deal.follower_names.length === current.length ? deal.follower_names : [];
    const nameOf = (id) => members.find((m) => m.uid === id)?.name || names[current.indexOf(id)] || null;
    const next = add
      ? [...current, ...members.map((m) => m.uid).filter((uid) => !current.includes(uid))]
      : current.filter((id) => !ids.includes(id));
    if (next.length === current.length && next.every((id, i) => id === current[i])) continue;
    const write = definedOnly(dealModel.dealWriteFields(deal, { follower_ids: next, follower_names: next.map(nameOf).filter(Boolean) }, null));
    await db.collection("Deal").doc(deal.id).update({ ...write, ...dealStamp(run) });
    if (run.opportunity?.id === deal.id) run.opportunity = { ...run.opportunity, ...write };
    changed++;
  }
  const who = add ? members.map((m) => m.name).join(", ") : `${ids.length} team member${ids.length === 1 ? "" : "s"}`;
  if (!changed) return add ? "Already following." : "They were not following.";
  return `${add ? "Added" : "Removed"} ${who} ${add ? "to" : "from"} the followers of ${changed} opportunit${changed === 1 ? "y" : "ies"}.`;
}

/**
 * Remove opportunity: deletes the contact's opportunities in the chosen pipeline ("all" = every pipeline), any status.
 * Each deal is first stamped (automation_meta.deleting) so the delete is known to come from this workflow.
 */
async function actionRemoveOpportunity(cfg, run) {
  const scope = String(cfg.pipeline_id || "");
  if (!scope) failStep("Choose a pipeline (or all pipelines).");
  const deals = (await contactDeals(run.automation.sub_account_id, run.contact.id)).filter((d) => scope === "all" || d.pipeline_id === scope);
  if (!deals.length) return "The contact has no opportunity there - nothing removed.";
  for (const deal of deals) {
    const ref = db.collection("Deal").doc(deal.id);
    await ref.update(dealStamp(run, { deleting: true })).catch(() => null);
    await ref.delete();
  }
  if (run.opportunity && deals.some((d) => d.id === run.opportunity.id)) run.opportunity = null;
  return `Removed ${deals.length} opportunit${deals.length === 1 ? "y" : "ies"}.`;
}

async function actionUpdateAppointmentStatus(cfg, run) {
  const { automation, contact } = run;
  const status = String(cfg.status || "");
  if (!APPOINTMENT_STATUSES.includes(status)) failStep("Choose an appointment status.");
  let appt = null;
  if (run.recordCollection === "Appointment" && run.recordId) appt = await loadDoc("Appointment", run.recordId);
  if (!appt) {
    const snap = await db.collection("Appointment").where("sub_account_id", "==", automation.sub_account_id).where("contact_id", "==", contact.id).get();
    appt = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.start_time || "").localeCompare(String(a.start_time || "")))[0] || null;
  }
  if (!appt || appt.sub_account_id !== automation.sub_account_id) failStep("This contact has no appointment to update.");
  if (appt.status === status) return `Appointment already "${status}".`;
  await db.collection("Appointment").doc(appt.id).update({ status, updated_at: new Date().toISOString() });
  return `Appointment "${appt.title || appt.id}" set to "${status}".`;
}

async function actionSetDnd(cfg, run) {
  const channel = String(cfg.channel || "");
  if (!DND_CHANNELS.includes(channel)) failStep("Choose a DND channel.");
  const enabled = cfg.enabled !== false && cfg.enabled !== "off";
  const current = run.contact.dnd_settings || {};
  if (Boolean(current[channel]) === enabled) return `DND "${channel}" already ${enabled ? "on" : "off"}.`;
  const next = { ...current, [channel]: enabled };
  await db.collection("Contact").doc(run.contact.id).update({ dnd_settings: next, ...automationStamp(run.runId) });
  run.contact.dnd_settings = next;
  return `DND "${channel}" turned ${enabled ? "on" : "off"}.`;
}

async function actionInternalNotification(cfg, run) {
  const { automation, contact, subAccount } = run;
  const recipients = Array.from(new Set((Array.isArray(cfg.recipients) ? cfg.recipients : []).map((e) => String(e || "").trim().toLowerCase()).filter(Boolean)));
  if (!recipients.length) failStep("No recipients selected.");
  const subject = (await renderFor(run, cfg.subject || "")).replace(/[\r\n]+/g, " ").trim();
  const body = (await renderFor(run, cfg.body || "")).trim();
  if (!subject || !body) failStep("Notification needs a subject and a message.");

  const owner = await loadDoc("Users", automation.owner_uid);
  if (!userCanAccessSubAccount(owner, subAccount)) failStep("The workflow owner is inactive or no longer has access to this sub-account.");
  const mailbox = await resolveSendingMailbox(automation.owner_uid, null);
  if (!mailbox) failStep(`${owner.email || "The workflow owner"} has no synchronized mailbox. Connect Gmail or Outlook in Settings → Email Synchronization.`);

  const sent = [];
  const skipped = [];
  for (const to of recipients) {
    // only people who really belong to this sub-account may be notified
    const snap = await db.collection("Users").where("email", "==", to).limit(1).get();
    const profile = snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
    if (!userCanAccessSubAccount(profile, subAccount)) { skipped.push(to); continue; }
    await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);
    await sendFromMailbox(mailbox, { to, subject, text: body, fromName: displayName(owner) });
    sent.push(to);
  }
  if (!sent.length) failStep(`None of the recipients belong to this sub-account (${skipped.join(", ")}).`);
  return `Notification sent to ${sent.join(", ")}${skipped.length ? `; skipped (no access): ${skipped.join(", ")}` : ""}.`;
}

async function actionAddToWorkflow(cfg, run) {
  const target = await loadDoc("Automation", cfg.workflow_id);
  if (!target || target.sub_account_id !== run.automation.sub_account_id) failStep("Target workflow not found in this sub-account.");
  if (target.id === run.automation.id) failStep("A workflow cannot add a contact to itself.");
  if (target.status !== "active" || target.deleted_at) failStep(`"${target.name || "Workflow"}" is not published.`);
  const event = { subAccountId: target.sub_account_id, contactId: run.contact.id, collection: "Contact", type: "added_from_workflow", payload: { from_workflow_id: run.automation.id, from_workflow_name: run.automation.name || "" } };
  const ctx = { contact: { ...run.contact }, opportunity: null, appointment: null };
  const status = await enroll(target, event, ctx, `${run.runId}_add_${target.id}`, run.subAccount, { id: null }, { viaAction: true });
  return status ? `Added to "${target.name || "workflow"}".` : `Not added to "${target.name || "workflow"}" (already in it, or re-entry is off).`;
}

async function actionRemoveFromWorkflow(cfg, run) {
  const scope = String(cfg.workflow_id || "");
  if (!scope) failStep("Choose a workflow.");
  const snap = await db.collection("AutomationRun").where("sub_account_id", "==", run.automation.sub_account_id).where("contact_id", "==", run.contact.id).where("status", "==", "waiting").get();
  let removed = 0;
  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.automation_id === run.automation.id) continue; // never removes the run that is executing
    if (scope !== "all" && data.automation_id !== scope) continue;
    await stopRun(doc, data, "Removed by another workflow's \"Remove from workflow\" step.");
    removed++;
  }
  return removed ? `Removed from ${removed} workflow${removed > 1 ? "s" : ""}.` : "Contact was not waiting in the selected workflow(s).";
}

// ---- Growth actions: review request, formatter, goal, add to campaign -------

async function actionSendReviewRequest(cfg, run) {
  const { automation, contact, subAccount } = run;
  const channel = cfg.channel === "email" ? "email" : "sms";
  const owner = automation.owner_uid ? await loadDoc("Users", automation.owner_uid) : null;
  const sentBy = owner && userCanAccessSubAccount(owner, subAccount) ? { uid: automation.owner_uid, name: displayName(owner), email: owner.email || "" } : null;
  const { sendReviewRequestToContact } = require("../growth/reputation");
  const result = await sendReviewRequestToContact({
    subAccountId: automation.sub_account_id, subAccount, contact, channel, sentBy, source: "workflow", automationId: automation.id,
  });
  if (!result?.ok) failStep(`Review request not sent: ${result?.reason || "unknown reason"}.`);
  return `Review request sent by ${channel === "email" ? "email" : "SMS"}.`;
}

/** Output targets the formatter may write: a contact custom field or one of the updatable standard fields. */
function formatterTarget(field) {
  const f = String(field || "");
  if (CUSTOM_FIELD_PATH.test(f) || engine.UPDATABLE_CONTACT_FIELDS.includes(f)) return f;
  return null;
}

async function actionFormatter(cfg, run) {
  const { contact } = run;
  // The shared renderer covers {{custom_fields.<id>}} / {{contact.custom_fields.<id>}} (the formatter's main input).
  const input = await renderFor(run, cfg.input);
  const operand = await renderFor(run, cfg.operand);
  const out = engine.applyFormatter(cfg.operation, input, operand, { decimals: cfg.decimals, replacement: await renderFor(run, cfg.replacement) });
  if (!out.ok) failStep(`Formatter: ${out.error}`);
  const target = formatterTarget(cfg.output_field);
  if (!target) failStep("Formatter: choose where to save the result (a custom field or an updatable contact field).");
  if (target === "status" && !["lead", "prospect", "customer", "churned", "unqualified"].includes(out.value)) failStep(`Formatter: "${out.value}" is not a valid contact status.`);
  await db.collection("Contact").doc(contact.id).update({ [target]: out.value, ...automationStamp(run.runId) });
  if (target.startsWith("custom_fields.")) contact.custom_fields = { ...(contact.custom_fields || {}), [target.split(".")[1]]: out.value };
  else contact[target] = out.value;
  return `Saved "${out.value}" to ${target.replace("custom_fields.", "custom field ")}.`;
}

/**
 * Goal event. When the contact reaches it: met -> continue; not met -> follow config.if_not_met
 * ("continue" (default) | "end"). Contacts waiting earlier in the workflow who already meet the goal
 * skip ahead to it when their wait ends (see resumeDueRuns).
 */
async function actionGoalEvent(cfg, run, ctx) {
  const met = engine.goalMet({ config: cfg }, { ...ctx, contact: run.contact });
  if (met) {
    run.goalReached = true;
    return "Goal achieved.";
  }
  if (cfg.if_not_met === "end") {
    run.endWorkflow = true;
    return "Goal not met - workflow ended.";
  }
  return "Goal not met yet - continuing.";
}

/**
 * Add to campaign. Draft / scheduled campaigns that target a list of contacts get this contact added
 * to the list. An email or SMS campaign that has already been sent is sent to this contact now
 * (once - a contact who already received it is skipped).
 */
async function actionAddToCampaign(cfg, run) {
  const { automation, contact, subAccount } = run;
  const campaign = await loadDoc("Campaign", cfg.campaign_id);
  if (!campaign || campaign.sub_account_id !== automation.sub_account_id) failStep("Campaign not found in this sub-account (it may have been deleted).");
  if (campaign.type !== "email" && campaign.type !== "sms") failStep("Only email and SMS campaigns can receive contacts.");
  const name = campaign.name || "campaign";

  if (["draft", "scheduled", "paused"].includes(campaign.status || "draft")) {
    const target = campaign.target || { mode: "all" };
    if (target.mode === "all") return `"${name}" already goes to every contact.`;
    if (target.mode !== "ids") failStep(`"${name}" targets a tag - add the tag to the contact instead.`);
    const ids = Array.isArray(target.contactIds) ? target.contactIds : [];
    if (ids.includes(contact.id)) return `Contact is already in "${name}".`;
    if (ids.length >= 2000) failStep(`"${name}" already has the maximum of 2000 contacts.`);
    await db.collection("Campaign").doc(campaign.id).update({ "target.contactIds": [...ids, contact.id], updated_at: new Date().toISOString() });
    return `Added to "${name}" (sends with the campaign).`;
  }
  if (campaign.status !== "completed" && campaign.status !== "active") failStep(`"${name}" is ${campaign.status} - it cannot take new contacts.`);

  const prior = await db.collection("CampaignRecipient").where("campaign_id", "==", campaign.id).where("contact_id", "==", contact.id).limit(5).get();
  if (prior.docs.some((d) => ["sent", "pending", "held_for_winner"].includes(d.data().status))) return `Contact already received "${name}".`;

  const marketing = require("../marketing");
  const channel = campaign.type === "sms" ? "sms" : "email";
  const { eligible, skipped } = marketing.eligibleContacts([contact], channel);
  if (!eligible.length) failStep(`Not sent: ${skipped[0]?.reason || "contact cannot be messaged"}.`);
  const owner = await loadDoc("Users", automation.owner_uid);
  if (!userCanAccessSubAccount(owner, subAccount)) failStep("The workflow owner is inactive or no longer has access to this sub-account.");
  if (channel === "email") await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);
  const settings = channel === "email" ? await require("../lib/credentialsStore").getEmailSettingsDoc(automation.sub_account_id) : null;
  const ab = campaign.ab_test?.enabled && campaign.ab_test?.winner ? campaign.ab_test : null;
  const subjectOverride = ab && ab.winner === "b" ? ab.subject_b : undefined;
  const ref = db.collection("CampaignRecipient").doc();
  const sent = await marketing.sendRecipient({
    ref, campaign, contact, channel, accountId: automation.sub_account_id,
    sender: { uid: automation.owner_uid, email: owner.email || "", name: displayName(owner) }, settings,
    variant: ab ? ab.winner : null, subjectOverride,
  });
  if (!sent.ok) failStep(`"${name}" could not be sent to this contact - see the campaign's recipient errors.`);
  await db.collection("Campaign").doc(campaign.id).update({
    sent_count: FieldValue.increment(1), total_recipients: FieldValue.increment(1),
    ...(sent.delivered ? { delivered_count: FieldValue.increment(1) } : {}),
  }).catch(() => null);
  return `"${name}" sent to the contact.`;
}

/** Shared by manual removal, stop-on-response and Remove-from-workflow. */
async function stopRun(doc, data, message) {
  const steps = [...(data.steps || []), { index: (data.steps || []).length, kind: "info", status: "stopped", message, at: new Date().toISOString() }];
  await doc.ref.update({ status: "stopped", steps, resume_at: null, wait_for_reply: false, wait_for_link: null, current_node_id: null, finished_at: new Date().toISOString() });
  await db.collection("Automation").doc(data.automation_id).update({ enrolled_active: FieldValue.increment(-1) }).catch(() => null);
}

async function executeAction(action, run, ctx = {}) {
  if (!run.contact && !engine.CONTACTLESS_ACTIONS.has(action?.type)) failStep("This event has no linked contact.");
  const cfg = action?.config || {};
  switch (action?.type) {
    case engine.ACTION_TYPES.SEND_REVIEW_REQUEST:
      return actionSendReviewRequest(cfg, run);
    case engine.ACTION_TYPES.FORMATTER:
      return actionFormatter(cfg, run);
    case engine.ACTION_TYPES.GOAL_EVENT:
      return actionGoalEvent(cfg, run, ctx);
    case engine.ACTION_TYPES.ADD_TO_CAMPAIGN:
      return actionAddToCampaign(cfg, run);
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
    case engine.ACTION_TYPES.CREATE_TASK:
      return actionCreateTask(cfg, run);
    case engine.ACTION_TYPES.CUSTOM_WEBHOOK:
      return actionCustomWebhook(cfg, run);
    case engine.ACTION_TYPES.ADD_NOTE:
      return actionAddNote(cfg, run);
    case engine.ACTION_TYPES.ASSIGN_USER:
      return actionAssignUser(cfg, run, true);
    case engine.ACTION_TYPES.REMOVE_ASSIGNED_USER:
      return actionAssignUser(cfg, run, false);
    case engine.ACTION_TYPES.UPSERT_OPPORTUNITY:
      return actionUpsertOpportunity(cfg, run);
    case engine.ACTION_TYPES.REMOVE_OPPORTUNITY:
      return actionRemoveOpportunity(cfg, run);
    case engine.ACTION_TYPES.ASSIGN_OPPORTUNITY_USER:
      return actionAssignOpportunityUser(cfg, run);
    case engine.ACTION_TYPES.ADD_OPPORTUNITY_FOLLOWERS:
      return actionOpportunityFollowers(cfg, run, true);
    case engine.ACTION_TYPES.REMOVE_OPPORTUNITY_FOLLOWERS:
      return actionOpportunityFollowers(cfg, run, false);
    case engine.ACTION_TYPES.UPDATE_APPOINTMENT_STATUS:
      return actionUpdateAppointmentStatus(cfg, run);
    case engine.ACTION_TYPES.SET_DND:
      return actionSetDnd(cfg, run);
    case engine.ACTION_TYPES.INTERNAL_NOTIFICATION:
      return actionInternalNotification(cfg, run);
    case engine.ACTION_TYPES.ADD_TO_WORKFLOW:
      return actionAddToWorkflow(cfg, run);
    case engine.ACTION_TYPES.REMOVE_FROM_WORKFLOW:
      return actionRemoveFromWorkflow(cfg, run);
    default:
      return failStep(`Unsupported action "${action?.type}".`);
  }
}

// ---- Wait relative to an appointment / a contact date field ----------------
//
// Wait step config { mode: "event_time", anchor: "appointment" | "contact_field", field, direction: "before" | "after",
// amount, unit }: continue `amount unit` before / after the appointment's start time or the contact's date field.
// A time that has already passed (or a missing appointment / empty date) continues immediately.

const EVENT_WAIT_MAX_MS = 365 * 86400000;

function validTimeZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** Offset (ms) of `timeZone` from UTC at instant `ms`. */
function tzOffsetMs(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}

/** A contact date value -> epoch ms. Date-only values ("2026-03-14") mean midnight in the account's time zone. */
function parseAnchorDate(value, timeZone) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "object" && typeof value.toDate === "function") return value.toDate().getTime(); // Firestore Timestamp
  const s = String(value).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const guess = Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    if (!validTimeZone(timeZone)) return guess;
    let t = guess - tzOffsetMs(guess, timeZone);
    const second = guess - tzOffsetMs(t, timeZone); // DST edge
    if (second !== t) t = second;
    return t;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** The appointment a relative wait counts from: the triggering one, else the contact's next (or latest) appointment. */
async function anchorAppointment(run, ctx, now) {
  const fromTrigger = ctx?.appointment || (run.recordCollection === "Appointment" && run.recordId ? await loadDoc("Appointment", run.recordId) : null);
  if (fromTrigger && fromTrigger.start_time && (!fromTrigger.sub_account_id || fromTrigger.sub_account_id === run.automation.sub_account_id)) return fromTrigger;
  if (!run.contact?.id) return null;
  const snap = await db.collection("Appointment").where("sub_account_id", "==", run.automation.sub_account_id).where("contact_id", "==", run.contact.id).get();
  const list = (snap.docs || []).map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => a.start_time && Number.isFinite(Date.parse(a.start_time)) && !["cancelled", "canceled"].includes(a.status));
  const upcoming = list.filter((a) => Date.parse(a.start_time) >= now).sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
  if (upcoming.length) return upcoming[0];
  return list.sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))[0] || null;
}

/**
 * When does an "event_time" wait end? Returns { resumeAt } (ISO, in the future) or { continueNow: message }.
 * Throws on a bad configuration.
 */
async function computeEventWait(config, run, ctx, now = Date.now()) {
  const unitMs = engine.WAIT_UNITS[config?.unit];
  const amount = Number(config?.amount ?? 0);
  if (!unitMs || !Number.isFinite(amount) || amount < 0) throw new Error("Wait step needs an amount (0 or more) and a unit.");
  const direction = config?.direction === "after" ? "after" : "before";
  const timeZone = [run.automation?.settings?.time_window?.timezone, run.subAccount?.timezone].find(validTimeZone) || null;

  let anchorMs = null;
  let label;
  if (config?.anchor === "contact_field") {
    const field = String(config.field || "");
    if (!field) throw new Error("Wait step needs a contact date field.");
    const value = field.startsWith("custom_fields.") ? run.contact?.custom_fields?.[field.slice("custom_fields.".length)] : run.contact?.[field];
    anchorMs = parseAnchorDate(value, timeZone);
    label = `the contact's ${field.replace("custom_fields.", "custom field ")}`;
    if (anchorMs === null) return { continueNow: `The contact has no date in ${label.replace("the contact's ", "")} - continuing.` };
  } else {
    const appt = await anchorAppointment(run, ctx, now);
    if (!appt) return { continueNow: "The contact has no appointment to wait for - continuing." };
    anchorMs = Date.parse(appt.start_time);
    label = `the appointment start (${appt.start_time})`;
  }
  const target = anchorMs + (direction === "after" ? 1 : -1) * amount * unitMs;
  if (target <= now) return { continueNow: `The time ${amount} ${config.unit} ${direction} ${label} has already passed - continuing.` };
  return { resumeAt: new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString(), label, direction };
}

// ---- Orchestration ---------------------------------------------------------
//
// One AutomationRun doc = one contact's enrollment in one workflow. It holds
// the position (current_node_id), the wake-up time while the contact sits in
// a Wait step (resume_at) and the per-step log. Statuses:
//   running  -> a worker is executing steps right now
//   waiting  -> parked in a Wait step until resume_at
//   success | partial | failed | skipped -> finished
//   stopped  -> removed early (contact replied, workflow was unpublished, ...)

const ACTIVE_STATUSES = new Set(["running", "waiting"]);
const MAX_GO_TO_JUMPS = 10;

async function buildContext(event) {
  let contact = event.contactId ? await loadDoc("Contact", event.contactId) : null;
  // A record may only act on a contact of its own sub-account.
  if (contact && contact.sub_account_id !== event.subAccountId) contact = null;
  // Deal events: the deal's pipeline (same sub-account only), so stage triggers can match a stage by name or id.
  let pipeline = null;
  if (event.collection === "Deal") {
    const pipelineId = event.payload?.pipeline_id || event.record?.pipeline_id || null;
    pipeline = pipelineId ? await loadDoc("Pipeline", String(pipelineId)).catch(() => null) : null;
    if (pipeline && pipeline.sub_account_id !== event.subAccountId) pipeline = null;
  }
  const opportunity = event.collection === "Deal" ? event.record || null : null;
  return {
    contact,
    opportunity,
    // "trigger": the run is about this opportunity (opportunity steps change it); "latest": only the contact's
    // latest opportunity, loaded for opportunity.* filters / merge tags (see withOpportunity).
    opportunitySource: opportunity ? "trigger" : null,
    appointment: event.collection === "Appointment" ? event.record || null : null,
    pipeline,
    workflow: {},
  };
}

/** For workflows that read opportunity.* (filters, If / Else, merge tags): the contact's latest opportunity. */
async function withOpportunity(ctx, subAccountId, automations) {
  if (ctx.opportunity || !ctx.contact?.id || !automations.some(engine.usesOpportunity)) return ctx;
  const latest = await latestDealOf(subAccountId, ctx.contact.id);
  return latest ? { ...ctx, opportunity: latest, opportunitySource: "latest" } : ctx;
}

function finalStatus(steps) {
  const real = steps.filter((s) => s.status === "success" || s.status === "failed");
  if (!real.length) return "skipped";
  const ok = real.filter((s) => s.status === "success").length;
  return ok === real.length ? "success" : ok === 0 ? "failed" : "partial";
}

function stepLabel(node) {
  return node.name || (node.kind === engine.STEP_KINDS.ACTION ? node.type : node.kind);
}

/**
 * Execute steps from `startId` until the workflow ends or a Wait step / the time
 * window parks the contact. The position is persisted after every step so a
 * crash never repeats an already-delivered email / SMS.
 */
async function advance({ runRef, steps, startId, automation, ctx, subAccount, runId, triggerType, triggerPayload, recordId, recordCollection, jumps = 0, hops = 0 }) {
  let program;
  try {
    program = engine.compileProgram(engine.getSteps(automation));
  } catch (err) {
    steps.push({ index: steps.length, node_id: null, kind: "error", status: "failed", message: err.message, at: new Date().toISOString() });
    return finish(runRef, automation, steps, "failed");
  }

  const run = {
    automation, contact: ctx.contact ? { ...ctx.contact } : null, subAccount, runId, triggerType, triggerPayload, recordId, recordCollection, hops,
    // The opportunity the run is about (steps change it) vs. the contact's latest one (read-only context).
    opportunity: ctx.opportunitySource === "latest" ? null : ctx.opportunity || null,
    contextOpportunity: ctx.opportunity || null,
  };
  const timeWindow = automation.settings?.time_window;
  let cursor = startId;
  let guard = 0;

  while (cursor) {
    if (++guard > MAX_STEPS_PER_PASS) {
      steps.push({ index: steps.length, node_id: cursor, kind: "error", status: "failed", message: "Step limit reached - workflow stopped.", at: new Date().toISOString() });
      return finish(runRef, automation, steps, "failed");
    }
    const entry = program.nodes[cursor];
    if (!entry) {
      // The step was deleted while this contact was waiting.
      steps.push({ index: steps.length, node_id: cursor, kind: "info", status: "skipped", message: "The next step no longer exists in this workflow; enrollment ended.", at: new Date().toISOString() });
      break;
    }
    const { node } = entry;
    const at = new Date().toISOString();
    const log = { index: steps.length, node_id: node.id, kind: node.kind, type: node.type || null, name: stepLabel(node), at };

    // Business hours: hold the contact before any action until the window opens.
    if (node.kind === engine.STEP_KINDS.ACTION && engine.windowActive(timeWindow) && !engine.inTimeWindow(timeWindow)) {
      const resumeAt = engine.nextWindowOpen(timeWindow);
      const last = steps[steps.length - 1];
      if (!(last && last.node_id === node.id && last.status === "waiting")) {
        steps.push({ ...log, status: "waiting", message: `Outside the time window (${timeWindow.timezone}); continues ${resumeAt}.` });
      }
      await runRef.update({ status: "waiting", steps, current_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, last_wait_result: ctx.workflow?.last_wait_result || null });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.WAIT && node.config?.mode === "event_time") {
      // Wait until X before / after an appointment start or a contact date field.
      let out;
      try {
        out = await computeEventWait(node.config, run, ctx);
      } catch (err) {
        out = { error: err?.message || "Wait step is not configured." };
      }
      if (out.error || out.continueNow) {
        steps.push({ ...log, status: out.error ? "failed" : "success", message: out.error || out.continueNow });
        cursor = entry.next;
        await runRef.update({ steps, current_node_id: cursor || null });
        continue;
      }
      steps.push({ ...log, status: "waiting", message: `Waiting until ${out.resumeAt} (${node.config.amount} ${node.config.unit} ${out.direction} ${out.label}).` });
      await runRef.update({ status: "waiting", steps, current_node_id: entry.next, resume_at: out.resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, jump_count: jumps });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.WAIT) {
      const forReply = node.config?.mode === "reply";
      const forLink = node.config?.mode === "click" ? node.config.link_id || null : null;
      let resumeAt;
      try {
        resumeAt = engine.computeResumeAt(node.config);
      } catch (err) {
        steps.push({ ...log, status: "failed", message: err.message });
        cursor = entry.next;
        await runRef.update({ steps, current_node_id: cursor });
        continue;
      }
      steps.push({ ...log, status: "waiting", message: forReply ? `Waiting for a reply until ${resumeAt}.` : forLink ? `Waiting for a click on the trigger link until ${resumeAt}.` : `Waiting until ${resumeAt}.` });
      await runRef.update({ status: "waiting", steps, current_node_id: entry.next, resume_at: resumeAt, wait_for_reply: forReply, wait_for_link: forLink, claimed_at: null, jump_count: jumps });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.GO_TO) {
      if (entry.brokenGoTo) {
        steps.push({ ...log, status: "failed", message: "Go To target step no longer exists." });
        cursor = null;
        break;
      }
      if (++jumps > MAX_GO_TO_JUMPS) {
        steps.push({ ...log, status: "failed", message: `Go To was used more than ${MAX_GO_TO_JUMPS} times - workflow stopped to avoid an endless loop.` });
        return finish(runRef, automation, steps, "failed");
      }
      steps.push({ ...log, status: "success", message: `Jumped to "${stepLabel(program.nodes[entry.next].node)}".` });
      cursor = entry.next;
      await runRef.update({ steps, current_node_id: cursor, jump_count: jumps });
      continue;
    }

    if (node.kind === engine.STEP_KINDS.IF_ELSE) {
      const branchId = engine.chooseBranch(node, ctx);
      const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
      steps.push({ ...log, status: "success", branch_id: branchId, message: node.split ? `A/B split: took path "${taken}".` : `Took branch "${taken}".` });
      cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
      await runRef.update({ steps, current_node_id: cursor || null });
      continue;
    }

    const oppBefore = run.opportunity?.id || null;
    try {
      const message = await executeAction(node, run, ctx);
      steps.push({ ...log, status: "success", message });
      if (run.contact) ctx.contact = { ...run.contact }; // later If/Else steps see tag / field changes
    } catch (err) {
      console.warn(`[automation] ${automation.id} step ${node.id} (${node.type}) failed:`, err?.message);
      steps.push({ ...log, status: "failed", message: err?.message || "Failed" });
    }
    if (run.opportunity !== (ctx.opportunitySource === "latest" ? null : ctx.opportunity || null)) {
      // An opportunity step created / changed / removed the run's opportunity: later steps, If / Else and merge tags
      // use the new version, and a resume after a Wait reloads it (opportunity_id).
      ctx.opportunity = run.opportunity || null;
      ctx.opportunitySource = run.opportunity ? "workflow" : null;
      run.contextOpportunity = run.opportunity || null;
      if ((run.opportunity?.id || null) !== oppBefore) await runRef.update({ opportunity_id: run.opportunity?.id || null }).catch(() => null);
    }
    if (run.goalReached) {
      run.goalReached = false;
      await runRef.update({ goal_reached_at: new Date().toISOString(), goal_node_id: node.id }).catch(() => null);
      await db.collection("Automation").doc(automation.id).update({ goal_count: FieldValue.increment(1) }).catch(() => null);
    }
    if (run.endWorkflow) {
      cursor = null;
      await runRef.update({ steps, current_node_id: null });
      break;
    }
    cursor = entry.next;
    await runRef.update({ steps, current_node_id: cursor || null });
  }

  return finish(runRef, automation, steps, finalStatus(steps));
}

async function finish(runRef, automation, steps, status) {
  const finishedAt = new Date().toISOString();
  await runRef.update({ status, steps, current_node_id: null, resume_at: null, claimed_at: null, wait_for_reply: false, wait_for_link: null, finished_at: finishedAt });
  await db
    .collection("Automation")
    .doc(automation.id)
    .update({
      run_count: FieldValue.increment(1),
      enrolled_active: FieldValue.increment(-1),
      last_run_at: finishedAt,
      last_run_status: status,
    })
    .catch((err) => console.warn(`[automation] could not update stats for ${automation.id}:`, err?.message));
  return status;
}

/**
 * Re-entry rules (same as HighLevel):
 *  - a contact can never be in the same workflow twice at once;
 *  - with "Allow re-entry" off, a contact who was ever enrolled is not enrolled again
 *    (appointment triggers always allow repeat entries);
 *  - workflows created before this setting existed (no value stored) keep allowing re-entry.
 */
async function enrollmentBlocked(automation, contactId, event) {
  if (!contactId) return false;
  const runs = db.collection("AutomationRun").where("automation_id", "==", automation.id).where("contact_id", "==", contactId);
  for (const status of ["running", "waiting"]) {
    if (!(await runs.where("status", "==", status).limit(1).get()).empty) return true;
  }
  const isAppointment = String(event.type || "").startsWith("appointment_");
  if (automation.settings?.allow_reenrollment === false && !isAppointment) {
    if (!(await runs.where("is_test", "==", false).limit(1).get()).empty) return true;
  }
  return false;
}

/**
 * An opportunity without a contact (or whose contact was deleted) cannot run a workflow whose steps act on a contact.
 * The skip is logged and kept in the workflow's enrollment history (status "skipped") so people can see why.
 */
async function recordNoContactSkip(automation, event, runId) {
  const message = event.collection === "Deal"
    ? "Skipped: this opportunity has no contact (or its contact was deleted), and this workflow's steps need a contact."
    : "Skipped: no contact is linked to this event, and this workflow's steps need a contact.";
  console.log(`[automation] ${automation.id} not run for ${event.collection || "event"} ${event.recordId || ""} (${event.type}): no contact.`);
  const at = new Date().toISOString();
  await db.collection("AutomationRun").doc(runId).create({
    sub_account_id: automation.sub_account_id, automation_id: automation.id, automation_name: automation.name || "",
    trigger_type: event.type, trigger_payload: event.payload || {}, record_id: event.recordId || null, record_collection: event.collection || null,
    contact_id: null, contact_name: "", status: "skipped", skip_reason: "no_contact",
    steps: [{ index: 0, kind: "info", status: "skipped", message, at }],
    current_node_id: null, resume_at: null, is_test: false, created_at: at, finished_at: at,
  }).catch(() => null); // already recorded (redelivered event)
}

/** Enroll one contact into one workflow for one event and run it. Returns the status, or null if skipped. */
async function enroll(automation, event, ctx, runId, subAccount, trigger) {
  if (!ctx.contact && engine.workflowNeedsContact(automation)) {
    await recordNoContactSkip(automation, event, runId);
    return null;
  }
  const contactId = ctx.contact?.id || null;
  if (await enrollmentBlocked(automation, contactId, event)) return null;

  const runRef = db.collection("AutomationRun").doc(runId);
  const startedAt = new Date().toISOString();
  try {
    await runRef.create({
      sub_account_id: automation.sub_account_id,
      automation_id: automation.id,
      automation_name: automation.name || "",
      trigger_type: event.type,
      trigger_id: trigger?.id || null,
      trigger_payload: event.payload || {},
      record_id: event.recordId || null,
      record_collection: event.collection || null,
      contact_id: contactId,
      contact_name: ctx.contact ? contactName(ctx.contact) : "",
      status: "running",
      steps: [],
      current_node_id: null,
      resume_at: null,
      wait_for_reply: false,
      wait_for_link: null,
      last_wait_result: null,
      jump_count: 0,
      hops: Number(event.hops) || 0,
      opportunity_id: ctx.opportunitySource === "trigger" ? ctx.opportunity?.id || null : null,
      claimed_at: startedAt,
      is_test: false,
      created_at: startedAt,
    });
  } catch (err) {
    if (err?.code === 6 || /already exists/i.test(err?.message || "")) return null; // duplicate delivery
    throw err;
  }
  await db
    .collection("Automation")
    .doc(automation.id)
    .update({ enrolled_total: FieldValue.increment(1), enrolled_active: FieldValue.increment(1) })
    .catch(() => null);

  let startId = null;
  try {
    startId = engine.compileProgram(engine.getSteps(automation)).startId;
  } catch {
    /* advance() reports the compile error in the run log */
  }
  if (!startId) {
    return finish(runRef, automation, [{ index: 0, kind: "info", status: "skipped", message: "This workflow has no steps.", at: startedAt }], "skipped");
  }
  return advance({
    runRef, steps: [], startId, automation, ctx: { ...ctx, workflow: {} }, subAccount, runId,
    triggerType: event.type, triggerPayload: event.payload, recordId: event.recordId || null, recordCollection: event.collection || null,
    hops: Number(event.hops) || 0,
  });
}

/**
 * Manual enrolment ("Add to workflow" from the Conversations bulk bar). Bypasses trigger matching - the person chose
 * the workflow - but keeps every other rule: the contact must belong to the workflow's sub-account, and
 * enrollmentBlocked() still refuses a contact that is already running / waiting in it (or has run before when
 * re-entry is off). Returns the run status, or null when the contact was skipped.
 */
async function manualEnroll(automation, contact, subAccount, { batchId, by = "" } = {}) {
  if (!automation || !contact || contact.sub_account_id !== automation.sub_account_id) return null;
  const event = {
    subAccountId: automation.sub_account_id,
    contactId: contact.id,
    collection: "Contact",
    type: "manual_bulk_enroll",
    payload: { batch_id: batchId || null, added_by: by || null, source: "conversations_bulk" },
  };
  const ctx = { contact: { ...contact }, opportunity: null, appointment: null };
  return enroll(automation, event, ctx, `${batchId || "manual"}_${contact.id}_${automation.id}`, subAccount, { id: null });
}

/**
 * A contact replying (SMS / WhatsApp):
 *  - wakes runs parked in a "Wait for reply" step (they continue within a minute, with
 *    workflow.last_wait_result = "replied");
 *  - removes runs of workflows with "Stop on response" - but only when that workflow has
 *    actually sent the contact an SMS, i.e. the contact is answering the workflow.
 */
async function handleReply(event) {
  if (event.type !== engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED || !event.contactId) return;
  const waiting = await db
    .collection("AutomationRun")
    .where("sub_account_id", "==", event.subAccountId)
    .where("contact_id", "==", event.contactId)
    .where("status", "==", "waiting")
    .get();
  for (const doc of waiting.docs) {
    const run = doc.data();
    if (run.wait_for_reply) {
      const steps = [...(run.steps || []), { index: (run.steps || []).length, kind: "info", status: "success", message: "Contact replied - continuing.", at: new Date().toISOString() }];
      await doc.ref.update({ steps, resume_at: new Date().toISOString(), wait_for_reply: false, last_wait_result: "replied" });
      continue;
    }
    const automation = await loadDoc("Automation", run.automation_id);
    if (!automation || !automation.settings?.stop_on_response) continue;
    const sentTypes = event.payload?.channel === "email" ? [engine.ACTION_TYPES.SEND_EMAIL] : [engine.ACTION_TYPES.SEND_SMS];
    const messaged = (run.steps || []).some((s) => sentTypes.includes(s.type) && s.status === "success");
    if (!messaged) continue;
    await stopRun(doc, run, "Contact replied - removed from the workflow (Stop on response).");
  }
}

/** A click on a trigger link wakes runs parked in a "Wait for trigger link click" step for that link. */
async function handleLinkClick(event) {
  if (event.type !== engine.TRIGGER_TYPES.TRIGGER_LINK_CLICKED || !event.contactId) return;
  const waiting = await db
    .collection("AutomationRun")
    .where("sub_account_id", "==", event.subAccountId)
    .where("contact_id", "==", event.contactId)
    .where("status", "==", "waiting")
    .get();
  for (const doc of waiting.docs) {
    const run = doc.data();
    if (!run.wait_for_link || run.wait_for_link !== event.payload?.link_id) continue;
    const steps = [...(run.steps || []), { index: (run.steps || []).length, kind: "info", status: "success", message: "Contact clicked the link - continuing.", at: new Date().toISOString() }];
    await doc.ref.update({ steps, resume_at: new Date().toISOString(), wait_for_link: null, last_wait_result: "clicked" });
  }
}

/**
 * Entry point used by the Firestore triggers. `eventId` is the Cloud
 * Event id (stable across redeliveries). `onlyAutomationId` restricts
 * matching to one workflow (used by the inbound-webhook endpoint).
 */
async function processEvents(events, eventId, { onlyAutomationId = null } = {}) {
  if (!Array.isArray(events) || !events.length) return [];
  const automationsBySub = new Map();
  const subAccounts = new Map();
  const results = [];

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const subId = event.subAccountId;
    if (!subId) continue;

    await handleReply(event).catch((err) => console.warn("[automation] reply handling failed:", err?.message));
    await handleLinkClick(event).catch((err) => console.warn("[automation] link click handling failed:", err?.message));

    if (!automationsBySub.has(subId)) {
      const snap = await db
        .collection("Automation")
        .where("sub_account_id", "==", subId)
        .where("status", "==", "active")
        .get();
      automationsBySub.set(subId, snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((a) => !a.deleted_at));
    }
    // A workflow is never re-triggered by its own write: deals carry the writing workflow (event.sourceAutomationId,
    // see engine.detectDealEvents); a deal it created only for that creating write (later edits by people count);
    // tasks / messages it made (Activity.automation_id).
    const madeBy = event.sourceAutomationId
      || (event.collection === "Deal"
        ? (event.type === engine.TRIGGER_TYPES.OPPORTUNITY_CREATED ? event.record?.created_by_automation_id : null)
        : event.record?.automation_id)
      || null;
    const candidates = automationsBySub
      .get(subId)
      .filter((a) => a.sub_account_id === subId && (!onlyAutomationId || a.id === onlyAutomationId) && a.id !== madeBy);
    if (!candidates.length) continue;

    const ctx = await withOpportunity(await buildContext(event), subId, candidates);
    // Legacy workflows keep their workflow-level conditions.
    const matching = candidates
      .map((a) => ({ automation: a, trigger: engine.findMatchingTrigger(a, event, ctx) }))
      .filter((m) => m.trigger && engine.evaluateConditions(m.automation.conditions, m.automation.condition_match, ctx));
    if (!matching.length) continue;

    if (!subAccounts.has(subId)) subAccounts.set(subId, await loadDoc("SubAccount", subId));

    for (const { automation, trigger } of matching) {
      try {
        const status = await enroll(automation, event, { ...ctx }, `${eventId}_${i}_${automation.id}`, subAccounts.get(subId), trigger);
        if (status) results.push({ automationId: automation.id, type: event.type, status });
      } catch (err) {
        console.error(`[automation] workflow ${automation.id} crashed on ${event.type}:`, err);
      }
    }
  }
  return results;
}

/**
 * Wake up contacts whose Wait step has ended. Safe to run concurrently: each
 * run is claimed in a transaction first. Runs stuck in "running" (a worker
 * died mid-step) are failed after STALE_RUN_MS rather than retried, because a
 * retry could send the same message twice.
 */
const STALE_RUN_MS = 15 * 60 * 1000;

async function resumeDueRuns({ batchSize = 100 } = {}) {
  const nowIso = new Date().toISOString();
  const due = await db.collection("AutomationRun").where("status", "==", "waiting").where("resume_at", "<=", nowIso).limit(batchSize).get();
  let resumed = 0;

  for (const doc of due.docs) {
    const claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(doc.ref);
      const data = snap.data();
      if (!snap.exists || data.status !== "waiting" || !data.resume_at || data.resume_at > nowIso) return null;
      tx.update(doc.ref, { status: "running", claimed_at: nowIso });
      return data;
    });
    if (!claimed) continue;

    try {
      const automation = await loadDoc("Automation", claimed.automation_id);
      const steps = [...(claimed.steps || [])];
      if (!automation || automation.sub_account_id !== claimed.sub_account_id || automation.status !== "active" || automation.deleted_at) {
        const why = !automation ? "Workflow was deleted." : "Workflow is no longer published.";
        steps.push({ index: steps.length, kind: "info", status: "stopped", message: why, at: new Date().toISOString() });
        await doc.ref.update({ status: "stopped", steps, resume_at: null, wait_for_reply: false, current_node_id: null, finished_at: new Date().toISOString() });
        if (automation) await db.collection("Automation").doc(automation.id).update({ enrolled_active: FieldValue.increment(-1) }).catch(() => null);
        continue;
      }
      // Fresh data: the contact may have changed during the wait.
      const subAccount = await loadDoc("SubAccount", claimed.sub_account_id);
      const contact = claimed.contact_id ? await loadDoc("Contact", claimed.contact_id) : null;
      const record = claimed.record_id && claimed.record_collection ? await loadDoc(claimed.record_collection, claimed.record_id) : null;
      // A "wait for reply" that is still flagged when it wakes up ran out of time.
      const waitResult = claimed.wait_for_reply || claimed.wait_for_link ? "timeout" : claimed.last_wait_result || null;
      // The run's opportunity (fresh): the one a step created / updated, else the triggering deal.
      const oppId = claimed.opportunity_id || (claimed.record_collection === "Deal" ? claimed.record_id : null);
      let opportunity = oppId ? (record && record.id === oppId && claimed.record_collection === "Deal" ? record : await loadDoc("Deal", oppId)) : null;
      if (opportunity && opportunity.sub_account_id !== claimed.sub_account_id) opportunity = null;
      let ctx = {
        contact: contact && contact.sub_account_id === claimed.sub_account_id ? contact : null,
        opportunity,
        opportunitySource: opportunity ? "trigger" : null,
        appointment: claimed.record_collection === "Appointment" ? record : null,
        workflow: { last_wait_result: waitResult },
      };
      ctx = await withOpportunity(ctx, claimed.sub_account_id, [automation]);
      if (!ctx.contact && engine.workflowNeedsContact(automation)) {
        steps.push({ index: steps.length, kind: "info", status: "stopped", message: "Contact no longer exists.", at: new Date().toISOString() });
        await doc.ref.update({ status: "stopped", steps, resume_at: null, wait_for_reply: false, current_node_id: null, finished_at: new Date().toISOString() });
        await db.collection("Automation").doc(automation.id).update({ enrolled_active: FieldValue.increment(-1) }).catch(() => null);
        continue;
      }
      if (claimed.wait_for_reply || claimed.wait_for_link) {
        steps.push({ index: steps.length, kind: "info", status: "success", message: claimed.wait_for_link ? "No click before the timeout - continuing." : "No reply before the timeout - continuing.", at: new Date().toISOString() });
      }
      await doc.ref.update({ wait_for_reply: false, wait_for_link: null, last_wait_result: waitResult });
      // Goal event: a contact who already meets a later goal skips straight to it.
      let resumeFrom = claimed.current_node_id;
      if (resumeFrom) {
        try {
          const program = engine.compileProgram(engine.getSteps(automation));
          const goalId = engine.goalsAhead(program, resumeFrom).find((id) => id !== resumeFrom && engine.goalMet(program.nodes[id].node, ctx));
          if (goalId) {
            steps.push({ index: steps.length, node_id: goalId, kind: "info", status: "success", message: `Goal already met - skipped ahead to "${stepLabel(program.nodes[goalId].node)}".`, at: new Date().toISOString() });
            resumeFrom = goalId;
          }
        } catch { /* advance() reports compile errors */ }
      }
      if (!resumeFrom) {
        await finish(doc.ref, automation, steps, finalStatus(steps));
      } else {
        await advance({
          runRef: doc.ref, steps, startId: resumeFrom, automation, ctx, subAccount,
          runId: doc.id, triggerType: claimed.trigger_type, triggerPayload: claimed.trigger_payload,
          recordId: claimed.record_id, recordCollection: claimed.record_collection, jumps: claimed.jump_count || 0,
          hops: Number(claimed.hops) || 0,
        });
      }
      resumed++;
    } catch (err) {
      console.error(`[automation] resume of ${doc.id} crashed:`, err);
    }
  }

  // Fail runs whose worker died.
  const staleCutoff = new Date(Date.now() - STALE_RUN_MS).toISOString();
  const stale = await db.collection("AutomationRun").where("status", "==", "running").where("claimed_at", "<", staleCutoff).limit(50).get();
  for (const doc of stale.docs) {
    const data = doc.data();
    const steps = [...(data.steps || []), { index: (data.steps || []).length, kind: "error", status: "failed", message: "Run was interrupted (server restart). It was not retried to avoid duplicate messages.", at: new Date().toISOString() }];
    await doc.ref.update({ status: "failed", steps, finished_at: new Date().toISOString(), claimed_at: null });
    await db.collection("Automation").doc(data.automation_id).update({ enrolled_active: FieldValue.increment(-1) }).catch(() => null);
  }
  return { resumed, stale: stale.size };
}

/**
 * Test run from the builder: executes the workflow's steps once for a chosen
 * contact, for real (messages are actually sent), but Wait steps are skipped
 * instead of parking the contact. Returns the step log.
 */
async function runTest(automation, contact, subAccount, runId) {
  const program = engine.compileProgram(engine.getSteps(automation));
  const ctx = await withOpportunity({ contact: { ...contact }, opportunity: null, appointment: null, workflow: {} }, automation.sub_account_id, [automation]);
  const run = { automation, contact: ctx.contact, subAccount, runId, triggerType: "manual_test", triggerPayload: {}, hops: 0, opportunity: null, contextOpportunity: ctx.opportunity || null };
  const steps = [];
  let cursor = program.startId;
  let guard = 0;
  let jumps = 0;
  while (cursor && ++guard <= MAX_STEPS_PER_PASS) {
    const entry = program.nodes[cursor];
    if (!entry) break;
    const { node } = entry;
    const log = { index: steps.length, node_id: node.id, kind: node.kind, type: node.type || null, name: stepLabel(node), at: new Date().toISOString() };
    if (node.kind === engine.STEP_KINDS.WAIT) {
      steps.push({ ...log, status: "skipped", message: "Wait skipped in test run." });
      ctx.workflow = { last_wait_result: node.config?.mode === "reply" || node.config?.mode === "click" ? "timeout" : null };
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.GO_TO) {
      if (entry.brokenGoTo || ++jumps > MAX_GO_TO_JUMPS) { steps.push({ ...log, status: "failed", message: entry.brokenGoTo ? "Go To target step no longer exists." : "Go To loop limit reached." }); break; }
      steps.push({ ...log, status: "success", message: "Jumped to the target step." });
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.IF_ELSE) {
      const branchId = engine.chooseBranch(node, ctx);
      const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
      steps.push({ ...log, status: "success", message: node.split ? `A/B split: took path "${taken}".` : `Took branch "${taken}".` });
      cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
    } else {
      try {
        const message = await executeAction(node, run, ctx);
        steps.push({ ...log, status: "success", message });
        ctx.contact = { ...run.contact };
        if (run.opportunity) ctx.opportunity = run.contextOpportunity = run.opportunity;
      } catch (err) {
        steps.push({ ...log, status: "failed", message: err?.message || "Failed" });
      }
      cursor = run.endWorkflow ? null : entry.next;
    }
  }
  return steps;
}

module.exports = { computeEventWait, parseAnchorDate, runTest, stopRun, manualEnroll, processEvents, resumeDueRuns, advance, finalStatus, userCanAccessSubAccount, executeAction, isPrivateAddress, ACTIVE_STATUSES };
