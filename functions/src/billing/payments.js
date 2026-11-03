/**
 * Payments module (sub-account -> its own customers). Mirrors GoHighLevel's
 * Payments app: Products, Invoices, Payment Links, Transactions, Subscriptions.
 * Money moves on the sub-account's *connected* Stripe account (mocked).
 *
 * Collections: PayProduct, PayInvoice, PayLink, PayTransaction, PaySubscription
 * All reads/writes go through callables (accountId always verified in api.js).
 */
const crypto = require("node:crypto");
const core = require("./core");
const { BillingError } = require("./service");

const bad = (m) => new BillingError("invalid-argument", m);
const pre = (m) => new BillingError("failed-precondition", m);
const COLL = { product: "PayProduct", invoice: "PayInvoice", link: "PayLink", transaction: "PayTransaction", subscription: "PaySubscription" };
const strip = ({ id, ...r }) => r;

function createPaymentsService({ db, provider, billing, clock = () => Date.now() }) {
  const col = (t) => db.collection(COLL[t]);
  const iso = (ms) => new Date(ms).toISOString();
  const token = () => crypto.randomBytes(12).toString("hex");
  const str = (v, n = 200) => String(v ?? "").trim().slice(0, n);
  const cents = (v, label) => {
    const n = Math.round(Number(v));
    if (!(n >= 0 && n <= 100000000)) throw bad(`${label} is invalid.`);
    return n;
  };

  async function list(type, accountId) {
    if (!COLL[type]) throw bad("Unknown resource.");
    const snap = await col(type).where("account_id", "==", accountId).limit(1000).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  async function getOwned(type, accountId, id) {
    const snap = await col(type).doc(id).get();
    if (!snap.exists || snap.data().account_id !== accountId) throw bad("Not found.");
    return { id, ...snap.data() };
  }

  function invoiceTotals(items, discountPct, taxPct) {
    const subtotal = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
    const discount = Math.round(subtotal * (discountPct / 100));
    const taxable = subtotal - discount;
    const tax = Math.round(taxable * (taxPct / 100));
    return { subtotal_cents: subtotal, discount_cents: discount, tax_cents: tax, total_cents: taxable + tax };
  }

  function cleanItems(raw) {
    if (!Array.isArray(raw) || raw.length === 0) throw bad("Add at least one item.");
    return raw.slice(0, 50).map((i) => {
      const name = str(i.name, 120);
      if (!name) throw bad("Every item needs a name.");
      const qty = Math.round(Number(i.qty || 1));
      if (!(qty >= 1 && qty <= 10000)) throw bad("Quantity is invalid.");
      return { name, qty, unit_cents: cents(i.unit_cents, "Item price"), product_id: i.product_id || null };
    });
  }

  async function save(type, accountId, input, id = null) {
    const now = iso(clock());
    let doc;
    if (type === "product") {
      const name = str(input.name, 120);
      if (!name) throw bad("Product name is required.");
      const interval = input.interval && input.interval !== "one_time" ? input.interval : "one_time";
      if (!["one_time", "month", "year", "week"].includes(interval)) throw bad("Invalid billing interval.");
      doc = { name, description: str(input.description, 500), price_cents: cents(input.price_cents, "Price"), interval, currency: "usd", is_active: input.is_active !== false };
    } else if (type === "invoice") {
      const items = cleanItems(input.items);
      const discount = Number(input.discount_percent || 0); const tax = Number(input.tax_percent || 0);
      if (!(discount >= 0 && discount <= 100) || !(tax >= 0 && tax <= 100)) throw bad("Discount and tax must be between 0 and 100%.");
      const email = str(input.customer_email, 200).toLowerCase();
      if (!str(input.customer_name)) throw bad("Customer name is required.");
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Customer email is invalid.");
      doc = {
        customer_name: str(input.customer_name), customer_email: email, contact_id: input.contact_id || null,
        title: str(input.title, 120) || "Invoice", items, discount_percent: discount, tax_percent: tax,
        ...invoiceTotals(items, discount, tax), due_date: str(input.due_date, 10) || null, notes: str(input.notes, 1000),
      };
    } else if (type === "link") {
      const items = cleanItems(input.items);
      doc = { name: str(input.name, 120) || "Payment link", items, ...invoiceTotals(items, 0, 0), is_active: input.is_active !== false };
    } else throw bad("This resource cannot be edited.");

    if (id) {
      const cur = await getOwned(type, accountId, id);
      if (type === "invoice" && ["paid", "void"].includes(cur.status)) throw pre("A paid or void invoice cannot be edited.");
      await col(type).doc(id).set({ ...strip(cur), ...doc, updated_at: now });
      return { id, ...cur, ...doc };
    }
    const base = { ...doc, account_id: accountId, created_at: now };
    if (type === "invoice") Object.assign(base, { status: "draft", number: `INV-${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`, public_token: token() });
    if (type === "link") base.public_token = token();
    const ref = await col(type).add(base);
    return { id: ref.id, ...base };
  }

  async function remove(type, accountId, id) {
    const cur = await getOwned(type, accountId, id);
    if (type === "invoice" && cur.status === "paid") throw pre("Paid invoices cannot be deleted. Refund the payment instead.");
    if (!["product", "invoice", "link"].includes(type)) throw bad("This resource cannot be deleted.");
    await col(type).doc(id).delete();
    return { ok: true };
  }

  async function invoiceAction(accountId, id, action, payload = {}) {
    const inv = await getOwned("invoice", accountId, id);
    const now = iso(clock());
    if (action === "send") {
      if (["paid", "void"].includes(inv.status)) throw pre(`Invoice is already ${inv.status}.`);
      await col("invoice").doc(id).set({ ...strip(inv), status: "sent", sent_at: now });
    } else if (action === "void") {
      if (inv.status === "paid") throw pre("Refund a paid invoice instead of voiding it.");
      await col("invoice").doc(id).set({ ...strip(inv), status: "void" });
    } else if (action === "record_payment") {
      if (inv.status === "paid") throw pre("Invoice is already paid.");
      const method = ["cash", "cheque", "bank_transfer", "other"].includes(payload.method) ? payload.method : "other";
      await col("invoice").doc(id).set({ ...strip(inv), status: "paid", paid_at: now, paid_via: method });
      await col("transaction").add({
        account_id: accountId, source: "invoice", source_id: id, description: `${inv.number} - ${inv.customer_name}`, customer_name: inv.customer_name,
        amount_cents: inv.total_cents, status: "succeeded", method, created_at: now,
      });
    } else throw bad("Unknown action.");
    return { ok: true };
  }

  async function recordManual(accountId, input) {
    const amount = cents(input.amount_cents, "Amount");
    if (amount <= 0) throw bad("Amount must be greater than zero.");
    const method = ["cash", "cheque", "bank_transfer", "other"].includes(input.method) ? input.method : "other";
    const status = input.status === "pending" ? "pending" : "succeeded";
    const doc = {
      account_id: accountId, source: "manual", source_id: null, description: str(input.description, 200) || "Manual payment",
      customer_name: str(input.customer_name, 120), amount_cents: amount, status, method, created_at: iso(clock()),
    };
    const ref = await col("transaction").add(doc);
    return { id: ref.id, ...doc };
  }

  async function refund(accountId, txId) {
    const tx = await getOwned("transaction", accountId, txId);
    if (tx.status !== "succeeded") throw pre("Only succeeded payments can be refunded.");
    if (tx.provider_charge_id) await provider.refund({ chargeId: tx.provider_charge_id, amount: tx.amount_cents });
    await col("transaction").doc(txId).set({ ...strip(tx), status: "refunded", refunded_at: iso(clock()) });
    if (tx.source === "invoice" && tx.source_id) {
      const inv = await col("invoice").doc(tx.source_id).get();
      if (inv.exists) await col("invoice").doc(tx.source_id).set({ ...inv.data(), status: "refunded" });
    }
    return { ok: true };
  }

  async function cancelSubscription(accountId, id) {
    const sub = await getOwned("subscription", accountId, id);
    await col("subscription").doc(id).set({ ...strip(sub), status: "canceled", canceled_at: iso(clock()) });
    return { ok: true };
  }

  async function stats(accountId) {
    const tx = await list("transaction", accountId);
    const ok = tx.filter((t) => t.status === "succeeded");
    const invoices = await list("invoice", accountId);
    return {
      gross_cents: ok.reduce((s, t) => s + t.amount_cents, 0),
      transactions: ok.length,
      outstanding_cents: invoices.filter((i) => ["sent", "draft"].includes(i.status)).reduce((s, i) => s + i.total_cents, 0),
      overdue: invoices.filter((i) => i.status === "sent" && i.due_date && i.due_date < iso(clock()).slice(0, 10)).length,
    };
  }

  // ------------------------------------------------ public hosted checkout ----
  async function findByToken(type, tokenValue) {
    const snap = await col(type).where("public_token", "==", String(tokenValue || "")).limit(1).get();
    if (snap.empty) throw bad("This payment page does not exist.");
    const d = snap.docs[0];
    return { id: d.id, ...d.data() };
  }

  async function getPublic(type, tokenValue) {
    if (!["invoice", "link"].includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const owner = await billing.getAccount(billing.subKey(doc.account_id));
    const sa = await db.collection("SubAccount").doc(doc.account_id).get();
    return {
      type, business_name: sa.exists ? sa.data().name : "Business",
      title: doc.title || doc.name, number: doc.number || null, customer_name: doc.customer_name || null,
      items: doc.items, subtotal_cents: doc.subtotal_cents, discount_cents: doc.discount_cents || 0, tax_cents: doc.tax_cents || 0, total_cents: doc.total_cents,
      status: type === "invoice" ? doc.status : doc.is_active ? "open" : "inactive", due_date: doc.due_date || null, notes: doc.notes || "",
      payments_ready: Boolean(owner?.stripe_connect?.connected),
      recurring: type === "link" ? doc.items.some((i) => i.product_id) : false,
    };
  }

  async function publicPay(type, tokenValue, { card, payer = {} }) {
    if (!["invoice", "link"].includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const owner = await billing.getAccount(billing.subKey(doc.account_id));
    if (!owner?.stripe_connect?.connected) throw pre("This business has not finished setting up payments.");
    if (type === "invoice" && ["paid", "void", "refunded"].includes(doc.status)) throw pre(`This invoice is ${doc.status}.`);
    if (type === "invoice" && doc.status === "draft") throw pre("This invoice has not been sent yet.");
    if (type === "link" && !doc.is_active) throw pre("This payment link is no longer active.");
    const v = core.validateCard(card || {}, clock());
    if (!v.ok) throw bad(v.error);
    const email = str(payer.email, 200).toLowerCase();
    if (type === "link" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter your email address.");

    const attachFail = core.attachFailure(v.card.behavior);
    const out = attachFail
      ? { ok: false, failure_message: attachFail.message }
      : await provider.charge({
        customerId: null, paymentMethodId: null, behavior: v.card.behavior, amount: doc.total_cents, currency: "usd",
        description: doc.title || doc.name, idempotencyKey: payer.idempotency_key || `${type}:${doc.id}:${tokenValue}:${v.card.last4}:${clock()}`,
        connectedAccount: owner.stripe_connect.account_id,
      });
    const now = iso(clock());
    const name = type === "invoice" ? doc.customer_name : str(payer.name, 120) || email;
    const base = {
      account_id: doc.account_id, source: type, source_id: doc.id, description: doc.title || doc.name, customer_name: name, customer_email: type === "invoice" ? doc.customer_email : email,
      amount_cents: doc.total_cents, method: `${v.card.brand} •••• ${v.card.last4}`, created_at: now,
    };
    if (!out.ok) {
      await col("transaction").add({ ...base, status: "failed", failure_message: out.failure_message });
      throw pre(out.failure_message || "Your card was declined.");
    }
    await col("transaction").add({ ...base, status: "succeeded", provider_charge_id: out.id });
    if (type === "invoice") {
      await col("invoice").doc(doc.id).set({ ...strip(doc), status: "paid", paid_at: now, paid_via: base.method });
    } else {
      for (const item of doc.items.filter((i) => i.product_id)) {
        const prod = await col("product").doc(item.product_id).get();
        if (prod.exists && prod.data().interval !== "one_time") {
          await col("subscription").add({
            account_id: doc.account_id, product_id: item.product_id, product_name: prod.data().name, customer_name: name, customer_email: email,
            price_cents: item.unit_cents * item.qty, interval: prod.data().interval, status: "active", created_at: now,
            next_billing_at: iso(clock() + 30 * core.DAY),
          });
        }
      }
    }
    return { ok: true, amount_cents: doc.total_cents, receipt: out.id };
  }

  return { list, save, remove, invoiceAction, recordManual, refund, cancelSubscription, stats, getPublic, publicPay };
}

module.exports = { createPaymentsService };
