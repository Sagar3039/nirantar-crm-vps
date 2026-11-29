/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/documents/sweep.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Documents & Contracts - the daily job (run from the existing automationBirthdays schedule, see
 * functions/src/automation/triggers.js; no new Cloud Function):
 *   - open documents past expires_at -> "expired" (+ DocumentEvent)
 *   - automatic reminders: reminders.enabled, every `every_days` since the send / last reminder, at most `max`
 *     (the same path as documentRemind: a fresh link per waiting signer, older links keep working)
 *   - completed documents whose invoice could not be created yet (payment_pending) -> retried
 * Each document is isolated: one failure is logged and the rest carry on. Stops at `deadline` (ms).
 */
const M = require("./model.cjs") /* VPS: was ./model */;

function createSweep(ctx, sending) {
  async function sweep({ deadline = Infinity, max = 2000 } = {}) {
    const out = { checked: 0, expired: 0, reminded: 0, invoices: 0, errors: [] };
    const late = () => Date.now() > deadline;
    const snap = await ctx.db().collection("Document").where("status", "in", M.OPEN_STATUSES).limit(max).get();
    for (const d of snap.docs) {
      if (late()) break;
      const doc = d.data();
      if (!doc || !Array.isArray(doc.blocks) || !doc.sub_account_id) continue;
      out.checked += 1;
      try {
        if (M.isExpired(doc, ctx.nowMs())) {
          const r = await ctx.expireIfDue(ctx.docRef(d.id), d.id);
          if (r.changed) out.expired += 1;
          continue;
        }
        if (M.reminderDue(doc, ctx.nowMs())) {
          const r = await sending.remind({ accountId: doc.sub_account_id, documentId: d.id, auto: true });
          out.reminded += r.reminded || 0;
        }
      } catch (err) {
        if (err?.reason === "nobody_waiting") continue;
        out.errors.push(`${d.id}: ${err?.message || err}`);
      }
    }
    const pending = await ctx.db().collection("Document").where("payment_pending", "==", true).limit(200).get();
    for (const d of pending.docs) {
      if (late()) break;
      try {
        if (await ctx.settlePayment(d.id)) out.invoices += 1;
      } catch (err) {
        out.errors.push(`${d.id} (invoice): ${err?.message || err}`);
      }
    }
    return out;
  }
  return { sweep };
}

module.exports = { createSweep };
