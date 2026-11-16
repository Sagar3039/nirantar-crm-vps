/**
 * Firestore triggers that feed real CRM writes into the workflow engine.
 *
 *   Contact      written -> contact_created / contact_updated /
 *                           contact_field_changed / contact_status_changed /
 *                           tag_added / tag_removed
 *                           + keeps the contact_* copies on the contact's deals in step
 *                           (contact deleted -> its deals get contact_deleted: true)
 *   Deal         written -> opportunity_created / opportunity_stage_changed /
 *                           opportunity_status_changed / opportunity_changed /
 *                           opportunity_assigned / opportunity_deleted
 *                           (Deal is the pipeline board's source of truth;
 *                           the Opportunity collection is only a mirror, so
 *                           it is NOT watched - that would double-fire.)
 *   Appointment  written -> appointment_created / appointment_status_changed
 *   Activity     written -> inbound_message_received (Twilio SMS/WhatsApp webhook),
 *                           task_added / task_completed
 *   Schedule     every minute -> wakes contacts whose Wait step ended
 *   Schedule     daily        -> birthday_reminder, opportunity_stale
 *   HTTPS        automationWebhook -> inbound_webhook (a unique URL per workflow)
 *
 * The mailbox secrets are attached because a workflow's Send Email action
 * sends through the owner's synchronized Gmail / Outlook mailbox.
 */

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { MAILBOX_SECRETS } = require("../mailbox");
const engine = require("./engine");
const { processEvents } = require("./runner");

const options = (document) => ({ document, secrets: MAILBOX_SECRETS, retry: false });

function snapshotData(snap) {
  return snap && snap.exists ? snap.data() : null;
}

/**
 * Shared write handler. Workflows, staff notifications and the optional `afterWrite` job run independently: one of
 * them failing never skips the others (a crashing workflow must not swallow the "assigned to you" email).
 */
function writtenHandler(detect, { afterWrite = null } = {}) {
  return async (event) => {
    const before = snapshotData(event.data?.before);
    const after = snapshotData(event.data?.after);
    const docId = event.params.docId;
    const label = event.document || docId;
    let events = [];
    try {
      // Deleted records (opportunity_deleted) carry the last known data.
      const record = after ? { id: docId, ...after } : before ? { id: docId, ...before } : null;
      events = detect(docId, before, after).map((e) => ({ ...e, record }));
    } catch (err) {
      console.error(`[automation] could not read the change to ${label}:`, err);
    }
    if (events.length) {
      try {
        await processEvents(events, event.id);
      } catch (err) {
        console.error(`[automation] workflows failed for ${label}:`, err);
      }
      try {
        // My Staff > Notification Settings for the assigned team member.
        await require("./staffNotify").notifyStaff(events);
      } catch (err) {
        console.error(`[automation] staff notifications failed for ${label}:`, err);
      }
    }
    if (afterWrite) {
      try {
        await afterWrite(docId, before, after);
      } catch (err) {
        console.error(`[automation] follow-up job failed for ${label}:`, err);
      }
    }
  };
}

/** Deals: say so when the loop guard stops a chain of workflow-made changes. */
function logDealHopLimit(docId, before, after) {
  if (after && engine.isAutomationWrite(before, after) && engine.automationHops(after) >= engine.MAX_AUTOMATION_HOPS) {
    console.warn(`[automation] Deal ${docId}: ${engine.automationHops(after)} workflow changes in a row - not triggering more workflows (loop guard).`);
  }
}

/** The Contact / Deal handlers (exported for tests). */
const writeHandlers = {
  Contact: writtenHandler(engine.detectContactEvents, { afterWrite: (id, before, after) => require("./opportunityJobs").syncContactToDeals(id, before, after) }),
  Deal: writtenHandler(engine.detectDealEvents, { afterWrite: logDealHopLimit }),
};

