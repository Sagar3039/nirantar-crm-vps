/**
 * Workflow runner - executes matched workflows against real CRM data.
 *
 * Tenant isolation (enforced here, server-side, not just in the UI):
 *   - Only Automation docs whose sub_account_id equals the event's
 *     sub_account_id are ever loaded.
 *   - The contact, email template and SMS template used by an action must
 *     all belong to that same sub-account, otherwise the step fails.
 *   - Emails are sent from the workflow owner's synchronized mailbox while that owner is still active on the
 *     sub-account; otherwise (no mailbox, owner left) through the sub-account's email service (lib/emailSender.js).
 *
 * Idempotency: each (event, workflow) pair gets a deterministic
 * AutomationRun doc id created with create(), so a redelivered Firestore
 * event can never send the same email / SMS twice. One contact is in one workflow at most once at a time
 * (per appointment / opportunity for those triggers): an AutomationLock doc taken with create() guards it.
 *
 * Reliability:
 *   - transient send failures (rate limits, provider 429 / 5xx, timeouts) park the run on the same step and retry
 *     after 1 min, 5 min, 15 min, 1 h (5 attempts in all); permanent errors fail the step;
 *   - every pass has a time budget: steps that would run past it are parked (resume_at = now) and continued by
 *     the resume worker, so a Cloud Function timeout never cuts a run in half;
 *   - finished runs get `expires_at` (Firestore TTL) and keep the last MAX_STEP_LOG log entries.
 *
 * Wake-ups: a run parked in a Wait stores `watch_events` (the CRM event types that can end it early): "wait until
 * event" steps (`wait_event`) and Goal steps further down (`goal_watch`). processEvents reads the contact's waiting
 * runs once per write (waitingRunsFor) and wakes the ones whose event happened / goal is met (handleEventWaits).
 * Newer actions live in ./actions (dispatched through actions.handlerFor) - see actions/index.js.
 */

const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const engine = require("./engine");
const netGuard = require("./netGuard");
const dealModel = require("../lib/dealModel");
const { renderTemplate, loadMergeContext, resolveAssignedUser } = require("../lib/templateRender");
const { enforceRateLimit } = require("../lib/rateLimit");
const { isPlatformAdmin, isAgencyOwner, isAdminOf, canReachSubAccount } = require("../lib/guard");
const { deliverSms } = require("../twilioMessaging");
const { resolveSendingMailbox, sendFromMailbox } = require("../mailbox");
const volume = require("../lib/volumeEmail");
const emailGuard = require("../growth/emailGuard");
const { emailFailureReason, emailSendProblem } = require("../lib/deliveryReason");
const actions = require("./actions");
const flow = require("./actions/flow");
const messaging = require("./actions/messaging");

const EMAIL_RATE_LIMIT_PER_MINUTE = 60;
const MAX_STEPS_PER_PASS = 100;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Transient failures: wait this long after attempt 1, 2, 3, 4; the 5th failure is final. */
const RETRY_BACKOFF_MS = Object.freeze([60000, 300000, 900000, 3600000]);
const RETRY_BACKOFF_LABELS = ["1 minute", "5 minutes", "15 minutes", "1 hour"];
const MAX_SEND_ATTEMPTS = 5;
/** Steps logged on a run (older entries are dropped). */
const MAX_STEP_LOG = 200;
/** Finished runs are deleted by the Firestore TTL policy on AutomationRun.expires_at after this long. */
const RUN_TTL_MS = 180 * 86400000;
/** Default time budget of one pass when the caller gives none (Firestore triggers run for up to 540 s). */
const DEFAULT_BUDGET_MS = 420000;
/** A lock whose run doc never appeared (the enrolling function died) is taken over after this long. */
const LOCK_GRACE_MS = 10 * 60000;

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

/**
 * Can this stored profile act in the sub-account (own a workflow, send as it, take an assignment)? guard's scope rules
 * (canReachSubAccount), and not a viewer THERE: the role recorded for the sub-account wins, admins of it always pass.
 */
function userCanAccessSubAccount(profile, subAccount) {
  if (!canReachSubAccount(profile, subAccount)) return false;
  if (isAdminOf(profile, subAccount.id, subAccount)) return true;
  return (profile.subaccount_access?.[subAccount.id]?.role || profile.role) !== "viewer";
}

/** Contact "Do not disturb" (Contact → DND tab) blocks workflow messages, same as manual sends. */
function isDnd(contact, channel) {
  const dnd = contact?.dnd_settings || {};
  return Boolean(dnd.all || dnd[channel]);
}

/** A step failure shown in the run log. `retryable: true` (webhook 429 / 5xx) parks the run for a later attempt. */
function failStep(message, { retryable = false } = {}) {
  const err = new Error(message);
  err.isStepFailure = true;
  err.retryable = retryable;
  throw err;
}

/**
 * A provider error (Twilio via deliverSms) marked retryable when the provider answered 429 / 5xx or "too many
 * requests" (twilioMessaging puts { status, code } in HttpsError.details). Anything else keeps the default classification.
 */
function providerError(err) {
  const d = err?.details && typeof err.details === "object" ? err.details : {};
  const status = Number(d.status ?? err?.status);
  if (status === 429 || (status >= 500 && status <= 599) || Number(d.code) === 20429) err.retryable = true;
  return err;
}

/**
 * Bookkeeping after the provider has ACCEPTED a message (the conversation entry, the recipient row). It must never fail
 * the step: a Firestore hiccup here looks retryable, and retrying the step would send the message a second time.
 * Returns false (and logs) when the write failed.
 */
async function recordAfterSend(write, what) {
  try {
    await write;
    return true;
  } catch (err) {
    console.warn(`[automation] ${what} was sent but could not be recorded:`, err?.message);
    return false;
  }
}
const NOT_RECORDED = " It could not be added to the conversation history.";

/**
 * Stamp for a contact / deal / appointment written by a workflow step: which workflow wrote it (that workflow is never
 * re-triggered by the write; other workflows are) and the hop count (the triggering event's hops + 1;
 * engine.MAX_AUTOMATION_HOPS ends ping-pong chains). Test runs stamp the hop limit, so they never trigger workflows.
 */
function workflowStamp(run, extra = {}) {
  return {
    automation_meta: {
      last_run_id: run.runId, write_id: crypto.randomUUID(), automation_id: run.automation.id,
      hops: run.isTest ? engine.MAX_AUTOMATION_HOPS : (Number(run.hops) || 0) + 1, updated_at: new Date().toISOString(),
      ...(run.isTest ? { test: true } : {}), ...extra,
    },
  };
}
const dealStamp = workflowStamp;

/** Append one entry to a run's step log (index keeps counting after old entries were trimmed). */
function logStep(steps, entry) {
  const last = steps[steps.length - 1];
  const index = last && Number.isFinite(Number(last.index)) ? Number(last.index) + 1 : steps.length;
  const item = { index, at: new Date().toISOString(), ...entry };
  item.index = index;
  steps.push(item);
  return item;
}

/** What is stored: the most recent MAX_STEP_LOG entries. */
function trimSteps(steps) {
  return steps.length > MAX_STEP_LOG ? steps.slice(-MAX_STEP_LOG) : steps;
}

/** Firestore TTL deletes the finished run after RUN_TTL_MS (expires_at must be a Timestamp, hence a Date). */
function ttlDate(from = Date.now()) {
  return new Date(from + RUN_TTL_MS);
}

/** Per-workflow counters. Never fails the run, but a failure is logged (not swallowed). */
async function bumpStats(automationId, increments = {}, extra = {}) {
  if (!automationId) return;
  const patch = { ...extra };
  for (const [k, n] of Object.entries(increments)) if (n) patch[k] = FieldValue.increment(n);
  if (!Object.keys(patch).length) return;
  try {
    await db.collection("Automation").doc(automationId).update(patch);
  } catch (err) {
    console.warn(`[automation] stats not updated for ${automationId} (${Object.keys(patch).join(", ")}):`, err?.message);
  }
}

/**
 * Counters a finished run adds to (sign = -1 undoes them, for a manual retry): completed_count (success / partial /
 * skipped), failed_count (failed, and partial = at least one step failed), stopped_count (removed early).
 */
function finishCounters(status, sign = 1) {
  if (status === "stopped") return { stopped_count: sign };
  if (status === "failed") return { failed_count: sign };
  if (status === "partial") return { completed_count: sign, failed_count: sign };
  return { completed_count: sign };
}

const alreadyExists = (err) => err?.code === 6 || err?.code === "already-exists" || /already exists/i.test(err?.message || "");

// ---- Enrollment lock -----------------------------------------------------------------
// AutomationLock/{automationId}_{contactId}[_{recordId}] (server-only, no rules = denied to browsers) holds the run
// that currently has this contact (or this contact's appointment / opportunity) in the workflow.

function lockIdFor(automationId, contactId, recordId = null) {
  if (!automationId || !contactId) return null;
  return [automationId, contactId, recordId].filter(Boolean).map(String).join("_");
}

/** Take the lock for `runId`. A lock held by a run that already ended (or that never got created) is taken over. */
async function acquireLock(lockId, { runId, automationId, contactId, recordId = null, subAccountId }) {
  if (!lockId) return true;
  const ref = db.collection("AutomationLock").doc(lockId);
  const data = { run_id: runId, automation_id: automationId, contact_id: contactId, record_id: recordId || null, sub_account_id: subAccountId, created_at: new Date().toISOString() };
  try {
    await ref.create(data);
    return true;
  } catch (err) {
    if (!alreadyExists(err)) throw err;
  }
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) { tx.set(ref, data); return true; }
    const holder = snap.data() || {};
    if (holder.run_id === runId) return true;
    const runSnap = holder.run_id ? await tx.get(db.collection("AutomationRun").doc(String(holder.run_id))) : null;
    if (runSnap?.exists && ACTIVE_STATUSES.has(runSnap.data().status)) return false;
    if (!runSnap?.exists && Date.now() - Date.parse(holder.created_at || 0) < LOCK_GRACE_MS) return false; // being enrolled right now
    tx.set(ref, data);
    return true;
  });
}

/** Release the lock when the run that holds it ends. Never throws. */
async function releaseLock(runId, lockId) {
  if (!lockId || !runId) return;
  try {
    const ref = db.collection("AutomationLock").doc(lockId);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.data().run_id === runId) tx.delete(ref);
    });
  } catch (err) {
    console.warn(`[automation] lock ${lockId} not released:`, err?.message);
  }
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
 * The appointment {{appointment.*}} tags describe: the one that triggered the run, else the contact's next upcoming
 * (else latest) appointment. Adds `calendar_name`. Cached on the run.
 */
