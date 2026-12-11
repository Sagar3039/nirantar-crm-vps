/** Platform billing on a real PostgreSQL: metering math, whoPays, wallets, locks, lifecycle, invoices / GST, routes. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth, USERS } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { core, whoPaysRules, gst } from "../src/billing/core.js";
import { getAccount, insertAccount, newAccountDoc, setConfig, agencyKey, subKey } from "../src/billing/accounts.js";
import { recordUsage, authorizeUsage, voidUsage, getUsage, assertCanSend, usageEventId } from "../src/billing/metering.js";
import { markersFor, syncSubAccountLocks, syncBillingLock } from "../src/billing/locks.js";
import { billingSweep, dunningState, renewAccount } from "../src/billing/lifecycle.js";
import { createInvoice, payInvoice, voidInvoice, invoiceTotals, invoicePdf, buyerOf } from "../src/billing/invoices.js";
import { withTx } from "../src/db/tx.js";
import { sendPendingNotices, renderNotice } from "../src/billing/notices.js";
import { purgeSubAccount } from "../src/billing/purge.js";

const DAY = core.DAY;
const T0 = Date.UTC(2026, 10, 1, 6, 0, 0); // 2026-11-01

let db;
let app;
const config = { logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, files: { dir: "", secret: "" }, emailTransport: null };

before(async () => {
  db = await startPg({ utf8: true });
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (url, body, uid = "agencyOwner", method = "POST") => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });

/** A billing account with the given fields (status, plan, wallet balance ...). */
async function account(key, fields = {}) {
  const base = newAccountDoc(key, { agencyId: key.startsWith("agency_") ? key.slice(7) : "A1", now: T0 });
  const acc = { ...base, ...fields, wallet: { ...base.wallet, ...(fields.wallet || {}) } };
  await db.pool.query("DELETE FROM billing_accounts WHERE id = $1", [key]);
  return insertAccount(db.pool, acc);
}
const policyOn = () => setConfig(db.pool, "usage_policy", { platform_telephony: { sms_outbound: true, sms_inbound: true, call_outbound: true, call_inbound: true } });