const automationOnContactWrite = onDocumentWritten(options("Contact/{docId}"), writeHandlers.Contact);
const automationOnDealWrite = onDocumentWritten(options("Deal/{docId}"), writeHandlers.Deal);
const automationOnAppointmentWrite = onDocumentWritten(
  options("Appointment/{docId}"),
  writtenHandler(engine.detectAppointmentEvents)
);

// Clicks recorded by the trackLink endpoint ("Trigger Link Clicked").
const automationOnLinkClick = onDocumentWritten(options("TriggerLinkClick/{docId}"), writtenHandler(engine.detectLinkClickEvents));

// Activity covers inbound SMS (created) and tasks (created / completed), so it is watched on every write.
const automationOnActivityWrite = onDocumentWritten(options("Activity/{docId}"), writtenHandler(engine.detectActivityEvents));

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { requireActiveUser, requireAccountAccess, requireString, requirePermission, assertStaffCan, loadSubAccount } = require("../lib/guard");
const { db } = require("../lib/admin");
const { runTest, resumeDueRuns, manualEnroll } = require("./runner");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const crypto = require("node:crypto");
const { enforceRateLimit } = require("../lib/rateLimit");

/**
 * Callable allowing a sub-account user to test-run an automation against a
 * selected contact. Validates tenant access for both the automation and contact.
 */
