/**
 * Payment records as the contact page, the Payments list and text-to-pay show them. Pure: importable from Node tests
 * (tests/field-sweep.test.js).
 */

const toTime = (v) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "object" && typeof v.toDate === "function") return v.toDate().getTime();
  if (typeof v === "object" && typeof v.seconds === "number") return v.seconds * 1000;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/**
 * A legacy `Payment` record (read-only, from before the Payments module). Writers used `method` or `payment_method`,
 * `paid` or `completed`, and ISO strings or Firestore Timestamps for `created_date`; the contact page and the Payments
 * list each read one spelling, so one of them always showed a blank method or the wrong colour.
 */
export function paymentRecordView(payment) {
  const p = payment || {};
  const status = String(p.status || "recorded");
  const t = toTime(p.created_date ?? p.created_at ?? null);
  return {
    method: String(p.payment_method || p.method || "").replace(/_/g, " "),
    status,
    paid: ["paid", "completed", "succeeded"].includes(status.toLowerCase()),
    date: t === null ? null : new Date(t),
  };
}

/** Invoices a customer can still pay from a link: sent or part-paid (functions/src/billing/payments.js), with a page. */
export function payableInvoices(invoices) {
  return (Array.isArray(invoices) ? invoices : []).filter((x) => x && x.public_token && (x.status === "sent" || x.status === "partially_paid"));
}

/** What is left to pay on an invoice (amount_due_cents) or a link's total, in minor units. */
export function payItemAmount(item) {
  const due = Number(item?.amount_due_cents);
  return Number.isFinite(due) && item?.amount_due_cents !== null && item?.amount_due_cents !== undefined ? due : Number(item?.total_cents) || 0;
}
