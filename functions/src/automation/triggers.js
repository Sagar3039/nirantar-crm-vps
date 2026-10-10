/**
 * Firestore triggers that feed real CRM writes into the workflow engine.
 *
 *   Contact      written -> contact_created / contact_updated /
 *                           contact_field_changed / contact_status_changed /
 *                           tag_added / tag_removed
 *   Deal         written -> opportunity_created / opportunity_stage_changed /
 *                           opportunity_status_changed
 *                           (Deal is the pipeline board's source of truth;
 *                           the Opportunity collection is only a mirror, so
 *                           it is NOT watched - that would double-fire.)
 *   Appointment  written -> appointment_created / appointment_status_changed
 *   Activity     created -> inbound_message_received (Twilio SMS/WhatsApp webhook)
 *
 * The mailbox secrets are attached because a workflow's Send Email action
 * sends through the owner's synchronized Gmail / Outlook mailbox.
 */

const { onDocumentWritten, onDocumentCreated } = require("firebase-functions/v2/firestore");
const { MAILBOX_SECRETS } = require("../mailbox");
const engine = require("./engine");
const { processEvents } = require("./runner");

const options = (document) => ({ document, secrets: MAILBOX_SECRETS, retry: false });

function snapshotData(snap) {
  return snap && snap.exists ? snap.data() : null;
}

function writtenHandler(detect) {
  return async (event) => {
    const before = snapshotData(event.data?.before);
    const after = snapshotData(event.data?.after);
    const docId = event.params.docId;
    try {
      const events = detect(docId, before, after).map((e) => ({ ...e, record: after ? { id: docId, ...after } : null }));
      await processEvents(events, event.id);
    } catch (err) {
      console.error(`[automation] failed processing ${event.document || docId}:`, err);
    }
  };
}

const automationOnContactWrite = onDocumentWritten(options("Contact/{docId}"), writtenHandler(engine.detectContactEvents));
const automationOnDealWrite = onDocumentWritten(options("Deal/{docId}"), writtenHandler(engine.detectDealEvents));
const automationOnAppointmentWrite = onDocumentWritten(
  options("Appointment/{docId}"),
  writtenHandler(engine.detectAppointmentEvents)
);

const automationOnActivityCreated = onDocumentCreated(options("Activity/{docId}"), async (event) => {
  const data = snapshotData(event.data);
  const docId = event.params.docId;
  try {
    const events = engine.detectActivityEvents(docId, data).map((e) => ({ ...e, record: data ? { id: docId, ...data } : null }));
    await processEvents(events, event.id);
  } catch (err) {
    console.error(`[automation] failed processing Activity/${docId}:`, err);
  }
});

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { requireActiveUser, requireAccountAccess, requireString } = require("../lib/guard");
const { db } = require("../lib/admin");
const { executeAction } = require("./runner");

/**
 * Callable allowing a sub-account user to test-run an automation against a
 * selected contact. Validates tenant access for both the automation and contact.
 */
const testWorkflow = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  await requireActiveUser(request);
  const accountId = await requireAccountAccess(request, request.data?.accountId);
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
  const run = { automation, contact: { ...contact }, subAccount, runId };
  const actions = Array.isArray(automation.actions) ? automation.actions : [];
  const steps = [];

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    try {
      const message = await executeAction(action, run);
      steps.push({ index: i, type: action?.type || "unknown", status: "success", message });
    } catch (err) {
      steps.push({ index: i, type: action?.type || "unknown", status: "failed", message: err?.message || "Failed" });
    }
  }

  const ok = steps.filter((s) => s.status === "success").length;
  const status = !steps.length ? "skipped" : ok === steps.length ? "success" : ok === 0 ? "failed" : "partial";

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
    is_test: true,
    created_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
  });

  return { success: true, status, steps, runId };
});

module.exports = {
  automationOnContactWrite,
  automationOnDealWrite,
  automationOnAppointmentWrite,
  automationOnActivityCreated,
  testWorkflow,
};