async function appointmentMergeFor(run, texts) {
  const wanted = (texts || []).some((t) => /\{\{\s*appointment\./i.test(String(t ?? "")));
  if (!wanted) return null;
  if (run.mergeAppointment === undefined) {
    let appt = null;
    try {
      const fromTrigger = run.recordCollection === "Appointment" && run.recordId ? { appointment: await loadDoc("Appointment", run.recordId) } : {};
      appt = await anchorAppointment(run, fromTrigger, Date.now());
    } catch (err) {
      console.warn(`[automation] ${run.runId}: appointment for merge tags not loaded:`, err?.message);
    }
    if (appt && appt.sub_account_id && appt.sub_account_id !== run.automation.sub_account_id) appt = null;
    if (appt && !appt.calendar_title && !appt.calendar_name && appt.booking_calendar_id) {
      const cal = await loadDoc("BookingCalendar", appt.booking_calendar_id).catch(() => null);
      if (cal && cal.sub_account_id === run.automation.sub_account_id) appt = { ...appt, calendar_name: cal.name || "" };
    }
    run.mergeAppointment = appt;
  }
  return run.mergeAppointment;
}

/**
 * Merge context for the run's contact (shared renderer: contact + custom fields, custom values, location,
 * assigned user, trigger links, opportunity, appointment, trigger payload, AI output). Sub-account data is cached on
 * the run, so a workflow loads it once per pass.
 */
async function mergeContextFor(run, texts) {
  if (!run.mergeAccount) run.mergeAccount = {};
  if (!run.mergeUsers) run.mergeUsers = new Map();
  return loadMergeContext({
    subAccountId: run.automation.sub_account_id, subAccount: run.subAccount, contact: run.contact,
    texts, account: run.mergeAccount, userCache: run.mergeUsers, opportunity: await opportunityMergeFor(run, texts),
    appointment: await appointmentMergeFor(run, texts), trigger: run.triggerPayload || {}, ai: { output: run.aiOutput || "" },
  });
}

/** Render one text for the run's contact. */
async function renderFor(run, text) {
  const value = String(text ?? "");
  if (!value.includes("{{")) return value;
  return renderTemplate(value, await mergeContextFor(run, [value]));
}

// ---- Actions ---------------------------------------------------------------

/** Step settings that mean "through the sub-account's email service, not a mailbox" ("sendgrid" is the old name). */
const SERVICE_TRANSPORTS = new Set(["sendgrid", "ses", "service"]);

/**
 * Who sends a workflow's email: the owner's synchronized mailbox while the owner is still active on the sub-account
 * (and has one), otherwise the sub-account's email service.
 * Returns { owner, ownerOk, mailbox, service } - `service` = resolveSender() of lib/emailSender.js (loaded when needed).
 */
async function resolveWorkflowSender(run, { transport = null, mailboxProvider = null, needDefaults = true } = {}) {
  const { automation, subAccount } = run;
  const owner = automation.owner_uid ? await loadDoc("Users", automation.owner_uid) : null;
  const ownerOk = userCanAccessSubAccount(owner, subAccount);
  let mailbox = null;
  if (ownerOk && !SERVICE_TRANSPORTS.has(transport)) {
    try {
      mailbox = await resolveSendingMailbox(automation.owner_uid, mailboxProvider || null);
    } catch (err) {
      if (!mailboxProvider) throw err;
      mailbox = null; // the chosen Gmail / Outlook is no longer connected: use the sub-account's sender instead
    }
  }
  // Only the sender's name is wanted when a mailbox carries the email: not knowing it must not stop the email.
  const service = needDefaults || !mailbox
    ? await volume.resolveSender(automation.sub_account_id, { subAccount }).catch((err) => {
      if (!mailbox) throw err;
      return null;
    })
    : null;
  return { owner, ownerOk, mailbox, service };
}

/** Why a workflow cannot send email at all (no owner mailbox, and the sub-account's email service cannot send). */
function noSenderMessage(sender) {
  const problem = String(sender.service?.problem || "Email isn't set up for this account yet.").trim();
  if (sender.ownerOk) {
    return `${sender.owner?.email || "The workflow owner"} has no synchronized mailbox, and the sub-account's email service cannot send: ${problem} Connect Gmail or Outlook in Settings → Email Synchronization, or set up email in Settings → Email Services.`;
  }
  const who = sender.owner?.email ? ` (${sender.owner.email})` : "";
  return `The workflow owner${who} is no longer an active member of this sub-account, and the sub-account's email service cannot send: ${problem} Transfer the workflow to an active team member (workflow settings → Owner), or set up email in Settings → Email Services.`;
}

/** The step error of an email the service did not take: plain words, retried later when it was only too fast or busy. */
function emailStepError(err) {
  const step = new Error(`Email not sent: ${emailFailureReason(err).replace(/\.$/, "")}.`);
  step.isStepFailure = true;
  step.retryable = emailSendProblem(err).kind === "throttle" || engine.isRetryableError({ ...err, message: err?.message, isStepFailure: false });
  return step;
}

/**
 * A step that is tried again: did the email of an earlier attempt go out after all? (its answer got lost, but the email
 * service reported it as accepted, which turns its recipient row into "sent" - growth/emailEvents.js)
 */
async function alreadySent(run) {
  if (run.isTest || (Number(run.currentAttempt) || 1) < 2) return false;
  const snap = await db.collection("CampaignRecipient").where("automation_run_id", "==", run.runId).where("step_id", "==", run.currentNodeId || null).limit(20).get();
  const last = snap.docs.map((d) => d.data()).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0];
  return Boolean(last && last.interrupted === false && last.accepted_at && last.status === "sent");
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const textToHtml = (text) => `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${escHtml(text).replace(/\r?\n/g, "<br/>")}</div>`;

/** Subject + body of a workflow email template for the run's contact: { subject, body (text), html (html templates) }. */
async function renderWorkflowEmail(run, template) {
  const ctx = await mergeContextFor(run, [template.subject, template.body]);
  const subject = renderTemplate(template.subject, ctx).replace(/[\r\n]+/g, " ").trim() || template.name || "(no subject)";
  if (template.body_format === "html") {
    // Block-builder templates store email HTML; merge tags are escaped inside it (same as campaigns).
    const { renderHtml, htmlToText } = require("../marketing");
    const html = renderHtml(template.body, ctx);
    return { subject, body: htmlToText(html), html };
  }
  return { subject, body: renderTemplate(template.body, ctx), html: null };
}

/**
 * Send email: a saved template or the email written in the step (inline composer), with Media Storage attachments.
 * See actions/messaging.js for the content options.
 */
async function actionSendEmail(cfg, run) {
  const { automation, contact, runId } = run;
  const content = await messaging.resolveEmailContent(cfg, run, H);
  if (content.error) failStep(content.error);
  const template = content.template || {};
  const to = String(contact.email || "").trim();
  if (isDnd(contact, "email")) failStep("Contact has Do Not Disturb enabled for email - not sent.");
  if (!EMAIL_REGEX.test(to)) failStep("Contact has no valid email address.");

  // From name / address: the step's own, else the sub-account's configured sender, else the agency default.
  const cfgFromName = String(cfg.from_name || template.from_name || "").trim();
  const cfgFromEmail = String(cfg.from_email || template.from_email || "").trim().toLowerCase();
  // Transport: the owner's synchronized mailbox; without one (or when the owner left), the sub-account's sender.
  const sender = await resolveWorkflowSender(run, { transport: cfg.transport || null, mailboxProvider: cfg.mailbox_provider || null, needDefaults: !cfgFromName });
  const { owner, ownerOk, mailbox, service } = sender;
  if (!mailbox && !service?.ready) failStep(noSenderMessage(sender));
  if (!mailbox && (await alreadySent(run))) return `Email to ${to} was already sent by the previous attempt.`;

  await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);
  // A locked account sends nothing (the platform sender also checks the wallet in sendEmailInternal).
  try { await require("../billing/hooks").checkNotLocked(automation.sub_account_id); } catch (err) { failStep(err.message || "Sending is paused for this account."); }

  const { subject, body, html: templateHtml } = content;
  const attachments = await messaging.loadEmailAttachments(content.files || [], H);
  const fromName = cfgFromName || service?.fromName || (ownerOk ? displayName(owner) : "") || "Automation";

  // Same instrumentation as campaigns: a recipient row (open pixel, tracked links, unsubscribe link) so
  // {{unsubscribe_link}} is never sent literally and opens / clicks fire the Email opened / clicked triggers.
  const { instrumentEmail, unsubscribeHeaders, newToken } = require("../tracking");
  const recipientRef = db.collection("CampaignRecipient").doc();
  const unsubToken = newToken();
  const tracked = instrumentEmail({ html: templateHtml || textToHtml(body), text: body, recipientId: recipientRef.id, unsubToken });
  const headers = unsubscribeHeaders(unsubToken);
  const nowIso = new Date().toISOString();
  await recipientRef.set({
    campaign_id: null, parent_collection: "Automation", automation_id: automation.id, automation_run_id: runId, step_id: run.currentNodeId || null,
    sub_account_id: automation.sub_account_id, contact_id: contact.id, channel: "email", email: to, unsub_token: unsubToken,
    status: "pending", links: tracked.links, subject, email_account: mailbox ? null : service.account || null,
    opened: false, clicked: false, delivered: false, bounced: false, unsubscribed: false, spam_reported: false, open_count: 0, click_count: 0,
    created_at: nowIso,
  });

  let result;
  try {
    if (mailbox) {
      result = await sendFromMailbox(mailbox, { to, subject, html: tracked.html, text: tracked.text, fromName, headers, ...(attachments.length ? { attachments } : {}) });
    } else {
      try {
        const sent = await require("../email").sendEmailInternal({
          to, subject, text: tracked.text, html: tracked.html, subAccountId: automation.sub_account_id,
          from: cfgFromEmail || undefined, senderName: fromName, headers, ...(attachments.length ? { attachments } : {}),
          category: "workflow", tags: { recipient_id: recipientRef.id },
          disableTracking: true, // the CRM's own pixel and links are the one source of opens and clicks
        });
        result = { ...sent, provider: sent.provider || service.provider || null };
      } catch (err) {
        // Plain words (email.js userMessage when the sending account itself can't send), not the service's raw answer.
        const step = emailStepError(err);
        step.uncertain = Boolean(emailSendProblem(err).uncertain);
        throw step;
      }
    }
  } catch (err) {
    await recipientRef.update({ status: "failed", interrupted: Boolean(err?.uncertain), error: String(err?.message || "Send failed").slice(0, 500) }).catch(() => null);
    // The contact's conversation shows the email as not delivered, with the reason - once, on the attempt that gives up
    // (a step that will be retried records nothing yet).
    const final = run.isTest || !engine.isRetryableError(err) || (Number(run.currentAttempt) || 1) >= MAX_SEND_ATTEMPTS;
    if (final) {
      await db.collection("Activity").add({
        type: "email", title: subject, description: body, contact_id: contact.id, contact_name: contactName(contact),
        sub_account_id: automation.sub_account_id, owner_name: fromName, sender_name: fromName,
        sender_id: ownerOk ? automation.owner_uid : null, status: "failed",
        error: String(err?.message || "The email couldn't be sent.").replace(/^Email not sent:\s*/, "").slice(0, 300),
        direction: "outbound", automated: true, automation_id: automation.id, automation_name: automation.name || "",
        automation_run_id: runId, campaign_recipient_id: recipientRef.id, created_date: new Date().toISOString(),
      }).catch((e) => console.warn(`[automation] failed email not recorded for ${contact.id}:`, e?.message));
    }
    throw err;
  }
  await recipientRef.update({
    status: "sent", provider: result.provider || null, provider_message_id: result.id || null, sent_at: new Date().toISOString(),
    ...(mailbox ? { delivered: true } : {}), // a mailbox reports nothing back; an email service says when it arrived
  }).catch((err) => console.warn(`[automation] recipient ${recipientRef.id} not updated:`, err?.message));
  if (!mailbox && service.account === "platform") await emailGuard.count(automation.sub_account_id, { sent: 1 });

  const recorded = await recordAfterSend(db.collection("Activity").add({
    type: "email",
    title: subject,
    description: body,
    contact_id: contact.id,
    contact_name: contactName(contact),
    sub_account_id: automation.sub_account_id,
    owner_email: ownerOk ? owner.email || "" : "",
    owner_name: fromName,
    sender_id: ownerOk ? automation.owner_uid : null,
    sender_name: fromName,
    sender_email: ownerOk ? owner.email || "" : result.from || "",
    from_email: result.from || null,
    email_provider: result.provider || null,
    ...(mailbox ? {} : { email_account: service.account || null, ...(result.id ? { provider_message_id: String(result.id) } : {}) }),
    status: "sent",
    direction: "outbound",
    automated: true, // sent by a workflow, not typed by a person: it must not mark the customer's message as read
    template_id: content.templateId || null,
    ...(content.files?.length ? { attachments: content.files.map(({ url, name, content_type, size }) => ({ url, name, content_type, size })) } : {}),
    automation_id: automation.id,
    automation_name: automation.name || "",
    automation_run_id: runId,
    campaign_recipient_id: recipientRef.id,
    created_date: nowIso,
  }), `Workflow email to ${contact.id}`);

  return `Email "${subject}" sent to ${to} from ${result.from}${mailbox ? "" : ownerOk ? "" : " (the sub-account's sender: the workflow owner is no longer on the team)"}.${recorded ? "" : NOT_RECORDED}`;
}

/** Send SMS: a saved snippet / SMS template or the message written in the step, optional MMS media and sender number. */
async function actionSendSms(cfg, run) {
  const { automation, contact, runId } = run;
  const content = await messaging.resolveTextMessage(cfg, run, H, { channel: "sms" });
  if (content.error) failStep(content.error);
  const phone = String(contact.phone || "").trim();
  if (isDnd(contact, "sms")) failStep("Contact has Do Not Disturb enabled for SMS - not sent.");
  if (phone.replace(/\D/g, "").length < 7) failStep("Contact has no valid phone number.");
  const { message } = content;

  // A saved sender number that was later unassigned falls back to the sub-account's default number.
  let sent;
  try {
    sent = await deliverSms(automation.sub_account_id, {
      to: phone,
      from: cfg.from || undefined,
      message,
      ...(content.mediaUrls.length ? { mediaUrls: content.mediaUrls } : {}),
      fallbackFrom: true,
      // "Default number" in the step: the number this contact last talked with, else the sub-account default.
      contactId: contact.id,
    });
  } catch (err) {
    throw providerError(err);
  }
  const { sid, formattedTo, isWhatsApp } = sent;

  const label = `Automation: ${automation.name || "Workflow"}`;
  const recorded = await recordAfterSend(db.collection("Activity").add({
    type: isWhatsApp ? "whatsapp" : "sms",
    title: `${content.mediaUrls.length ? "MMS" : "SMS"} Sent to ${formattedTo.replace("whatsapp:", "")}`,
    description: message,
    ...(content.files.length ? { attachments: content.files.map(({ url, name, content_type, size }) => ({ url, name, content_type, size })) } : {}),
    contact_id: contact.id,
    contact_name: contactName(contact),
    sub_account_id: automation.sub_account_id,
    owner_email: "",
    owner_name: label,
    sender_id: automation.owner_uid || null,
    sender_name: label,
    sender_email: "",
    status: sent.queued ? "queued" : "sent", // updated by smsStatusCallback / msg91Webhook; queued = promotional MSG91 SMS waiting for 10:00 IST
    provider_sid: sid,
    direction: "outbound",
    to_number: formattedTo,
    ...(sent.formattedFrom ? { from_number: sent.formattedFrom } : {}),
    ...(sent.provider === "msg91" ? { provider: "msg91", dlt_template_id: sent.dlt?.template_id || null } : {}),
    ...(sent.queued ? { queued_until: sent.send_after || null } : {}),
    automated: true, // sent by a workflow, not typed by a person: it must not mark the customer's message as read
    template_id: content.templateId || null,
    automation_id: automation.id,
    automation_name: automation.name || "",
    automation_run_id: runId,
    created_date: new Date().toISOString(),
  }), `Workflow SMS to ${contact.id}`);

  return `${sent.queued ? `SMS to ${formattedTo} queued: ${sent.notice || "promotional SMS waits for 10:00 IST."}` : `SMS sent to ${formattedTo}.`}${recorded ? "" : NOT_RECORDED}`;
}

// ---- Send social / chat message (website chat, Facebook Messenger, Instagram DMs) ----------

/** The contact field that says the contact can be reached on a chat channel (conversations/channels.js contract). */
const CHAT_CHANNEL_FIELD = Object.freeze({ live_chat: "chat_session_id", facebook: "facebook_psid", instagram: "instagram_igsid" });
const CHAT_CHANNEL_NAME = Object.freeze({ live_chat: "website chat", facebook: "Facebook", instagram: "Instagram" });
const CHAT_MESSAGE_LIMIT = 2000;
/** HttpsError codes from a channel module that retrying cannot fix (no chat session, page not connected, Meta's 24-hour rule...). */
const PERMANENT_CHANNEL_CODES = new Set(["failed-precondition", "not-found", "invalid-argument", "permission-denied", "out-of-range", "unauthenticated", "already-exists", "unimplemented"]);
/** Indirection so tests can stub the send; loaded lazily (the inbox callable module is not needed to run other steps). */
const channelDeps = {
  deliverOutbound: (...a) => require("../conversations/channels").deliverOutbound(...a),
};

/**
 * The channel a "Send social / chat message" step uses: { channel, how } or { error }.
 *   config.channel "live_chat" | "facebook" | "instagram": that channel;
 *   "auto" (default): the channel the contact last wrote on - the triggering message when the workflow started from
 *   "Customer replied" on one of these channels, else their newest inbound website chat / Facebook / Instagram
 *   message - else the first channel they have an id for.
 */
async function resolveChatChannel(cfg, run) {
  const want = String(cfg.channel || "auto");
  const c = run.contact;
  if (want !== "auto") {
    if (!engine.CHAT_CHANNELS.includes(want)) return { error: "Choose website chat, Facebook, Instagram or Automatic." };
    if (!c?.[CHAT_CHANNEL_FIELD[want]]) {
      return { error: `The contact hasn't messaged you on ${CHAT_CHANNEL_NAME[want]}, so there is no conversation to send to.` };
    }
    return { channel: want, how: "" };
  }
  const p = run.triggerPayload || {};
  if (run.triggerType === engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED && engine.CHAT_CHANNELS.includes(p.channel)) {
    return { channel: p.channel, how: " (the channel they wrote on)" };
  }
  // Equality filters only (served by single-field indexes); the type / newest pick happens here.
  const snap = await db.collection("Activity")
    .where("contact_id", "==", c.id)
    .where("sub_account_id", "==", run.automation.sub_account_id)
    .where("direction", "==", "inbound")
    .get();
  let latest = null;
  for (const d of snap.docs) {
    const a = d.data();
    if (!engine.CHAT_CHANNELS.includes(a.type)) continue;
    if (!latest || String(a.created_date || "") > String(latest.created_date || "")) latest = a;
  }
  if (latest) return { channel: latest.type, how: " (the contact's latest channel)" };
  const known = engine.CHAT_CHANNELS.find((ch) => c?.[CHAT_CHANNEL_FIELD[ch]]);
  if (known) return { channel: known, how: "" };
  return { error: "The contact hasn't messaged you on website chat, Facebook or Instagram, so there is no conversation to send to." };
}

/** The step's text for the run's contact: { text } or { error }. */
async function chatMessageText(cfg, run) {
  const text = (await renderFor(run, cfg.text ?? cfg.body ?? "")).trim();
  if (!text) return { error: "The message is empty - write it in the step." };
  if (text.length > CHAT_MESSAGE_LIMIT) return { error: `The message is ${text.length} characters long after filling in merge tags - the limit is 2,000.` };
  return { text };
}

/**
 * Send social / chat message: config { channel: "auto" | "live_chat" | "facebook" | "instagram", text (merge tags) }.
 * Sent and recorded exactly like an inbox reply (conversations/channels.deliverOutbound), marked automated so it never
 * marks the customer's message read. A channel that can't reach the contact is a permanent step failure with the
 * channel's own explanation; provider hiccups (unavailable, 429 / 5xx) are retried like SMS.
 */
async function actionSendChannelMessage(cfg, run) {
  const { automation, contact, runId } = run;
  const picked = await resolveChatChannel(cfg, run);
  if (picked.error) failStep(picked.error);
  const { channel } = picked;
  const name = CHAT_CHANNEL_NAME[channel];
  if (isDnd(contact, channel)) failStep(`Contact has Do Not Disturb enabled for ${name} - not sent.`);
  const content = await chatMessageText(cfg, run);
  if (content.error) failStep(content.error);

  const label = `Automation: ${automation.name || "Workflow"}`;
  try {
    await channelDeps.deliverOutbound({
      accountId: automation.sub_account_id,
      contactId: contact.id,
      channel,
      text: content.text,
      attachments: [],
      sender: { uid: null, email: "", name: run.subAccount?.name || "" },
      extra: {
        automated: true, // sent by a workflow, not typed by a person: it must not mark the customer's message as read
        owner_name: label, sender_id: automation.owner_uid || null, sender_name: label, sender_email: "",
        automation_id: automation.id, automation_name: automation.name || "", automation_run_id: runId,
      },
    });
  } catch (err) {
    if (err?.isStepFailure) throw err;
    const code = String(err?.code || "").replace(/^functions\//, "");
    const msg = String(err?.message || "").trim() || `The ${name} message could not be sent.`;
    if (PERMANENT_CHANNEL_CODES.has(code)) failStep(msg);
    const step = new Error(msg);
    step.isStepFailure = true;
    const d = err?.details && typeof err.details === "object" ? err.details : {};
    step.retryable = engine.isRetryableError({ code, status: d.status ?? err?.status, message: msg });
    throw step;
  }
  return `${name === "website chat" ? "Website chat" : name} message sent${picked.how}.`;
}

/** Dry run of Send social / chat message (nothing is sent). */
async function previewSendChannelMessage(cfg, run) {
  const picked = await resolveChatChannel(cfg, run);
  if (picked.error) return { outcome: "would_fail", detail: picked.error };
  const name = CHAT_CHANNEL_NAME[picked.channel];
  if (isDnd(run.contact, picked.channel)) return { outcome: "would_fail", detail: `Contact has Do Not Disturb enabled for ${name} - it would not be sent.` };
  const content = await chatMessageText(cfg, run);
  if (content.error) return { outcome: "would_fail", detail: content.error };
  const short = content.text.length > 160 ? `${content.text.slice(0, 157)}...` : content.text;
  return { outcome: "would_run", detail: `Would send a ${name} message${picked.how}: "${short}"`, preview: { channel: picked.channel, message: content.text } };
}

async function actionTag(cfg, run, add) {
  const tag = String(cfg.tag || "").trim();
  if (!tag) failStep("No tag configured.");
  const { changed, tags } = engine.applyTagChange(run.contact.tags, tag, add);
  if (!changed) return add ? `Contact already has tag "${tag}".` : `Contact did not have tag "${tag}".`;
  await db.collection("Contact").doc(run.contact.id).update({ tags, ...workflowStamp(run) });
  run.contact.tags = tags;
  return add ? `Tag "${tag}" added.` : `Tag "${tag}" removed.`;
}

// Update contact field, Create task, Webhook, Assign to user and Internal notification live in ./actions
// (actions/contact.js, tasks.js, webhooks.js) and are dispatched through actions.handlerFor().

/** Kept for callers / tests: the full private-range check lives in netGuard (IPv4 + IPv6, mapped / NAT64 / 6to4). */
const { isPrivateAddress } = netGuard;

// ---- CRM actions: notes, assignment, opportunities, appointments, DND -------

const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "completed", "cancelled", "no_show"];
const DND_CHANNELS = ["all", "sms", "email", "calls", "inbound", "whatsapp", "live_chat", "facebook", "instagram"];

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

/** A team member (uid, email or name) who is active and can work in the run's sub-account: the Users profile, else null. */
async function activeTeamMember(value, run) {
  const v = String(value || "").trim();
  if (!v) return null;
  if (!run.mergeUsers) run.mergeUsers = new Map();
  const user = await resolveAssignedUser({ assigned_to: v }, run.automation.sub_account_id, { cache: run.mergeUsers }).catch(() => null);
  return user && userCanAccessSubAccount(user, run.subAccount) ? user : null;
}

/** Remove assigned user (Assign to user - one member or round-robin - is in actions/contact.js). */
async function actionRemoveAssignedUser(cfg, run) {
  if (!String(run.contact.assigned_to || "")) return "Contact was not assigned.";
  await db.collection("Contact").doc(run.contact.id).update({ assigned_to: "", ...workflowStamp(run) });
  run.contact.assigned_to = "";
  run.assignedAliases = [];
  return "Assigned user removed.";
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

/**
 * The appointment an Update appointment status step changes. which: "auto" (default) = the triggering appointment,
 * else the contact's appointment with the latest start; "next" = the contact's next upcoming (not cancelled) one.
 */
async function stepAppointment(cfg, run) {
  const { automation, contact } = run;
  if (cfg.which !== "next" && run.recordCollection === "Appointment" && run.recordId) {
    const appt = await loadDoc("Appointment", run.recordId);
    if (appt) return appt;
  }
  const snap = await db.collection("Appointment").where("sub_account_id", "==", automation.sub_account_id).where("contact_id", "==", contact.id).get();
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (cfg.which === "next") {
    const now = Date.now();
    return list.filter((a) => Date.parse(a.start_time || "") >= now && !CANCELLED_STATUSES.has(String(a.status || "").toLowerCase()))
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))[0] || null;
  }
  return list.sort((a, b) => String(b.start_time || "").localeCompare(String(a.start_time || "")))[0] || null;
}

