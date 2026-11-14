/**
 * Growth workflow triggers - Firestore watchers that feed more real CRM writes into the engine.
 *
 *   FormSubmission    created          -> form_submitted          (sites agent's submitForm endpoint)
 *   CampaignRecipient opened/clicked/bounced flips -> email_opened / email_clicked / email_bounced
 *                                         (tracking.js pixel + click redirect, sendgridEvents webhook)
 *   PayTransaction    status succeeded -> payment_received
 *   PayInvoice        status paid      -> invoice_paid
 *
 * Calls (call_missed / call_completed) and inbound email ("Customer replied") come from Activity and are
 * detected by the existing automationOnActivityWrite watcher (engine.detectActivityEvents).
 */

const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { MAILBOX_SECRETS } = require("../mailbox");
const { db } = require("../lib/admin");
const engine = require("./engine");
const { processEvents } = require("./runner");

const options = (document) => ({ document, secrets: MAILBOX_SECRETS, retry: false });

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

/** Shared handler: detect events, resolve contacts, run workflows. Exported for tests. */
function growthHandler(detect) {
  return async (event) => {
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
      if (events.length) await processEvents(events, event.id);
    } catch (err) {
      console.error(`[automation] growth trigger failed for ${event.document || docId}:`, err);
    }
  };
}

const automationOnFormSubmission = onDocumentWritten(options("FormSubmission/{docId}"), growthHandler(engine.detectFormSubmissionEvents));
const automationOnCampaignRecipient = onDocumentWritten(options("CampaignRecipient/{docId}"), growthHandler(engine.detectCampaignRecipientEvents));
const automationOnPayTransaction = onDocumentWritten(options("PayTransaction/{docId}"), growthHandler(engine.detectPaymentEvents));
const automationOnPayInvoice = onDocumentWritten(options("PayInvoice/{docId}"), growthHandler(engine.detectInvoiceEvents));

module.exports = {
  cloudFunctions: {
    automationOnFormSubmission,
    automationOnCampaignRecipient,
    automationOnPayTransaction,
    automationOnPayInvoice,
  },
  growthHandler,
  resolveContactId,
};