describe("pure rules (vendored core / whoPays / gst)", () => {
  test("SMS segments: GSM-7 160/153, extension chars count 2, UCS-2 70/67; call minutes round up", () => {
    assert.equal(core.smsSegments("a".repeat(160)), 1);
    assert.equal(core.smsSegments("a".repeat(161)), 2);
    assert.equal(core.smsSegments("a".repeat(306)), 2);
    assert.equal(core.smsSegments("a".repeat(307)), 3);
    assert.equal(core.smsSegments("€".repeat(80)), 1); // 160 septets
    assert.equal(core.smsSegments("€".repeat(81)), 2);
    assert.equal(core.smsSegments("नमस्ते".repeat(12)), 2); // UCS-2, 72 units
    assert.equal(core.smsSegments("😀".repeat(35)), 1); // 70 code units
    assert.equal(core.smsSegments("😀".repeat(36)), 2);
    assert.deepEqual([0, 1, 60, 61, 125].map(core.callMinutes), [0, 1, 1, 2, 3]);
  });

  test("rate card cost in micros and markup", () => {
    assert.equal(core.usageCost("sms_outbound", 3), 23700);
    assert.equal(core.usageCost("call_outbound", 2), 36000);
    assert.equal(core.usageCost("email", 1000), 675000);
    assert.equal(core.withMarkup(7900, 50), 11850);
    assert.throws(() => core.usageCost("nope", 1), /Unknown usage category/);
  });

  test("whoPays: own Twilio / SES never billed; platform services always; telephony only when switched on AND platform account", () => {
    const { whoPays } = whoPaysRules;
    assert.deepEqual(whoPays("sms_outbound", { account: "platform" }), { payer: "customer", billed: false, reason: "own_provider" });
    const on = { platform_telephony: { sms_outbound: true } };
    assert.equal(whoPays("sms_outbound", { account: "platform", policy: on }).billed, true);
    assert.equal(whoPays("sms_outbound", { account: "customer", policy: on }).billed, false);
    assert.equal(whoPays("sms_outbound", { account: null, policy: on }).billed, false);
    assert.equal(whoPays("ai_agent", {}).billed, true);
    assert.equal(whoPays("email", { account: "platform" }).billed, true);
    assert.equal(whoPays("email", { account: "customer" }).billed, false);
  });

  test("lock markers (lockMarkers.markersFor)", () => {
    assert.deepEqual(markersFor("S", { billing_locked: false }, { status: "active" }), { S: false, S__all: false });
    assert.deepEqual(markersFor("S", { lifecycle_status: "paused" }, null), { S: true, S__all: false });
    assert.deepEqual(markersFor("S", { lifecycle_status: "pending_deletion" }, null), { S: true, S__all: false });
    assert.deepEqual(markersFor("S", {}, { billing_locked: true }), { S: true, S__all: true });
    assert.deepEqual(markersFor("S", {}, { status: "suspended" }), { S: true, S__all: true });
  });

  test("dunning timeline: reminders on day 3, 7, 14, 21, 30; unpaid (retention clock) after 30 days; grace = 21 days", () => {
    let a = { status: "past_due", past_due_since: null, attempt_count: 0 };
    const at = [];
    let t = T0;
    for (let i = 0; i < 6; i++) {
      a = dunningState(a, { code: "x", message: "x" }, t).acc;
      if (a.status === "unpaid") break;
      at.push(Math.round((a.next_retry_at - T0) / DAY));
      t = a.next_retry_at;
    }
    assert.deepEqual(at, [3, 7, 14, 21, 30]);
    assert.equal(a.status, "unpaid");
    assert.equal(a.terminated_at, T0 + 30 * DAY);
    const acc = { status: "past_due", past_due_since: T0, plan_id: "unlimited" };
    assert.equal(core.accessFor(acc, T0 + 20 * DAY).state, "grace");
    assert.equal(core.accessFor(acc, T0 + 20 * DAY).grace_days_left, 1);
    assert.equal(core.accessFor(acc, T0 + 21 * DAY).state, "restricted");
    assert.equal(core.deletionAt({ status: "unpaid", terminated_at: T0 }), T0 + 90 * DAY);
  });

  test("GST: CGST + SGST inside the state, IGST across states, FY numbering", () => {
    const profile = gst.cleanSellerProfile({ registration: "regular", gstin: "27AAPFU0939F1ZV", legal_name: "Platform Pvt Ltd", state_code: "27", address: { line1: "1 MG Road", city: "Pune", postal_code: "411001" }, default_sac: "998314", default_gst_rate: 18 }, { requireAddress: true });
    const same = invoiceTotals({}, [{ description: "Unlimited", amount_cents: 100000 }], { profile, buyer: { name: "A", gstin: "", state_code: "27", country: "IN", address: "" } });
    assert.equal(same.gst.totals.cgst_minor, 9000);
    assert.equal(same.gst.totals.sgst_minor, 9000);
    assert.equal(same.due, 118000);
    assert.deepEqual(same.lines.map((l) => l.description), ["Unlimited", "CGST 9%", "SGST 9%"]);
    const other = invoiceTotals({}, [{ description: "Unlimited", amount_cents: 100000 }], { profile, buyer: { name: "B", gstin: "29AAACR5055K1Z3", state_code: "29", country: "IN", address: "" } });
    assert.equal(other.gst.totals.igst_minor, 18000);
    assert.equal(other.gst.supply.b2b, true);
    assert.deepEqual(gst.financialYear("2026-11-29"), { start: 2026, label: "2026-27", short: "26-27" });
    assert.deepEqual(gst.financialYear("2027-03-31").short, "26-27");
    assert.equal(gst.financialYear("2027-04-01").short, "27-28");
    assert.equal(gst.formatDocNumber("INV", "26-27", 7), "INV/26-27/0007");
    const credit = invoiceTotals({ credit_cents: 50000 }, [{ description: "Plan", amount_cents: 100000 }], null);
    assert.deepEqual([credit.creditUsed, credit.due], [50000, 50000]);
    assert.equal(buyerOf({ billing_details: { gstin: "29AAACR5055K1Z3", state_code: "29", address: { country: "IN" } } }).state_code, "29");
  });

  test("notices render the amounts in the account currency", () => {
    const m = renderNotice("invoice_due", { number: "INV-202611-0001", amount_minor: 2970000, currency: "inr", due: "2026-11-08" });
    assert.match(m.subject, /INV-202611-0001/);
    assert.match(m.text, /₹29,700/);
  });
});