async function actionUpdateAppointmentStatus(cfg, run) {
  const { automation } = run;
  const status = String(cfg.status || "");
  if (!APPOINTMENT_STATUSES.includes(status)) failStep("Choose an appointment status.");
  const appt = await stepAppointment(cfg, run);
  if (!appt || appt.sub_account_id !== automation.sub_account_id) failStep(cfg.which === "next" ? "This contact has no upcoming appointment to update." : "This contact has no appointment to update.");
  if (appt.status === status) return `Appointment already "${status}".`;
  // Stamped like contact / deal writes: other workflows' appointment triggers fire, this one's don't (no ping-pong).
  await db.collection("Appointment").doc(appt.id).update({ status, updated_at: new Date().toISOString(), ...workflowStamp(run) });
  return `Appointment "${appt.title || appt.id}" set to "${status}".`;
}

async function actionSetDnd(cfg, run) {
  const channel = String(cfg.channel || "");
  if (!DND_CHANNELS.includes(channel)) failStep("Choose a DND channel.");
  const enabled = cfg.enabled !== false && cfg.enabled !== "off";
  const current = run.contact.dnd_settings || {};
  if (Boolean(current[channel]) === enabled) return `DND "${channel}" already ${enabled ? "on" : "off"}.`;
  const next = { ...current, [channel]: enabled };
  await db.collection("Contact").doc(run.contact.id).update({ dnd_settings: next, ...workflowStamp(run) });
  run.contact.dnd_settings = next;
  return `DND "${channel}" turned ${enabled ? "on" : "off"}.`;
}

async function actionAddToWorkflow(cfg, run) {
  const target = await loadDoc("Automation", cfg.workflow_id);
  if (!target || target.sub_account_id !== run.automation.sub_account_id) failStep("Target workflow not found in this sub-account.");
  if (target.id === run.automation.id) failStep("A workflow cannot add a contact to itself.");
  if (target.status !== "active" || target.deleted_at) failStep(`"${target.name || "Workflow"}" is not published.`);
  // A test run never enrolls the contact for real anywhere else.
  if (run.isTest) return `Test run: would add the contact to "${target.name || "workflow"}" (not enrolled during a test).`;
  // Loop guard: workflows adding each other in a circle stop after MAX_AUTOMATION_HOPS.
  const hops = (Number(run.hops) || 0) + 1;
  if (hops >= engine.MAX_AUTOMATION_HOPS) failStep(`Not added to "${target.name || "workflow"}": ${hops} workflows in a row added this contact (loop guard).`);
  const event = {
    subAccountId: target.sub_account_id, contactId: run.contact.id, collection: "Contact", type: "added_from_workflow", hops, sourceAutomationId: run.automation.id,
    payload: { from_workflow_id: run.automation.id, from_workflow_name: run.automation.name || "" },
  };
  const ctx = { contact: { ...run.contact }, opportunity: null, appointment: null };
  const status = await enroll(target, event, ctx, `${run.runId}_add_${target.id}`, run.subAccount, { id: null }, { viaAction: true, deadline: run.deadline || null });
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
    if (run.isTest) { removed++; continue; } // a test run only reports what it would do
    if (await stopRun(doc, data, "Removed by another workflow's \"Remove from workflow\" step.")) removed++;
  }
  if (run.isTest) return removed ? `Test run: would remove the contact from ${removed} workflow${removed > 1 ? "s" : ""} (nothing changed during a test).` : "Contact was not waiting in the selected workflow(s).";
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

/** The sub-account's time zone (else the workflow's time-window zone), or null. */
function accountTimeZone(run) {
  return [run.subAccount?.timezone, run.automation?.settings?.time_window?.timezone].find((tz) => engine.validTimeZone(tz)) || null;
}

/** Output targets the formatter may write: a contact custom field or one of the updatable standard fields. */
function formatterTarget(field) {
  const f = String(field || "");
  return actions.contact.writableField(f) ? f : null;
}

async function actionFormatter(cfg, run) {
  const { contact } = run;
  // The shared renderer covers {{custom_fields.<id>}} / {{contact.custom_fields.<id>}} (the formatter's main input).
  const input = await renderFor(run, cfg.input);
  const operand = await renderFor(run, cfg.operand);
  // Dates ("now", date + N days) are calendar dates in the sub-account's time zone.
  const timeZone = accountTimeZone(run);
  const out = engine.applyFormatter(cfg.operation, input, operand, { decimals: cfg.decimals, replacement: await renderFor(run, cfg.replacement), timeZone });
  if (!out.ok) failStep(`Formatter: ${out.error}`);
  const target = formatterTarget(cfg.output_field);
  if (!target) failStep("Formatter: choose where to save the result (a custom field or an updatable contact field).");
  const checked = actions.contact.checkFieldValue(target, out.value);
  if (checked.error) failStep(`Formatter: ${checked.error}`);
  if (checked.value !== out.value) out.value = checked.value;
  await db.collection("Contact").doc(contact.id).update({ [target]: out.value, ...workflowStamp(run) });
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
  const met = (run.reachedGoalId && run.reachedGoalId === run.currentNodeId) || engine.goalMet({ config: cfg }, { ...ctx, contact: run.contact });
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
/**
 * Variant and subject for a contact added to a campaign after its A/B test ended. growth/abTest.pickWinner stores the
 * winner as "A" / "B"; this compared against "b", so a B win still sent subject A (while recording variant "B").
 */
function abWinnerSend(campaign) {
  const ab = campaign?.ab_test?.enabled && campaign?.ab_test?.winner ? campaign.ab_test : null;
  if (!ab) return { variant: null, subjectOverride: undefined };
  const variant = String(ab.winner).toUpperCase() === "B" ? "B" : "A";
  return { variant, subjectOverride: variant === "B" ? ab.subject_b : undefined };
}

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
  // Sent as the owner while they are on the team; otherwise as the sub-account (its own sender, no owner mailbox).
  const owner = automation.owner_uid ? await loadDoc("Users", automation.owner_uid) : null;
  const ownerOk = userCanAccessSubAccount(owner, subAccount);
  const fallbackName = ownerOk ? "" : (await volume.resolveSender(automation.sub_account_id, { subAccount }).catch(() => null))?.fromName || subAccount?.name || "Automation";
  const sender = ownerOk ? { uid: automation.owner_uid, email: owner.email || "", name: displayName(owner) } : { uid: null, email: "", name: fallbackName };
  if (channel === "email") {
    await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);
    const block = await marketing.emailBlock({ campaign, accountId: automation.sub_account_id, sender });
    if (block.kind) failStep(`"${name}" was not sent: ${block.message}`);
  }
  const { variant, subjectOverride } = abWinnerSend(campaign);
  const ref = db.collection("CampaignRecipient").doc(marketing.recipientIdFor(campaign.id, contact.id));
  const sent = await marketing.sendRecipient({
    ref, campaign, contact, channel, accountId: automation.sub_account_id,
    sender,
    variant, subjectOverride,
  });
  if (sent.duplicate) return `Contact already received "${name}".`;
  if (sent.throttled) throw Object.assign(new Error(`"${name}" was not sent: ${sent.reason}`), { retryable: true });
  if (!sent.ok) failStep(`"${name}" could not be sent to this contact: ${sent.reason || "see the campaign's recipient errors."}`);
  if (sent.account === "platform") await emailGuard.count(automation.sub_account_id, { sent: 1 });
  await db.collection("Campaign").doc(campaign.id).update({
    sent_count: FieldValue.increment(1), total_recipients: FieldValue.increment(1),
    ...(sent.delivered ? { delivered_count: FieldValue.increment(1) } : {}),
  }).catch((err) => console.warn(`[automation] campaign ${campaign.id} counters not updated:`, err?.message));
  return `"${name}" sent to the contact.`;
}

/** The fields of a run that ended early (stopped / failed outside advance()). */
function endedPatch(steps, status) {
  return {
    status, steps: trimSteps(steps), resume_at: null, wait_for_reply: false, wait_for_link: null, current_node_id: null, wait_node_id: null,
    claimed_at: null, retry: null, retry_mode: null, queued: false, wait_anchor: null, wait_anchor_appointment_id: null,
    ...flow.CLEARED_WATCH, finished_at: new Date().toISOString(), expires_at: ttlDate(),
  };
}

/**
 * Stop a WAITING run (manual removal, stop-on-response, Remove-from-workflow, cancelled appointment). Done in a
 * transaction that re-checks the status, so a run that a worker just woke up is never stopped (and counted) twice.
 * Returns true when this call stopped it.
 */
async function stopRun(doc, data, message) {
  const ref = doc?.ref || doc;
  const stopped = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const cur = snap.data();
    if (cur.status !== "waiting") return null;
    const steps = [...(cur.steps || [])];
    logStep(steps, { kind: "info", status: "stopped", message });
    tx.update(ref, endedPatch(steps, "stopped"));
    return cur;
  });
  if (!stopped) return false;
  await bumpStats(stopped.automation_id, { enrolled_active: -1, stopped_count: 1 });
  await releaseLock(ref.id, stopped.lock_id);
  return true;
}

/** Wake a waiting run now (reply / link click), if it is still waiting for that. Transactional, like stopRun. */
async function wakeRun(ref, stillWaiting, message, patch) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const cur = snap.data();
    if (cur.status !== "waiting" || !stillWaiting(cur)) return false;
    const steps = [...(cur.steps || [])];
    logStep(steps, { kind: "info", status: "success", message });
    tx.update(ref, { ...patch, steps: trimSteps(steps), resume_at: new Date().toISOString() });
    return true;
  });
}

/**
 * Helpers handed to the action handlers in ./actions (separate files; this avoids a require cycle). Function
 * declarations are hoisted, so the object is complete before any action runs.
 */
const H = {
  db, engine, netGuard, failStep, providerError, workflowStamp, renderFor, mergeContextFor, renderWorkflowEmail, isDnd, loadDoc,
  contactName, memberName, displayName, teamMember, activeTeamMember, resolveOwnerChoice, resolveWorkflowSender, noSenderMessage,
  userCanAccessSubAccount, isAgencyOwner, isPlatformAdmin, enforceRateLimit, accountTimeZone, assigneeAliases, sendSimpleEmail,
  recordAfterSend, NOT_RECORDED,
  sendFromMailbox: (...a) => sendFromMailbox(...a),
  EMAIL_REGEX, EMAIL_RATE_LIMIT_PER_MINUTE,
};

/**
 * A plain email from the workflow (one-time codes): the owner's mailbox while the owner is on the team, else the
 * sub-account's email service (never with click tracking). Returns { from, provider, id }.
 */
