/**
 * Firestore export documents -> billing / payments rows, for the loader (migration/importer/lib/billing.mjs). Every
 * function upserts by the Firestore id, so a re-run with the same export changes nothing. Run with
 * `crm.suppress_outbox = on` (the loader's session): importing an invoice must not start "invoice paid" workflows.
 *
 *   BillingAccount, BillingConfig, UsageEvent, BillingUsage (roll-ups, replaced per agency / month / account / category),
 *   WalletTransaction, BillingInvoice, BillingEvent, BillingNotice, TaxDocCounter, BillingWebhookEvent,
 *   PayProduct, PayInvoice, PayEstimate, PayLink, PayTransaction, PaySubscription, PayCoupon, PayCreditNote,
 *   PaySettings (+ its counters -> pay_number_series), PayWebhookEvent.
 */
import { insertAccount } from "./accounts.js";
import { writeDoc } from "../payments/service.js";

/** BillingAccount fields the Firebase engine keeps as epoch ms (an export may hold them as ISO strings / Timestamps). */
const MS_FIELDS = ["trial_end", "current_period_start", "current_period_end", "past_due_since", "next_retry_at", "terminated_at", "canceled_at", "suspended_at",
  "final_reminder_at", "addons_period_start", "addons_period_end", "cancel_requested_at", "purge_due_at", "founding_free_until"];
const ms = (v) => {
  if (v === null || v === undefined || v === "") return v ?? null;
  if (typeof v === "number") return v;
  if (typeof v === "object" && (v._seconds !== undefined || v.seconds !== undefined)) return Number(v._seconds ?? v.seconds) * 1000 + Math.round(Number(v._nanoseconds ?? v.nanoseconds ?? 0) / 1e6);
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
};
const isoOf = (v) => {
  const t = ms(v);
  return t ? new Date(t).toISOString() : null;
};

export const PAY_COLLECTIONS = {
  PayProduct: "product", PayInvoice: "invoice", PayEstimate: "estimate", PayLink: "link", PayTransaction: "transaction",
  PaySubscription: "subscription", PayCoupon: "coupon", PayCreditNote: "credit_note",
};
export const BILLING_COLLECTIONS = ["BillingAccount", "BillingConfig", "UsageEvent", "BillingUsage", "WalletTransaction", "BillingInvoice", "BillingEvent", "BillingNotice",
  "TaxDocCounter", "BillingWebhookEvent", "PaySettings", ...Object.keys(PAY_COLLECTIONS), "PayWebhookEvent"];

/** The sub-account a document belongs to (for --sub-account and scope checks), or null for platform-level docs. */
export function subAccountOf(collection, id, d) {
  if (PAY_COLLECTIONS[collection]) return d.account_id || d.sub_account_id || null;
  if (collection === "PaySettings") return id;
  if (collection === "BillingAccount" && id.startsWith("sub_")) return id.slice(4);
  return d.sub_account_id || null;
}