describe("metering on PostgreSQL", () => {
  test("own provider: metered with charge 0; platform-paid SMS: agency wallet debited, ledger + roll-up written", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 20 * DAY, wallet: { balance_micros: 1000000 } });
    const own = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 2, ref: "SM_own_1", account: "platform" }, { now: T0 });
    assert.equal(own.billed, false);
    assert.equal(own.reason, "own_provider");
    assert.equal((await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros, 1000000);
    await policyOn();
    const r = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 2, ref: "SM_1", account: "platform" }, { now: T0 });
    assert.equal(r.billed, true);
    assert.equal(r.charged_micros, 15800);
    assert.equal(r.agency_balance_micros, 1000000 - 15800);
    const again = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 2, ref: "SM_1", account: "platform" }, { now: T0 });
    assert.equal(again.skipped, "duplicate");
    const led = await db.pool.query("SELECT amount_micros, balance_after_micros, type FROM wallet_transactions WHERE event_id = $1", [usageEventId("SM_1")]);
    assert.deepEqual(led.rows.map((x) => [Number(x.amount_micros), Number(x.balance_after_micros), x.type]), [[-15800, 984200, "usage"]]);
    const u = await getUsage(db.pool, "A1", { periods: 1, now: T0 });
    assert.equal(u[0].period, "202611");
    assert.equal(u[0].by_category.sms_outbound.units, 4); // the own-provider event is counted (units), charge 0
    assert.equal(u[0].total_micros, 15800);
    assert.equal(u[0].by_account.S1.cost_micros, 15800);
  });

  test("concurrent deliveries of the same event charge once", async () => {
    const before = (await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros;
    const rs = await Promise.all(Array.from({ length: 6 }, () => recordUsage(db.pool, { accountId: "S1", category: "call_inbound", units: 3, ref: "CA_race", account: "platform" }, { now: T0 })));
    assert.equal(rs.filter((x) => x.event_id && !x.skipped).length, 1);
    assert.equal((await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros, before - 25500);
  });

  test("outbound never takes a blocking wallet below zero (uncollected); inbound may", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 20 * DAY, wallet: { balance_micros: 5000 } });
    const out = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 1, ref: "SM_low", account: "platform" }, { now: T0 });
    assert.equal(out.agency_balance_micros, 0);
    assert.equal(out.uncollected_micros, 2900);
    const inb = await recordUsage(db.pool, { accountId: "S1", category: "sms_inbound", units: 1, ref: "in:SM_in", account: "platform" }, { now: T0 });
    assert.equal(inb.agency_balance_micros, -7900);
    await assert.rejects(assertCanSend(db.pool, "S1", { service: "sms_outbound", account: "platform", now: T0 }), (e) => e.code === "resource-exhausted");
    // Own Twilio never waits on the wallet.
    assert.equal((await assertCanSend(db.pool, "S1", { service: "sms_outbound", account: "customer", now: T0 })).billed, false);
  });

  test("authorize is strict (prepaid), void gives the money back and rolls usage out; re-authorize after void", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 20 * DAY, wallet: { balance_micros: 30000 } });
    await assert.rejects(authorizeUsage(db.pool, { accountId: "S1", category: "ai_agent", units: 2, originKey: "ai:big" }, { now: T0 }), (e) => e.code === "resource-exhausted");
    const a = await authorizeUsage(db.pool, { accountId: "S1", category: "ai_agent", units: 1, originKey: "ai:1" }, { now: T0 });
    assert.equal(a.status, "authorized");
    assert.equal(a.agency_balance_micros, 10000);
    const cap = await recordUsage(db.pool, { accountId: "S1", category: "ai_agent", units: 1, ref: "ai:1", providerRef: "msg_1" }, { now: T0 });
    assert.equal(cap.captured, true);
    const v = await voidUsage(db.pool, "ai:1", { reason: "send_failed", now: T0 });
    assert.equal(v.refunded_micros, 20000);
    assert.equal((await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros, 30000);
    assert.equal((await voidUsage(db.pool, "ai:1")).already, true);
    const usage = await db.pool.query("SELECT units::float8 AS u, cost_micros FROM billing_usage WHERE agency_id = 'A1' AND category = 'ai_agent'");
    assert.deepEqual(usage.rows.map((x) => [x.u, Number(x.cost_micros)]), [[0, 0]]);
    const again = await authorizeUsage(db.pool, { accountId: "S1", category: "ai_agent", units: 1, originKey: "ai:1" }, { now: T0 });
    assert.equal(again.status, "authorized");
  });

  test("rebilling with markup (Agency Pro): client wallet pays base x 1.5, agency pays base and earns the difference", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "agency_pro", current_period_end: T0 + 20 * DAY, wallet: { balance_micros: 1000000 }, rebilling: { enabled: true, markup_percent: 50 } });
    await account(subKey("S1"), { status: "none", plan_id: null, agency_id: "A1", wallet: { balance_micros: 1000000 } });
    const r = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 1, ref: "SM_rebill", account: "platform" }, { now: T0 });
    assert.equal(r.pay_key, subKey("S1"));
    assert.equal(r.charged_micros, 11850);
    assert.equal(r.balance_micros, 1000000 - 11850);
    const ag = await getAccount(db.pool, agencyKey("A1"));
    assert.equal(ag.wallet.balance_micros, 1000000 - 7900);
    assert.equal(ag.earnings_micros, 3950);
    // Unlimited plan: rebilling at cost only (markup ignored).
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 20 * DAY, wallet: { balance_micros: 1000000 }, rebilling: { enabled: true, markup_percent: 50 } });
    const c = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 1, ref: "SM_cost", account: "platform" }, { now: T0 });
    assert.equal(c.charged_micros, 7900);
  });

  test("a currency without a rate records usage unbilled (no_rate)", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", currency: "inr", current_period_end: T0 + 20 * DAY, wallet: { balance_micros: 1000000 } });
    const r = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 1, ref: "SM_inr", account: "platform" }, { now: T0 });
    assert.deepEqual([r.billed, r.reason], [false, "no_rate"]);
    await setConfig(db.pool, "prices", { INR: { usage: { sms_outbound: 250000 } } });
    const p = await recordUsage(db.pool, { accountId: "S1", category: "sms_outbound", units: 2, ref: "SM_inr2", account: "platform" }, { now: T0 });
    assert.equal(p.charged_micros, 500000);
    await setConfig(db.pool, "prices", {});
  });
});

describe("locks", () => {
  test("agency billing lock / suspension and sub-account pause become TenantLock markers", async () => {
    const locks = async () => (await db.pool.query("SELECT id FROM tenant_locks WHERE id LIKE 'S1%' OR id LIKE 'agency_A1' ORDER BY id")).rows.map((r) => r.id);
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'paused' WHERE id = 'S1'");
    await syncSubAccountLocks(db.pool, "S1");
    assert.deepEqual(await locks(), ["S1"]);
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = NULL WHERE id = 'S1'");
    await syncSubAccountLocks(db.pool, "S1");
    assert.deepEqual(await locks(), []);
    await account(agencyKey("A1"), { status: "canceled", plan_id: "unlimited", terminated_at: T0 });
    assert.equal(await syncBillingLock(db.pool, agencyKey("A1"), T0), true);
    assert.deepEqual(await locks(), ["S1", "S1__all", "agency_A1"]);
    assert.equal((await db.pool.query("SELECT billing_locked FROM agencies WHERE id = 'A1'")).rows[0].billing_locked, true);
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 30 * DAY });
    assert.equal(await syncBillingLock(db.pool, agencyKey("A1"), T0), false);
    assert.deepEqual(await locks(), []);
  });
});

