/**
 * Platform billing invoices (BillingInvoice): numbering, GST, PDF, and what paying one does to its account
 * (port of service.applyPaid / invoiceTotals / gstForLines / reserveTaxNumber / supersededReason).
 *
 * Numbers: `number` INV-YYYYMM-0001 (one gap-free series per month, taken in the transaction that creates the invoice);
 * with GST on for the seller (BillingConfig/tax_profile for the platform, an agency's billing_details.gst_seller for its
 * sub-accounts) the tax invoice number <prefix>/<FY>/<seq> (gst.formatDocNumber, one series per seller and Indian
 * financial year) is issued when the invoice is PAID (time of supply), like Firebase. Until then it is a proforma.
 *
 * No payment gateway (DECISIONS.md #10): an invoice is paid by the platform admin recording the payment
 * (bank transfer, UPI, cheque, ...) through payInvoice(), or later by a provider webhook through the same function.
 */
import { BRAND } from "../lib/brand.js";
import { createHash } from "node:crypto";
import { withTx } from "../db/tx.js";
import { core, gst, taxPdf, bad, precondition, MICROS_PER_MINOR, curOf, isoOrNull } from "./core.js";
import { getAccount, saveAccount, logEvent, platformTaxProfile, agencyKey } from "./accounts.js";

const RENEWABLE = ["trialing", "active", "past_due", "unpaid", "paused"];
const OPEN = ["open", "pending", "requires_action"];
export const LOCK_CLEAR = {
  trial_end: null, cancel_at_period_end: false, canceled_at: null, terminated_at: null, deletion_reminders_sent: [],
  attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, pause: null,
};
const ACTOR = { type: "system", id: "billing" };

const hashKey = (...parts) => createHash("sha256").update(parts.map((p) => (p === undefined || p === null ? "" : String(p))).join("|")).digest("base64url").slice(0, 22);
export const invoiceIdFor = (kind, ...parts) => `${kind}_${hashKey(...parts)}`;
export const kindOf = (inv) => inv?.on_paid?.kind || (["subscription", "saas"].includes(inv?.type) ? "renewal" : null);

/** Takes the next number of a gap-free series in `tx` (rolled back with it). */
export async function nextInSeries(tx, series, start = 1) {
  const { rows } = await tx.query(
    `INSERT INTO billing_number_series (series, next) VALUES ($1, $2::bigint + 1)
     ON CONFLICT (series) DO UPDATE SET next = billing_number_series.next + 1, updated_at = now() RETURNING next - 1 AS n`,
    [series, start],
  );
  return Number(rows[0].n);
}

/* ---- GST ------------------------------------------------------------------------------------------------------- */

/** An agency's seller profile from its billing details (identity + gst_seller settings), or null when off / invalid. */
export function agencySellerProfile(bd) {
  const gs = bd?.gst_seller;
  if (!gs?.enabled) return null;
  try {
    const p = gst.cleanSellerProfile({
      ...gs, gstin: bd.gstin || "", legal_name: bd.legal_name || bd.name || "", state_code: bd.state_code || "", pan: bd.pan || "",
      address: { line1: bd.address?.line1 || "", city: bd.address?.city || "", postal_code: bd.address?.postal_code || "" },
    });
    return { ...p, name: bd.name || p.legal_name, email: bd.email || "", phone: bd.phone || "" };
  } catch {
    return null;
  }
}

/** The buyer of an account's invoices, from its billing details: GSTIN (B2B), state, country (India unless set). */
export function buyerOf(acc) {
  const bd = acc.billing_details || {};
  const gstin = bd.gstin || (gst.validateGstin(bd.tax_id).ok ? bd.tax_id : "");
  const address = [bd.address?.line1, bd.address?.city, bd.address?.postal_code].filter(Boolean).join(", ");
  try {
    return gst.cleanBuyer({ name: bd.legal_name || bd.name || "", gstin, state_code: bd.state_code, country: bd.address?.country || "IN", address });
  } catch {
    return { name: bd.legal_name || bd.name || "", gstin: "", state_code: "", country: String(bd.address?.country || "IN").toUpperCase(), address };
  }
}