/** -> "ok" | reason for a rejected document. */
export async function importBillingDoc(db, collection, id, d) {
  switch (collection) {
    case "BillingAccount": {
      if (!/^(agency|sub)_[A-Za-z0-9_-]+$/.test(id)) return "id is not agency_<id> / sub_<id>";
      const acc = { ...d, id };
      for (const f of MS_FIELDS) if (f in acc) acc[f] = ms(acc[f]);
      if (acc.pause?.since !== undefined) acc.pause = { ...acc.pause, since: ms(acc.pause.since) };
      acc.status = acc.status || (id.startsWith("agency_") ? "incomplete" : "none");
      acc.created_at = isoOf(d.created_at) || new Date().toISOString();
      await insertAccount(db, acc, { replace: true });
      return "ok";
    }
    case "BillingConfig":
      if (/_tick_state$|_cursor$/.test(id)) return "job state (not loaded)";
      await db.query(`INSERT INTO billing_config (id, data, updated_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()
                      WHERE billing_config.data IS DISTINCT FROM EXCLUDED.data`, [id, d]);
      return "ok";
    case "UsageEvent": {
      if (!d.agency_id || !d.sub_account_id || !d.category) return "missing agency / sub-account / category";
      const status = ["posted", "authorized", "voided"].includes(d.status) ? d.status : d.status === "queued" ? "posted" : "posted";
      const { agency_id, sub_account_id, category, units, direction, ref, provider_ref, billed, reason, period, charged_micros, price_to_agency_micros, agency_debit_micros, sub_debit_micros, earnings_micros, uncollected_micros, attempt, rolled, created_at, posted_at, ...rest } = d;
      await db.query(
        `INSERT INTO usage_events (id, ref, provider_ref, agency_id, sub_account_id, category, units, direction, status, billed, reason, period, charged_micros, price_to_agency_micros,
           agency_debit_micros, sub_debit_micros, earnings_micros, uncollected_micros, attempt, rolled, doc, created_at, posted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,coalesce($22::timestamptz, now()),$23)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, provider_ref = EXCLUDED.provider_ref, charged_micros = EXCLUDED.charged_micros, rolled = EXCLUDED.rolled, doc = EXCLUDED.doc`,
        [id, String(ref || id), provider_ref || null, agency_id, sub_account_id, category, Number(units) || 0, direction || "outbound", status, Boolean(billed), reason || null,
          period || String(isoOf(created_at) || "").slice(0, 7).replace("-", ""), Math.round(charged_micros || 0), Math.round(price_to_agency_micros || 0), Math.round(agency_debit_micros || 0),
          Math.round(sub_debit_micros || 0), Math.round(earnings_micros || 0), Math.round(uncollected_micros || 0), Number(attempt) || 1,
          // Firestore already rolled these events up (BillingUsage is loaded separately): mark them as rolled.
          rolled || (status === "voided" ? { units: 0, cost: 0, base: 0 } : { units: Number(units) || 0, cost: Math.round(charged_micros || 0), base: Math.round(price_to_agency_micros || 0) }),
          rest, isoOf(created_at), isoOf(posted_at)],
      );
      return "ok";
    }
    case "WalletTransaction": {
      if (!d.account_key) return "missing account_key";
      const { account_key, agency_id, sub_account_id, type, category, ref, description, amount_micros, balance_after_micros, event_id, created_at, ...rest } = d;
      await db.query(
        `INSERT INTO wallet_transactions (id, account_key, agency_id, sub_account_id, type, category, ref, description, amount_micros, balance_after_micros, event_id, doc, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,coalesce($13::timestamptz, now())) ON CONFLICT (id) DO NOTHING`,
        [id, account_key, agency_id || null, sub_account_id || null, type || "adjustment", category || null, ref || null, description || "", Math.round(amount_micros || 0),
          Math.round(balance_after_micros || 0), event_id || null, rest, isoOf(created_at)],
      );
      return "ok";
    }
    case "BillingInvoice": {
      if (!d.account_key) return "missing account_key";
      const { account_key, agency_id, number, tax_number, status, type, currency, total_minor, total_cents, created_at, paid_at, ...rest } = d;
      await db.query(
        `INSERT INTO billing_invoices (id, account_key, agency_id, number, tax_number, seller_key, status, type, currency, total_minor, due_at, doc, created_at, paid_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,coalesce($12::timestamptz, now()),$13,now())
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, tax_number = EXCLUDED.tax_number, doc = EXCLUDED.doc, paid_at = EXCLUDED.paid_at, updated_at = now()`,
        [id, account_key, agency_id || null, number || null, tax_number || null, d.gst_seller_key || d.seller_key || (tax_number ? "platform" : null), status || "open", type || null,
          String(currency || "usd").toLowerCase(), Math.round(Number(total_minor ?? total_cents) || 0), { ...rest, total_cents: total_cents ?? total_minor ?? 0 }, isoOf(created_at), isoOf(paid_at)],
      );
      return "ok";
    }
    case "BillingEvent":
      await db.query("INSERT INTO billing_events (type, account_key, agency_id, data, import_id, created_at) VALUES ($1,$2,$3,$4,$5,coalesce($6::timestamptz, now())) ON CONFLICT (import_id) WHERE import_id IS NOT NULL DO NOTHING",
        [d.type || "event", d.account_key || null, d.agency_id || null, d.data || {}, id, isoOf(d.created_at)]);
      return "ok";
    case "BillingNotice":
      await db.query("INSERT INTO billing_notices (id, account_key, agency_id, kind, status, doc, created_at, sent_at) VALUES ($1,$2,$3,$4,$5,$6,coalesce($7::timestamptz, now()),$8) ON CONFLICT (id) DO NOTHING",
        [id, d.account_key || null, d.agency_id || null, d.kind || "notice", d.status === "done" || d.status === "sent" ? "sent" : "skipped", { imported: true, data: d }, isoOf(d.created_at), isoOf(d.sent_at || d.done_at)]);
      return "ok";
    case "TaxDocCounter": {
      if (!d.seller_key || !d.kind) return "missing seller_key / kind";
      const fy = String(d.fy || "").slice(0, 4) || id.split("_").pop();
      await db.query("INSERT INTO billing_number_series (series, next) VALUES ($1, $2) ON CONFLICT (series) DO UPDATE SET next = GREATEST(billing_number_series.next, EXCLUDED.next)",
        [`tax:${d.seller_key}:${d.kind}:${fy}`, Math.max(Number(d.next) || 1, 1)]);
      return "ok";
    }
    case "BillingWebhookEvent":
    case "PayWebhookEvent":
      await db.query("INSERT INTO payment_webhook_events (id, provider, scope, raw_type, status, attempts, doc, received_at, processed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce($8::timestamptz, now()),$9) ON CONFLICT (id) DO NOTHING",
        [collection === "PayWebhookEvent" ? `stripe_${id}` : id, d.provider || (collection === "PayWebhookEvent" ? "stripe" : "razorpay"), collection === "PayWebhookEvent" ? "payments" : "platform", d.raw_type || d.type || null,
          ["processed", "failed", "poison"].includes(d.status) ? d.status : "processed", Number(d.attempts) || 1, { events: d.events || null }, isoOf(d.received_at || d.created_at), isoOf(d.processed_at)]);
      return "ok";
    case "PaySettings": {
      const { next_invoice_number, next_estimate_number, next_credit_note_number, stripe, ...rest } = d;
      const doc = { ...rest, provider: "manual", ...(stripe ? { stripe_legacy: { account_id: stripe.account_id || null, connected: Boolean(stripe.connected) } } : {}) };
      await db.query(`INSERT INTO pay_settings (sub_account_id, doc) VALUES ($1, $2) ON CONFLICT (sub_account_id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()
                      WHERE pay_settings.doc IS DISTINCT FROM EXCLUDED.doc`, [id, doc]);
      const series = { invoice: next_invoice_number, estimate: next_estimate_number, credit_note: next_credit_note_number };
      for (const [k, v] of Object.entries(d)) {
        const m = /^gst_seq_(invoice|credit_note)_(\d{4})$/.exec(k);
        if (m) series[`gst:${m[1]}:${m[2]}`] = v;
      }
      for (const [s, n] of Object.entries(series)) {
        if (!(Number(n) > 0)) continue;
        await db.query("INSERT INTO pay_number_series (sub_account_id, series, next) VALUES ($1,$2,$3) ON CONFLICT (sub_account_id, series) DO UPDATE SET next = GREATEST(pay_number_series.next, EXCLUDED.next)", [id, s, Math.round(Number(n))]);
      }
      return "ok";
    }
    default: {
      const type = PAY_COLLECTIONS[collection];
      if (!type) return `unknown collection ${collection}`;
      const accountId = d.account_id || d.sub_account_id;
      if (!accountId) return "missing account_id";
      const doc = { ...d, account_id: accountId, created_at: isoOf(d.created_at) || new Date().toISOString() };
      if (type === "coupon" && !doc.code) return "coupon without code";
      if (type === "subscription" && doc.mode === "stripe") doc.mode = "stripe_legacy"; // renewed by Stripe in Firebase; not by the VPS sweep
      await writeDoc(db, type, id, doc);
      return "ok";
    }
  }
}

