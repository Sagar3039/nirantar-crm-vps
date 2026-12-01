/**
 * Billing notices (BillingNotice; port of functions/src/billing/notices.js + noticeEmails.js, plain layout): one row per
 * deterministic notice id, queued by the billing code inside its transactions, sent by the worker through the SES email
 * service (workflows/ses.js; WORKFLOW_EMAIL_FROM + AWS credentials). Exactly once: a row is claimed (attempts + 1)
 * before sending and marked sent after; a queue call for an id that exists does nothing.
 *
 *   kind               when                                                       to
 *   invoice_due        an invoice is issued for a period / plan (manual payment)  agency owner + billing e-mail
 *   payment_reminder   dunning step while the invoice is unpaid                   same
 *   receipt            an invoice is paid                                         same
 *   trial_ending       7 / 3 / 1 days before trial_end                            same
 *   account_locked     grace period over (restricted)                             same
 *   subscription_ended canceled / trial_expired / unpaid                          same
 *   deletion_reminder  60 / 30 / 5 days before the retention purge                same
 *   low_balance        wallet at or below zero while it pauses sending            same
 * No mailer configured: rows stay pending (last_error says why) and go out once SES is set up; after 8 failed attempts
 * a row is "failed".
 */
import { BRAND } from "../lib/brand.js";
import { core, fmtMoney, curOf } from "./core.js";
import { getInvoice, invoicePdf } from "./invoices.js";

const MAX_ATTEMPTS = 8;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");

/** Subject + text of a notice (pure). `d` carries the numbers the text needs; `brand` the sender name. */
export function renderNotice(kind, d = {}, { brand = BRAND.name, appUrl = "" } = {}) {
  const billingUrl = appUrl ? `${appUrl.replace(/\/+$/, "")}/settings?tab=billing` : "Settings → Billing";
  const amount = d.amount_minor !== undefined ? fmtMoney(d.amount_minor, d.currency || "usd") : "";
  const T = {
    invoice_due: [`Invoice ${d.number || ""} is ready`, `Your invoice ${d.number || ""} for ${amount} is ready${d.due ? ` (due ${d.due})` : ""}.\nPay by bank transfer / UPI using the details on the invoice and send the reference to ${brand} support, or open ${billingUrl}.`],
    payment_reminder: [`Payment reminder: invoice ${d.number || ""}`, `Invoice ${d.number || ""} for ${amount} is still unpaid.${d.grace_days_left !== undefined ? ` Your account stays open for ${d.grace_days_left} more day(s).` : ""}\nOpen ${billingUrl}.`],
    receipt: [`Payment received: ${d.number || ""}`, `Thank you. We received ${amount} for invoice ${d.number || ""}${d.tax_number ? ` (tax invoice ${d.tax_number})` : ""}.`],
    trial_ending: [`Your free trial ends in ${d.days} day(s)`, `Your ${brand} trial ends on ${d.trial_end}. The first invoice for the ${d.plan_name || "plan"} plan is issued then.`],
    account_locked: ["Your account is locked", `Your ${brand} account is locked because invoice ${d.number || ""} is unpaid. Your data is kept. Pay the invoice to unlock it (${billingUrl}).`],
    subscription_ended: ["Your subscription has ended", `Your ${brand} subscription has ended (${String(d.status || "").replace(/_/g, " ")}). Your data is kept until ${d.deletion_at || "the retention period ends"}; reactivate in ${billingUrl}.`],
    deletion_reminder: [`Your account data will be deleted in ${d.days_left} day(s)`, `Your ${brand} account is inactive. Its data will be permanently deleted on ${d.deletion_at}. Reactivate before then to keep it (${billingUrl}).`],
    low_balance: ["Your wallet balance is empty", `Your wallet balance is ${fmtMoney(Math.round((d.balance_micros || 0) / core.MICROS_PER_CENT), d.currency || "usd")}, so platform-paid sending is paused. Add funds in ${billingUrl}.`],
  };
  const [subject, text] = T[kind] || [`Billing update`, "There is an update to your billing."];
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${text.split("\n").map((l) => `<p>${esc(l)}</p>`).join("")}<p style="color:#888;font-size:12px">${esc(brand)}</p></div>`;
  return { subject, text, html };
}

/** Who gets an account's notices: the agency owner e-mail and the billing e-mail (de-duplicated). */
async function recipients(db, acc) {
  const out = new Set();
  const add = (e) => { const v = String(e || "").trim().toLowerCase(); if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out.add(v); };
  add(acc?.billing_details?.email);
  if (acc?.agency_id) {
    const { rows } = await db.query("SELECT owner_email FROM agencies WHERE id = $1", [acc.agency_id]);
    add(rows[0]?.owner_email);
  }
  return [...out];
}

/** Queues a notice (once per id). `db`: pool or the caller's transaction. -> number of rows queued. */
export async function queueNotice(db, { id, kind, acc, data = {}, brand, appUrl }) {
  const to = await recipients(db, acc);
  const msg = renderNotice(kind, { currency: curOf(acc), ...data }, { brand, appUrl });
  if (!to.length) {
    await db.query(
      `INSERT INTO billing_notices (id, account_key, agency_id, kind, status, last_error, doc) VALUES ($1, $2, $3, $4, 'skipped', 'no recipient', $5) ON CONFLICT (id) DO NOTHING`,
      [id, acc?.id || null, acc?.agency_id || null, kind, { data }],
    );
    return 0;
  }
  let n = 0;
  for (const email of to) {
    const r = await db.query(
      `INSERT INTO billing_notices (id, account_key, agency_id, kind, to_email, subject, doc) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
      [to.length > 1 ? `${id}:${email}` : id, acc?.id || null, acc?.agency_id || null, kind, email, msg.subject, { text: msg.text, html: msg.html, data }],
    );
    n += r.rowCount;
  }
  return n;
}

