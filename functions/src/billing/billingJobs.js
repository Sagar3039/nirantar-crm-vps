/**
 * Cloud Functions for billing e-mails (B12, billing/notices.js) and nightly reconciliation (B18, billing/reconcile.js).
 * They only react to what the billing engine already writes; none of them is called by the engine.
 *
 *   billingNoticeOnInvoice   Firestore BillingInvoice/{id} written   receipt, failed automatic payment, approval needed
 *   billingNoticeOnAccount   Firestore BillingAccount/{key} written  canceled / trial expired / suspended, plan changed, low wallet
 *   billingNoticeOnEvent     Firestore BillingEvent/{id} created     deletion reminders (lifecycle.js rows), auto-recharge off
 *   billingNoticeTick        daily 09:00 IST (us-east1)              trial ending in 7 / 3 / 1 days
 *   billingReconcile         daily 04:00 IST (us-east1)              provider payments vs our records -> BillingReconciliation
 *
 * Triggers never throw (retry: false; a notice is claimed once in BillingNotice). The reconcile job binds the Razorpay
 * key secret (billingSecretOptions) because it reads payments and may settle stuck invoices through applyPaymentOutcome.
 */
require("../lib/admin"); // sets up the Firebase app: a function deployed from this module loads only this module
const { onDocumentWritten, onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { billingSecretOptions } = require("./providers/registry");

let _notices = null;
function notices() {
  if (!_notices) {
    const { db } = require("../lib/admin");
    _notices = require("./notices").createBillingNotices({ db });
  }
  return _notices;
}

const dataOf = (snap) => (snap && snap.exists ? snap.data() : null);
const quietly = (what) => (err) => console.warn(`[billingNotices] ${what}:`, err?.message);

const billingNoticeOnInvoice = onDocumentWritten({ document: "BillingInvoice/{id}", retry: false }, async (event) => {
  const before = dataOf(event.data?.before);
  const after = dataOf(event.data?.after);
  if (!after) return;
  await notices().onInvoiceWritten(event.params.id, before, after).catch(quietly(`invoice ${event.params.id}`));
});

const billingNoticeOnAccount = onDocumentWritten({ document: "BillingAccount/{key}", retry: false }, async (event) => {
  const before = dataOf(event.data?.before);
  const after = dataOf(event.data?.after);
  // Fires on every wallet write: decide from before / after alone and read nothing unless something changed.
  if (!before || !after) return;
  if (before.status === after.status && before.wallet?.balance_micros === after.wallet?.balance_micros && !require("./notices").planMoved(before, after)) return;
  await notices().onAccountWritten(event.params.key, before, after).catch(quietly(`account ${event.params.key}`));
});

const NOTICE_EVENTS = new Set(["agency.deletion_reminder", "agency.retention_started", "wallet.auto_recharge_disabled"]);
const billingNoticeOnEvent = onDocumentCreated({ document: "BillingEvent/{id}", retry: false }, async (event) => {
  const ev = event.data?.data?.() || null;
  if (!ev || !NOTICE_EVENTS.has(ev.type)) return;
  await notices().onEventCreated(event.params.id, ev).catch(quietly(`event ${event.params.id}`));
});

const TICK_BUDGET_MS = 4 * 60 * 1000;
const billingNoticeTick = onSchedule({ schedule: "every day 09:00", timeZone: "Asia/Kolkata", timeoutSeconds: 300, maxInstances: 1, retryCount: 0 }, async () => {
  const started = Date.now();
  const out = await notices().tick(undefined, { deadline: started + TICK_BUDGET_MS });
  console.log("[billingNoticeTick]", JSON.stringify({ ...out, ms: Date.now() - started }));
});

const RECONCILE_BUDGET_MS = 8 * 60 * 1000;
const billingReconcile = onSchedule({ schedule: "every day 04:00", timeZone: "Asia/Kolkata", timeoutSeconds: 540, memory: "512MiB", maxInstances: 1, retryCount: 0, ...billingSecretOptions() }, async () => {
  const started = Date.now();
  const { db } = require("../lib/admin");
  const { getPaymentProvider } = require("./providers/registry");
  const provider = getPaymentProvider();
  const { createReconciler } = require("./reconcile");
  const reconciler = createReconciler({
    db, provider,
    // Lazy: with the mock / no Razorpay the run stops before the billing service is ever built.
    applyPaymentOutcome: (args) => require("./hooks").billingService().applyPaymentOutcome(args),
    alert: (report) => notices().notifyReconciliation(report),
  });
  await reconciler.run({ deadline: started + RECONCILE_BUDGET_MS });
});

module.exports = { billingNoticeOnInvoice, billingNoticeOnAccount, billingNoticeOnEvent, billingNoticeTick, billingReconcile };