/** { seller_key, profile, buyer } when the account's invoices carry GST, else null. */
export async function taxContext(db, acc) {
  let seller = null;
  if (String(acc.id || "").startsWith("sub_")) {
    if (acc.agency_id) {
      const ag = await getAccount(db, agencyKey(acc.agency_id));
      const p = agencySellerProfile(ag?.billing_details);
      if (p) seller = { key: agencyKey(acc.agency_id), profile: p };
    }
  } else {
    const p = await platformTaxProfile(db);
    if (p) seller = { key: "platform", profile: p };
  }
  return seller ? { seller_key: seller.key, profile: seller.profile, buyer: buyerOf(acc) } : null;
}

function gstForLines(tax, items, subtotal, description = "") {
  const p = tax.profile;
  const sac = p.default_sac || gst.DEFAULT_SAC;
  const rate = p.default_gst_rate ?? gst.DEFAULT_GST_RATE;
  const charges = items.every((l) => (Number(l.amount_cents) || 0) >= 0);
  const lines = charges
    ? items.filter((l) => l.amount_cents > 0).map((l) => ({ name: l.description, hsn_sac: sac, qty: 1, unit_minor: l.amount_cents, gst_rate: rate }))
    : [{ name: String(description || items.map((l) => l.description).join("; ")).slice(0, 200), hsn_sac: sac, qty: 1, unit_minor: subtotal, gst_rate: rate }];
  return gst.buildGst({ seller: p, buyer: tax.buyer, lines });
}

function taxLinesOf(g) {
  const t = g.totals;
  const rate = g.lines[0]?.gst_rate ?? 0;
  if (t.cgst_minor || t.sgst_minor) return [{ description: `CGST ${rate / 2}%`, amount_cents: t.cgst_minor, kind: "tax" }, { description: `SGST ${rate / 2}%`, amount_cents: t.sgst_minor, kind: "tax" }];
  if (t.igst_minor) return [{ description: `IGST ${rate}%`, amount_cents: t.igst_minor, kind: "tax" }];
  return [];
}

/** Lines -> what the invoice charges (GST added to the charges; account credit then pays part of the total). Pure. */
export function invoiceTotals(acc, lines, tax = null, description = "") {
  const items = lines.filter((l) => !["tax", "credit"].includes(l.kind));
  const subtotal = items.reduce((s, l) => s + l.amount_cents, 0);
  const g = tax && subtotal > 0 ? gstForLines(tax, items, subtotal, description) : null;
  const total = g ? g.totals.total_minor : subtotal;
  const credit = Math.max(Number(acc.credit_cents) || 0, 0);
  const creditUsed = total > 0 ? Math.min(credit, total) : 0;
  const all = [
    ...items.map((l) => ({ ...l })), ...(g ? taxLinesOf(g) : []),
    ...(creditUsed > 0 ? [{ description: "Account credit applied", amount_cents: -creditUsed, ...(g ? { kind: "credit" } : {}) }] : []),
  ];
  return { lines: all, subtotal, creditUsed, creditCreated: total < 0 ? -total : 0, due: Math.max(total - creditUsed, 0), gst: g };
}

/* ---- rows ------------------------------------------------------------------------------------------------------ */

export function invoiceFromRow(r) {
  if (!r) return null;
  return { ...(r.doc || {}), id: r.id, account_key: r.account_key, agency_id: r.agency_id, number: r.number, tax_number: r.tax_number, status: r.status, type: r.type, currency: r.currency, total_minor: Number(r.total_minor) || 0 };
}