const testWorkflow = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  // A test run really sends the workflow's messages: My Staff > Automation > "Create and edit workflows" (viewers never).
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "test workflows", await loadSubAccount(accountId));
  const automationId = requireString(request.data?.automationId, "automationId");
  const contactId = requireString(request.data?.contactId, "contactId");

  const autoSnap = await db.collection("Automation").doc(automationId).get();
  if (!autoSnap.exists) throw new HttpsError("not-found", "Automation workflow not found.");
  const automation = { id: autoSnap.id, ...autoSnap.data() };
  if (automation.sub_account_id !== accountId) {
    throw new HttpsError("permission-denied", "Automation does not belong to this sub-account.");
  }

  const contactSnap = await db.collection("Contact").doc(contactId).get();
  if (!contactSnap.exists) throw new HttpsError("not-found", "Contact not found.");
  const contact = { id: contactSnap.id, ...contactSnap.data() };
  if (contact.sub_account_id !== accountId) {
    throw new HttpsError("permission-denied", "Contact does not belong to this sub-account.");
  }

  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : null;

  const runId = `test_${Date.now()}_${automationId}`;
  let steps;
  try {
    steps = await runTest(automation, contact, subAccount, runId);
  } catch (err) {
    throw new HttpsError("failed-precondition", err.message || "This workflow cannot be tested.");
  }
  const real = steps.filter((s) => s.status === "success" || s.status === "failed");
  const ok = real.filter((s) => s.status === "success").length;
  const status = !real.length ? "skipped" : ok === real.length ? "success" : ok === 0 ? "failed" : "partial";

  await db.collection("AutomationRun").doc(runId).set({
    sub_account_id: accountId,
    automation_id: automationId,
    automation_name: automation.name || "",
    trigger_type: "manual_test",
    trigger_payload: {},
    contact_id: contactId,
    contact_name: `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || contactId,
    status,
    steps,
    current_node_id: null,
    resume_at: null,
    is_test: true,
    created_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  });

  return { success: true, status, steps, runId };
});

// ---- Wait-step resume (every minute) ---------------------------------------

const automationResumeWaiting = onSchedule(
  { schedule: "every 1 minutes", timeoutSeconds: 540, secrets: MAILBOX_SECRETS, retryCount: 0 },
  async () => {
    const result = await resumeDueRuns({ batchSize: 100 });
    if (result.resumed || result.stale) console.log("[automation] resume sweep:", result);
  }
);

// ---- Daily: birthday reminder + stale opportunities --------------------------
// (One schedule for both: the project is near its Cloud Run CPU quota, so no new function.)

const automationBirthdays = onSchedule(
  { schedule: "every day 04:00", timeZone: "Etc/UTC", timeoutSeconds: 540, memory: "512MiB", secrets: MAILBOX_SECRETS, retryCount: 0 },
  async () => {
    try {
      await runBirthdayReminders();
    } catch (err) {
      console.error("[automation] birthday sweep failed:", err);
    }
    try {
      const result = await require("./opportunityJobs").sweepStaleOpportunities();
      if (result.fired) console.log("[automation] stale opportunity sweep:", result);
    } catch (err) {
      console.error("[automation] stale opportunity sweep failed:", err);
    }
  }
);

async function runBirthdayReminders() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const snap = await db
    .collection("Automation")
    .where("status", "==", "active")
    .where("trigger_types", "array-contains", engine.TRIGGER_TYPES.BIRTHDAY_REMINDER)
    .get();
  const bySub = new Map();
  for (const d of snap.docs) {
    const a = { id: d.id, ...d.data() };
    if (!a.sub_account_id) continue;
    if (!bySub.has(a.sub_account_id)) bySub.set(a.sub_account_id, []);
    bySub.get(a.sub_account_id).push(a);
  }
  for (const [subId, automations] of bySub) {
    const contacts = await db.collection("Contact").where("sub_account_id", "==", subId).get();
    for (const c of contacts.docs) {
      const contact = { id: c.id, ...c.data() };
      if (!engine.isBirthdayToday(contact.date_of_birth, now)) continue;
      const event = { subAccountId: subId, contactId: contact.id, collection: "Contact", type: engine.TRIGGER_TYPES.BIRTHDAY_REMINDER, payload: { year }, record: contact };
      for (const a of automations) {
        // one enrollment per contact per workflow per year
        await processEvents([event], `birthday_${year}_${contact.id}`, { onlyAutomationId: a.id }).catch((err) =>
          console.error(`[automation] birthday run failed for ${a.id}/${contact.id}:`, err)
        );
      }
    }
  }
}

// ---- Inbound webhook -------------------------------------------------------

const WEBHOOK_RATE_LIMIT_PER_MINUTE = 120;

function pick(body, ...keys) {
  for (const k of keys) {
    const v = body[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function timingSafeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Affiliate attribution: a webhook / form post that carries `ref`, `affiliate_code` or `referral_code`
 * is credited to that affiliate - but only if the code belongs to an active affiliate of THIS sub-account.
 */
async function resolveAffiliateCode(subAccountId, body) {
  const code = pick(body, "affiliate_code", "referral_code", "ref").toUpperCase();
  if (!code || code.length > 40) return null;
  const snap = await db.collection("Affiliate").where("sub_account_id", "==", subAccountId).where("code", "==", code).limit(1).get();
  if (snap.empty) return null;
  return snap.docs[0].data().status === "paused" ? null : code;
}

/** Map a posted payload to Contact fields. Unknown keys are ignored. */
function contactFromPayload(body) {
  let first = pick(body, "first_name", "firstName", "first name");
  let last = pick(body, "last_name", "lastName", "last name");
  const full = pick(body, "name", "full_name", "fullName");
  if (!first && full) {
    const parts = full.split(/\s+/);
    first = parts.shift() || "";
    last = last || parts.join(" ");
  }
  const tagsRaw = body.tags;
  const tags = Array.isArray(tagsRaw) ? tagsRaw : typeof tagsRaw === "string" ? tagsRaw.split(",") : [];
  return {
    first_name: first,
    last_name: last,
    email: pick(body, "email", "email_address").toLowerCase(),
    phone: pick(body, "phone", "phone_number", "mobile"),
    company: pick(body, "company", "company_name", "organization"),
    source: pick(body, "source", "lead_source"),
    tags: engine.normalizeTags(tags),
  };
}

/**
 *   POST https://<region>-<project>.cloudfunctions.net/automationWebhook/<workflowId>/<secret>
 *
 * Adds (or updates) a contact in the workflow's sub-account from the posted
 * JSON / form fields and enrolls it in that workflow. The secret is created in
 * the workflow's Inbound webhook trigger and can be rotated there.
 */
const automationWebhook = onRequest({ cors: true, secrets: MAILBOX_SECRETS, timeoutSeconds: 60 }, async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST." });
  const [workflowId, secret] = String(req.path || "").split("/").filter(Boolean);
  if (!workflowId || !secret) return res.status(404).json({ error: "Unknown webhook URL." });

  try {
    const snap = await db.collection("Automation").doc(workflowId).get();
    const automation = snap.exists ? { id: snap.id, ...snap.data() } : null;
    const trigger = automation && engine.getTriggers(automation).find((t) => t.type === engine.TRIGGER_TYPES.INBOUND_WEBHOOK && t.config?.webhook_secret && timingSafeEqual(t.config.webhook_secret, secret));
    if (!trigger) return res.status(404).json({ error: "Unknown webhook URL." }); // same answer for bad id and bad secret
    if (automation.status !== "active") return res.status(409).json({ error: "This workflow is not published." });
    const subId = automation.sub_account_id;
    if (!subId) return res.status(409).json({ error: "Workflow has no sub-account." });

    await enforceRateLimit("webhook", subId, WEBHOOK_RATE_LIMIT_PER_MINUTE);

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const fields = contactFromPayload(body);
    if (!fields.email && !fields.phone) return res.status(400).json({ error: "Send at least an email or phone so a contact can be created." });

    // Find an existing contact in THIS sub-account by email, then phone.
    let existing = null;
    if (fields.email) {
      const q = await db.collection("Contact").where("sub_account_id", "==", subId).where("email", "==", fields.email).limit(1).get();
      if (!q.empty) existing = q.docs[0];
    }
    if (!existing && fields.phone) {
      const q = await db.collection("Contact").where("sub_account_id", "==", subId).where("phone", "==", fields.phone).limit(1).get();
      if (!q.empty) existing = q.docs[0];
    }

    const referredBy = await resolveAffiliateCode(subId, body);
    let contactId;
    if (existing) {
      contactId = existing.id;
      const current = existing.data();
      const update = {};
      if (referredBy && !current.referred_by) update.referred_by = referredBy; // the first referrer keeps the credit
      for (const k of ["first_name", "last_name", "email", "phone", "company", "source"]) {
        if (fields[k] && !current[k]) update[k] = fields[k]; // fill blanks, never overwrite
      }
      const merged = engine.normalizeTags([...(current.tags || []), ...fields.tags]);
      if (merged.length !== engine.normalizeTags(current.tags).length) update.tags = merged;
      if (Object.keys(update).length) await existing.ref.update(update);
    } else {
      const created = await db.collection("Contact").add({
        ...fields,
        status: "lead",
        source: fields.source || "Inbound webhook",
        ...(referredBy ? { referred_by: referredBy } : {}),
        sub_account_id: subId,
        created_date: new Date().toISOString(),
      });
      contactId = created.id;
    }

    const contact = { id: contactId, ...(await db.collection("Contact").doc(contactId).get()).data() };
    const eventId = `webhook_${crypto.randomUUID()}`;
    const results = await processEvents(
      [{ subAccountId: subId, contactId, collection: "Contact", type: engine.TRIGGER_TYPES.INBOUND_WEBHOOK, payload: { fields: Object.keys(body).slice(0, 50) }, record: contact }],
      eventId,
      { onlyAutomationId: automation.id }
    );
    return res.status(200).json({ success: true, contact_id: contactId, created: !existing, enrolled: results.length > 0 });
  } catch (err) {
    if (err?.code === "resource-exhausted") return res.status(429).json({ error: "Too many requests." });
    console.error("[automationWebhook] failed:", err);
    return res.status(500).json({ error: "Webhook failed." });
  }
});

/**
 * "Remove from workflow" in Enrollment history: takes a waiting contact out of
 * the workflow. Only parked (waiting) enrollments can be stopped - a run that is
 * mid-step finishes on its own.
 */
const stopWorkflowEnrollment = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  assertStaffCan({ ...caller.profile, uid: caller.uid }, accountId, "automation", "edit_workflows", "manage workflow enrollments", await loadSubAccount(accountId));
  const runId = requireString(request.data?.runId, "runId");
  const { FieldValue } = require("firebase-admin/firestore");

  const ref = db.collection("AutomationRun").doc(runId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError("not-found", "Enrollment not found.");
    const run = snap.data();
    if (run.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Enrollment does not belong to this sub-account.");
    if (run.status !== "waiting") throw new HttpsError("failed-precondition", "Only contacts waiting in a Wait step can be removed.");
    const steps = [...(run.steps || []), { index: (run.steps || []).length, kind: "info", status: "stopped", message: "Removed from the workflow manually.", at: new Date().toISOString() }];
    tx.update(ref, { status: "stopped", steps, resume_at: null, current_node_id: null, finished_at: new Date().toISOString() });
    return run.automation_id;
  });
  await db.collection("Automation").doc(result).update({ enrolled_active: FieldValue.increment(-1) }).catch(() => null);
  return { success: true };
});

/**
 * "Add to workflow" from the Conversations bulk bar. Enrols the selected contacts into ONE published workflow of
 * this sub-account. Every contact is re-checked on the server (must exist in this sub-account); contacts already in
 * the workflow (or blocked by "allow re-entry: off") are reported as skipped instead of being enrolled twice.
 */
const MAX_BULK_ENROLL = 500;
const enrollContactsInWorkflow = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 540, memory: "512MiB" }, async (request) => {
  await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "contacts", "edit");
  const automationId = requireString(request.data?.automationId, "automationId");
  const ids = Array.from(new Set((Array.isArray(request.data?.contactIds) ? request.data.contactIds : []).map(String).filter(Boolean)));
  if (!ids.length) throw new HttpsError("invalid-argument", "Select at least one contact.");
  if (ids.length > MAX_BULK_ENROLL) throw new HttpsError("invalid-argument", `You can add at most ${MAX_BULK_ENROLL} contacts to a workflow at once.`);

  const autoSnap = await db.collection("Automation").doc(automationId).get();
  if (!autoSnap.exists) throw new HttpsError("not-found", "Workflow not found.");
  const automation = { id: autoSnap.id, ...autoSnap.data() };
  if (automation.sub_account_id !== accountId) throw new HttpsError("permission-denied", "Workflow does not belong to this sub-account.");
  if (automation.deleted_at || automation.status !== "active") throw new HttpsError("failed-precondition", "Publish the workflow before adding contacts to it.");

  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const subAccount = subSnap.exists ? { id: subSnap.id, ...subSnap.data() } : null;

  const batchId = `bulk_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const result = { enrolled: 0, skipped: 0, notFound: 0, failed: 0, batchId, workflowName: automation.name || "" };
  for (let i = 0; i < ids.length; i += 20) {
    const snaps = await Promise.all(ids.slice(i, i + 20).map((id) => db.collection("Contact").doc(id).get()));
    for (const snap of snaps) {
      const contact = snap.exists && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
      if (!contact) { result.notFound++; continue; }
      try {
        const status = await manualEnroll(automation, contact, subAccount, { batchId, by: caller.uid || "" });
        if (status) result.enrolled++; else result.skipped++;
      } catch (err) {
        console.error(`[automation] bulk enroll ${contact.id} -> ${automation.id} failed:`, err);
        result.failed++;
      }
    }
  }
  return { success: true, ...result };
});

module.exports = {
  automationOnContactWrite,
  automationOnDealWrite,
  automationOnAppointmentWrite,
  automationOnActivityWrite,
  automationOnLinkClick,
  testWorkflow,
  automationResumeWaiting,
  automationBirthdays,
  automationWebhook,
  stopWorkflowEnrollment,
  enrollContactsInWorkflow,
  resolveAffiliateCode,
  writtenHandler,
  writeHandlers,
};