async function sendSimpleEmail(run, { to, subject, text, category = "workflow" }) {
  const { automation } = run;
  const sender = await resolveWorkflowSender(run, { needDefaults: false });
  if (!sender.mailbox && !sender.service?.ready) failStep(noSenderMessage(sender));
  await enforceRateLimit("email", automation.sub_account_id, EMAIL_RATE_LIMIT_PER_MINUTE);
  const fromName = sender.mailbox ? displayName(sender.owner) : sender.service.fromName || "Automation";
  if (sender.mailbox) {
    const r = await sendFromMailbox(sender.mailbox, { to, subject, text, fromName });
    return { from: r.from || null, provider: r.provider || null };
  }
  try {
    const r = await require("../email").sendEmailInternal({ to, subject, text, subAccountId: automation.sub_account_id, senderName: fromName, category, disableTracking: true });
    return { from: r.from || null, provider: r.provider || sender.service.provider || null, id: r.id || null, account: sender.service.account || null };
  } catch (err) {
    throw emailStepError(err);
  }
}

async function executeAction(action, run, ctx = {}) {
  if (!run.contact && !engine.CONTACTLESS_ACTIONS.has(action?.type)) failStep("This event has no linked contact.");
  const cfg = action?.config || {};
  const handler = actions.handlerFor(action?.type);
  if (handler) return handler.run(cfg, run, H, ctx, action);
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
    case engine.ACTION_TYPES.SEND_CHANNEL_MESSAGE:
      return actionSendChannelMessage(cfg, run);
    case engine.ACTION_TYPES.ADD_TAG:
      return actionTag(cfg, run, true);
    case engine.ACTION_TYPES.REMOVE_TAG:
      return actionTag(cfg, run, false);
    case engine.ACTION_TYPES.ADD_NOTE:
      return actionAddNote(cfg, run);
    case engine.ACTION_TYPES.REMOVE_ASSIGNED_USER:
      return actionRemoveAssignedUser(cfg, run);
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
// amount, unit, if_cancelled: "stop" (default) | "continue" }: continue `amount unit` before / after the appointment's
// start time or the contact's date field. A time that has already passed (or a missing appointment / empty date)
// continues immediately. Appointment waits remember their appointment (run.wait_anchor): when it is rescheduled the
// wait moves with it, when it is cancelled / deleted the contact leaves the workflow (or continues, if_cancelled).

const EVENT_WAIT_MAX_MS = 365 * 86400000;
const CANCELLED_STATUSES = new Set(["cancelled", "canceled"]);

function validTimeZone(tz) {
  return engine.validTimeZone(tz);
}

/** A contact date value -> epoch ms. Date-only values ("2026-03-14") mean midnight in the account's time zone. */
function parseAnchorDate(value, timeZone) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "object" && typeof value.toDate === "function") return value.toDate().getTime(); // Firestore Timestamp
  const s = String(value).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const [y, m, d] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    return validTimeZone(timeZone) ? engine.zonedTimeToUtc(y, m, d, 0, 0, timeZone) : Date.UTC(y, m - 1, d);
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** The appointment a relative wait counts from: the triggering one, else the contact's next (or latest) appointment. */
async function anchorAppointment(run, ctx, now) {
  const fromTrigger = ctx?.appointment || (run.recordCollection === "Appointment" && run.recordId ? await loadDoc("Appointment", run.recordId) : null);
  if (fromTrigger && fromTrigger.start_time && (!fromTrigger.sub_account_id || fromTrigger.sub_account_id === run.automation.sub_account_id)) {
    return { ...fromTrigger, id: fromTrigger.id || (run.recordCollection === "Appointment" ? run.recordId : null) };
  }
  if (!run.contact?.id) return null;
  const snap = await db.collection("Appointment").where("sub_account_id", "==", run.automation.sub_account_id).where("contact_id", "==", run.contact.id).get();
  const list = (snap.docs || []).map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => a.start_time && Number.isFinite(Date.parse(a.start_time)) && !CANCELLED_STATUSES.has(a.status));
  const upcoming = list.filter((a) => Date.parse(a.start_time) >= now).sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
  if (upcoming.length) return upcoming[0];
  return list.sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))[0] || null;
}

/** When an appointment-relative wait ends for this appointment (epoch ms), or null. */
function appointmentWaitTarget(appt, { direction, amount, unit }) {
  const start = Date.parse(appt?.start_time || "");
  const unitMs = engine.WAIT_UNITS[unit];
  if (!Number.isFinite(start) || !unitMs) return null;
  return start + (direction === "after" ? 1 : -1) * (Number(amount) || 0) * unitMs;
}

/**
 * When does an "event_time" wait end? Returns { resumeAt, label, direction, appointment? } (resumeAt ISO, in the
 * future) or { continueNow: message }. Throws on a bad configuration.
 */
async function computeEventWait(config, run, ctx, now = Date.now()) {
  const unitMs = engine.WAIT_UNITS[config?.unit];
  const amount = Number(config?.amount ?? 0);
  if (!unitMs || !Number.isFinite(amount) || amount < 0) throw new Error("Wait step needs an amount (0 or more) and a unit.");
  const direction = config?.direction === "after" ? "after" : "before";
  // Date-only values count from midnight in the SUB-ACCOUNT's time zone (as the builder says), not the time window's -
  // which may be another zone (workflows deployed from a snapshot have a UTC window).
  const timeZone = accountTimeZone(run);

  let anchorMs = null;
  let label;
  let appointment = null;
  if (config?.anchor === "contact_field") {
    const field = String(config.field || "");
    if (!field) throw new Error("Wait step needs a contact date field.");
    const value = field.startsWith("custom_fields.") ? run.contact?.custom_fields?.[field.slice("custom_fields.".length)] : run.contact?.[field];
    anchorMs = parseAnchorDate(value, timeZone);
    label = `the contact's ${field.replace("custom_fields.", "custom field ")}`;
    if (anchorMs === null) return { continueNow: `The contact has no date in ${label.replace("the contact's ", "")} - continuing.` };
  } else {
    appointment = await anchorAppointment(run, ctx, now);
    if (!appointment) return { continueNow: "The contact has no appointment to wait for - continuing." };
    anchorMs = Date.parse(appointment.start_time);
    label = `the appointment start (${appointment.start_time})`;
  }
  const target = anchorMs + (direction === "after" ? 1 : -1) * amount * unitMs;
  if (target <= now) return { continueNow: `The time ${amount} ${config.unit} ${direction} ${label} has already passed - continuing.` };
  return { resumeAt: new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString(), label, direction, appointment };
}

/**
 * A run waiting relative to an appointment wakes up: is the wait really over? Returns
 *   { action: "continue", message? } | { action: "repark", resumeAt, message? } | { action: "stop", message }.
 */
async function recheckAppointmentAnchor(claimed, now = Date.now()) {
  const anchor = claimed.wait_anchor;
  if (!anchor || anchor.type !== "appointment" || !anchor.appointment_id) return { action: "continue" };
  const appt = await loadDoc("Appointment", anchor.appointment_id);
  const gone = !appt || appt.sub_account_id !== claimed.sub_account_id;
  if (gone || CANCELLED_STATUSES.has(String(appt.status || "").toLowerCase())) {
    const what = gone ? "was deleted" : "was cancelled";
    if (anchor.if_cancelled === "continue") return { action: "continue", message: `The appointment ${what} - continuing.` };
    return { action: "stop", message: `The appointment ${what} - removed from the workflow.` };
  }
  const target = appointmentWaitTarget(appt, anchor);
  if (target === null) return { action: "continue" };
  const moved = anchor.target && new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString() !== anchor.target;
  if (target > now + 30000) {
    const resumeAt = new Date(Math.min(target, now + EVENT_WAIT_MAX_MS)).toISOString();
    return { action: "repark", resumeAt, message: moved ? `The appointment moved to ${appt.start_time} - now waiting until ${resumeAt}.` : null };
  }
  return { action: "continue", message: moved ? `The appointment moved to ${appt.start_time} - that time has passed, continuing.` : null };
}

/**
 * Called by the Appointment watcher: when an appointment is rescheduled, cancelled or deleted, runs whose wait is
 * anchored to it wake up now so the resume worker re-checks them (re-park at the new time, or stop). Returns the count.
 */
async function retargetAppointmentWaits(appointmentId, before, after) {
  if (!appointmentId || !before) return 0;
  const changed = !after || String(before.start_time || "") !== String(after.start_time || "") || String(before.status || "") !== String(after.status || "");
  if (!changed) return 0;
  const snap = await db.collection("AutomationRun").where("wait_anchor_appointment_id", "==", appointmentId).where("status", "==", "waiting").get();
  let n = 0;
  for (const doc of snap.docs) {
    const woke = await db.runTransaction(async (tx) => {
      const cur = await tx.get(doc.ref);
      if (!cur.exists || cur.data().status !== "waiting" || cur.data().wait_anchor_appointment_id !== appointmentId) return false;
      tx.update(doc.ref, { resume_at: new Date().toISOString() });
      return true;
    }).catch((err) => { console.warn(`[automation] could not re-check ${doc.id}:`, err?.message); return false; });
    if (woke) n++;
  }
  return n;
}

// ---- Orchestration ---------------------------------------------------------
//
// One AutomationRun doc = one contact's enrollment in one workflow. It holds
// the position (current_node_id), the wake-up time while the contact sits in
// a Wait step (resume_at) and the per-step log. Statuses:
//   running  -> a worker is executing steps right now
//   waiting  -> parked until resume_at (Wait step, time window, retry of a failed send, queued, time budget)
//   success | partial | failed | skipped -> finished
//   stopped  -> removed early (contact replied, workflow was unpublished, appointment cancelled, ...)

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

/** Every way the contact's assignee may be written (uid, email, name) - see engine.resolveField("contact.assigned_to"). */
function assigneeAliases(raw, user) {
  const names = user ? [user.id, user.email, memberName(user), user.full_name, user.name, user.display_name] : [];
  return Array.from(new Set([raw, ...names].map((v) => String(v || "").trim()).filter(Boolean)));
}

const READS_ASSIGNEE = /contact\.assigned_to/;

/** For workflows whose filters / conditions read contact.assigned_to: resolve the assignee once (uid OR legacy email / name). */
async function withAssignee(ctx, subAccountId, automations) {
  const raw = String(ctx.contact?.assigned_to || "").trim();
  if (!raw) return ctx;
  const reads = automations.some((a) => READS_ASSIGNEE.test(JSON.stringify([a?.conditions, engine.getSteps(a), ...engine.getTriggers(a).map((t) => t.conditions)])));
  if (!reads) return ctx;
  const user = await resolveAssignedUser({ assigned_to: raw }, subAccountId).catch(() => null);
  return { ...ctx, assignedAliases: assigneeAliases(raw, user) };
}

/**
 * Data some conditions need, loaded only when a workflow reads it (engine.usesWorkflowMembership / usesAppointment):
 *   ctx.timeZone          the sub-account's time zone (date conditions compare calendar days there; else UTC)
 *   ctx.activeWorkflowIds the workflows the contact is in right now ("Is in workflow")
 *   ctx.appointment       for non-appointment triggers: the contact's next upcoming (else latest) appointment
 * Mutates and returns ctx; anything already set is kept.
 */
async function withConditionData(ctx, subAccountId, automations, subAccount = null) {
  if (!ctx) return ctx;
  const list = (automations || []).filter(Boolean);
  if (!ctx.timeZone) {
    const tz = [subAccount?.timezone, ...list.map((a) => a?.settings?.time_window?.timezone)].find((z) => engine.validTimeZone(z));
    if (tz) ctx.timeZone = tz;
  }
  const contactId = ctx.contact?.id;
  if (contactId && !Array.isArray(ctx.activeWorkflowIds) && typeof engine.usesWorkflowMembership === "function" && list.some(engine.usesWorkflowMembership)) {
    const ids = new Set();
    for (const status of ["running", "waiting"]) {
      const snap = await db.collection("AutomationRun").where("sub_account_id", "==", subAccountId).where("contact_id", "==", contactId).where("status", "==", status).get()
        .catch((err) => { console.warn("[automation] workflow membership not loaded:", err?.message); return { docs: [] }; });
      for (const d of snap.docs) if (!d.data().is_test && d.data().automation_id) ids.add(d.data().automation_id);
    }
    ctx.activeWorkflowIds = [...ids];
  }
  if (contactId && !ctx.appointment && typeof engine.usesAppointment === "function" && list.some(engine.usesAppointment)) {
    ctx.appointment = await anchorAppointment({ automation: { sub_account_id: subAccountId }, contact: { id: contactId } }, {}, Date.now())
      .catch((err) => { console.warn("[automation] appointment for conditions not loaded:", err?.message); return null; });
  }
  return ctx;
}

/** success / partial / failed / skipped from the log. A failed step that a manual retry later fixed does not count. */
function finalStatus(steps) {
  const real = steps.filter((s) => (s.status === "success" || s.status === "failed") && !s.superseded);
  if (!real.length) return "skipped";
  const ok = real.filter((s) => s.status === "success").length;
  return ok === real.length ? "success" : ok === 0 ? "failed" : "partial";
}

function stepLabel(node) {
  return node.name || (node.kind === engine.STEP_KINDS.ACTION ? node.type : node.kind);
}

/** A "wait until event" that is already satisfied when the contact arrives: a message, else null. */
function eventAlreadyHappened(we, ctx) {
  if (we.event === "condition" && we.conditions.length && engine.evaluateConditions(we.conditions, we.match, ctx)) return "The conditions are already true";
  if (we.event === "tag_added" && we.tag && engine.normalizeTags(ctx.contact?.tags).some((t) => t.toLowerCase() === we.tag.toLowerCase())) return `The contact already has the tag "${we.tag}"`;
  return null;
}

const compileErrorMessage = (err) => `This workflow can't run: ${err?.message || "its steps are invalid"} Open it in the builder and fix the steps, then publish it again.`;

/** A step that parks the contact and lets them continue with whatever follows it (Wait, Drip). */
function isHoldingNode(entry) {
  const node = entry?.node;
  return Boolean(node) && (node.kind === engine.STEP_KINDS.WAIT || (node.kind === engine.STEP_KINDS.ACTION && node.type === actions.EXTRA_ACTION_TYPES.DRIP));
}

/**
 * Where a waiting run continues. A run parked in a Wait / Drip (wait_node_id) continues with the step that follows that
 * Wait NOW, so editing a running workflow behaves like HighLevel: a step deleted right after the Wait no longer ends
 * every waiting contact's enrollment, and a step inserted right after it is not skipped. Runs parked anywhere else
 * (time window, retry, time budget, queued start) continue at current_node_id. Runs parked before wait_node_id was
 * stored fall back to the Wait in their log, but only when their stored next step no longer exists.
 */
function resumePoint(program, data) {
  const cur = data?.current_node_id || null;
  if (!program || !data) return cur;
  if (data.wait_node_id) {
    const entry = program.nodes[data.wait_node_id];
    return isHoldingNode(entry) ? entry.next : cur;
  }
  if (!cur || program.nodes[cur]) return cur;
  const log = Array.isArray(data.steps) ? data.steps : [];
  for (let i = log.length - 1; i >= 0; i--) {
    if (!log[i]?.node_id) continue;
    const entry = program.nodes[log[i].node_id];
    return log[i].status === "waiting" && isHoldingNode(entry) ? entry.next : cur;
  }
  return cur;
}

/**
 * Execute steps from `startId` until the workflow ends or a Wait step / the time window / a retry / the time budget
 * parks the contact. The position is persisted after every step so a crash never repeats an already-delivered
 * email / SMS.
 *   deadline   - epoch ms: no new step starts after it (the run is parked with resume_at = now instead)
 *   retry      - { node_id, attempts } of a send being retried
 *   singleStep - a manual "Retry" of a failed step: run just that step, then finish
 */