describe("lifecycle sweep (manual payments)", () => {
  test("trial end -> invoice + past_due + notice; grace -> locked; 30 days -> unpaid; paying unlocks", async () => {
    await db.pool.query("DELETE FROM billing_notices; DELETE FROM billing_invoices; DELETE FROM billing_number_series");
    await account(agencyKey("A1"), { status: "trialing", plan_id: "unlimited", trial_end: T0, current_period_start: T0 - 14 * DAY, current_period_end: T0, wallet: { balance_micros: 0 } });
    const s1 = await billingSweep(db.pool, { now: T0 + 1000 });
    assert.deepEqual(s1.results.map((r) => r.result), ["past_due"]);
    let acc = await getAccount(db.pool, agencyKey("A1"));
    assert.equal(acc.status, "past_due");
    assert.equal(acc.past_due_since, T0 + 1000);
    const inv = (await db.pool.query("SELECT * FROM billing_invoices WHERE account_key = 'agency_A1'")).rows;
    assert.equal(inv.length, 1);
    assert.equal(inv[0].number, "INV-202611-0001");
    assert.equal(Number(inv[0].total_minor), 29700);
    assert.equal(inv[0].status, "open");
    // Same day again: nothing new.
    const s2 = await billingSweep(db.pool, { now: T0 + 2000 });
    assert.equal(s2.results.length, 0);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM billing_invoices")).rows[0].n, 1);
    const notices = (await db.pool.query("SELECT kind, to_email FROM billing_notices WHERE kind <> 'low_balance' ORDER BY created_at")).rows;
    assert.deepEqual(notices.map((n) => n.kind), ["invoice_due"]);
    assert.equal(notices[0].to_email, "owner@example.test");
    // Day 22: still unpaid -> grace over -> locked.
    for (const d of [3, 7, 14, 21]) await billingSweep(db.pool, { now: T0 + d * DAY + 2000 });
    const s3 = await billingSweep(db.pool, { now: T0 + 22 * DAY });
    assert.ok(s3.locks >= 1);
    assert.ok((await db.pool.query("SELECT 1 FROM tenant_locks WHERE id = 'S1__all'")).rows[0]);
    assert.ok((await db.pool.query("SELECT 1 FROM billing_notices WHERE kind = 'account_locked'")).rows[0]);
    // Day 30: unpaid, retention clock running.
    await billingSweep(db.pool, { now: T0 + 30 * DAY + 2000 });
    acc = await getAccount(db.pool, agencyKey("A1"));
    assert.equal(acc.status, "unpaid");
    assert.equal(acc.terminated_at, T0 + 30 * DAY + 2000);
    // The agency pays by bank transfer; the platform admin records it.
    const paid = await payInvoice(db.pool, inv[0].id, { method: "bank_transfer", reference: "UTR123", now: T0 + 31 * DAY });
    assert.equal(paid.invoice.status, "paid");
    acc = await getAccount(db.pool, agencyKey("A1"));
    assert.equal(acc.status, "active");
    assert.equal(acc.current_period_end, core.addPeriod(T0 + 31 * DAY, "monthly"));
    assert.equal(await syncBillingLock(db.pool, agencyKey("A1"), T0 + 31 * DAY), false);
    assert.equal((await db.pool.query("SELECT 1 FROM tenant_locks WHERE id LIKE 'S1%'")).rows.length, 0);
    assert.equal((await payInvoice(db.pool, inv[0].id, { now: T0 + 31 * DAY })).already, true);
  });

  test("period end -> next invoice anchored on the period; paid in time keeps the period", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "starter", interval: "monthly", current_period_start: T0 - 30 * DAY, current_period_end: T0 });
    const r = await renewAccount(db.pool, agencyKey("A1"), T0 + 1000);
    assert.equal(r.result, "past_due");
    assert.equal((await renewAccount(db.pool, agencyKey("A1"), T0 + 2000)).skipped, "not_due");
    const p = await payInvoice(db.pool, r.invoice, { now: T0 + DAY });
    assert.equal(p.account.status, "active");
    assert.equal(p.account.current_period_start, T0);
    assert.equal(p.account.current_period_end, core.addPeriod(T0, "monthly"));
  });

  test("cancel at period end -> canceled; retention reminders 60 / 30 / 5 days; purge only after the final reminder", async () => {
    await db.pool.query("DELETE FROM billing_notices");
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_start: T0 - 30 * DAY, current_period_end: T0, cancel_at_period_end: true });
    await billingSweep(db.pool, { now: T0 + 1 });
    let acc = await getAccount(db.pool, agencyKey("A1"));
    assert.equal(acc.status, "canceled");
    const start = acc.terminated_at;
    const kinds = async () => (await db.pool.query("SELECT kind, doc->'data'->>'days_left' AS d FROM billing_notices WHERE kind = 'deletion_reminder' ORDER BY created_at")).rows.map((r) => Number(r.d));
    await billingSweep(db.pool, { now: start + 29 * DAY });
    assert.deepEqual(await kinds(), []);
    await billingSweep(db.pool, { now: start + 30 * DAY });
    await billingSweep(db.pool, { now: start + 31 * DAY });
    await billingSweep(db.pool, { now: start + 60 * DAY });
    await billingSweep(db.pool, { now: start + 85 * DAY });
    assert.deepEqual(await kinds(), [60, 30, 5]);
    const due = await billingSweep(db.pool, { now: start + 91 * DAY });
    assert.equal(due.retention.purge_due, 1);
    acc = await getAccount(db.pool, agencyKey("A1"));
    assert.ok(acc.purge_due_at);
    assert.ok((await db.pool.query("SELECT 1 FROM agencies WHERE id = 'A1'")).rows[0], "nothing is deleted while BILLING_PURGE is off");
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 400 * DAY });
    await syncBillingLock(db.pool, agencyKey("A1"), T0);
  });

  test("notices are sent once through the mailer; without a mailer they wait", async () => {
    await db.pool.query("DELETE FROM billing_notices");
    const acc = await getAccount(db.pool, agencyKey("A1"));
    const { queueNotice } = await import("../src/billing/notices.js");
    await queueNotice(db.pool, { id: "receipt:test", kind: "receipt", acc, data: { number: "INV-1", amount_minor: 100 } });
    await queueNotice(db.pool, { id: "receipt:test", kind: "receipt", acc, data: { number: "INV-1", amount_minor: 100 } });
    assert.deepEqual(await sendPendingNotices(db.pool, null), { sent: 0, failed: 0, waiting: 1 });
    const sent = [];
    const out = await sendPendingNotices(db.pool, { send: async (m) => { sent.push(m); return { id: "x" }; } });
    assert.equal(out.sent, 1);
    assert.equal(sent[0].to, "owner@example.test");
    assert.equal(sent[0].idempotencyKey, "billing_notice:receipt:test");
    // A receipt for a real invoice carries its PDF.
    const inv = (await db.pool.query("SELECT id FROM billing_invoices WHERE status = 'paid' LIMIT 1")).rows[0];
    await queueNotice(db.pool, { id: "receipt:pdf", kind: "receipt", acc, data: { invoice_id: inv.id, number: "x", amount_minor: 1 } });
    await sendPendingNotices(db.pool, { send: async (m) => { sent.push(m); return { id: "y" }; } });
    assert.equal(sent[1].attachments[0].contentType, "application/pdf");
    assert.equal((await sendPendingNotices(db.pool, { send: async () => assert.fail("sent twice") })).sent, 0);
  });

  test("purge of a sub-account deletes its tenant rows (any module table), keeps billing records", async () => {
    await db.pool.query("INSERT INTO sub_accounts (id, agency_id, name, lifecycle_status, data) VALUES ('GONE', 'A1', 'Gone', 'pending_deletion', '{\"purge_at\":\"2026-01-01T00:00:00Z\",\"deletion_requested_at\":\"2025-12-31T00:00:00Z\"}')");
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, first_name) VALUES ('c_gone', 'GONE', 'X')");
    await db.pool.query("INSERT INTO wallet_transactions (id, account_key, sub_account_id, type, amount_micros, balance_after_micros) VALUES ('wt_gone', 'sub_GONE', 'GONE', 'usage', -1, -1)");
    const off = await billingSweep(db.pool, { now: T0, purge: false, purgeRequested: false });
    assert.equal(off.sub_accounts_purge_due, 1);
    assert.equal((await db.pool.query("SELECT 1 FROM sub_accounts WHERE id = 'GONE'")).rows.length, 1);
    // Someone deleted it and its undo window is over: it goes, whatever BILLING_PURGE says about unpaid agencies.
    await db.pool.query("INSERT INTO sub_accounts (id, agency_id, name, lifecycle_status, data) VALUES ('WAIT', 'A1', 'Wait', 'pending_deletion', jsonb_build_object('purge_at', $1::text, 'deletion_requested_at', $2::text))", [new Date(T0 + 3600000).toISOString(), new Date(T0 - 23 * 3600000).toISOString()]);
    const on = await billingSweep(db.pool, { now: T0, purge: false });
    assert.deepEqual([on.sub_accounts_purged, on.sub_accounts_purge_due, on.agencies_purged], [1, 0, 0]);
    assert.equal((await db.pool.query("SELECT 1 FROM contacts WHERE id = 'c_gone'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM sub_accounts WHERE id = 'WAIT'")).rows.length, 1, "still inside its undo window");
    await db.pool.query("DELETE FROM sub_accounts WHERE id = 'WAIT'");
    assert.equal((await purgeSubAccount(db.pool, "GONE")).complete, true, "repeating it finds nothing more to do");
    assert.equal((await db.pool.query("SELECT 1 FROM sub_accounts WHERE id = 'GONE'")).rows.length, 0);
    assert.equal((await db.pool.query("SELECT 1 FROM wallet_transactions WHERE id = 'wt_gone'")).rows.length, 1);
  });
});