async function writeInvoice(db, inv) {
  const { id, account_key: ak, agency_id: ag, number, tax_number: tn, seller_key: sk, status, type, currency, total_minor: total, ...rest } = inv;
  await db.query(
    `INSERT INTO billing_invoices (id, account_key, agency_id, number, tax_number, seller_key, status, type, currency, total_minor, due_at, doc, created_at, paid_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, coalesce($13::timestamptz, now()), $14, now())
     ON CONFLICT (id) DO UPDATE SET number = EXCLUDED.number, tax_number = EXCLUDED.tax_number, seller_key = EXCLUDED.seller_key, status = EXCLUDED.status,
       total_minor = EXCLUDED.total_minor, due_at = EXCLUDED.due_at, doc = EXCLUDED.doc, paid_at = EXCLUDED.paid_at, updated_at = now()`,
    [id, ak, ag || null, number || null, tn || null, sk || inv.gst_seller_key || null, status, type || null, currency || "usd", Math.round(Number(total) || 0),
      inv.due_at ? new Date(inv.due_at) : null, rest, inv.created_at || null, inv.paid_at ? new Date(inv.paid_at) : null],
  );
}

export async function getInvoice(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM billing_invoices WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`, [id]);
  return invoiceFromRow(rows[0]);
}

export async function listInvoices(db, key, { limit = 300 } = {}) {
  const { rows } = await db.query("SELECT * FROM billing_invoices WHERE account_key = $1 ORDER BY created_at DESC LIMIT $2", [key, limit]);
  return rows.map(invoiceFromRow);
}

/**
 * Creates an open invoice for `acc` (idempotent per `spec.id`: the same request on the same account state is the
 * same invoice). `tx` must be a transaction client. -> { invoice, created }
 */
export async function createInvoice(tx, acc, spec, now = Date.now()) {
  const id = spec.id || invoiceIdFor("inv", acc.id, now, Math.random());
  const existing = await getInvoice(tx, id, { forUpdate: true });
  if (existing) return { invoice: existing, created: false };
  const tax = await taxContext(tx, acc);
  const totals = invoiceTotals(acc, spec.lines || [], tax, spec.description);
  const month = core.periodKey(now);
  const n = await nextInSeries(tx, `inv:${month}`);
  const inv = {
    id, account_key: acc.id, agency_id: acc.agency_id || null, scope: acc.scope, number: `INV-${month}-${String(n).padStart(4, "0")}`,
    status: totals.due > 0 ? "open" : "paid", type: spec.type || "manual", description: spec.description || "", currency: curOf(acc),
    lines: totals.lines, subtotal_minor: totals.subtotal, total_minor: totals.due, total_cents: totals.due,
    credit_used_minor: totals.creditUsed, credit_created_minor: totals.creditCreated, credit_reserved: totals.creditUsed > 0,
    gst: totals.gst || null, gst_seller_key: tax?.seller_key || null, tax_prefix: tax?.profile?.invoice_prefix || "INV", seller_key: tax?.seller_key || null,
    period_start: spec.period_start ?? null, period_end: spec.period_end ?? null,
    on_paid: spec.on_paid || null, on_failed: spec.on_failed || null, provider: "manual",
    due_at: spec.due_at ? new Date(spec.due_at).toISOString() : new Date(now).toISOString(),
    attempt_count: 0, created_at: new Date(now).toISOString(), created_by: spec.by || null,
  };
  if (totals.creditUsed > 0) {
    await saveAccount(tx, { ...acc, credit_cents: Math.max((Number(acc.credit_cents) || 0) - totals.creditUsed, 0) }, now);
  }
  await writeInvoice(tx, inv);
  await logEvent(tx, "invoice.created", acc, { invoice: id, number: inv.number, amount: inv.total_minor, currency: inv.currency, type: inv.type });
  return { invoice: inv, created: true };
}

/** Why paying `inv` must not apply it to the account any more (port of supersededReason), or null. */
function supersededReason(a, inv, op, kind, now) {
  if (!kind || kind === "wallet_credit") return null;
  if (a.status === "suspended" || a.platform_suspended) return "suspended";
  const changed = op.expect && Object.entries(op.expect).some(([k, v]) => (a[k] ?? null) !== v);
  if (kind === "renewal") {
    if (!RENEWABLE.includes(a.status)) return `inactive:${a.status}`;
    if (op.from_period_end !== undefined && (a.current_period_end ?? null) !== op.from_period_end) return "period_changed";
  } else if (kind === "plan") {
    if (changed) return "account_changed";
  } else if (kind === "addon") {
    if (a.addons?.[op.addon_id]) return "already_enabled";
  }
  return null;
}

/** What a paid invoice does to its account (pure, port of applyPaid). -> { acc, walletCredit, events, superseded } */
export function applyPaid(acc, inv, now) {
  const a = { ...acc, wallet: { ...(acc.wallet || {}) } };
  const op = inv.on_paid || {};
  const kind = kindOf(inv);
  const events = [["invoice.paid", { invoice: inv.id, amount: inv.total_minor, currency: inv.currency || "usd" }]];
  const why = supersededReason(a, inv, op, kind, now);
  if (why) {
    events.push(["invoice.superseded", { invoice: inv.id, reason: why, amount: inv.total_minor }]);
    return { acc: a, walletCredit: 0, events, superseded: why };
  }
  a.credit_cents = Math.max(Number(a.credit_cents) || 0, 0) + (inv.credit_created_minor || 0);
  let walletCredit = 0;
  if (kind === "plan") {
    if (op.clear_lock) Object.assign(a, LOCK_CLEAR);
    Object.assign(a, op.patch || {});
    if (op.event) events.push([op.event, op.event_data || {}]);
  } else if (kind === "renewal") {
    const interval = op.interval || (a.pause?.active ? "monthly" : a.interval);
    if ((inv.attempt_count || 0) <= 1 && op.period_end && op.period_end > now) {
      a.current_period_start = op.period_start;
      a.current_period_end = op.period_end;
    } else if (!a.current_period_end || a.current_period_end <= now) {
      // Paid after its period started (dunning, a late bank transfer): access restarts now (GHL-style).
      a.current_period_start = now;
      a.current_period_end = core.addPeriod(now, interval);
    }
    a.status = a.pause?.active ? "paused" : "active";
    Object.assign(a, { trial_end: null, attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, terminated_at: null, deletion_reminders_sent: [], final_reminder_at: null });
    if (op.snapshot && !a.price_snapshot) Object.assign(a, { price_snapshot: op.snapshot, price_minor: op.snapshot.amount_minor, plan_version: op.snapshot.plan_version });
  } else if (kind === "wallet_credit") {
    walletCredit = Number(op.amount_micros) || 0;
    events.push(["wallet.topped_up", { invoice: inv.id, amount_micros: walletCredit }]);
  } else if (kind === "addon") {
    a.addons = { ...(a.addons || {}), [op.addon_id]: { added_at: new Date(now).toISOString(), price_minor: op.price_minor ?? null, currency: inv.currency || curOf(a) } };
    events.push(["customer.subscription.updated", { addon: op.addon_id, enabled: true }]);
  }
  return { acc: a, walletCredit, events, superseded: null };
}

/**
 * Records a payment for an invoice and applies it (platform admin "mark paid", or a provider confirmation later).
 * Idempotent: a paid invoice answers { already: true }. Issues the GST tax invoice number when the invoice has GST.
 *   method: bank_transfer | upi | cheque | cash | other | <provider name>;  reference: UTR / cheque no. / payment id
 */
export async function payInvoice(pool, invoiceId, { method = "bank_transfer", reference = "", by = null, now = Date.now() } = {}) {
  const out = await withTx(pool, ACTOR, async (tx) => {
    const inv = await getInvoice(tx, invoiceId, { forUpdate: true });
    if (!inv) throw bad("Invoice not found.");
    if (inv.status === "paid") return { already: true, invoice: inv };
    if (inv.status === "void") throw precondition("This invoice was voided. Create a new one instead.");
    const acc = await getAccount(tx, inv.account_key, { forUpdate: true });
    if (!acc) throw precondition("Billing account not found.");
    const r = applyPaid(acc, inv, now);
    const paid = { ...inv, status: "paid", paid_at: new Date(now).toISOString(), paid_via: method, payment_reference: String(reference || "").slice(0, 120), paid_by: by, superseded: r.superseded || null, needs_refund: Boolean(r.superseded) };
    if (inv.gst && !inv.tax_number) {
      const prefix = inv.tax_prefix || "INV";
      const day = gst.istDate(now);
      const fy = gst.financialYear(day);
      const seq = await nextInSeries(tx, `tax:${inv.seller_key || "platform"}:invoice:${fy.start}`);
      let number;
      try { number = gst.formatDocNumber(prefix, fy.short, seq); } catch { number = gst.formatDocNumber("INV", fy.short, seq); }
      Object.assign(paid, { tax_number: number, tax_date: day });
    }
    await writeInvoice(tx, paid);
    let next = r.superseded ? acc : await saveAccount(tx, r.acc, now);
    if (r.walletCredit > 0) {
      const { rows } = await tx.query("UPDATE billing_accounts SET balance_micros = balance_micros + $2, updated_at = now() WHERE id = $1 RETURNING balance_micros", [acc.id, r.walletCredit]);
      const after = Number(rows[0].balance_micros);
      await tx.query(
        `INSERT INTO wallet_transactions (id, account_key, agency_id, type, ref, description, amount_micros, balance_after_micros, doc, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, to_timestamp($10 / 1000.0)) ON CONFLICT (id) DO NOTHING`,
        [`wt_${inv.id}`, acc.id, acc.agency_id || null, inv.on_paid?.tx_type || "topup", inv.id, inv.on_paid?.tx_description || "Wallet top-up", r.walletCredit, after, { method, reference: paid.payment_reference }, now],
      );
      next = await getAccount(tx, acc.id);
    }
    for (const [type, data] of r.events) await logEvent(tx, type, next, data);
    // The account's other open period invoices are obsolete once one is paid.
    if (["renewal", "plan"].includes(kindOf(inv)) && !r.superseded) {
      await tx.query("UPDATE billing_invoices SET status = 'void', doc = doc || $3, updated_at = now() WHERE account_key = $1 AND id <> $2 AND status = ANY($4::text[]) AND type IN ('subscription', 'saas')",
        [acc.id, inv.id, { void_reason: "superseded_by_payment", voided_at: new Date(now).toISOString() }, OPEN]);
    }
    return { invoice: paid, account: next, superseded: r.superseded };
  });
  return out;
}

export async function voidInvoice(pool, invoiceId, { reason = "voided", by = null, now = Date.now() } = {}) {
  return withTx(pool, ACTOR, async (tx) => {
    const inv = await getInvoice(tx, invoiceId, { forUpdate: true });
    if (!inv) throw bad("Invoice not found.");
    if (inv.status === "paid") throw precondition("A paid invoice cannot be voided. Record a refund instead.");
    if (inv.status === "void") return { ok: true, already: true };
    await writeInvoice(tx, { ...inv, status: "void", void_reason: reason, voided_at: new Date(now).toISOString(), voided_by: by });
    // Credit the invoice had reserved comes back to the account.
    if (inv.credit_reserved && inv.credit_used_minor > 0) {
      const acc = await getAccount(tx, inv.account_key, { forUpdate: true });
      if (acc) await saveAccount(tx, { ...acc, credit_cents: (Number(acc.credit_cents) || 0) + inv.credit_used_minor }, now);
    }
    await logEvent(tx, "invoice.voided", { id: inv.account_key, agency_id: inv.agency_id }, { invoice: inv.id, reason });
    return { ok: true };
  });
}

/** -> { filename, base64 } (the Firebase invoice_pdf answer). */
export function invoicePdf(inv, { brand = BRAND.name, buyerName = "" } = {}) {
  const buf = taxPdf.billingDocumentPdf("invoice", inv, { brand, buyerName });
  const name = String(inv.tax_number || inv.number || inv.id).replace(/[^A-Za-z0-9._-]+/g, "-");
  return { filename: `${name}.pdf`, base64: Buffer.from(buf).toString("base64") };
}

export const invoiceView = (inv) => ({
  ...inv, on_paid: undefined, created_at: inv.created_at, paid_at: inv.paid_at || null, due_at: inv.due_at || null,
  period_start: isoOrNull(inv.period_start), period_end: isoOrNull(inv.period_end), amount_micros: (inv.total_minor || 0) * MICROS_PER_MINOR,
});
