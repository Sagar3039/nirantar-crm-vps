#!/usr/bin/env node
/**
 * Marks documents paid whose payment invoice was paid before documents/paymentSync.js existed. Until then nothing
 * wrote Document.payment.status / payment.paid_at or the "paid" DocumentEvent, so the document drawer kept showing
 * "Waiting for payment". NOT a deployed function. Safe to re-run (syncDocumentPayment changes a document once).
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/documentPaymentBackfill.js            # dry run (default)
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/documentPaymentBackfill.js --apply    # write
 *
 * Order: deploy functions first (the PayInvoice trigger handles new payments), then run this.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));

async function backfillDocumentPayments(db, sync, apply) {
  const snap = await db.collection("PayInvoice").where("source", "==", "document").where("status", "==", "paid").get();
  let pending = 0;
  let written = 0;
  for (const d of snap.docs) {
    const inv = d.data();
    const u = sync.documentPaymentUpdate(d.id, null, inv);
    if (!u) continue;
    const doc = await db.collection("Document").doc(u.documentId).get();
    if (!doc.exists || doc.data().payment?.status === "paid") continue;
    pending++;
    if (apply && await sync.syncDocumentPayment(d.id, null, inv, { db })) written++;
  }
  return { invoices: snap.size, pending, written };
}

async function main() {
  const { db } = require("../src/lib/admin");
  const sync = require("../src/documents/paymentSync");
  const apply = Boolean(args.apply);
  const out = await backfillDocumentPayments(db, sync, apply);
  console.log(`${out.invoices} paid document invoice(s); ${out.pending} document(s) not marked paid yet${apply ? `; ${out.written} updated` : " (dry run: add --apply to write)"}`);
}

if (require.main === module) {
  main().then(() => process.exit(0), (err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { backfillDocumentPayments };