async function advance({
  runRef, steps, startId, automation, ctx, subAccount, runId, triggerType, triggerPayload, recordId, recordCollection,
  jumps = 0, hops = 0, deadline = null, lockId = null, retry = null, singleStep = false, isTest = false, reachedGoalId = null,
}) {
  const end = (status) => finish(runRef, automation, steps, status, { lockId });
  let program;
  try {
    program = engine.compileProgram(engine.getSteps(automation));
  } catch (err) {
    logStep(steps, { node_id: null, kind: "error", status: "failed", message: compileErrorMessage(err) });
    return end("failed");
  }

  await withConditionData(ctx, automation.sub_account_id, [automation], subAccount);
  const run = {
    automation, contact: ctx.contact ? { ...ctx.contact } : null, subAccount, runId, triggerType, triggerPayload, recordId, recordCollection, hops,
    deadline, jumps, isTest,
    // The opportunity the run is about (steps change it) vs. the contact's latest one (read-only context).
    opportunity: ctx.opportunitySource === "latest" ? null : ctx.opportunity || null,
    contextOpportunity: ctx.opportunity || null,
    aiOutput: ctx.workflow?.ai_output || "", // {{ai.output}}: the text the last AI step wrote (kept across waits)
    reachedGoalId, // a goal step the contact was sent to because its event happened while they waited
  };
  const save = (patch) => runRef.update(patch.steps ? { ...patch, steps: trimSteps(patch.steps) } : patch);
  const timeWindow = automation.settings?.time_window;
  let pendingRetry = retry && retry.node_id ? retry : null;
  let cursor = startId;
  let guard = 0;

  while (cursor) {
    if (++guard > MAX_STEPS_PER_PASS) {
      logStep(steps, { node_id: cursor, kind: "error", status: "failed", message: "Step limit reached - workflow stopped." });
      return end("failed");
    }
    const entry = program.nodes[cursor];
    if (!entry) {
      // The step was deleted while this contact was waiting.
      logStep(steps, { node_id: cursor, kind: "info", status: "skipped", message: "The next step no longer exists in this workflow; enrollment ended." });
      break;
    }
    const { node } = entry;
    const log = { node_id: node.id, kind: node.kind, type: node.type || null, name: stepLabel(node) };

    // Time budget: never start a step the function may not finish - the resume worker continues right away.
    if (deadline && Date.now() >= deadline) {
      await save({
        status: "waiting", steps, current_node_id: node.id, wait_node_id: null, resume_at: new Date().toISOString(), claimed_at: null,
        wait_for_reply: false, wait_for_link: null, jump_count: jumps, retry: pendingRetry, last_wait_result: ctx.workflow?.last_wait_result || null,
      });
      return "waiting";
    }

    // Business hours: hold the contact before any action until the window opens.
    if (node.kind === engine.STEP_KINDS.ACTION && engine.windowActive(timeWindow) && !engine.inTimeWindow(timeWindow)) {
      const resumeAt = engine.nextWindowOpen(timeWindow);
      const last = steps[steps.length - 1];
      if (!(last && last.node_id === node.id && last.status === "waiting")) {
        logStep(steps, { ...log, status: "waiting", message: `Outside the time window (${timeWindow.timezone}); continues ${resumeAt}.` });
      }
      await save({ status: "waiting", steps, current_node_id: node.id, wait_node_id: null, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, jump_count: jumps, retry: pendingRetry, last_wait_result: ctx.workflow?.last_wait_result || null });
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
        logStep(steps, { ...log, status: out.error ? "failed" : "success", message: out.error || out.continueNow });
        cursor = entry.next;
        await save({ steps, current_node_id: cursor || null });
        continue;
      }
      // Remember the appointment: a reschedule moves the wait, a cancellation ends it (see recheckAppointmentAnchor).
      const anchor = out.appointment?.id ? {
        type: "appointment", appointment_id: out.appointment.id, direction: out.direction, amount: Number(node.config.amount) || 0,
        unit: node.config.unit, if_cancelled: node.config.if_cancelled === "continue" ? "continue" : "stop", node_id: node.id, target: out.resumeAt,
      } : null;
      logStep(steps, { ...log, status: "waiting", message: `Waiting until ${out.resumeAt} (${node.config.amount} ${node.config.unit} ${out.direction} ${out.label}).` });
      await save({
        status: "waiting", steps, current_node_id: entry.next, wait_node_id: node.id, resume_at: out.resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, jump_count: jumps,
        wait_anchor: anchor, wait_anchor_appointment_id: anchor ? anchor.appointment_id : null, ...flow.watchFields(program, entry.next),
      });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.WAIT && node.config?.mode === "time_of_day") {
      // Wait until the next HH:MM (on the chosen weekdays) in the sub-account's time zone.
      const tz = accountTimeZone(run) || "UTC";
      let resumeAt;
      try {
        resumeAt = new Date(flow.nextTimeOfDay(node.config, tz)).toISOString();
      } catch (err) {
        logStep(steps, { ...log, status: "failed", message: err.message });
        cursor = entry.next;
        await save({ steps, current_node_id: cursor || null });
        continue;
      }
      logStep(steps, { ...log, status: "waiting", message: `Waiting until ${resumeAt} (${node.config.time} in ${tz}).` });
      await save({ status: "waiting", steps, current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, jump_count: jumps, ...flow.watchFields(program, entry.next) });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.WAIT && node.config?.mode === "event") {
      // Wait until an event (tag added, email opened / clicked, appointment booked, reply, conditions true) or the timeout.
      const we = flow.waitEventOf(node);
      let resumeAt = null;
      let problem = we ? null : "Wait: choose the event to wait for.";
      if (!problem) {
        try { resumeAt = engine.computeResumeAt({ amount: node.config.amount, unit: node.config.unit }); } catch { problem = "Wait: set how long to wait for the event (the timeout)."; }
      }
      if (problem) {
        logStep(steps, { ...log, status: "failed", message: problem });
        cursor = entry.next;
        await save({ steps, current_node_id: cursor || null });
        continue;
      }
      const already = eventAlreadyHappened(we, ctx);
      if (already) {
        ctx.workflow = { ...(ctx.workflow || {}), last_wait_result: flow.waitResultFor(we) };
        logStep(steps, { ...log, status: "success", message: `${already} - continuing.` });
        cursor = entry.next;
        await save({ steps, current_node_id: cursor || null, last_wait_result: ctx.workflow.last_wait_result });
        continue;
      }
      logStep(steps, { ...log, status: "waiting", message: `Waiting for ${flow.waitEventLabel(we)} until ${resumeAt}.` });
      await save({ status: "waiting", steps, current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, jump_count: jumps, ...flow.watchFields(program, entry.next, we) });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.WAIT) {
      const forReply = node.config?.mode === "reply";
      const forLink = node.config?.mode === "click" ? node.config.link_id || null : null;
      let resumeAt;
      try {
        resumeAt = engine.computeResumeAt(node.config);
      } catch (err) {
        logStep(steps, { ...log, status: "failed", message: err.message });
        cursor = entry.next;
        await save({ steps, current_node_id: cursor || null });
        continue;
      }
      logStep(steps, { ...log, status: "waiting", message: forReply ? `Waiting for a reply until ${resumeAt}.` : forLink ? `Waiting for a click on the trigger link until ${resumeAt}.` : `Waiting until ${resumeAt}.` });
      await save({ status: "waiting", steps, current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: forReply, wait_for_link: forLink, claimed_at: null, jump_count: jumps, ...flow.watchFields(program, entry.next) });
      return "waiting";
    }

    if (node.kind === engine.STEP_KINDS.GO_TO) {
      if (entry.brokenGoTo) {
        logStep(steps, { ...log, status: "failed", message: "Go To target step no longer exists." });
        cursor = null;
        break;
      }
      if (++jumps > MAX_GO_TO_JUMPS) {
        logStep(steps, { ...log, status: "failed", message: `Go To was used more than ${MAX_GO_TO_JUMPS} times - workflow stopped to avoid an endless loop.` });
        return end("failed");
      }
      run.jumps = jumps;
      logStep(steps, { ...log, status: "success", message: `Jumped to "${stepLabel(program.nodes[entry.next].node)}".` });
      cursor = entry.next;
      await save({ steps, current_node_id: cursor, jump_count: jumps });
      continue;
    }

    if (node.kind === engine.STEP_KINDS.IF_ELSE) {
      const branchId = engine.chooseBranch(node, ctx);
      const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
      logStep(steps, { ...log, status: "success", branch_id: branchId, message: node.split ? `A/B split: took path "${taken}".` : `Took branch "${taken}".` });
      cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
      await save({ steps, current_node_id: cursor || null });
      continue;
    }

    if (node.kind === engine.STEP_KINDS.ACTION && node.type === actions.EXTRA_ACTION_TYPES.DRIP) {
      // Drip: release contacts N at a time every X, in the order they arrive (actions/flow.js).
      let slot;
      try {
        slot = await flow.takeDripSlot(db, automation.id, node);
      } catch (err) {
        slot = { error: `Drip: ${err?.message || "could not take a place in the queue"}.` };
      }
      if (slot.error) {
        logStep(steps, { ...log, status: "failed", message: slot.error });
      } else if (slot.releaseAt <= Date.now() + 1000) {
        logStep(steps, { ...log, status: "success", message: `Released at once (batch ${slot.batch}, contact ${slot.position} of ${node.config.batch_size}).` });
      } else {
        // + position (ms): the resume worker reads due runs in resume_at order, so a batch is released in arrival order.
        const resumeAt = new Date(slot.releaseAt + slot.position).toISOString();
        logStep(steps, { ...log, status: "waiting", message: `Drip: in batch ${slot.batch} (contact ${slot.position} of ${node.config.batch_size}) - continues ${resumeAt}.` });
        await save({ status: "waiting", steps, current_node_id: entry.next, wait_node_id: node.id, resume_at: resumeAt, wait_for_reply: false, wait_for_link: null, claimed_at: null, jump_count: jumps, ...flow.watchFields(program, entry.next) });
        return "waiting";
      }
      cursor = entry.next;
      await save({ steps, current_node_id: cursor || null });
      continue;
    }

    const oppBefore = run.opportunity?.id || null;
    const aiBefore = run.aiOutput;
    run.currentNodeId = node.id;
    const attemptsBefore = pendingRetry && pendingRetry.node_id === node.id ? Number(pendingRetry.attempts) || 0 : 0;
    // Lets a send step tell its last attempt from one that will be retried (actionSendEmail records final failures).
    run.currentAttempt = attemptsBefore + 1;
    try {
      const message = await executeAction(node, run, ctx);
      if (singleStep) for (const s of steps) if (s.node_id === node.id && s.status === "failed") s.superseded = true;
      logStep(steps, { ...log, status: "success", message, ...(attemptsBefore ? { attempts: attemptsBefore + 1 } : {}) });
      if (run.contact) ctx.contact = { ...run.contact }; // later If/Else steps see tag / field changes
      if (run.assignedAliases) ctx.assignedAliases = run.assignedAliases;
    } catch (err) {
      const attempt = attemptsBefore + 1;
      const msg = err?.message || "Failed";
      if (!isTest && engine.isRetryableError(err) && attempt < MAX_SEND_ATTEMPTS) {
        // Rate limit / provider hiccup: park on this same step and try again later (1 min, 5 min, 15 min, 1 h).
        const i = Math.min(attempt - 1, RETRY_BACKOFF_MS.length - 1);
        const resumeAt = new Date(Date.now() + RETRY_BACKOFF_MS[i]).toISOString();
        console.warn(`[automation] ${automation.id} step ${node.id} (${node.type}) will be retried (attempt ${attempt}):`, msg);
        logStep(steps, { ...log, status: "retrying", attempts: attempt, retry_at: resumeAt, error: msg, message: `${msg} Trying again in ${RETRY_BACKOFF_LABELS[i]} (attempt ${attempt} of ${MAX_SEND_ATTEMPTS}).` });
        await save({ status: "waiting", steps, current_node_id: node.id, wait_node_id: null, resume_at: resumeAt, claimed_at: null, wait_for_reply: false, wait_for_link: null, jump_count: jumps, retry: { node_id: node.id, attempts: attempt } });
        return "waiting";
      }
      console.warn(`[automation] ${automation.id} step ${node.id} (${node.type}) failed:`, msg);
      logStep(steps, { ...log, status: "failed", error: msg, message: attempt > 1 ? `${msg} (gave up after ${attempt} attempts)` : msg, attempts: attempt });
    }
    pendingRetry = null;
    if (run.aiOutput !== aiBefore) {
      // An AI step wrote {{ai.output}}: later steps (and the run after a Wait) use it.
      ctx.workflow = { ...(ctx.workflow || {}), ai_output: run.aiOutput };
      await runRef.update({ ai_output: run.aiOutput }).catch((err) => console.warn(`[automation] ${runId}: ai_output not saved:`, err?.message));
    }
    if (run.opportunity !== (ctx.opportunitySource === "latest" ? null : ctx.opportunity || null)) {
      // An opportunity step created / changed / removed the run's opportunity: later steps, If / Else and merge tags
      // use the new version, and a resume after a Wait reloads it (opportunity_id).
      ctx.opportunity = run.opportunity || null;
      ctx.opportunitySource = run.opportunity ? "workflow" : null;
      run.contextOpportunity = run.opportunity || null;
      if ((run.opportunity?.id || null) !== oppBefore) await runRef.update({ opportunity_id: run.opportunity?.id || null }).catch((err) => console.warn(`[automation] ${runId}: opportunity_id not saved:`, err?.message));
    }
    if (run.goalReached) {
      run.goalReached = false;
      await runRef.update({ goal_reached_at: new Date().toISOString(), goal_node_id: node.id }).catch((err) => console.warn(`[automation] ${runId}: goal not saved:`, err?.message));
      await bumpStats(automation.id, { goal_count: 1 });
    }
    if (run.endWorkflow || singleStep) {
      cursor = null;
      await save({ steps, current_node_id: null, retry: null });
      break;
    }
    cursor = entry.next;
    await save({ steps, current_node_id: cursor || null, retry: null });
  }

  return end(finalStatus(steps));
}

async function finish(runRef, automation, steps, status, { lockId = null } = {}) {
  const finishedAt = new Date().toISOString();
  await runRef.update({
    status, steps: trimSteps(steps), current_node_id: null, wait_node_id: null, resume_at: null, claimed_at: null, wait_for_reply: false, wait_for_link: null,
    retry: null, retry_mode: null, queued: false, wait_anchor: null, wait_anchor_appointment_id: null, ...flow.CLEARED_WATCH, finished_at: finishedAt, expires_at: ttlDate(),
  });
  await bumpStats(automation.id, { run_count: 1, enrolled_active: -1, ...finishCounters(status) }, { last_run_at: finishedAt, last_run_status: status });
  await releaseLock(runRef.id, lockId);
  return status;
}

/** Appointment / opportunity triggers enroll per record: a contact's second appointment / deal gets its own run. */
function isRecordScoped(event) {
  return Boolean(event?.recordId) && (event.collection === "Appointment" || event.collection === "Deal");
}

/**
 * Re-entry rules (same as HighLevel):
 *  - a contact can never be in the same workflow twice at once - per appointment / opportunity for those triggers;
 *  - with "Allow re-entry" off, a contact who was ever enrolled is not enrolled again
 *    (appointment triggers always allow repeat entries);
 *  - workflows created before this setting existed (no value stored) keep allowing re-entry.
 * (The AutomationLock taken in enroll() closes the race between two events arriving at once; this query also covers
 * runs created before locks existed.)
 */
