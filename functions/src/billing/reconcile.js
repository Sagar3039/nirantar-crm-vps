/**
 * Nightly reconciliation of provider payments against our records (backlog B18, TARGET_ARCHITECTURE section 8.6).
 *
 * For the last N days (BillingConfig/reconcile.days, default 7) it lists the provider's payments and refunds through the
 * adapter (one page per call, paced between pages; the Razorpay client retries 429 / 5xx itself) and compares them
 * with BillingProviderOrder (order -> our invoice), BillingInvoice and WalletTransaction:
 *
 *   a  captured_without_invoice   money captured at the provider, no invoice of ours (unknown order / invoice gone)
 *      captured_invoice_unpaid    captured, but our invoice is open / void / requires_action
 *      duplicate_capture          captured for an invoice that another payment already paid
 *   b  paid_without_payment       invoice paid through the provider but no provider payment id on it
 *      paid_payment_not_captured  invoice paid, the provider says that payment is not captured (or does not exist)
 *   c  amount_mismatch / currency_mismatch / refund_amount_mismatch
 *   d  refund_not_recorded        refund processed at the provider, not on the invoice
 *      refund_not_in_wallet       wallet top-up refund on the invoice without its wallet debit
 *      refund_failed_not_recorded provider says the refund failed, we still count it
 *      refund_unmatched           refund of a payment we cannot place
 *   e  stuck_pending              invoice pending longer than BillingConfig/reconcile.pending_hours (default 72): the
 *                                 provider's latest state is fetched and a FINAL one (succeeded / failed) is applied
 *                                 through the engine's applyPaymentOutcome (source "reconcile"), once
 *      also: setup_not_refunded (the INR 1 authorisation of a saved method kept), authorized_not_captured
 *
 * Writes BillingReconciliation/{YYYY-MM-DD, IST} (server-only: ids, amounts and statuses, nothing personal) and, only
 * when there are findings, alerts the platform admins (bell + e-mail, billing/notices.js).
 *
 * Money is never changed here except through applyPaymentOutcome for stuck-pending invoices. With the mock provider
 * (or Razorpay not configured) it does nothing but log once.
 */
const core = require("./core");

const PAID = ["paid", "refunded", "partially_refunded"];
const HOUR = 60 * 60 * 1000;
const DEFAULTS = {
  days: 7, pendingHours: 72, pageSize: 100, maxPages: 50, pageDelayMs: 250, fetchDelayMs: 100, maxFetches: 300,
  maxFindings: 500, authorizedHours: 24, setupRefundHours: 48,
};
const CHECK = {
  captured_without_invoice: "a", captured_invoice_unpaid: "a", duplicate_capture: "a",
  paid_without_payment: "b", paid_payment_not_captured: "b",
  amount_mismatch: "c", currency_mismatch: "c", refund_amount_mismatch: "c",
  refund_not_recorded: "d", refund_not_in_wallet: "d", refund_failed_not_recorded: "d", refund_unmatched: "d",
  stuck_pending: "e",
  setup_not_refunded: "other", authorized_not_captured: "other",
};

const dueOf = (inv) => inv?.total_minor ?? inv?.total_cents ?? 0;
const toMs = (v) => (typeof v === "number" ? v : v ? Date.parse(v) || null : null);
const lower = (v) => (v ? String(v).toLowerCase() : null);
/** The report's day: the IST calendar date the run belongs to. */
const reportDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ""));

const warned = new Set();
function warnOnce(logger, key, msg) {
  if (warned.has(key)) return;
  warned.add(key);
  logger.info(msg);
}

