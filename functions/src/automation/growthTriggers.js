/**
 * Growth workflow triggers - Firestore watchers that feed more real CRM writes into the engine.
 *
 *   FormSubmission    created          -> form_submitted (+ survey_submitted for multi-step forms)
 *   CampaignRecipient opened/clicked/bounced flips -> email_opened / email_clicked / email_bounced
 *                                         (opens / clicks: tracking.js pixel and links, the one source for email with a
 *                                         recipient row; bounces: growth/emailEvents.js, whichever service sent it)
 *   PayTransaction    status succeeded -> payment_received (+ order_submitted for payment links / checkout)
 *                     refunded_cents up -> payment_refunded
 *   PayInvoice        status sent      -> invoice_sent;  status paid -> invoice_paid
 *                     (+ a paid document invoice marks its Document paid: documents/paymentSync.js)
 * (invoice_overdue, subscriptions and memberships: see ./sweeps.js and ./emit.js)
 *
 * The same watchers put form submissions and payments (received / failed) in the team's bell (lib/notifyEvents.js),
 * email the customer a receipt for an online payment (billing/receipts.js), and a payment received / invoice paid becomes the contact's last activity (lib/lastActivity.js).
 *
 * Calls (call_missed / call_completed) and inbound email ("Customer replied") come from Activity and are
 * detected by the existing automationOnActivityWrite watcher (engine.detectActivityEvents).
 */

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { MAILBOX_SECRETS } = require("../mailbox");
const { db } = require("../lib/admin");
const engine = require("./engine");
const { processEvents } = require("./runner");

// Same budget as triggers.js: inline runs stop starting steps after TRIGGER_BUDGET_MS and the resume worker continues.
const TRIGGER_BUDGET_MS = 420000;
// Firestore triggers run in us-central1, which sits near its Cloud Run CPU quota: keep the default memory (CPU is
// sized from it). Long runs are bounded by the trigger time budget instead, which parks the rest for the resume worker.
const options = (document) => ({ document, secrets: MAILBOX_SECRETS, retry: false, timeoutSeconds: 540 });

function snapshotData(snap) {
  return snap && snap.exists ? snap.data() : null;
}

/**
 * Payments usually only carry the customer's email. Find that contact in the SAME sub-account
 * (never across tenants). Returns null when there is no single obvious match.
 */
async function resolveContactId(event) {
  if (event.contactId) {
    const snap = await db.collection("Contact").doc(event.contactId).get();
    return snap.exists && snap.data().sub_account_id === event.subAccountId ? event.contactId : null;
  }
  const email = String(event.contactEmail || "").trim().toLowerCase();
  if (!email) return null;
  const q = await db.collection("Contact").where("sub_account_id", "==", event.subAccountId).where("email", "==", email).limit(1).get();
  return q.empty ? null : q.docs[0].id;
}

/**
 * A payment received / invoice paid is the contact's latest activity (lib/lastActivity.js), once per contact. Never
 * throws: a failure here must not hold up the workflows.
 */
async function touchPayments(events, record) {
  const LA = require("../lib/lastActivity");
  const seen = new Set();
  for (const e of events) {
    if (!LA.PAYMENT_EVENT_TYPES.has(e.type) || seen.has(e.contactId)) continue;
    seen.add(e.contactId);
    try {
      await LA.touchLastActivity(db, { contactId: e.contactId, subAccountId: e.subAccountId, type: "payment", at: record?.paid_at || record?.updated_at || record?.created_at || null });
    } catch (err) {
      console.error(`[automation] last activity (payment) failed for contact ${e.contactId}:`, err);
    }
  }
}

/**
 * Shared handler: detect events, resolve contacts, run workflows. Exported for tests.
 * `notify(docId, before, after)`: the bell entry for the team (lib/notifyEvents.js), run after the workflows and
 * independently of them (one failing never skips the other).
 */
function growthHandler(detect, { notify = null, after: afterJob = null } = {}) {
  return async (event) => {
    const deadline = Date.now() + TRIGGER_BUDGET_MS;
    const before = snapshotData(event.data?.before);
    const after = snapshotData(event.data?.after);
    const docId = event.params.docId;
    try {
      const detected = detect(docId, before, after);
      const events = [];
      for (const e of detected) {
        const contactId = await resolveContactId(e);
        if (!contactId) continue; // workflows act on a contact; an unknown payer has nothing to enroll
        const { contactEmail, ...rest } = e; // eslint-disable-line no-unused-vars
        events.push({ ...rest, contactId, record: after ? { id: docId, ...after } : null });
      }
      if (events.length) {
        // Side by side: the last-activity stamp never waits behind a long workflow run.
        const [workflows] = await Promise.allSettled([processEvents(events, event.id, { deadline }), touchPayments(events, after)]);
        if (workflows.status === "rejected") throw workflows.reason;
      }
    } catch (err) {
      console.error(`[automation] growth trigger failed for ${event.document || docId}:`, err);
    }
    if (notify) {
      try {
        await notify(docId, before, after);
      } catch (err) {
        console.error(`[automation] team notification failed for ${event.document || docId}:`, err);
      }
    }
    if (afterJob) {
      try {
        await afterJob(docId, before, after);
      } catch (err) {
        console.error(`[automation] follow-up job failed for ${event.document || docId}:`, err);
      }
    }
  };
}

const notifyEvents = () => require("../lib/notifyEvents");
const automationOnFormSubmission = onDocumentWritten(options("FormSubmission/{docId}"), growthHandler(engine.detectFormSubmissionEvents, { notify: (...a) => notifyEvents().formSubmitted(...a) }));
const automationOnCampaignRecipient = onDocumentWritten(options("CampaignRecipient/{docId}"), growthHandler(engine.detectCampaignRecipientEvents));
const automationOnPayTransaction = onDocumentWritten(options("PayTransaction/{docId}"), growthHandler(engine.detectPaymentEvents, {
  notify: (...a) => notifyEvents().paymentWritten(...a),
  after: (...a) => require("../billing/receipts").onTransactionWritten(...a),
}));
const automationOnPayInvoice = onDocumentWritten(options("PayInvoice/{docId}"), growthHandler(engine.detectInvoiceEvents, {
  after: (...a) => require("../documents/paymentSync").syncDocumentPayment(...a),
}));

// Workflow callables added after functions/index.js stopped listing automation exports one by one: exported here so
// the wave loader (src/wave/growth.js) deploys them (regions: functionRegions.json, us-east1).
const workflowCallables = require("./workflowCallables");

module.exports = {
  cloudFunctions: {
    automationOnFormSubmission,
    automationOnCampaignRecipient,
    automationOnPayTransaction,
    automationOnPayInvoice,
    transferWorkflowOwner: workflowCallables.transferWorkflowOwner,
    retryWorkflowRun: workflowCallables.retryWorkflowRun,
    getWorkflowWebhookUrl: workflowCallables.getWorkflowWebhookUrl,
  },
  growthHandler,
  resolveContactId,
};