async function enrollmentBlocked(automation, contactId, event, recordScoped = isRecordScoped(event)) {
  if (!contactId) return false;
  const runs = db.collection("AutomationRun").where("automation_id", "==", automation.id).where("contact_id", "==", contactId);
  const sameScope = recordScoped ? runs.where("record_id", "==", event.recordId) : runs;
  for (const status of ["running", "waiting"]) {
    if (!(await sameScope.where("status", "==", status).limit(1).get()).empty) return true;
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
    current_node_id: null, resume_at: null, is_test: false, created_at: at, finished_at: at, expires_at: ttlDate(),
  }).catch(() => null); // already recorded (redelivered event)
}

/**
 * Enroll one contact into one workflow for one event and run it. Returns the status ("queued" when the run was only
 * queued for the resume worker), or null if skipped.
 *   opts.deadline - epoch ms of the caller's time budget (steps after it are continued by the resume worker)
 *   opts.queueAt  - ISO: don't run now, queue the run to start at that time (bulk enroll, birthdays)
 *   opts.source   - where a manual enrollment came from (shown in the enrollment history)
 *   opts.stats    - false: the caller updates enrolled_total / enrolled_active itself (bulk enroll)
 */
async function enroll(automation, event, ctx, runId, subAccount, trigger, opts = {}) {
  const { deadline = null, queueAt = null, source = null, stats = true } = opts || {};
  if (!ctx.contact && engine.workflowNeedsContact(automation)) {
    await recordNoContactSkip(automation, event, runId);
    return null;
  }
  const contactId = ctx.contact?.id || null;
  const recordScoped = isRecordScoped(event);
  if (await enrollmentBlocked(automation, contactId, event, recordScoped)) return null;

  let startId = null;
  let compileError = null;
  try {
    startId = engine.compileProgram(engine.getSteps(automation)).startId;
  } catch (err) {
    compileError = err;
  }

  const recordId = recordScoped ? event.recordId || null : null;
  const lockId = lockIdFor(automation.id, contactId, recordId);
  if (!(await acquireLock(lockId, { runId, automationId: automation.id, contactId, recordId, subAccountId: automation.sub_account_id }))) return null;

  const runRef = db.collection("AutomationRun").doc(runId);
  const startedAt = new Date().toISOString();
  const queued = Boolean(startId) && !compileError && (Boolean(queueAt) || Boolean(deadline && Date.now() >= deadline));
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
      status: queued ? "waiting" : "running",
      steps: [],
      current_node_id: queued ? startId : null,
      resume_at: queued ? queueAt || startedAt : null,
      queued,
      wait_for_reply: false,
      wait_for_link: null,
      last_wait_result: null,
      jump_count: 0,
      hops: Number(event.hops) || 0,
      opportunity_id: ctx.opportunitySource === "trigger" ? ctx.opportunity?.id || null : null,
      source: source || event.payload?.source || null,
      lock_id: lockId,
      claimed_at: queued ? null : startedAt,
      is_test: false,
      created_at: startedAt,
    });
  } catch (err) {
    if (alreadyExists(err)) {
      // Duplicate delivery: the run exists already. Only hand the lock back if that run has ended.
      const existing = await runRef.get().catch(() => null);
      if (!existing?.exists || !ACTIVE_STATUSES.has(existing.data().status)) await releaseLock(runId, lockId);
      return null;
    }
    await releaseLock(runId, lockId);
    throw err;
  }
  if (stats) await bumpStats(automation.id, { enrolled_total: 1, enrolled_active: 1 });

  if (compileError) {
    return finish(runRef, automation, [{ index: 0, kind: "error", status: "failed", message: compileErrorMessage(compileError), at: startedAt }], "failed", { lockId });
  }
  if (!startId) {
    return finish(runRef, automation, [{ index: 0, kind: "info", status: "skipped", message: "This workflow has no steps.", at: startedAt }], "skipped", { lockId });
  }
  if (queued) return "queued";
  return advance({
    runRef, steps: [], startId, automation, ctx: { ...ctx, workflow: {} }, subAccount, runId,
    triggerType: event.type, triggerPayload: event.payload, recordId: event.recordId || null, recordCollection: event.collection || null,
    hops: Number(event.hops) || 0, deadline, lockId,
  });
}

/**
 * Manual enrolment ("Add to workflow" from Contacts, Opportunities, an import, Conversations, the API). Bypasses
 * trigger matching - the person chose the workflow - but keeps every other rule: the contact must belong to the
 * workflow's sub-account, and a contact already running / waiting in it (or that ran before with re-entry off) is
 * skipped. `queue: true` only queues the run (the resume worker starts it within a minute).
 * Returns the run status ("queued"), or null when the contact was skipped.
 */
async function manualEnroll(automation, contact, subAccount, { batchId, by = "", source = "", queue = false, stats = true } = {}) {
  if (!automation || !contact || contact.sub_account_id !== automation.sub_account_id) return null;
  const from = String(source || "conversations_bulk").slice(0, 40);
  const event = {
    subAccountId: automation.sub_account_id,
    contactId: contact.id,
    collection: "Contact",
    type: "manual_bulk_enroll",
    payload: { batch_id: batchId || null, added_by: by || null, source: from },
  };
  const ctx = { contact: { ...contact }, opportunity: null, appointment: null };
  return enroll(automation, event, ctx, `${batchId || "manual"}_${contact.id}_${automation.id}`, subAccount, { id: null }, {
    queueAt: queue ? new Date().toISOString() : null, source: from, stats,
  });
}

/** Event types that can wake a waiting run: replies, trigger-link clicks, "wait until event" steps, live goals. */
const WAKE_EVENT_TYPES = new Set([
  engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED, engine.TRIGGER_TYPES.TRIGGER_LINK_CLICKED, engine.TRIGGER_TYPES.TAG_ADDED,
  engine.TRIGGER_TYPES.EMAIL_OPENED, engine.TRIGGER_TYPES.EMAIL_CLICKED, engine.TRIGGER_TYPES.APPOINTMENT_CREATED, engine.TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED,
  engine.TRIGGER_TYPES.CONTACT_UPDATED, engine.TRIGGER_TYPES.OPPORTUNITY_CREATED, engine.TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED,
  engine.TRIGGER_TYPES.OPPORTUNITY_STATUS_CHANGED, engine.TRIGGER_TYPES.OPPORTUNITY_CHANGED, engine.TRIGGER_TYPES.OPPORTUNITY_ASSIGNED,
  ...(Array.isArray(engine.GOAL_EVENT_TRIGGERS) ? engine.GOAL_EVENT_TRIGGERS : []), // event goals (form submitted, ...)
]);

/**
 * The contact's waiting runs: ONE query per contact for all the events of one write (cache: Map shared by
 * processEvents). Reply / link-click waits, "wait until event" steps and live goals all work from it; every wake-up is
 * re-checked in a transaction, so a snapshot that went stale meanwhile does no harm.
 */
function waitingRunsFor(event, cache = null) {
  const key = `${event.subAccountId}|${event.contactId}`;
  if (cache && cache.has(key)) return cache.get(key);
  const pending = db.collection("AutomationRun")
    .where("sub_account_id", "==", event.subAccountId)
    .where("contact_id", "==", event.contactId)
    .where("status", "==", "waiting")
    .get()
    .then((snap) => snap.docs);
  if (cache) cache.set(key, pending);
  return pending;
}

/**
 * A contact replying (SMS / WhatsApp / email / website chat / Facebook / Instagram):
 *  - wakes runs parked in a "Wait for reply" step (they continue within a minute, with
 *    workflow.last_wait_result = "replied");
 *  - removes runs of workflows with "Stop on response" - but only when that workflow has
 *    actually sent the contact a message on that channel, i.e. the contact is answering the workflow (email ->
 *    Send email; SMS / WhatsApp -> Send SMS / WhatsApp; website chat / Facebook / Instagram -> Send social / chat message).
 * A STOP / opt-out keyword is not a reply (payload.opt_out): it changes neither.
 */
async function handleReply(event, docs = null) {
  if (event.type !== engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED || !event.contactId) return;
  if (event.payload?.opt_out) return;
  for (const doc of docs || (await waitingRunsFor(event))) {
    const run = doc.data();
    if (run.wait_for_reply) {
      await wakeRun(doc.ref, (cur) => Boolean(cur.wait_for_reply), "Contact replied - continuing.", { wait_for_reply: false, last_wait_result: "replied" });
      continue;
    }
    if (run.wait_event?.event === "replied") continue; // handled by handleEventWaits
    const automation = await loadDoc("Automation", run.automation_id);
    if (!automation || !automation.settings?.stop_on_response) continue;
    const channel = event.payload?.channel;
    const sentTypes = channel === "email" ? [engine.ACTION_TYPES.SEND_EMAIL]
      : engine.CHAT_CHANNELS.includes(channel) ? [engine.ACTION_TYPES.SEND_CHANNEL_MESSAGE]
        : [engine.ACTION_TYPES.SEND_SMS, actions.EXTRA_ACTION_TYPES.SEND_WHATSAPP, actions.EXTRA_ACTION_TYPES.SEND_WHATSAPP_TEMPLATE];
    const messaged = (run.steps || []).some((s) => sentTypes.includes(s.type) && s.status === "success");
    if (!messaged) continue;
    await stopRun(doc, run, "Contact replied - removed from the workflow (Stop on response).");
  }
}

/** A click on a trigger link wakes runs parked in a "Wait for trigger link click" step for that link. */
async function handleLinkClick(event, docs = null) {
  if (event.type !== engine.TRIGGER_TYPES.TRIGGER_LINK_CLICKED || !event.contactId) return;
  const linkId = event.payload?.link_id;
  if (!linkId) return;
  for (const doc of docs || (await waitingRunsFor(event))) {
    if (doc.data().wait_for_link !== linkId) continue;
    await wakeRun(doc.ref, (cur) => cur.wait_for_link === linkId, "Contact clicked the link - continuing.", { wait_for_link: null, last_wait_result: "clicked" });
  }
}

/** Run-log text when a "wait until event" step ends because the event happened. */
function eventArrivedMessage(we, event) {
  switch (we.event) {
    case "tag_added": return `The tag "${event.payload?.tag || we.tag}" was added - continuing.`;
    case "email_opened": return "The contact opened the email - continuing.";
    case "email_clicked": return "The contact clicked a link in the email - continuing.";
    case "appointment_booked": return "An appointment was booked - continuing.";
    case "replied": return "Contact replied - continuing.";
    default: return "The conditions are now true - continuing.";
  }
}

/**
 * Runs that watch this event type (AutomationRun.watch_events, set when the run parked in a Wait):
 *  - a "wait until event" step whose event happened (conditions re-checked on fresh data) continues now;
 *  - a run with a Goal step ahead whose goal is now met is woken (goal_wake) and skips ahead to the goal - the resume
 *    worker checks the goal again and sends the contact back to the wait if it no longer holds.
 */
async function handleEventWaits(event, docs) {
  if (!event.contactId) return;
  const watching = docs.filter((d) => {
    const w = d.data().watch_events;
    return Array.isArray(w) && w.includes(event.type);
  });
  if (!watching.length) return;
  let base = null; // fresh contact (+ the event's opportunity), loaded once and only when conditions are evaluated
  let subAccount;
  const liveCtx = async (automationLike, data) => {
    if (!base) base = buildContext(event);
    if (subAccount === undefined) subAccount = await loadDoc("SubAccount", event.subAccountId).catch(() => null);
    const ctx = await withAssignee(await withOpportunity({ ...(await base) }, event.subAccountId, [automationLike]), event.subAccountId, [automationLike]);
    await withConditionData(ctx, event.subAccountId, [automationLike], subAccount);
    return { ...ctx, workflow: { last_wait_result: data.last_wait_result || null, ai_output: data.ai_output || "" } };
  };
  const automations = new Map();
  for (const doc of watching) {
    const data = doc.data();
    const we = data.wait_event;
    if (we && flow.waitEventTypes(we).includes(event.type)) {
      let hit = flow.eventMatchesWait(we, event, { automationId: data.automation_id });
      if (hit === "check") {
        const ctx = await liveCtx({ steps: [{ kind: "action", type: "goal_event", config: { conditions: we.conditions } }] }, data);
        hit = Boolean(ctx.contact) && engine.evaluateConditions(we.conditions, we.match, ctx);
      }
      if (hit) {
        const woke = await wakeRun(doc.ref, (cur) => cur.wait_event?.node_id === we.node_id, eventArrivedMessage(we, event), {
          ...flow.CLEARED_WATCH, last_wait_result: flow.waitResultFor(we),
        });
        if (woke) continue;
      }
    }
    if (!data.goal_watch || data.goal_wake || !data.current_node_id) continue;
    if (!automations.has(data.automation_id)) automations.set(data.automation_id, await loadDoc("Automation", data.automation_id));
    const automation = automations.get(data.automation_id);
    if (!automation || automation.sub_account_id !== data.sub_account_id || automation.status !== "active" || automation.deleted_at) continue;
    let program;
    try { program = engine.compileProgram(engine.getSteps(automation)); } catch { continue; }
    const from = resumePoint(program, data);
    if (!from) continue;
    const ahead = engine.goalsAhead(program, from);
    // Event goals match the event itself; condition goals are checked on fresh data (loaded only when needed).
    let goalId = ahead.find((id) => flow.goalEventType(program.nodes[id].node.config) && flow.goalReached(program.nodes[id].node, null, event)) || null;
    if (!goalId && ahead.some((id) => !flow.goalEventType(program.nodes[id].node.config))) {
      const ctx = await liveCtx(automation, data);
      if (ctx.contact) goalId = ahead.find((id) => !flow.goalEventType(program.nodes[id].node.config) && engine.goalMet(program.nodes[id].node, ctx)) || null;
    }
    if (!goalId) continue;
    const nowIso = new Date().toISOString();
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doc.ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || cur.status !== "waiting" || cur.goal_wake || !cur.goal_watch) return false;
      tx.update(doc.ref, { goal_wake: { resume_at: cur.resume_at || null, at: nowIso, goal_node_id: goalId }, resume_at: nowIso });
      return true;
    }).catch((err) => console.warn(`[automation] goal wake of ${doc.id} failed:`, err?.message));
  }
}

/**
 * Entry point used by the Firestore triggers. `eventId` is the Cloud
 * Event id (stable across redeliveries). `onlyAutomationId` restricts
 * matching to one workflow (used by the inbound-webhook endpoint).
 *   deadline - epoch ms: the time budget of the calling function (default DEFAULT_BUDGET_MS from now); work after it
 *              is queued for the resume worker instead of being cut off by the function timeout
 *   queueAt  - ISO: queue the matching runs to start at that time instead of running them now
 * One write never enrolls the same contact (or appointment / opportunity) in the same workflow twice, even when it
 * produced several matching events (e.g. two tags added).
 */