describe("platform invoices", () => {
  test("numbering is gap-free per month; GST tax number <prefix>/<FY>/<seq> only when paid; a void keeps no tax number", async () => {
    await db.pool.query("DELETE FROM billing_invoices; DELETE FROM billing_number_series");
    await setConfig(db.pool, "tax_profile", { enabled: true, ...gst.cleanSellerProfile({ registration: "regular", gstin: "27AAPFU0939F1ZV", legal_name: "Platform Pvt Ltd", state_code: "27", address: { line1: "1 MG Road", city: "Pune", postal_code: "411001" }, default_sac: "998314", default_gst_rate: 18, invoice_prefix: "NIR" }, { requireAddress: true }) });
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", currency: "inr", current_period_end: T0 + 30 * DAY, billing_details: { name: "Agency One", gstin: "29AAACR5055K1Z3", state_code: "29", address: { country: "IN" } } });
    const mk = (id) => withTx(db.pool, null, async (tx) => (await createInvoice(tx, await getAccount(tx, agencyKey("A1"), { forUpdate: true }), { id, type: "manual", description: "Setup", lines: [{ description: "Setup", amount_cents: 1000000 }] }, T0)).invoice);
    const a = await mk("inv_a");
    const b = await mk("inv_b");
    const c = await mk("inv_c");
    assert.deepEqual([a.number, b.number, c.number], ["INV-202611-0001", "INV-202611-0002", "INV-202611-0003"]);
    assert.equal((await mk("inv_a")).number, "INV-202611-0001", "same id = same invoice");
    assert.equal(a.gst.totals.igst_minor, 180000);
    assert.equal(a.total_minor, 1180000);
    await voidInvoice(db.pool, "inv_b", { now: T0 });
    const pc = await payInvoice(db.pool, "inv_c", { now: T0 + DAY });
    const pa = await payInvoice(db.pool, "inv_a", { now: T0 + 2 * DAY });
    assert.deepEqual([pc.invoice.tax_number, pa.invoice.tax_number], ["NIR/26-27/0001", "NIR/26-27/0002"]);
    await assert.rejects(payInvoice(db.pool, "inv_b", { now: T0 }), /voided/);
    const pdf = invoicePdf(pa.invoice, { brand: "Nirantar" });
    assert.match(Buffer.from(pdf.base64, "base64").subarray(0, 8).toString(), /^%PDF-1\./);
    assert.equal(pdf.filename, "NIR-26-27-0002.pdf");
    await setConfig(db.pool, "tax_profile", { enabled: false });
  });
});