/**
 * BillingUsage roll-ups (agency_<id>_<YYYYMM> and its _s<n> shards) -> billing_usage rows, summed over the shards and
 * written as totals (replacing what an earlier load wrote for the same agency / month / account / category).
 */
export function usageRowsFrom(docs) {
  const rows = new Map();
  const add = (agency, period, sub, cat, v) => {
    const k = `${agency}|${period}|${sub}|${cat}`;
    const r = rows.get(k) || { agency_id: agency, period, sub_account_id: sub, category: cat, units: 0, cost_micros: 0, base_micros: 0 };
    r.units += Number(v?.units) || 0;
    r.cost_micros += Math.round(Number(v?.cost_micros) || 0);
    rows.set(k, r);
    return r;
  };
  for (const { id, data: u } of docs) {
    const m = /^agency_(.+)_(\d{6})(?:_s\d+)?$/.exec(id);
    if (!m) continue;
    const [, agency, period] = m;
    const seen = {};
    for (const [sub, a] of Object.entries(u.by_account || {})) {
      for (const [cat, v] of Object.entries(a.by_category || {})) {
        add(agency, period, sub, cat, v);
        seen[cat] = { units: (seen[cat]?.units || 0) + (Number(v.units) || 0), cost_micros: (seen[cat]?.cost_micros || 0) + (Number(v.cost_micros) || 0) };
      }
    }
    // Usage without an account split (older roll-ups): what by_category has beyond the accounts.
    for (const [cat, v] of Object.entries(u.by_category || {})) {
      const rest = { units: (Number(v.units) || 0) - (seen[cat]?.units || 0), cost_micros: (Number(v.cost_micros) || 0) - (seen[cat]?.cost_micros || 0) };
      if (rest.units || rest.cost_micros) add(agency, period, "", cat, rest);
    }
    // The base cost is only known per document: put it on the document's largest row.
    const base = Math.round(Number(u.base_micros) || 0);
    if (base) {
      const mine = [...rows.values()].filter((r) => r.agency_id === agency && r.period === period).sort((a, b) => b.cost_micros - a.cost_micros)[0];
      if (mine) mine.base_micros += base;
    }
  }
  return [...rows.values()];
}

export async function writeUsageRows(db, rows) {
  for (const r of rows) {
    await db.query(
      `INSERT INTO billing_usage (agency_id, period, sub_account_id, category, units, cost_micros, base_micros) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (agency_id, period, sub_account_id, category) DO UPDATE SET units = EXCLUDED.units, cost_micros = EXCLUDED.cost_micros, base_micros = EXCLUDED.base_micros, updated_at = now()`,
      [r.agency_id, r.period, r.sub_account_id, r.category, r.units, r.cost_micros, r.base_micros],
    );
  }
  return rows.length;
}