async function processEvents(events, eventId, { onlyAutomationId = null, deadline = null, queueAt = null } = {}) {
  if (!Array.isArray(events) || !events.length) return [];
  const until = deadline || Date.now() + DEFAULT_BUDGET_MS;
  const automationsBySub = new Map();
  const subAccounts = new Map();
  const results = [];
  const enrolled = new Set();
  const waitCache = new Map();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const subId = event.subAccountId;
    if (!subId) continue;

    if (event.contactId && WAKE_EVENT_TYPES.has(event.type)) {
      const docs = await waitingRunsFor(event, waitCache).catch((err) => { console.warn("[automation] waiting runs not loaded:", err?.message); return []; });
      if (docs.length) {
        await handleReply(event, docs).catch((err) => console.warn("[automation] reply handling failed:", err?.message));
        await handleLinkClick(event, docs).catch((err) => console.warn("[automation] link click handling failed:", err?.message));
        await handleEventWaits(event, docs).catch((err) => console.warn("[automation] event wait handling failed:", err?.message));
      }
    }

    if (!automationsBySub.has(subId)) {
      const snap = await db
        .collection("Automation")
        .where("sub_account_id", "==", subId)
        .where("status", "==", "active")
        .get();
      automationsBySub.set(subId, snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((a) => !a.deleted_at));
    }
    // A workflow is never re-triggered by its own write: contacts / deals / appointments carry the writing workflow
    // (event.sourceAutomationId, see engine.recordWriteSource); a deal it created only for that creating write (later
    // edits by people count); tasks / messages / email recipients it made (record.automation_id).
    const madeBy = event.sourceAutomationId
      || (event.collection === "Deal"
        ? (event.type === engine.TRIGGER_TYPES.OPPORTUNITY_CREATED ? event.record?.created_by_automation_id : null)
        : event.record?.automation_id)
      || null;
    const candidates = automationsBySub
      .get(subId)
      .filter((a) => a.sub_account_id === subId && (!onlyAutomationId || a.id === onlyAutomationId) && a.id !== madeBy);
    if (!candidates.length) continue;

    if (!subAccounts.has(subId)) subAccounts.set(subId, await loadDoc("SubAccount", subId));
    const ctx = await withConditionData(await withAssignee(await withOpportunity(await buildContext(event), subId, candidates), subId, candidates), subId, candidates, subAccounts.get(subId));
    // Legacy workflows keep their workflow-level conditions.
    const matching = candidates
      .map((a) => ({ automation: a, trigger: engine.findMatchingTrigger(a, event, ctx) }))
      .filter((m) => m.trigger && engine.evaluateConditions(m.automation.conditions, m.automation.condition_match, ctx));
    if (!matching.length) continue;

    for (const { automation, trigger } of matching) {
      const key = `${automation.id}|${event.contactId || ""}|${isRecordScoped(event) ? event.recordId : ""}`;
      if (enrolled.has(key)) continue;
      enrolled.add(key);
      try {
        const status = await enroll(automation, event, { ...ctx }, `${eventId}_${i}_${automation.id}`, subAccounts.get(subId), trigger, { deadline: until, queueAt });
        if (status) results.push({ automationId: automation.id, type: event.type, status });
      } catch (err) {
        console.error(`[automation] workflow ${automation.id} crashed on ${event.type}:`, err);
      }
    }
  }
  return results;
}

/**
 * Wake up contacts whose Wait step (or retry / queue / time-budget pause) has ended. Loops over batches until the
 * time budget is used up, with a few runs in parallel. Safe to run concurrently: each run is claimed in a transaction
 * first. Runs stuck in "running" (a worker died mid-step) are failed after STALE_RUN_MS rather than retried, because
 * a retry could send the same message twice.
 */
const STALE_RUN_MS = 15 * 60 * 1000;
const RESUME_BUDGET_MS = 480000;
const RESUME_STEP_GRACE_MS = 15000;
const RESUME_CONCURRENCY = 5;

async function runPool(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** End a run this worker has claimed (stopped / failed) outside advance(). */
async function endClaimedRun(ref, claimed, steps, status, message, kind = "info") {
  logStep(steps, { kind, status, message });
  await ref.update(endedPatch(steps, status));
  await bumpStats(claimed.automation_id, { enrolled_active: -1, ...finishCounters(status), ...(status === "failed" ? { run_count: 1 } : {}) });
  await releaseLock(ref.id, claimed.lock_id);
}

/** Claim and continue one due run. Returns true when it was resumed. */
async function resumeOne(doc, nowIso, deadline) {
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(doc.ref);
    const data = snap.data();
    if (!snap.exists || data.status !== "waiting" || !data.resume_at || data.resume_at > nowIso) return null;
    tx.update(doc.ref, { status: "running", claimed_at: new Date().toISOString() });
    return data;
  });
  if (!claimed) return false;

  try {
    const automation = await loadDoc("Automation", claimed.automation_id);
    const steps = [...(claimed.steps || [])];
    if (!automation || automation.sub_account_id !== claimed.sub_account_id || automation.status !== "active" || automation.deleted_at) {
      // Unpublished / deleted while the contact waited: the enrollment is stopped (not failed). Republishing before
      // the wait ends lets it continue - the check happens when the contact would move on.
      const why = !automation || automation.deleted_at ? "Workflow was deleted - enrollment stopped." : "Workflow is no longer published - enrollment stopped.";
      await endClaimedRun(doc.ref, claimed, steps, "stopped", why);
      return false;
    }
    // Fresh data: the contact may have changed during the wait.
    const subAccount = await loadDoc("SubAccount", claimed.sub_account_id);
    const contact = claimed.contact_id ? await loadDoc("Contact", claimed.contact_id) : null;
    const record = claimed.record_id && claimed.record_collection ? await loadDoc(claimed.record_collection, claimed.record_id) : null;
    // A "wait for reply / click / event" that is still flagged when it wakes up ran out of time.
    const waitResult = claimed.wait_for_reply || claimed.wait_for_link || claimed.wait_event ? "timeout" : claimed.last_wait_result || null;
    // The run's opportunity (fresh): the one a step created / updated, else the triggering deal.
    const oppId = claimed.opportunity_id || (claimed.record_collection === "Deal" ? claimed.record_id : null);
    let opportunity = oppId ? (record && record.id === oppId && claimed.record_collection === "Deal" ? record : await loadDoc("Deal", oppId)) : null;
    if (opportunity && opportunity.sub_account_id !== claimed.sub_account_id) opportunity = null;
    let ctx = {
      contact: contact && contact.sub_account_id === claimed.sub_account_id ? contact : null,
      opportunity,
      opportunitySource: opportunity ? "trigger" : null,
      appointment: claimed.record_collection === "Appointment" ? record : null,
      workflow: { last_wait_result: waitResult, ai_output: claimed.ai_output || "" },
    };
    ctx = await withAssignee(await withOpportunity(ctx, claimed.sub_account_id, [automation]), claimed.sub_account_id, [automation]);
    await withConditionData(ctx, claimed.sub_account_id, [automation], subAccount);
    if (!ctx.contact && engine.workflowNeedsContact(automation)) {
      await endClaimedRun(doc.ref, claimed, steps, "stopped", "Contact no longer exists.");
      return false;
    }

    let program = null;
    try { program = engine.compileProgram(engine.getSteps(automation)); } catch { /* advance() reports compile errors */ }
    const goalAhead = (from) => (program && from ? engine.goalsAhead(program, from).find((id) => id !== from && engine.goalMet(program.nodes[id].node, ctx)) || null : null);
    // The step after the Wait as the workflow stands now (it may have been edited while the contact waited).
    const nextStep = resumePoint(program, claimed);

    // Goal checked live: an event made a goal ahead true while the contact waited (handleEventWaits).
    let liveGoalId = null;
    if (claimed.goal_wake) {
      const ahead = program && nextStep ? engine.goalsAhead(program, nextStep) : [];
      // An event goal was reached by the event itself (it can't be re-checked from data); a condition goal must still hold.
      const woke = claimed.goal_wake.goal_node_id;
      if (woke && ahead.includes(woke) && flow.goalEventType(program.nodes[woke].node.config)) liveGoalId = woke;
      else liveGoalId = ahead.find((id) => !flow.goalEventType(program.nodes[id].node.config) && engine.goalMet(program.nodes[id].node, ctx)) || null;
      if (!liveGoalId) {
        // The goal no longer holds: back to the wait, until it would have ended anyway.
        await doc.ref.update({ status: "waiting", resume_at: claimed.goal_wake.resume_at || new Date().toISOString(), claimed_at: null, goal_wake: null });
        return false;
      }
    }

    if (!liveGoalId) {
      // Waiting relative to an appointment: it may have moved or been cancelled since.
      const anchorCheck = await recheckAppointmentAnchor(claimed);
      if (anchorCheck.action === "stop") {
        await endClaimedRun(doc.ref, claimed, steps, "stopped", anchorCheck.message);
        return false;
      }
      if (anchorCheck.action === "repark") {
        if (anchorCheck.message) logStep(steps, { kind: "info", status: "waiting", message: anchorCheck.message });
        await doc.ref.update({
          status: "waiting", steps: trimSteps(steps), resume_at: anchorCheck.resumeAt, claimed_at: null,
          wait_anchor: { ...claimed.wait_anchor, target: anchorCheck.resumeAt },
        });
        return false;
      }
      if (anchorCheck.message) logStep(steps, { kind: "info", status: "success", message: anchorCheck.message });
    }

    let resumeFrom = nextStep;
    let retry = claimed.retry && claimed.retry.node_id === resumeFrom ? claimed.retry : null;
    const singleStep = claimed.retry_mode === "single";
    let endNow = false;
    if (liveGoalId) {
      logStep(steps, { node_id: liveGoalId, kind: "info", status: "success", message: `Goal met while waiting - skipped ahead to "${stepLabel(program.nodes[liveGoalId].node)}".` });
      resumeFrom = liveGoalId;
      retry = null;
    } else {
      const we = claimed.wait_event || null;
      // Goal event: a contact who already meets a later goal skips straight to it.
      const goalId = resumeFrom && !singleStep ? goalAhead(resumeFrom) : null;
      if (claimed.wait_for_reply || claimed.wait_for_link) {
        logStep(steps, { kind: "info", status: "success", message: claimed.wait_for_link ? "No click before the timeout - continuing." : "No reply before the timeout - continuing." });
      } else if (we) {
        // "Wait until event" timed out: continue, jump to the chosen step, or end (a goal met meanwhile still wins).
        const target = we.on_timeout === "goto" && program?.nodes[we.timeout_step_id] ? we.timeout_step_id : null;
        const what = `${flow.timeoutText(we)} before the timeout`;
        if (goalId) logStep(steps, { kind: "info", status: "success", message: `${what}.` });
        else if (we.on_timeout === "end") { logStep(steps, { kind: "info", status: "success", message: `${what} - workflow ended.` }); endNow = true; }
        else if (target) { logStep(steps, { kind: "info", status: "success", message: `${what} - jumping to "${stepLabel(program.nodes[target].node)}".` }); resumeFrom = target; retry = null; }
        else logStep(steps, { kind: "info", status: "success", message: we.on_timeout === "goto" ? `${what} - the step to jump to no longer exists, continuing.` : `${what} - continuing.` });
      }
      if (goalId) {
        logStep(steps, { node_id: goalId, kind: "info", status: "success", message: `Goal already met - skipped ahead to "${stepLabel(program.nodes[goalId].node)}".` });
        resumeFrom = goalId;
        retry = null;
      }
    }
    await doc.ref.update({ wait_for_reply: false, wait_for_link: null, wait_node_id: null, last_wait_result: waitResult, queued: false, wait_anchor: null, wait_anchor_appointment_id: null, ...flow.CLEARED_WATCH });
    if (endNow) resumeFrom = null;
    if (!resumeFrom) {
      await finish(doc.ref, automation, steps, finalStatus(steps), { lockId: claimed.lock_id || null });
    } else {
      await advance({
        runRef: doc.ref, steps, startId: resumeFrom, automation, ctx, subAccount,
        runId: doc.id, triggerType: claimed.trigger_type, triggerPayload: claimed.trigger_payload,
        recordId: claimed.record_id, recordCollection: claimed.record_collection, jumps: claimed.jump_count || 0,
        hops: Number(claimed.hops) || 0, deadline, lockId: claimed.lock_id || null, retry, singleStep, reachedGoalId: liveGoalId,
      });
    }
    return true;
  } catch (err) {
    console.error(`[automation] resume of ${doc.id} crashed:`, err);
    return false;
  }
}

async function resumeDueRuns({ batchSize = 100, budgetMs = RESUME_BUDGET_MS, concurrency = RESUME_CONCURRENCY } = {}) {
  const startedAt = Date.now();
  const claimUntil = startedAt + budgetMs;
  const stepDeadline = claimUntil + RESUME_STEP_GRACE_MS;
  const seen = new Set();
  let resumed = 0;

  while (Date.now() < claimUntil) {
    const nowIso = new Date().toISOString();
    const due = await db.collection("AutomationRun").where("status", "==", "waiting").where("resume_at", "<=", nowIso).limit(batchSize).get();
    const fresh = due.docs.filter((d) => !seen.has(d.id));
    if (!fresh.length) break;
    for (const d of fresh) seen.add(d.id);
    await runPool(fresh, concurrency, async (doc) => {
      if (Date.now() >= claimUntil) return;
      if (await resumeOne(doc, nowIso, stepDeadline)) resumed++;
    });
    if (due.docs.length < batchSize) break; // drained
  }

  // Fail runs whose worker died.
  const staleCutoff = new Date(Date.now() - STALE_RUN_MS).toISOString();
  const stale = await db.collection("AutomationRun").where("status", "==", "running").where("claimed_at", "<", staleCutoff).limit(50).get();
  for (const doc of stale.docs) {
    const data = doc.data();
    const steps = [...(data.steps || [])];
    logStep(steps, { kind: "error", status: "failed", message: "Run was interrupted (server restart). It was not retried automatically to avoid duplicate messages - use Retry to continue." });
    // current_node_id is kept: a manual Retry continues from the step that was interrupted.
    await doc.ref.update({ status: "failed", steps: trimSteps(steps), finished_at: new Date().toISOString(), claimed_at: null, expires_at: ttlDate() });
    await bumpStats(data.automation_id, { enrolled_active: -1, failed_count: 1, run_count: 1 });
    await releaseLock(doc.id, data.lock_id);
  }
  return { resumed, stale: stale.size };
}

// ---- Test runs ---------------------------------------------------------------

/**
 * Test run from the builder: executes the workflow's steps once for a chosen
 * contact, for real (messages are actually sent), but Wait steps are skipped
 * instead of parking the contact. "Add to workflow" never enrolls the contact anywhere for real, and contact /
 * deal writes made by a test never trigger other workflows. Returns the step log.
 */
async function runTest(automation, contact, subAccount, runId) {
  const program = engine.compileProgram(engine.getSteps(automation));
  const ctx = await withAssignee(await withOpportunity({ contact: { ...contact }, opportunity: null, appointment: null, workflow: {} }, automation.sub_account_id, [automation]), automation.sub_account_id, [automation]);
  await withConditionData(ctx, automation.sub_account_id, [automation], subAccount);
  const run = { automation, contact: ctx.contact, subAccount, runId, triggerType: "manual_test", triggerPayload: {}, hops: 0, isTest: true, jumps: 0, opportunity: null, contextOpportunity: ctx.opportunity || null };
  const steps = [];
  let cursor = program.startId;
  let guard = 0;
  let jumps = 0;
  while (cursor && ++guard <= MAX_STEPS_PER_PASS) {
    const entry = program.nodes[cursor];
    if (!entry) break;
    const { node } = entry;
    const log = { node_id: node.id, kind: node.kind, type: node.type || null, name: stepLabel(node) };
    if (node.kind === engine.STEP_KINDS.WAIT) {
      logStep(steps, { ...log, status: "skipped", message: "Wait skipped in test run." });
      ctx.workflow = { ...(ctx.workflow || {}), last_wait_result: ["reply", "click", "event"].includes(node.config?.mode) ? "timeout" : null };
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.ACTION && node.type === actions.EXTRA_ACTION_TYPES.DRIP) {
      logStep(steps, { ...log, status: "skipped", message: "Drip skipped in test run (the contact is released at once)." });
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.GO_TO) {
      if (entry.brokenGoTo || ++jumps > MAX_GO_TO_JUMPS) { logStep(steps, { ...log, status: "failed", message: entry.brokenGoTo ? "Go To target step no longer exists." : "Go To loop limit reached." }); break; }
      run.jumps = jumps;
      logStep(steps, { ...log, status: "success", message: "Jumped to the target step." });
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.IF_ELSE) {
      const branchId = engine.chooseBranch(node, ctx);
      const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
      logStep(steps, { ...log, status: "success", message: node.split ? `A/B split: took path "${taken}".` : `Took branch "${taken}".` });
      cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
    } else {
      run.currentNodeId = node.id;
      try {
        const message = await executeAction(node, run, ctx);
        logStep(steps, { ...log, status: "success", message });
        ctx.contact = { ...run.contact };
        if (run.assignedAliases) ctx.assignedAliases = run.assignedAliases;
        if (run.opportunity) ctx.opportunity = run.contextOpportunity = run.opportunity;
      } catch (err) {
        logStep(steps, { ...log, status: "failed", message: err?.message || "Failed" });
      }
      cursor = run.endWorkflow ? null : entry.next;
    }
  }
  return steps;
}