function createReconciler({
  db,
  provider,
  applyPaymentOutcome,
  alert = null,
  clock = () => Date.now(),
  timer = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  logger = console,
  options = {},
} = {}) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();

  /** Why this provider cannot be reconciled (null when it can). */
  function unsupported() {
    if (!provider) return "no payment provider";
    if (provider.name === "mock") return "the mock provider moves no money";
    if (!provider.configured) return `${provider.name} is not configured (${provider.problem || "unavailable"})`;
    if (typeof provider.listPayments !== "function" || typeof provider.listRefunds !== "function" || typeof provider.fetchPayment !== "function") {
      return `the ${provider.name} adapter cannot list payments`;
    }
    return null;
  }

  async function settings() {
    const snap = await col("BillingConfig").doc("reconcile").get().catch(() => null);
    const c = (snap && snap.exists && snap.data()) || {};
    const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
    return {
      ...DEFAULTS, ...options,
      days: int(c.days, 1, 60) ?? options.days ?? DEFAULTS.days,
      pendingHours: int(c.pending_hours, 1, 24 * 30) ?? options.pendingHours ?? DEFAULTS.pendingHours,
    };
  }

  async function getMany(coll, ids) {
    const out = new Map();
    // Payment notes are not ours to trust (a dashboard payment link can carry any "reference"): plain ids only.
    const list = [...new Set(ids.filter(Boolean).map(String))].filter((id) => /^[A-Za-z0-9_-]{1,200}$/.test(id));
    for (let i = 0; i < list.length; i += 100) {
      const refs = list.slice(i, i + 100).map((id) => col(coll).doc(id));
      const snaps = typeof db.getAll === "function" ? await db.getAll(...refs) : await Promise.all(refs.map((r) => r.get()));
      snaps.forEach((s, j) => out.set(list[i + j], s.exists ? { id: list[i + j], ...s.data() } : null));
    }
    return out;
  }

  /**
   * Runs one reconciliation. Returns the report (also written to BillingReconciliation/{date}), or { skipped } when
   * the provider cannot be reconciled. `deadline`: wall-clock ms (timer()) to stop at; the report then says complete:
   * false and the next night's overlapping window covers the rest.
   */
  async function run({ now = clock(), deadline = Infinity } = {}) {
    const why = unsupported();
    if (why) {
      warnOnce(logger, `skip:${provider?.name}:${why}`, `[billingReconcile] skipped: ${why}.`);
      return { skipped: why };
    }
    const cfg = await settings();
    const from = now - cfg.days * core.DAY;
    const startedAt = timer();
    const report = {
      date: reportDate(now), provider: provider.name, mode: provider.mode || null,
      window: { from: iso(from), to: iso(now), days: cfg.days }, pending_threshold_hours: cfg.pendingHours,
      started_at: iso(now), complete: true,
      totals: { provider_payments: 0, captured: 0, provider_refunds: 0, paid_invoices_checked: 0, pending_invoices_checked: 0, fetches: 0 },
      counts: {}, by_severity: {}, findings: [], findings_total: 0, resolved: 0,
    };
    const seen = new Set();
    const finding = (type, severity, data) => {
      const k = [type, data.invoice_id, data.payment_id, data.refund_id].join("|");
      if (seen.has(k)) return;
      seen.add(k);
      report.findings_total++;
      report.counts[type] = (report.counts[type] || 0) + 1;
      report.by_severity[severity] = (report.by_severity[severity] || 0) + 1;
      if (report.findings.length < cfg.maxFindings) report.findings.push(clean({ type, check: CHECK[type] || "other", severity, ...data }));
    };
    const outOfTime = () => timer() > deadline;

    // Rate-limited provider reads, cached per run (`fresh`: skip the cache, e.g. the listing's copy of a payment).
    const fetched = new Map();
    let lastFetch = 0;
    async function fetchPayment(paymentId, { fresh = false } = {}) {
      if (!paymentId) return null;
      if (!fresh && fetched.has(paymentId)) return fetched.get(paymentId);
      if (report.totals.fetches >= cfg.maxFetches || outOfTime()) {
        report.complete = false;
        return undefined; // not looked up (budget): callers treat it as unknown, not as missing
      }
      const wait = cfg.fetchDelayMs - (timer() - lastFetch);
      if (lastFetch && wait > 0) await sleep(wait);
      lastFetch = timer();
      report.totals.fetches++;
      let p = null;
      try {
        p = await provider.fetchPayment({ paymentId });
      } catch (err) {
        if (err?.code !== "not-found" && !/does not exist/i.test(err?.message || "")) {
          report.complete = false;
          logger.warn(`[billingReconcile] payment ${paymentId} not fetched: ${err?.message}`);
          return undefined;
        }
      }
      fetched.set(paymentId, p);
      return p;
    }
    fetchPayment.remember = (p) => p?.paymentId && fetched.set(p.paymentId, p);

    async function listAll(fn) {
      const items = [];
      for (let skip = 0, pages = 0; ; skip += cfg.pageSize) {
        if (pages >= cfg.maxPages || outOfTime()) { report.complete = false; break; }
        if (pages) await sleep(cfg.pageDelayMs);
        const page = await fn({ from, to: now, count: cfg.pageSize, skip });
        pages++;
        const got = page?.items || [];
        items.push(...got);
        if (got.length < cfg.pageSize) break;
      }
      return items;
    }

    // ---- 1. What the provider has.
    const payments = await listAll((a) => provider.listPayments(a));
    const refunds = await listAll((a) => provider.listRefunds(a));
    report.totals.provider_payments = payments.length;
    report.totals.provider_refunds = refunds.length;
    for (const p of payments) fetched.set(p.paymentId, p); // later lookups use the listing first (no extra calls)
    const paysByOrder = new Map();
    for (const p of payments) if (p.orderId) paysByOrder.set(p.orderId, [...(paysByOrder.get(p.orderId) || []), p]);

    const orders = await getMany("BillingProviderOrder", [...paysByOrder.keys()].map((o) => `${provider.name}_${o}`));
    const orderOf = (orderId) => (orderId ? orders.get(`${provider.name}_${orderId}`) || null : null);
    const invoices = await getMany("BillingInvoice", payments.flatMap((p) => [orderOf(p.orderId)?.reference, p.reference]));

    // ---- 2. Every captured payment has a paid invoice of ours, for the same amount and currency (a, c).
    for (const p of payments) {
      const age = now - (toMs(p.createdAt) || now);
      if (p.rawStatus === "authorized") {
        if (age > cfg.authorizedHours * HOUR) finding("authorized_not_captured", "low", { payment_id: p.paymentId, order_id: p.orderId, provider_amount_minor: p.amountMinor, provider_currency: p.currency });
        continue;
      }
      if (!(p.status === "succeeded" || p.captured)) continue; // created / failed: no money moved
      report.totals.captured++;
      const m = orderOf(p.orderId);
      if (m?.kind === "setup") {
        // The INR 1 authorisation of a saved payment method is refunded by the engine right away.
        if (p.amountMinor > 0 && (p.amountRefundedMinor || 0) < p.amountMinor && age > cfg.setupRefundHours * HOUR) {
          finding("setup_not_refunded", "low", { payment_id: p.paymentId, order_id: p.orderId, account_key: m.account_key, provider_amount_minor: p.amountMinor, provider_currency: p.currency });
        }
        continue;
      }
      const invId = m?.reference || (invoices.get(p.reference) ? p.reference : null);
      const inv = invId ? invoices.get(invId) : null;
      if (!inv) {
        finding("captured_without_invoice", m ? "high" : "medium", {
          payment_id: p.paymentId, order_id: p.orderId, invoice_id: invId || undefined, account_key: m?.account_key,
          provider_amount_minor: p.amountMinor, provider_currency: p.currency, detail: m ? "invoice_missing" : "unknown_order",
        });
        continue;
      }
      const base = { invoice_id: inv.id, account_key: inv.account_key, payment_id: p.paymentId, order_id: p.orderId };
      if (p.amountMinor !== dueOf(inv)) finding("amount_mismatch", "high", { ...base, amount_minor: dueOf(inv), provider_amount_minor: p.amountMinor });
      if (p.currency && lower(p.currency) !== lower(inv.currency || "usd")) finding("currency_mismatch", "high", { ...base, currency: inv.currency, provider_currency: p.currency });
      const linked = inv.provider_charge_id === p.paymentId || (inv.extra_payment_ids || []).includes(p.paymentId);
      if (PAID.includes(inv.status)) {
        if (!linked && inv.provider_charge_id) finding("duplicate_capture", "high", { ...base, provider_amount_minor: p.amountMinor, detail: `invoice paid by ${inv.provider_charge_id}` });
      } else if (inv.status !== "pending" && p.amountMinor === dueOf(inv)) {
        // Pending invoices are step 3's (fetch-latest + the outcome path), once they are old enough.
        finding("captured_invoice_unpaid", "high", { ...base, provider_amount_minor: p.amountMinor, provider_status: p.rawStatus || p.status, detail: `invoice ${inv.status}` });
      }
    }

    // ---- 3. Invoices stuck in pending: fetch the provider's latest state and apply a final one (e).
    const pendingMs = cfg.pendingHours * HOUR;
    for (let after = null; ;) {
      if (outOfTime()) { report.complete = false; break; }
      let q = col("BillingInvoice").where("status", "==", "pending").orderBy("__name__").limit(200);
      if (after) q = q.startAfter(after);
      const snap = await q.get();
      for (const d of snap.docs) {
        const inv = { id: d.id, ...d.data() };
        if (inv.provider !== provider.name) continue;
        const started = toMs(inv.attempt_started_at || inv.created_at);
        if (!started || now - started < pendingMs) continue;
        report.totals.pending_invoices_checked++;
        await resolvePending(inv, { finding, fetchPayment, paysByOrder, report });
      }
      if (snap.docs.length < 200) break;
      after = snap.docs[snap.docs.length - 1].id;
    }

    // ---- 4. Every invoice paid through the provider in the window has a captured payment (b, c).
    const fromIso = iso(from);
    for (let after = null; ;) {
      if (outOfTime()) { report.complete = false; break; }
      let q = col("BillingInvoice").where("paid_at", ">=", fromIso).orderBy("paid_at").orderBy("__name__").limit(200);
      if (after) q = q.startAfter(...after);
      const snap = await q.get();
      for (const d of snap.docs) {
        const inv = { id: d.id, ...d.data() };
        if (inv.provider !== provider.name || !PAID.includes(inv.status) || dueOf(inv) <= 0) continue;
        report.totals.paid_invoices_checked++;
        const base = { invoice_id: inv.id, account_key: inv.account_key, payment_id: inv.provider_charge_id || undefined };
        if (!inv.provider_charge_id) {
          finding("paid_without_payment", "high", { ...base, amount_minor: dueOf(inv), currency: inv.currency });
          continue;
        }
        let p = await fetchPayment(inv.provider_charge_id); // the listing's copy, or the fresher one step 3 fetched
        // Confirm with the provider before flagging: the listing can predate the capture.
        if (p && !(p.status === "succeeded" || p.captured)) p = await fetchPayment(inv.provider_charge_id, { fresh: true });
        if (p === undefined) continue; // not looked up this run
        if (!p || !(p.status === "succeeded" || p.captured)) {
          finding("paid_payment_not_captured", "high", { ...base, amount_minor: dueOf(inv), provider_status: p ? p.rawStatus || p.status : "not_found" });
          continue;
        }
        if (p.amountMinor !== dueOf(inv)) finding("amount_mismatch", "high", { ...base, amount_minor: dueOf(inv), provider_amount_minor: p.amountMinor });
        if (p.currency && lower(p.currency) !== lower(inv.currency || "usd")) finding("currency_mismatch", "high", { ...base, currency: inv.currency, provider_currency: p.currency });
      }
      if (snap.docs.length < 200) break;
      const last = snap.docs[snap.docs.length - 1];
      after = [last.data().paid_at, last.id];
    }

    // ---- 5. Refunds at the provider are on the invoice, and in the wallet for top-ups (d, c).
    for (const r of refunds) {
      if (outOfTime()) { report.complete = false; break; }
      if (r.status === "pending") continue;
      if (!r.paymentId) {
        if (r.status === "succeeded") finding("refund_unmatched", "medium", { refund_id: r.refundId, provider_amount_minor: r.amountMinor, provider_currency: r.currency });
        continue;
      }
      const snap = await col("BillingInvoice").where("provider_charge_id", "==", r.paymentId).limit(1).get();
      const inv = snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
      const base = { refund_id: r.refundId, payment_id: r.paymentId, invoice_id: inv?.id, account_key: inv?.account_key };
      if (!inv) {
        const p = await fetchPayment(r.paymentId);
        if (p === undefined) continue;
        const m = p?.orderId ? orderOf(p.orderId) || (await getMany("BillingProviderOrder", [`${provider.name}_${p.orderId}`])).get(`${provider.name}_${p.orderId}`) : null;
        if (m?.kind === "setup") continue; // the authorisation refund of a saved method: expected
        if (r.status === "succeeded") finding("refund_unmatched", "medium", { ...base, provider_amount_minor: r.amountMinor, provider_currency: r.currency, account_key: m?.account_key });
        continue;
      }
      const rec = inv.refunds?.[r.refundId] || null;
      if (r.status === "failed") {
        if (rec && rec.status !== "failed") finding("refund_failed_not_recorded", "medium", { ...base, amount_minor: rec.amount, provider_status: "failed" });
        continue;
      }
      if (!rec || rec.status === "failed") {
        finding("refund_not_recorded", "high", { ...base, provider_amount_minor: r.amountMinor, provider_currency: r.currency });
        continue;
      }
      if (Number.isFinite(r.amountMinor) && rec.amount !== r.amountMinor) finding("refund_amount_mismatch", "high", { ...base, amount_minor: rec.amount, provider_amount_minor: r.amountMinor });
      if (inv.type === "wallet_topup") {
        const w = await col("WalletTransaction").where("ref", "==", `refund:${r.refundId}`).limit(1).get();
        if (w.empty) finding("refund_not_in_wallet", "high", { ...base, amount_minor: rec.amount });
      }
    }

    // ---- 6. Report + alert.
    report.finished_at = iso(clock());
    report.duration_ms = timer() - startedAt;
    report.findings_truncated = Math.max(report.findings_total - report.findings.length, 0);
    report.alerted = false;
    if (report.findings_total > 0 && typeof alert === "function") {
      const a = await Promise.resolve().then(() => alert(report)).catch((err) => ({ status: "failed", error: err?.message }));
      report.alerted = a?.status === "done" || a?.status === "duplicate";
    }
    await col("BillingReconciliation").doc(report.date).set(report);
    logger.info(`[billingReconcile] ${report.date}: ${report.totals.provider_payments} payments, ${report.totals.provider_refunds} refunds, ${report.findings_total} findings, ${report.resolved} resolved, complete=${report.complete}`);
    return report;
  }

  /** Step 3 for one invoice: find its provider payment, fetch the latest state, apply it when final. */
  async function resolvePending(inv, { finding, fetchPayment, paysByOrder, report }) {
    const base = { invoice_id: inv.id, account_key: inv.account_key, amount_minor: dueOf(inv), currency: inv.currency };
    let paymentId = inv.provider_charge_id || null;
    let orderId = inv.provider_order_id || null;
    if (!orderId) {
      // The order is recorded before the provider can take a payment on it (BillingProviderOrder).
      const maps = await col("BillingProviderOrder").where("reference", "==", inv.id).limit(10).get();
      const m = maps.docs.map((d) => d.data()).find((x) => x.provider === provider.name && x.kind === "recurring" && (!x.attempt_key || x.attempt_key === inv.attempt_key));
      orderId = m?.order_id || null;
    }
    let live = null; // a payment read from the provider just now (no need to fetch it again)
    if (!paymentId && orderId) {
      const pickOf = (list) => list.find((c) => c.status === "succeeded") || list.find((c) => c.status === "pending") || list[list.length - 1] || null;
      const listed = paysByOrder.get(orderId) || null;
      if (listed) paymentId = pickOf(listed)?.paymentId || null;
      else if (typeof provider.fetchOrderPayments === "function") {
        live = pickOf((await provider.fetchOrderPayments({ orderId }).catch(() => null)) || []);
        paymentId = live?.paymentId || null;
      }
    }
    if (!paymentId) {
      finding("stuck_pending", "medium", { ...base, order_id: orderId, detail: "no_provider_payment" });
      return;
    }
    // Fetch-latest: always ask the provider now (the listing may be hours old).
    if (live) fetchPayment.remember(live);
    const p = live || (await fetchPayment(paymentId, { fresh: true }));
    if (p === undefined) return; // out of budget: the next run picks it up
    if (!p || !["succeeded", "failed"].includes(p.status)) {
      finding("stuck_pending", "medium", { ...base, payment_id: paymentId, order_id: orderId, provider_status: p ? p.rawStatus || p.status : "not_found", detail: "not_final_at_provider" });
      return;
    }
    // The engine's one outcome path: idempotent, order-safe, and it applies the invoice's effect exactly once.
    const out = await applyPaymentOutcome({
      reference: inv.id, status: p.status, paymentId: p.paymentId || paymentId, orderId: p.orderId || orderId,
      amountMinor: p.status === "succeeded" ? p.amountMinor : null, currency: p.status === "succeeded" ? p.currency : null,
      failure: p.status === "failed" ? p.failure || { code: "payment_failed", message: "The payment failed." } : null,
      channel: "off_session", source: "reconcile",
    });
    const resolution = out?.applied ? `applied_${out.applied}` : out?.ignored || out?.already || "no_change";
    if (out?.applied) report.resolved++;
    const ref = { ...base, payment_id: p.paymentId || paymentId, order_id: p.orderId || orderId };
    finding("stuck_pending", out?.applied ? "low" : "medium", { ...ref, provider_status: p.rawStatus || p.status, detail: resolution });
    if (out?.ignored === "amount_mismatch") finding("amount_mismatch", "high", { ...ref, provider_amount_minor: p.amountMinor });
    if (out?.ignored === "currency_mismatch") finding("currency_mismatch", "high", { ...ref, provider_currency: p.currency });
  }

  return { run, unsupported };
}

module.exports = { createReconciler, reportDate, CHECK, DEFAULTS };