describe("routes", () => {
  test("billing callable: summary for the agency owner; staff refused; catalog; top-up refused (no gateway)", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: T0 + 30 * DAY, wallet: { balance_micros: 2500000 } });
    const s = await call("/v1/callables/billing", { action: "summary", scope: "agency" });
    assert.equal(s.statusCode, 200, s.body);
    assert.equal(s.json().account.wallet.balance_cents, 250);
    assert.equal(s.json().account.provider.name, "manual");
    assert.equal((await call("/v1/callables/billing", { action: "summary", scope: "agency" }, "staff")).statusCode, 403);
    assert.equal((await call("/v1/callables/billing", { action: "catalog" }, "staff")).json().plans.length, 4);
    const t = await call("/v1/callables/billing", { action: "top_up", scope: "agency", amountCents: 1000 });
    assert.equal(t.statusCode, 400);
    assert.equal(t.json().error.code, "failed-precondition");
    const sub = await call("/v1/callables/billing", { action: "summary", scope: "subaccount", accountId: "S1" }, "subAdmin");
    assert.equal(sub.statusCode, 200, sub.body);
    assert.equal((await call("/v1/callables/billing", { action: "subscribe", scope: "subaccount", accountId: "S1", planId: "starter" }, "subAdmin")).statusCode, 403);
  });

  test("access callable mirrors entitlements (grace, lock reason for sub-account users)", async () => {
    await account(agencyKey("A1"), { status: "past_due", plan_id: "unlimited", past_due_since: Date.now() - 25 * DAY });
    const own = await call("/v1/callables/access", {});
    assert.equal(own.json().state, "restricted");
    assert.equal(own.json().lock_reason, "payment_failed");
    const staff = await call("/v1/callables/access", { accountId: "S1" }, "staff");
    assert.equal(staff.json().state, "restricted");
    assert.equal(staff.json().lock_reason, "agency_inactive");
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: Date.now() + 30 * DAY });
    const ok = await call("/v1/callables/access", { accountId: "S1" }, "staff");
    assert.equal(ok.json().state, "ok");
    assert.equal(ok.json().modules.memberships, true);
  });

  test("platform admin: manual top-up (receipt invoice + ledger), idempotent adjust, plan set, suspend", async () => {
    await account(agencyKey("A1"), { status: "active", plan_id: "unlimited", current_period_end: Date.now() + 30 * DAY, wallet: { balance_micros: 0 } });
    assert.equal((await call("/v1/admin/billing/accounts/agency_A1/top-up", { amount_minor: 5000, request_id: "r1" })).statusCode, 403);
    const tu = await call("/v1/admin/billing/accounts/agency_A1/top-up", { amount_minor: 5000, method: "upi", reference: "UPI-1", request_id: "r1" }, "platform");
    assert.equal(tu.statusCode, 200, tu.body);
    assert.equal(tu.json().wallet.balance_micros, 50000000);
    assert.equal(tu.json().invoice.status, "paid");
    const again = await call("/v1/admin/billing/accounts/agency_A1/top-up", { amount_minor: 5000, method: "upi", request_id: "r1" }, "platform");
    assert.equal(again.json().duplicate, true);
    assert.equal(again.json().wallet.balance_micros, 50000000);
    const adj = { kind: "wallet", amount_minor: -1000, reason: "correction", request_id: "a1" };
    assert.equal((await call("/v1/admin/billing/accounts/agency_A1/adjust", adj, "platform")).statusCode, 200);
    assert.equal((await call("/v1/admin/billing/accounts/agency_A1/adjust", adj, "platform")).json().duplicate, true);
    assert.equal((await getAccount(db.pool, agencyKey("A1"))).wallet.balance_micros, 40000000);
    const plan = await call("/v1/admin/billing/accounts/agency_A1/plan", { plan_id: "agency_pro", status: "active", reason: "complimentary" }, "platform");
    assert.equal(plan.json().account.plan_id, "agency_pro");
    const detail = await call("/v1/admin/billing/accounts/agency_A1", undefined, "platform", "GET");
    assert.equal(detail.json().ledger[0].type, "adjustment");
    const sus = await call("/v1/admin/billing/agencies/A1/suspend", { suspended: true, reason: "chargeback" }, "platform");
    assert.equal(sus.statusCode, 200, sus.body);
    assert.ok((await db.pool.query("SELECT 1 FROM tenant_locks WHERE id = 'S1__all'")).rows[0]);
    await call("/v1/admin/billing/agencies/A1/suspend", { suspended: false }, "platform");
    assert.equal((await db.pool.query("SELECT 1 FROM tenant_locks WHERE id = 'S1__all'")).rows.length, 0);
  });

  test("subscribe issues an invoice; paying it applies the plan", async () => {
    await account(agencyKey("A1"), { status: "incomplete", plan_id: "unlimited" });
    const tr = await call("/v1/callables/billing", { action: "start_trial", scope: "agency", planId: "solo" });
    assert.equal(tr.statusCode, 200, tr.body);
    assert.equal(tr.json().account.status, "trialing");
    const sub = await call("/v1/callables/billing", { action: "subscribe", scope: "agency", planId: "agency", interval: "yearly" });
    assert.equal(sub.json().status, "payment_due");
    const id = sub.json().invoice.id;
    const pay = await call(`/v1/admin/billing/invoices/${id}/pay`, { method: "bank_transfer", reference: "UTR9" }, "platform");
    assert.equal(pay.statusCode, 200, pay.body);
    const acc = await getAccount(db.pool, agencyKey("A1"));
    assert.deepEqual([acc.status, acc.plan_id, acc.interval, acc.trial_end], ["active", "agency", "yearly", null]);
    assert.ok((await db.pool.query("SELECT 1 FROM billing_notices WHERE id = $1", [`receipt:${id}`])).rows[0]);
  });

  test("packages: three billing cycles, the shorter cycle waits, old plans are not sold", async () => {
    const bill = (b) => call("/v1/callables/billing", { scope: "agency", ...b });
    const cat = (await bill({ action: "catalog" })).json();
    assert.deepEqual(cat.plans.map((p) => p.id), ["solo", "team", "agency", "enterprise"]);
    assert.equal((await bill({ action: "subscribe", planId: "unlimited" })).statusCode, 400, "an old plan cannot be bought");
    // On Agency yearly (the test above): monthly waits for the end of the paid year.
    const short = (await bill({ action: "preview_plan_change", planId: "agency", interval: "monthly" })).json();
    assert.match(short.blocked_reason, /already paid until/);
    const same = (await bill({ action: "preview_plan_change", planId: "agency", interval: "yearly" })).json();
    assert.match(same.blocked_reason, /already on this plan/);
    const up = (await bill({ action: "preview_plan_change", planId: "enterprise", interval: "yearly" })).json();
    assert.equal(up.mode, "change");
    assert.equal(up.lines.length, 2);
    assert.ok(up.net_cents > 0 && up.net_cents <= 478800 - 238800);
    // From monthly to quarterly: a new three-month cycle, less what is left of the month.
    const acc = await getAccount(db.pool, agencyKey("A1"));
    const now = Date.now();
    await db.pool.query("UPDATE billing_accounts SET plan_id = 'team', doc = doc || $2 WHERE id = $1", [acc.id || agencyKey("A1"), JSON.stringify({ interval: "monthly", current_period_start: now - 15 * DAY, current_period_end: now + 15 * DAY, price_snapshot: { amount_minor: 11900 } })]);
    const q = (await bill({ action: "preview_plan_change", planId: "team", interval: "quarterly" })).json();
    assert.equal(q.blocked_reason, null);
    assert.ok(Math.abs(q.net_cents - (32700 - 5950)) <= 5, String(q.net_cents));
    assert.ok(Date.parse(q.period_end) - now > 88 * DAY);
  });

  test("contact limit: by hand is refused when the sub-account is full, leads still come in", async () => {
    const limits = core.getPlan("team").limits;
    const before = limits.contacts;
    const doc = (n) => ({ first_name: "Lim", email: `lim${n}@example.test` });
    const { createOrMatchContact } = await import("../src/repo/contactMatch.js");
    const { insertContact } = await import("../src/repo/contacts.js");
    const { parseContactInput } = await import("../src/lib/contactModel.js");
    const { contactRoom } = await import("../src/billing/contactLimit.js");
    try {
      const n = (await db.pool.query("SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = 'S1' AND deleted_at IS NULL")).rows[0].n;
      limits.contacts = n + 1;
      assert.equal((await contactRoom(db.pool, "S1")).left, 1);
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        await createOrMatchContact(client, { accountId: "S1", agencyId: "A1", doc: doc(1) });
        await assert.rejects(createOrMatchContact(client, { accountId: "S1", agencyId: "A1", doc: doc(2) }), (e) => e.statusCode === 403 && /Team plan's limit/.test(e.message));
        assert.equal((await createOrMatchContact(client, { accountId: "S1", agencyId: "A1", doc: { ...doc(1), last_name: "X" } })).created, false, "an existing contact is still updated");
        await insertContact(client, { accountId: "S1", agencyId: "A1", source: "intake", input: parseContactInput(doc(3)) });
        await client.query("ROLLBACK");
      } finally { client.release(); }
      limits.contacts = -1;
      assert.equal((await contactRoom(db.pool, "S1")).left, Infinity);
    } finally { limits.contacts = before; }
  });

  test("holiday offer: 60 days on Solo until its last day, 14 days after", async () => {
    const { startTrial } = await import("../src/billing/service.js");
    const end = Date.parse(core.TRIAL_OFFER.ends_at);
    for (const [planId, now, days] of [["solo", end - 1000, 60], ["solo", end + 1000, 14], ["team", end - 1000, 14]]) {
      await db.pool.query("DELETE FROM billing_accounts WHERE id = $1", [agencyKey("A1")]);
      const r = await startTrial(db.pool, agencyKey("A1"), { planId, now });
      assert.equal(r.account.status, "trialing");
      const a = await getAccount(db.pool, agencyKey("A1"));
      assert.equal((a.trial_end - now) / DAY, days, `${planId} ${days}`);
    }
  });

  test("switching plan during the free trial costs nothing and keeps that plan's own trial length", async () => {
    const { startTrial, switchTrial } = await import("../src/billing/service.js");
    const key = agencyKey("A1");
    const start = Date.parse(core.TRIAL_OFFER.ends_at) - 30 * DAY;
    await db.pool.query("DELETE FROM billing_accounts WHERE id = $1", [key]);
    await startTrial(db.pool, key, { planId: "solo", now: start });
    const at = start + 3 * DAY;
    const look = await switchTrial(db.pool, key, { planId: "team", preview: true, now: at });
    assert.equal(look.blocked_reason, null);
    assert.equal(Date.parse(look.trial_end), start + 14 * DAY);
    assert.equal((await getAccount(db.pool, key)).plan_id, "solo", "a preview changes nothing");
    await switchTrial(db.pool, key, { planId: "team", interval: "yearly", now: at });
    let a = await getAccount(db.pool, key);
    assert.deepEqual([a.status, a.plan_id, a.interval, a.trial_end], ["trialing", "team", "yearly", start + 14 * DAY]);
    await assert.rejects(switchTrial(db.pool, key, { planId: "team", now: at }), /already on this plan/);
    await switchTrial(db.pool, key, { planId: "solo", now: at });
    a = await getAccount(db.pool, key);
    assert.deepEqual([a.plan_id, a.trial_end], ["solo", start + 60 * DAY], "switching back restores the longer offer");
    await assert.rejects(switchTrial(db.pool, key, { planId: "team", now: start + 20 * DAY }), /has ended/, "never a second trial");
    // Cancelled by mistake: the rest of the trial is still theirs, until the day it would have ended.
    const { cancelSubscription, resumeSubscription } = await import("../src/billing/service.js");
    const gone = await cancelSubscription(db.pool, key, { now: at });
    assert.deepEqual([gone.account.status, gone.account.trial_restartable], ["canceled", true]);
    const back = await resumeSubscription(db.pool, key, { now: at + DAY });
    assert.deepEqual([back.account.status, back.account.trial_restartable, Date.parse(back.account.trial_end)], ["trialing", false, start + 60 * DAY]);
    await cancelSubscription(db.pool, key, { reason: "admin_action", now: at });
    assert.equal((await getAccount(db.pool, key)).status, "canceled");
    assert.notEqual((await resumeSubscription(db.pool, key, { now: at })).account?.status, "trialing", "not one we closed ourselves");
    await assert.rejects(switchTrial(db.pool, key, { planId: "team", now: at }), /during a free trial/);
  });
});

test("HMAC-SHA256 primitive matches RFC 4231 test case 2 (used by the Razorpay signature checks)", () => {
  assert.equal(createHmac("sha256", "Jefe").update("what do ya want for nothing?").digest("hex"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  void USERS;
});
