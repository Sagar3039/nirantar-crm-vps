/** The loader's `billing` step on a real PostgreSQL with SYNTHETIC billing / payments documents (no customer data). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { getAccount } from "../../../server/src/billing/accounts.js";
import { getUsage } from "../../../server/src/billing/metering.js";

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });
const TRIAL_END = Date.parse("2026-10-15T10:00:00.000Z");

function fixtures() {
  return {
    SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1", created_date: T0 }), rec("SubAccount", "S2", { name: "Beta", agency_id: "A1", created_date: T0 })],
    Agency: [rec("Agency", "A1", { name: "Agency One", owner_email: "owner@example.test", status: "active" })],
    Users: [], TenantLock: [], SystemSettings: [],
    BillingAccount: [
      rec("BillingAccount", "agency_A1", { scope: "agency", owner_id: "A1", agency_id: "A1", status: "trialing", plan_id: "unlimited", interval: "monthly", currency: "usd",
        trial_end: TRIAL_END, current_period_end: "2026-10-15T10:00:00.000Z", wallet: { balance_micros: 1234567, block_on_empty: true }, earnings_micros: 50, created_at: T0 }),
      rec("BillingAccount", "sub_S1", { scope: "subaccount", owner_id: "S1", agency_id: "A1", status: "none", wallet: { balance_micros: -100 } }),
      rec("BillingAccount", "weird", { status: "active" }),
    ],
    BillingConfig: [rec("BillingConfig", "prices", { INR: { usage: { sms_outbound: 60000 } } }), rec("BillingConfig", "payments_tick_state", { cursor: "x" })],
    BillingUsage: [
      rec("BillingUsage", "agency_A1_202610_s0", { total_micros: 7900, base_micros: 7900, by_category: { sms_outbound: { units: 1, cost_micros: 7900 } }, by_account: { S1: { units: 1, cost_micros: 7900, by_category: { sms_outbound: { units: 1, cost_micros: 7900 } } } } }),
      rec("BillingUsage", "agency_A1_202610_s3", { total_micros: 15800, base_micros: 15800, by_category: { sms_outbound: { units: 2, cost_micros: 15800 } }, by_account: { S1: { units: 2, cost_micros: 15800, by_category: { sms_outbound: { units: 2, cost_micros: 15800 } } } } }),
    ],
    UsageEvent: [rec("UsageEvent", "u_abc", { agency_id: "A1", sub_account_id: "S1", category: "sms_outbound", units: 1, ref: "SM1", status: "posted", billed: true, charged_micros: 7900, price_to_agency_micros: 7900, agency_debit_micros: 7900, period: "202610", created_at: T0 })],
    WalletTransaction: [rec("WalletTransaction", "wt1", { account_key: "agency_A1", agency_id: "A1", type: "topup", amount_micros: 1250000, balance_after_micros: 1250000, created_at: T0 })],
    BillingInvoice: [rec("BillingInvoice", "rn_1", { account_key: "agency_A1", agency_id: "A1", number: "INV-202610-AB12CD", status: "paid", type: "subscription", currency: "usd", total_minor: 29700, created_at: T0, paid_at: T0 })],
    BillingEvent: [rec("BillingEvent", "ev1", { type: "invoice.paid", account_key: "agency_A1", agency_id: "A1", data: { invoice: "rn_1" }, created_at: T0 })],
    TaxDocCounter: [rec("TaxDocCounter", "platform_invoice_2026", { seller_key: "platform", kind: "invoice", fy: "2026-27", next: 42 })],
    PaySettings: [rec("PaySettings", "S1", { account_id: "S1", currency: "inr", invoice_prefix: "AL", next_invoice_number: 1007, gst_seq_invoice_2026: 5, stripe: { connected: true, account_id: "acct_x", access_token: "never-copied" } })],
    PayInvoice: [
      rec("PayInvoice", "pi1", { account_id: "S1", status: "sent", number: "AL-1006", public_token: "a".repeat(24), customer_name: "Asha", items: [{ name: "x", qty: 1, unit_cents: 5000 }], total_cents: 5000, due_date: "2026-10-20", created_at: T0 }),
      rec("PayInvoice", "pi_bad", { status: "draft" }),
    ],
    PayTransaction: [rec("PayTransaction", "pt1", { account_id: "S2", status: "succeeded", amount_cents: 5000, source: "manual", created_at: T0 })],
    PaySubscription: [rec("PaySubscription", "ps1", { account_id: "S1", status: "active", mode: "stripe", stripe_subscription_id: "sub_x", next_billing_at: "2026-11-01T00:00:00.000Z", price_cents: 100, interval: "month", created_at: T0 })],
    PayCoupon: [rec("PayCoupon", "pc1", { account_id: "S1", code: "TEN", type: "percent", value: 10 })],
  };
}

function writeExport(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, rows] of Object.entries(data)) {
    const body = rows.map((r) => JSON.stringify(r) + "\n").join("");
    fs.writeFileSync(path.join(dir, `${key}.ndjson`), body);
    fs.writeFileSync(path.join(dir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes: Buffer.byteLength(body), done: true }));
  }
}

let pg;
let tmp;
let exportDir;
const quiet = { log: () => {} };

before(async () => {
  pg = await startPg({ utf8: true });
  process.env.IMPORTER_BILLING_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-billing-"));
  exportDir = path.join(tmp, "firestore", "2026-11-29T00-00-00");
  writeExport(exportDir, fixtures());
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("billing step loads accounts (ms times, wallet balance), roll-ups, ledger, invoices, counters, payments docs; no outbox events; re-run changes nothing", async () => {
  const r = await runLoad({ export: exportDir, databaseUrlEnv: "IMPORTER_BILLING_URL", only: "tenancy,billing" }, quiet);
  assert.equal(r.collections.BillingAccount.accepted, 2);
  assert.deepEqual(r.collections.BillingAccount.rejected, { "id is not agency_<id> / sub_<id>": 1 });
  assert.deepEqual(r.collections.PayInvoice.rejected, { "missing account_id": 1 });
  assert.equal(r.outboxEventsWritten, 0);
  const acc = await getAccount(pg.pool, "agency_A1");
  assert.deepEqual([acc.status, acc.trial_end, acc.current_period_end, acc.wallet.balance_micros, acc.earnings_micros], ["trialing", TRIAL_END, TRIAL_END, 1234567, 50]);
  assert.equal((await getAccount(pg.pool, "sub_S1")).wallet.balance_micros, -100);
  const usage = await getUsage(pg.pool, "A1", { periods: 2, now: Date.parse("2026-11-05T00:00:00Z") });
  assert.equal(usage[1].period, "202610");
  assert.equal(usage[1].total_micros, 23700);
  assert.equal(usage[1].by_category.sms_outbound.units, 3);
  const ev = (await pg.pool.query("SELECT rolled FROM usage_events WHERE id = 'u_abc'")).rows[0];
  assert.deepEqual(ev.rolled, { units: 1, cost: 7900, base: 7900 });
  assert.equal(Number((await pg.pool.query("SELECT next FROM billing_number_series WHERE series = 'tax:platform:invoice:2026'")).rows[0].next), 42);
  const settings = (await pg.pool.query("SELECT doc FROM pay_settings WHERE sub_account_id = 'S1'")).rows[0].doc;
  assert.equal(settings.provider, "manual");
  assert.equal(JSON.stringify(settings).includes("never-copied"), false, "Stripe tokens are not copied");
  const series = Object.fromEntries((await pg.pool.query("SELECT series, next FROM pay_number_series WHERE sub_account_id = 'S1'")).rows.map((x) => [x.series, Number(x.next)]));
  assert.deepEqual(series, { invoice: 1007, "gst:invoice:2026": 5 });
  const inv = (await pg.pool.query("SELECT status, number, public_token, due_date, total_cents FROM pay_invoices WHERE id = 'pi1'")).rows[0];
  assert.deepEqual([inv.status, inv.number, inv.due_date, Number(inv.total_cents)], ["sent", "AL-1006", "2026-10-20", 5000]);
  assert.equal((await pg.pool.query("SELECT doc->>'mode' AS m FROM pay_subscriptions WHERE id = 'ps1'")).rows[0].m, "stripe_legacy");
  assert.equal((await pg.pool.query("SELECT count(*)::int AS n FROM billing_config WHERE id = 'payments_tick_state'")).rows[0].n, 0);
  const counts = async () => (await pg.pool.query("SELECT (SELECT count(*) FROM billing_events)::int AS e, (SELECT count(*) FROM wallet_transactions)::int AS w, (SELECT sum(units)::float8 FROM billing_usage) AS u")).rows[0];
  const before = await counts();
  const r2 = await runLoad({ export: exportDir, databaseUrlEnv: "IMPORTER_BILLING_URL", only: "billing" }, quiet);
  assert.equal(r2.outboxEventsWritten, 0);
  assert.deepEqual(await counts(), before);
});

test("--sub-account loads only that sub-account's payments and billing account", async () => {
  await pg.pool.query("DELETE FROM pay_transactions; DELETE FROM pay_invoices; DELETE FROM billing_accounts");
  const r = await runLoad({ export: exportDir, databaseUrlEnv: "IMPORTER_BILLING_URL", only: "billing", subAccount: "S1" }, quiet);
  assert.equal(r.collections.PayTransaction.skipped["other sub-account"], 1);
  assert.equal((await pg.pool.query("SELECT count(*)::int AS n FROM pay_invoices")).rows[0].n, 1);
  assert.deepEqual((await pg.pool.query("SELECT id FROM billing_accounts ORDER BY id")).rows.map((x) => x.id), ["sub_S1"]);
});
