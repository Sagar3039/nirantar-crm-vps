/**
 * The receipt a customer gets by email when an online payment to a workspace goes through (an invoice, a payment link,
 * a subscription renewal). Payments typed in by the team send nothing: they were not made online.
 *
 * Runs on every PayTransaction write (automationOnPayTransaction, automation/growthTriggers.js), so every way a payment
 * succeeds is covered. Once per payment: PayTransaction.receipt is claimed in a transaction before anything is sent.
 * Settings > Payments > "Email a receipt" switches it off (PaySettings.receipts.enabled). Never throws.
 */
const { renderEmail, brandOf, subjectLine } = require("../lib/emailLayout");
const { logNotSent } = require("../lib/transactionalEmail");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function money(minor, currency) {
  const cur = String(currency || "usd").toUpperCase();
  try {
    return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur }).format((Number(minor) || 0) / 100);
  } catch {
    return `${((Number(minor) || 0) / 100).toFixed(2)} ${cur}`;
  }
}

/** "27 Nov 2026, 3:30 pm" in the workspace's time zone. */
function dayTime(iso, timeZone) {
  const at = Date.parse(iso || "");
  if (!Number.isFinite(at)) return "";
  const format = (zone) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: zone }).format(at);
  try {
    return format(timeZone || "Asia/Kolkata");
  } catch {
    return format("Asia/Kolkata");
  }
}

function receiptEmail({ tx, business, brand, timeZone, invoice = null, url = "" }) {
  const amount = money(tx.amount_cents, tx.currency);
  const test = tx.mode === "test" || tx.livemode === false;
  const { html, text } = renderEmail({
    title: "Payment received",
    intro: [tx.customer_name ? `Hi ${tx.customer_name},` : "", `Thank you. ${business.name} received your payment of ${amount}.`],
    blocks: [
      {
        type: "rows",
        rows: [
          ["Amount", amount],
          ["For", tx.description],
          ["Invoice", invoice?.number],
          ["Date", dayTime(tx.created_at, timeZone)],
          ["Payment method", tx.method],
        ],
      },
      test ? { type: "text", muted: true, text: "This was a test payment: no money was charged." } : null,
    ],
    button: url ? { label: "View Invoice", url } : null,
    footer: [`Keep this email as your receipt.${business.phone ? ` Questions? Reply to this email or call ${business.phone}.` : " Questions? Reply to this email."}`],
    brand,
  });
  return { subject: subjectLine(`Receipt from ${business.name}: ${amount}`), html, text };
}

function createReceipts({ db, send = (message) => require("../email").sendEmailInternal(message), appUrl = () => require("../lib/appUrls").appOrigin(), now = () => Date.now() }) {
  const load = async (coll, id) => {
    if (!id) return null;
    const s = await db.collection(coll).doc(String(id)).get();
    return s.exists ? { id: String(id), ...s.data() } : null;
  };

  /** Returns "sent" | "failed" | a reason nothing was sent. */
  async function onTransactionWritten(id, before, after) {
    try {
      if (!after || after.status !== "succeeded" || before?.status === "succeeded") return "not_paid";
      if (after.source === "manual" || after.mode === "manual") return "manual";
      const to = String(after.customer_email || "").trim().toLowerCase();
      const accountId = after.account_id;
      if (!accountId || !EMAIL_RE.test(to) || !(Number(after.amount_cents) > 0)) return "no_recipient";
      const [settings, sub] = await Promise.all([load("PaySettings", accountId), load("SubAccount", accountId)]);
      if (!sub || settings?.receipts?.enabled === false) return "off";
      const ref = db.collection("PayTransaction").doc(id);
      const claimed = await db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (!s.exists || s.data().receipt?.status) return false;
        tx.update(ref, { receipt: { status: "sending", at: new Date(now()).toISOString() } });
        return true;
      });
      if (!claimed) return "already";
      const invoice = after.source === "invoice" ? await load("PayInvoice", after.source_id) : null;
      const own = invoice && invoice.account_id === accountId ? invoice : null;
      const business = { name: settings?.business?.name || sub.name || sub.business_name || "Us", email: settings?.business?.email || sub.email || "", phone: settings?.business?.phone || sub.phone || "" };
      const msg = receiptEmail({
        tx: after, business, brand: { ...brandOf(sub), name: business.name }, timeZone: sub.timezone || null, invoice: own,
        url: own?.public_token ? `${String(appUrl()).replace(/\/+$/, "")}/pay/invoice/${own.public_token}` : "",
      });
      let status = "sent";
      try {
        await send({
          to, ...msg, subAccountId: accountId, senderName: business.name, category: "receipt", disableTracking: true,
          ...(EMAIL_RE.test(business.email) ? { replyTo: business.email } : {}),
        });
      } catch (err) {
        status = "failed";
        logNotSent("receipt", err);
      }
      await ref.update({ receipt: { status, at: new Date(now()).toISOString() } });
      return status;
    } catch (err) {
      logNotSent("receipt", err);
      return "error";
    }
  }

  return { onTransactionWritten };
}

/** Bound to the real database (the PayTransaction watcher). */
function onTransactionWritten(id, before, after) {
  return createReceipts({ db: require("../lib/admin").db }).onTransactionWritten(id, before, after);
}

module.exports = { createReceipts, onTransactionWritten, receiptEmail };