/** Sends pending notices through `mailer.send({ to, subject, text, html, idempotencyKey })`. */
export async function sendPendingNotices(pool, mailer, { limit = 50, log = () => {}, brand = BRAND.name } = {}) {
  const out = { sent: 0, failed: 0, waiting: 0 };
  const { rows } = await pool.query(
    `UPDATE billing_notices SET attempts = attempts + 1 WHERE id IN (
       SELECT id FROM billing_notices WHERE status = 'pending' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING *`,
    [limit],
  );
  for (const n of rows) {
    if (!mailer?.send) {
      await pool.query("UPDATE billing_notices SET last_error = $2, attempts = attempts - 1 WHERE id = $1", [n.id, "Email sending is not set up (WORKFLOW_EMAIL_FROM + AWS credentials)."]);
      out.waiting++;
      continue;
    }
    try {
      // Invoice / receipt notices carry the invoice PDF (the tax invoice once paid).
      let attachments = [];
      const invId = n.doc?.data?.invoice_id;
      if (invId && ["receipt", "invoice_due"].includes(n.kind)) {
        const inv = await getInvoice(pool, invId);
        if (inv) {
          const pdf = invoicePdf(inv, { brand });
          attachments = [{ filename: pdf.filename, contentType: "application/pdf", content: Buffer.from(pdf.base64, "base64") }];
        }
      }
      await mailer.send({ to: n.to_email, subject: n.subject, text: n.doc?.text || "", html: n.doc?.html || "", idempotencyKey: `billing_notice:${n.id}`, category: `billing_${n.kind}`, tags: { category: `billing_${n.kind}` }, attachments, skipSuppression: true });
      await pool.query("UPDATE billing_notices SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1", [n.id]);
      out.sent++;
    } catch (err) {
      const final = n.attempts >= MAX_ATTEMPTS || err?.retryable === false;
      await pool.query("UPDATE billing_notices SET status = $2, last_error = $3 WHERE id = $1", [n.id, final ? "failed" : "pending", String(err?.message || err).slice(0, 300)]);
      if (final) out.failed++; else out.waiting++;
      log(`notice ${n.id}: ${err?.message}`);
    }
  }
  return out;
}

export { day };