/** Dry run: what one action WOULD do for the run's contact (nothing is sent or written). { outcome, detail, preview? } */
async function previewAction(node, run, ctx) {
  const T = engine.ACTION_TYPES;
  const cfg = node.config || {};
  const c = run.contact;
  const would = (detail, preview) => ({ outcome: "would_run", detail, ...(preview ? { preview } : {}) });
  const fails = (detail) => ({ outcome: "would_fail", detail });
  const same = (detail) => ({ outcome: "no_change", detail });
  if (!c && !engine.CONTACTLESS_ACTIONS.has(node.type)) return fails("This event has no linked contact.");
  const handler = actions.handlerFor(node.type);
  if (handler) return handler.preview(cfg, run, H, ctx, node);
  switch (node.type) {
    case T.SEND_EMAIL: {
      const content = await messaging.resolveEmailContent(cfg, run, H);
      if (content.error) return fails(content.error);
      if (isDnd(c, "email")) return fails("Contact has Do Not Disturb enabled for email - it would not be sent.");
      const to = String(c.email || "").trim();
      if (!EMAIL_REGEX.test(to)) return fails("Contact has no valid email address.");
      const sender = await resolveWorkflowSender(run, { transport: cfg.transport || null, mailboxProvider: cfg.mailbox_provider || null, needDefaults: true }).catch(() => null);
      if (sender && !sender.mailbox && !sender.service?.ready) return fails(noSenderMessage(sender));
      const { subject, body } = content;
      const via = sender?.mailbox ? "from the workflow owner's mailbox" : "through the sub-account's email service";
      const files = content.files?.length ? ` with ${content.files.length} attachment${content.files.length > 1 ? "s" : ""}` : "";
      return would(`Would email ${to} "${subject}" ${via}${files}.`, { to, subject, body: body.slice(0, 5000) });
    }
    case T.SEND_SMS: {
      const content = await messaging.resolveTextMessage(cfg, run, H, { channel: "sms" });
      if (content.error) return fails(content.error);
      if (isDnd(c, "sms")) return fails("Contact has Do Not Disturb enabled for SMS - it would not be sent.");
      const phone = String(c.phone || "").trim();
      if (phone.replace(/\D/g, "").length < 7) return fails("Contact has no valid phone number.");
      const { message } = content;
      const media = content.files.length ? ` (+ ${content.files.length} attachment${content.files.length > 1 ? "s" : ""})` : "";
      // MSG91 sub-accounts (India DLT): the text must match an approved template (null = Twilio, nothing to check).
      const dltCheck = await require("../sms/routing").checkSms(run.automation.sub_account_id, message).catch(() => null);
      if (dltCheck && !dltCheck.ok) return fails(`Would not be sent: ${dltCheck.reason}`);
      if (dltCheck && content.files.length) return fails("Would not be sent: this sub-account sends SMS through MSG91, which carries text only. Remove the attachments.");
      const via = dltCheck ? ` via MSG91 with DLT template "${dltCheck.template.template_name || dltCheck.template.template_id}"${dltCheck.queuedUntil ? ` (${dltCheck.notice})` : ""}` : "";
      return would(`Would text ${phone}${via}: "${message.length > 160 ? `${message.slice(0, 157)}...` : message}"${media}`, { to: phone, message });
    }
    case T.SEND_CHANNEL_MESSAGE:
      return previewSendChannelMessage(cfg, run);
    case T.ADD_TAG:
    case T.REMOVE_TAG: {
      const add = node.type === T.ADD_TAG;
      const tag = String(cfg.tag || "").trim();
      if (!tag) return fails("No tag configured.");
      const { changed, tags } = engine.applyTagChange(c.tags, tag, add);
      if (!changed) return same(add ? `Contact already has tag "${tag}".` : `Contact does not have tag "${tag}".`);
      c.tags = tags;
      return would(add ? `Would add tag "${tag}".` : `Would remove tag "${tag}".`);
    }
    case T.FORMATTER: {
      const out = engine.applyFormatter(cfg.operation, await renderFor(run, cfg.input), await renderFor(run, cfg.operand), { decimals: cfg.decimals, replacement: await renderFor(run, cfg.replacement), timeZone: accountTimeZone(run) });
      if (!out.ok) return fails(`Formatter: ${out.error}`);
      const target = formatterTarget(cfg.output_field);
      if (!target) return fails("Formatter: choose where to save the result.");
      const checked = actions.contact.checkFieldValue(target, out.value);
      if (checked.error) return fails(`Formatter: ${checked.error}`);
      actions.contact.setLocal(c, target, checked.value);
      return would(`Would save "${out.value}" to ${target.replace("custom_fields.", "custom field ")}.`);
    }
    case T.ADD_NOTE: {
      const body = (await renderFor(run, cfg.body || "")).trim();
      return body ? would(`Would add a note: "${body.length > 200 ? `${body.slice(0, 197)}...` : body}"`) : fails("Note is empty.");
    }
    case T.REMOVE_ASSIGNED_USER:
      if (!c.assigned_to) return same("Contact is not assigned.");
      c.assigned_to = "";
      run.assignedAliases = [];
      return would("Would remove the assigned user.");
    case T.SET_DND: {
      const channel = String(cfg.channel || "");
      if (!DND_CHANNELS.includes(channel)) return fails("Choose a DND channel.");
      const enabled = cfg.enabled !== false && cfg.enabled !== "off";
      c.dnd_settings = { ...(c.dnd_settings || {}), [channel]: enabled };
      return would(`Would turn DND "${channel}" ${enabled ? "on" : "off"}.`);
    }
    case T.ADD_TO_WORKFLOW: {
      const target = await loadDoc("Automation", cfg.workflow_id);
      if (!target || target.sub_account_id !== run.automation.sub_account_id) return fails("Target workflow not found in this sub-account.");
      if (target.id === run.automation.id) return fails("A workflow cannot add a contact to itself.");
      if (target.status !== "active" || target.deleted_at) return fails(`"${target.name || "Workflow"}" is not published.`);
      return would(`Would add the contact to "${target.name || "workflow"}".`);
    }
    case T.GOAL_EVENT: {
      if (engine.goalMet({ config: cfg }, { ...ctx, contact: c })) return would("Goal would be achieved.");
      if (cfg.if_not_met === "end") return { outcome: "would_end", detail: "Goal not met - the workflow would end here." };
      return would("Goal not met yet - would continue.");
    }
    case T.UPDATE_APPOINTMENT_STATUS: {
      if (!APPOINTMENT_STATUSES.includes(String(cfg.status || ""))) return fails("Choose an appointment status.");
      const appt = await stepAppointment(cfg, run);
      if (!appt || appt.sub_account_id !== run.automation.sub_account_id) return fails(cfg.which === "next" ? "This contact has no upcoming appointment to update." : "This contact has no appointment to update.");
      if (appt.status === cfg.status) return same(`The appointment is already "${cfg.status}".`);
      return would(`Would set the appointment "${appt.title || appt.id}" to "${cfg.status}".`);
    }
    default:
      return engine.VALID_ACTIONS.has(node.type) || actions.EXTRA_ACTIONS.has(node.type) ? would(`Would run "${stepLabel(node)}".`) : fails(`Unsupported action "${node.type}".`);
  }
}

/**
 * Dry run ("Test" with dry_run): walks the workflow for one contact WITHOUT sending or writing anything - conditions
 * are evaluated, waits computed (time moves forward through them), messages rendered. Returns
 * [{ stepId, type, kind, name, outcome, detail, preview?, until? }]; outcome is one of
 * would_run | would_fail | no_change | wait | continue | branch | jump | would_end | stop.
 */
async function previewWorkflow(automation, contact, subAccount) {
  const program = engine.compileProgram(engine.getSteps(automation));
  const ctx = await withAssignee(await withOpportunity({ contact: { ...contact }, opportunity: null, appointment: null, workflow: {} }, automation.sub_account_id, [automation]), automation.sub_account_id, [automation]);
  await withConditionData(ctx, automation.sub_account_id, [automation], subAccount);
  const run = {
    automation, contact: { ...ctx.contact }, subAccount, runId: "dry_run", triggerType: "manual_test", triggerPayload: {}, hops: 0,
    isTest: true, dryRun: true, jumps: 0, opportunity: null, contextOpportunity: ctx.opportunity || null, aiOutput: "",
  };
  const timeWindow = automation.settings?.time_window;
  const plan = [];
  let now = Date.now();
  let cursor = program.startId;
  let guard = 0;
  let jumps = 0;
  while (cursor) {
    if (++guard > MAX_STEPS_PER_PASS) { plan.push({ stepId: cursor, outcome: "stop", detail: "Step limit reached - the workflow would stop here." }); break; }
    const entry = program.nodes[cursor];
    if (!entry) break;
    const { node } = entry;
    const item = { stepId: node.id, type: node.type || node.kind, kind: node.kind, name: stepLabel(node) };
    if (node.kind === engine.STEP_KINDS.WAIT) {
      try {
        if (node.config?.mode === "event_time") {
          const out = await computeEventWait(node.config, run, ctx, now);
          if (out.continueNow) Object.assign(item, { outcome: "continue", detail: out.continueNow });
          else { Object.assign(item, { outcome: "wait", until: out.resumeAt, detail: `Would wait until ${out.resumeAt} (${node.config.amount} ${node.config.unit} ${out.direction} ${out.label}).` }); now = Date.parse(out.resumeAt); }
        } else if (node.config?.mode === "time_of_day") {
          const tz = accountTimeZone(run) || "UTC";
          const until = new Date(flow.nextTimeOfDay(node.config, tz, now)).toISOString();
          Object.assign(item, { outcome: "wait", until, detail: `Would wait until ${until} (${node.config.time} in ${tz}).` });
          now = Date.parse(until);
        } else if (node.config?.mode === "event") {
          const we = flow.waitEventOf(node);
          if (!we) throw new Error("Wait: choose the event to wait for.");
          const until = engine.computeResumeAt({ amount: node.config.amount, unit: node.config.unit }, now);
          const already = eventAlreadyHappened(we, ctx);
          if (already) {
            Object.assign(item, { outcome: "continue", detail: `${already} - would continue at once.` });
            ctx.workflow = { ...(ctx.workflow || {}), last_wait_result: flow.waitResultFor(we) };
          } else {
            const then = we.on_timeout === "end" ? " - then the workflow would end" : we.on_timeout === "goto" && program.nodes[we.timeout_step_id] ? ` - then it would jump to "${stepLabel(program.nodes[we.timeout_step_id].node)}"` : "";
            Object.assign(item, { outcome: "wait", until, detail: `Would wait for ${flow.waitEventLabel(we)} until ${until} (shown as if it did not happen${then}).` });
            ctx.workflow = { ...(ctx.workflow || {}), last_wait_result: "timeout" };
            now = Date.parse(until);
            if (we.on_timeout === "end") { plan.push(item); break; }
            if (we.on_timeout === "goto" && program.nodes[we.timeout_step_id]) { plan.push(item); cursor = we.timeout_step_id; continue; }
          }
        } else {
          const until = engine.computeResumeAt(node.config, now);
          const mode = node.config?.mode;
          Object.assign(item, { outcome: "wait", until, detail: mode === "reply" ? `Would wait for a reply until ${until} (shown as if no reply came).` : mode === "click" ? `Would wait for a link click until ${until} (shown as if no click came).` : `Would wait until ${until}.` });
          ctx.workflow = { last_wait_result: mode === "reply" || mode === "click" ? "timeout" : null };
          now = Date.parse(until);
        }
      } catch (err) {
        Object.assign(item, { outcome: "would_fail", detail: err?.message || "Wait step is not configured." });
      }
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.GO_TO) {
      if (entry.brokenGoTo) { plan.push({ ...item, outcome: "stop", detail: "Go To target step no longer exists." }); break; }
      if (++jumps > MAX_GO_TO_JUMPS) { plan.push({ ...item, outcome: "stop", detail: `Go To used more than ${MAX_GO_TO_JUMPS} times - the workflow would stop here.` }); break; }
      run.jumps = jumps;
      Object.assign(item, { outcome: "jump", detail: `Would jump to "${stepLabel(program.nodes[entry.next].node)}".` });
      cursor = entry.next;
    } else if (node.kind === engine.STEP_KINDS.IF_ELSE) {
      const branchId = engine.chooseBranch(node, ctx);
      const taken = branchId === "else" ? (node.split ? "Remainder" : "Else") : (node.branches.find((b) => b.id === branchId)?.name || "Branch");
      Object.assign(item, { outcome: "branch", branch_id: branchId, detail: node.split ? `A/B split: picked at random - this time "${taken}".` : `Would take branch "${taken}".` });
      cursor = branchId === "else" ? entry.elseNext : entry.branchNext[branchId];
    } else {
      if (engine.windowActive(timeWindow) && !engine.inTimeWindow(timeWindow, now)) {
        const opens = engine.nextWindowOpen(timeWindow, now);
        item.note = `Outside the time window - would wait until ${opens}.`;
        now = Date.parse(opens);
      }
      if (node.type === actions.EXTRA_ACTION_TYPES.DRIP) {
        const slot = await flow.takeDripSlot(db, automation.id, node, { now, readOnly: true }).catch((err) => ({ error: err?.message || "Drip is not configured." }));
        if (slot.error) Object.assign(item, { outcome: "would_fail", detail: slot.error });
        else if (slot.releaseAt <= now + 1000) Object.assign(item, { outcome: "continue", detail: `Drip: would be released at once (batch ${slot.batch}).` });
        else {
          const until = new Date(slot.releaseAt).toISOString();
          Object.assign(item, { outcome: "wait", until, detail: `Drip: would join batch ${slot.batch} and continue ${until}.` });
          now = slot.releaseAt;
        }
        plan.push(item);
        cursor = entry.next;
        continue;
      }
      const out = await previewAction(node, run, ctx).catch((err) => ({ outcome: "would_fail", detail: err?.message || "Failed" }));
      Object.assign(item, out);
      ctx.contact = { ...run.contact };
      if (run.assignedAliases) ctx.assignedAliases = run.assignedAliases;
      if (out.outcome === "would_end") { plan.push(item); break; }
      cursor = entry.next;
    }
    plan.push(item);
  }
  return plan;
}

module.exports = {
  computeEventWait, parseAnchorDate, runTest, previewWorkflow, stopRun, manualEnroll, enroll, processEvents, resumeDueRuns, advance, finalStatus,
  userCanAccessSubAccount, executeAction, isPrivateAddress, retargetAppointmentWaits, recheckAppointmentAnchor,
  lockIdFor, acquireLock, releaseLock, bumpStats, logStep, trimSteps, ttlDate, finishCounters, isRecordScoped,
  handleEventWaits, waitingRunsFor, providerError, previewAction, withConditionData, channelDeps, resumePoint, recordAfterSend, abWinnerSend,
  ACTIVE_STATUSES, RETRY_BACKOFF_MS, MAX_SEND_ATTEMPTS, MAX_STEP_LOG, WAKE_EVENT_TYPES,
};
