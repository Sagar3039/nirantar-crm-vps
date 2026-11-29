/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/paymentSync.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Document payment status. When a signed document asks for payment, the server creates an invoice for it
 * (documents/context.js createInvoice: PayInvoice { source: "document", document_id }) and stores
 * Document.payment.invoice_id. Paying that invoice (card, Stripe / Razorpay webhook, "Record payment") only ever
 * updated the invoice, so the document drawer read payment.status / payment.paid_at / a "paid" DocumentEvent that
 * nothing wrote and kept showing "Waiting for payment" with the payment link.
 *
 * syncDocumentPayment runs on every PayInvoice write (automationOnPayInvoice, automation/growthTriggers.js), so every
 * way an invoice gets paid is covered. Idempotent: the document is only changed once, and the event has a fixed id.
 */

/** Major units for the document timeline ("Paid ₹1,500"); the Payments module stores minor units (cents / paise). */
const toMajor = (minor) => Math.round(Number(minor) || 0) / 100;

/** The document fields + timeline row for a paid invoice, or null when this write is not "invoice just got paid". */
function documentPaymentUpdate(invoiceId, before, after) {
  if (!after || after.status !== "paid" || before?.status === "paid") return null;
  if (!after.document_id || (after.source && after.source !== "document")) return null;
  const paidAt = after.paid_at || after.last_payment_at || new Date().toISOString();
  const paidCents = Number(after.amount_paid_cents) || Number(after.total_cents) || 0;
  return {
    documentId: String(after.document_id),
    accountId: after.account_id || null,
    patch: { "payment.status": "paid", "payment.paid_at": paidAt, updated_at: paidAt },
    event: {
      document_id: String(after.document_id),
      sub_account_id: after.account_id || null,
      type: "paid",
      detail: { amount: toMajor(paidCents), currency: String(after.currency || "usd").toUpperCase(), invoice_id: invoiceId, invoice_number: after.number || null },
      at: paidAt,
    },
  };
}

/** PayInvoice written: mark its document paid (once). Returns true when the document was updated. */
async function syncDocumentPayment(invoiceId, before, after, { db = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */.db } = {}) {
  const u = documentPaymentUpdate(invoiceId, before, after);
  if (!u) return false;
  const ref = db.collection("Document").doc(u.documentId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const doc = snap.data() || {};
    if (u.accountId && doc.sub_account_id !== u.accountId) return false; // never across sub-accounts
    if (doc.payment?.invoice_id && doc.payment.invoice_id !== invoiceId) return false; // an older / replaced invoice
    if (doc.payment?.status === "paid") return false;
    tx.update(ref, u.patch);
    tx.set(db.collection("DocumentEvent").doc(`paid_${invoiceId}`), u.event);
    return true;
  });
}

module.exports = { documentPaymentUpdate, syncDocumentPayment };
