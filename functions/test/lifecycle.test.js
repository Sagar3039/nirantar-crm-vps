// Account lifecycle (GoHighLevel parity). Run with: cd functions && node --test test/lifecycle.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createLifecycle } = require("../src/billing/lifecycle");

// ---- tiny in-memory Firestore (equality queries, transactions) ----
function makeDb() {
  const store = new Map();
  let n = 0;
  const clone = (d) => JSON.parse(JSON.stringify(d));
  const ref = (coll, id) => {
    const key = `${coll}/${id}`;
    return {
      id,
      get: async () => ({ id, exists: store.has(key), data: () => clone(store.get(key)) }),
      set: async (d) => { store.set(key, clone(d)); },
      create: async (d) => { if (store.has(key)) throw new Error("exists"); store.set(key, clone(d)); },
      delete: async () => { store.delete(key); },
      update: async (upd) => { if (!store.has(key)) throw new Error("not found"); store.set(key, { ...store.get(key), ...upd }); },
    };
  };
  const query = (coll, filters = [], lim = Infinity) => ({
    where: (f, op, v) => query(coll, [...filters, [f, v, op]], lim),
    limit: (x) => query(coll, filters, x),
    get: async () => {
      const docs = [];
      for (const [k, v] of store) {
        if (!k.startsWith(`${coll}/`)) continue;
        if (filters.every(([f, val, op]) => (op === "array-contains" ? Array.isArray(v[f]) && v[f].includes(val) : v[f] === val))) docs.push({ id: k.slice(coll.length + 1), data: () => clone(v) });
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: sliced.length === 0 };
    },
  });
  return {
    store,
    collection: (coll) => ({
      doc: (id) => ref(coll, id === undefined ? `auto${++n}` : id),
      add: async (d) => { const id = `auto${++n}`; store.set(`${coll}/${id}`, clone(d)); return { id }; },
      where: (...a) => query(coll).where(...a),
    }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, d) => r.set(d) }),
  };
}

const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
const FAILS_ON_CHARGE = { ...GOOD, number: "4000000000000341" };

function setup() {
  const db = makeDb();
  const clock = { t: Date.UTC(2026, 10, 1) };
  const deleted = [];
  const lifecycle = createLifecycle({ db, clock: () => clock.t, deleteAuthUser: async (uid) => { deleted.push(uid); } });
  const svc = createBillingService({ db, provider: mock, clock: () => clock.t, lifecycle });
  db.store.set("Agency/A", { name: "Agency A", owner_email: "o@a.com", phone: "+15550001111" });
  db.store.set("SubAccount/s1", { name: "Client One", agency_id: "A", email: "c@one.com" });
  return { db, svc, clock, lifecycle, deleted };
}

async function activeOn(svc, planId) {
  await svc.addPaymentMethod("agency_A", GOOD);
  return svc.subscribe("agency_A", { planId, interval: "monthly" });
}

const count = (db, prefix) => [...db.store.keys()].filter((k) => k.startsWith(prefix)).length;

test("downgrade is blocked until the agency is within the smaller plan's sub-account limit", async () => {
  const { db, svc } = setup();
  await activeOn(svc, "unlimited");
  for (const id of ["s2", "s3", "s4"]) db.store.set(`SubAccount/${id}`, { name: id, agency_id: "A" });
  const q = await svc.previewPlanChange("agency_A", { planId: "starter", interval: "monthly" });
  assert.match(q.blocked_reason, /includes 3 sub-accounts and you have 4/);
  await assert.rejects(svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }), /Delete 1 sub-account/);
  // a sub-account inside its 24h undo window no longer counts
  await svc.lifecycle.scheduleSubAccountDeletion("s4");
  const r = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(r.account.plan_id, "starter");
});

test("platform suspension of the Agency locks it out and blocks sending, whatever the billing status", async () => {
  const { db, svc } = setup();
  await activeOn(svc, "unlimited");
  await svc.setWalletOptions("agency_A", { block_on_empty: false });
  await svc.assertCanSend("s1");
  db.store.set("Agency/A", { ...db.store.get("Agency/A"), status: "suspended" });
  const access = await svc.getAccess({ agencyId: "A" });
  assert.equal(access.state, "restricted");
  assert.equal(access.lock_reason, "platform_suspended");
  await assert.rejects(svc.assertCanSend("s1"), /inactive/);
  await assert.rejects(svc.createSubAccount("A", { name: "X" }), /inactive/);
});

test("chargeback suspension cannot be lifted by the agency itself", async () => {
  const { svc } = setup();
  await activeOn(svc, "starter");
  await svc.recordChargeback("agency_A", { chargeId: "ch_1", amountCents: 9700 });
  await assert.rejects(svc.resumeSubscription("agency_A"), /Contact support/);
  const r = await svc.resumeSubscription("agency_A", { admin: true });
  assert.equal(r.account.status, "active");
});

test("wallet (GHL): new accounts pause sending at $0, and below half the auto-recharge threshold", async () => {
  const { svc } = setup();
  await activeOn(svc, "unlimited");
  assert.equal((await svc.getAccount("agency_A")).wallet.block_on_empty, true);
  await assert.rejects(svc.assertCanSend("s1"), /too low/); // $0
  await svc.topUp("agency_A", { amountCents: 1000 }); // $10
  await svc.assertCanSend("s1");
  await svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 1000, amount_cents: 1000 });
  // $4 left, threshold $10 -> floor $5: an auto-recharge runs first, so sending continues
  await svc.adjustWallet("agency_A", { amountMicros: -6 * core.MICROS_PER_USD });
  await svc.assertCanSend("s1");
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 14 * core.MICROS_PER_USD);
  // the recharge card now fails -> below the floor -> paused
  await svc.addPaymentMethod("agency_A", FAILS_ON_CHARGE, { makeDefault: true });
  await svc.adjustWallet("agency_A", { amountMicros: -10 * core.MICROS_PER_USD }); // $4
  await assert.rejects(svc.assertCanSend("s1"), /too low/);
});

test("agency pause ($27/mo): everyone locked, workflows drafted, SaaS clients cancelled; reactivation bills the plan", async () => {
  const { db, svc, clock } = setup();
  await activeOn(svc, "agency_pro");
  db.store.set("Automation/w1", { sub_account_id: "s1", status: "active", name: "Welcome" });
  db.store.set("Automation/w2", { sub_account_id: "s1", status: "draft", name: "Old" });
  db.store.set("BillingAccount/sub_s1", { scope: "subaccount", owner_id: "s1", agency_id: "A", customer_id: "c", plan_kind: "saas", status: "active", interval: "monthly", price_cents: 5000, wallet: { balance_micros: 0 } });
  db.store.set("SaasSubscription/x", { agency_id: "A", sub_account_id: "s1", status: "active" });

  await assert.rejects(svc.pauseSubscription("agency_A", { reason: "x" }).then(() => svc.pauseSubscription("agency_A")), /Only an active/);
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "paused");
  assert.equal(db.store.get("Automation/w1").status, "draft");
  assert.equal(db.store.get("Automation/w1").drafted_by_lifecycle, "agency_paused");
  assert.equal(db.store.get("BillingAccount/sub_s1").status, "canceled");
  const sub = await svc.getAccess({ agencyId: "A", accountId: "s1" });
  assert.equal(sub.state, "restricted");
  assert.equal(sub.agency_contact.phone, "+15550001111");

  // next month: $27 again, still paused
  clock.t = acc.current_period_end + 1000;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "paid");
  assert.equal((await svc.getAccount("agency_A")).status, "paused");
  assert.equal((await svc.listInvoices("agency_A"))[0].total_cents, 2700);

  const back = await svc.resumeSubscription("agency_A");
  assert.equal(back.account.status, "active");
  assert.equal(back.account.plan_id, "agency_pro");
  assert.equal(back.invoice.total_cents, 49700);
  assert.equal(db.store.get("Automation/w1").status, "draft"); // GHL: not republished automatically
});

test("sub-account pause: workflows to draft, client locked, agency still sees it; resume", async () => {
  const { db, svc } = setup();
  await activeOn(svc, "unlimited");
  db.store.set("Automation/w1", { sub_account_id: "s1", status: "active" });
  const r = await svc.lifecycle.pauseSubAccount("s1", { by: "owner", reason: "late payment" });
  assert.equal(r.workflows_drafted, 1);
  const access = await svc.getAccess({ agencyId: "A", accountId: "s1" });
  assert.equal(access.account_paused, true);
  assert.equal(access.agency_contact.name, "Agency A");
  await assert.rejects(svc.lifecycle.resumeSubAccount("nope"), /not found/);
  await svc.lifecycle.resumeSubAccount("s1");
  assert.equal((await svc.getAccess({ agencyId: "A", accountId: "s1" })).account_paused, undefined);
});

test("sub-account delete: undo within 24h restores; after 24h the daily job purges its data", async () => {
  const { db, svc, clock, lifecycle } = setup();
  await activeOn(svc, "unlimited");
  db.store.set("Contact/c1", { sub_account_id: "s1", name: "Ann" });
  db.store.set("Contact/c2", { sub_account_id: "other", name: "Bob" });
  db.store.set("Users/u1", { agency_id: "A", role: "staff", assigned_subaccounts: ["s1", "s9"], subaccount_access: { s1: { role: "staff" } } });

  await lifecycle.scheduleSubAccountDeletion("s1", { by: "owner" });
  assert.equal(db.store.get("SubAccount/s1").deletion_scope, "agency", "scheduled by the agency unless the workspace says otherwise");
  clock.t += 23 * 3600000;
  await assert.rejects(lifecycle.undoSubAccountDeletion("s1"), /only the agency owner can undo it/, "the workspace cannot undo the agency's deletion");
  await lifecycle.undoSubAccountDeletion("s1", { agencyWide: true });
  assert.equal(db.store.get("SubAccount/s1").lifecycle_status, "active");
  assert.equal(db.store.get("SubAccount/s1").deletion_scope, null);

  await lifecycle.scheduleSubAccountDeletion("s1", { by: "owner" });
  clock.t += 25 * 3600000;
  await assert.rejects(lifecycle.undoSubAccountDeletion("s1", { agencyWide: true }), /24-hour/);
  const out = await lifecycle.tick(clock.t);
  assert.equal(out.sub_accounts_purged, 1);
  assert.equal(db.store.has("SubAccount/s1"), false);
  assert.equal(db.store.has("Contact/c1"), false);
  assert.equal(db.store.has("Contact/c2"), true); // other tenants untouched
  assert.deepEqual(db.store.get("Users/u1").assigned_subaccounts, ["s9"]);
  assert.equal(db.store.get("Users/u1").subaccount_access.s1, undefined);
});

test("cancelled agency: reminders at 60/30/5 days left, purge after 90 days; reactivating stops it", async () => {
  const { db, svc, clock, lifecycle, deleted } = setup();
  await activeOn(svc, "starter");
  db.store.set("Contact/c1", { sub_account_id: "s1" });
  db.store.set("Users/owner", { agency_id: "A", role: "agency_owner" });
  db.store.set("Users/admin", { agency_id: "A", role: "platform_admin" });
  await svc.cancelSubscription("agency_A", { immediately: true });

  clock.t += 31 * core.DAY; // 59 days left
  assert.equal((await lifecycle.tick(clock.t)).reminders, 1);
  assert.equal((await lifecycle.tick(clock.t)).reminders, 0); // once per milestone
  clock.t += 30 * core.DAY; // 29 left
  assert.equal((await lifecycle.tick(clock.t)).reminders, 1);
  clock.t += 25 * core.DAY; // 4 left
  assert.equal((await lifecycle.tick(clock.t)).reminders, 1);
  assert.equal(db.store.has("Agency/A"), true);

  clock.t += 5 * core.DAY;
  const out = await lifecycle.tick(clock.t);
  assert.equal(out.agencies_purged, 1);
  assert.equal(db.store.has("Agency/A"), false);
  assert.equal(db.store.has("SubAccount/s1"), false);
  assert.equal(db.store.has("Contact/c1"), false);
  assert.equal(db.store.has("Users/owner"), false);
  assert.equal(db.store.has("Users/admin"), true); // platform admins are never deleted
  assert.deepEqual(deleted, ["owner"]);
  assert.ok(count(db, "BillingInvoice/") > 0); // accounting records kept
});

test("reactivating within retention cancels the scheduled deletion", async () => {
  const { db, svc, clock, lifecycle } = setup();
  await activeOn(svc, "starter");
  await svc.cancelSubscription("agency_A", { immediately: true });
  clock.t += 80 * core.DAY;
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }); // "Reactivate Account"
  clock.t += 20 * core.DAY;
  assert.equal((await lifecycle.tick(clock.t)).agencies_purged, 0);
  assert.equal(db.store.has("Agency/A"), true);
  assert.equal((await svc.getAccess({ agencyId: "A" })).state, "ok");
});

test("SaaS client: auto-pause on failed payment, client admin pays from the lock screen, self-cancel only if allowed", async () => {
  const { db, svc, clock } = setup();
  await activeOn(svc, "agency_pro");
  await svc.connectStripe("agency_A", {});
  const plan = await svc.saveSaasPlan("A", { name: "Basic", price_monthly_cents: 5000 });
  const c = await svc.createSaasClient("A", { planId: plan.id, client: { name: "Shop", email: "shop@x.com" }, card: FAILS_ON_CHARGE }).catch((e) => e);
  assert.match(String(c.message), /declined/); // first charge fails -> no subscription
  const ok = await svc.createSaasClient("A", { planId: plan.id, client: { name: "Shop2", email: "shop2@x.com" }, card: GOOD });
  const sid = ok.sub_account_id;
  db.store.set("Automation/wf", { sub_account_id: sid, status: "active" });
  await svc.addPaymentMethod(`sub_${sid}`, { ...FAILS_ON_CHARGE, exp_month: 11 }, { makeDefault: true });

  clock.t += 32 * core.DAY;
  assert.equal((await svc.renew(`sub_${sid}`, clock.t)).result, "past_due");
  let access = await svc.getAccess({ agencyId: "A", accountId: sid });
  assert.equal(access.state, "restricted");
  assert.equal(access.lock_reason, "saas_payment_failed");
  assert.equal(db.store.get("Automation/wf").status, "draft");
  await assert.rejects(svc.assertCanSend(sid), /inactive/);

  // client admin adds a working card and pays -> unlocked at once
  await svc.addPaymentMethod(`sub_${sid}`, { ...GOOD, number: "5555555555554444" }, { makeDefault: true });
  access = await svc.getAccess({ agencyId: "A", accountId: sid });
  assert.equal(access.state, "ok");

  await assert.rejects(svc.selfCancelSaasClient(sid), /Contact your agency/);
  await svc.setSaasSettings("A", { allow_self_cancel: true });
  await svc.selfCancelSaasClient(sid);
  assert.equal((await svc.getAccount(`sub_${sid}`)).cancel_at_period_end, true);
  await svc.reactivateSaasClient(sid);
  assert.equal((await svc.getAccount(`sub_${sid}`)).cancel_at_period_end, false);

  // with auto-pause off, a failing client keeps access
  await svc.setSaasSettings("A", { auto_pause: false });
  await svc.addPaymentMethod(`sub_${sid}`, { ...FAILS_ON_CHARGE, exp_month: 10 }, { makeDefault: true });
  clock.t = (await svc.getAccount(`sub_${sid}`)).current_period_end + 1000;
  await svc.renew(`sub_${sid}`, clock.t);
  assert.equal((await svc.getAccess({ agencyId: "A", accountId: sid })).state, "grace");
});

test("cancelled SaaS client can be reactivated by its admin (new period billed)", async () => {
  const { svc } = setup();
  await activeOn(svc, "agency_pro");
  await svc.connectStripe("agency_A", {});
  const plan = await svc.saveSaasPlan("A", { name: "Basic", price_monthly_cents: 5000 });
  const { sub_account_id: sid } = await svc.createSaasClient("A", { planId: plan.id, client: { name: "S", email: "s@x.com" }, card: GOOD });
  await svc.cancelSubscription(`sub_${sid}`, { immediately: true });
  assert.equal((await svc.getAccess({ agencyId: "A", accountId: sid })).lock_reason, "saas_canceled");
  await svc.reactivateSaasClient(sid);
  assert.equal((await svc.getAccess({ agencyId: "A", accountId: sid })).state, "ok");
});

test("billing webhook accepts only correctly signed, fresh payloads", () => {
  const crypto = require("node:crypto");
  const { verifyWebhookSignature } = require("../src/billing/api");
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1", type: "invoice.payment_succeeded" });
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  assert.equal(verifyWebhookSignature(body, `t=${t},v1=${sig}`, secret), true);
  assert.equal(verifyWebhookSignature(body.replace("succeeded", "failed"), `t=${t},v1=${sig}`, secret), false);
  assert.equal(verifyWebhookSignature(body, `t=${t},v1=${sig}`, "whsec_other"), false);
  assert.equal(verifyWebhookSignature(body, `t=${t - 3600},v1=${sig}`, secret), false); // replayed
  assert.equal(verifyWebhookSignature(body, "", secret), false);
  assert.equal(verifyWebhookSignature(body, `t=${t},v1=${sig}`, ""), false); // no secret configured
});

test("accounts locked before this release are never deleted on the first run: their 90 days start now", async () => {
  const { db, clock, lifecycle } = setup();
  const longAgo = clock.t - 400 * core.DAY;
  db.store.set("BillingAccount/agency_A", { scope: "agency", owner_id: "A", agency_id: "A", status: "trial_expired", trial_end: longAgo, plan_kind: "platform" });
  db.store.set("BillingAccount/agency_B", { scope: "agency", owner_id: "B", agency_id: "B", status: "canceled", canceled_at: longAgo, plan_kind: "platform" });
  db.store.set("Agency/B", { name: "B" });
  let out = await lifecycle.tick(clock.t);
  assert.equal(out.agencies_purged, 0);
  assert.equal(db.store.get("BillingAccount/agency_A").terminated_at, clock.t);
  assert.equal(db.store.has("Agency/A"), true);
  clock.t += 89 * core.DAY;
  out = await lifecycle.tick(clock.t);
  assert.equal(db.store.has("Agency/B"), true, "still inside its 90 days");
  // the final warning went out at 1 day left (runs were missed): deletion still waits 5 full days after it
  clock.t += 2 * core.DAY;
  out = await lifecycle.tick(clock.t);
  assert.equal(out.agencies_purged, 0);
  assert.equal(db.store.has("Agency/B"), true);
  clock.t += 2 * core.DAY; // day 93: 4 days after the day-89 warning
  out = await lifecycle.tick(clock.t);
  assert.equal(db.store.has("Agency/B"), true, "under 5 days since the final warning");
  clock.t += 2 * core.DAY; // day 95: 6 days after it
  out = await lifecycle.tick(clock.t);
  assert.equal(db.store.has("Agency/B"), false);
});

test("deleting an agency never deletes a login that still holds a role in another agency's sub-account", async () => {
  const { db, svc, clock, lifecycle, deleted } = setup();
  await activeOn(svc, "starter");
  db.store.set("SubAccount/elsewhere", { agency_id: "B", name: "Another agency's client" });
  db.store.set("Users/owner", { agency_id: "A", role: "agency_owner" });
  // Owns agency A, and is staff in agency B's sub-account: keeps the login, loses agency A.
  db.store.set("Users/multi", { agency_id: "A", role: "agency_owner", assigned_subaccounts: ["s1", "elsewhere"], subaccount_access: { s1: { role: "sub_account_admin" }, elsewhere: { role: "staff" } } });
  // Agency B's staff, also admin of agency A's s1: their own agency is untouched, s1 is taken away.
  db.store.set("Users/visitor", { agency_id: "B", role: "staff", assigned_subaccounts: ["elsewhere", "s1"], subaccount_access: { s1: { role: "sub_account_admin" } } });
  await svc.cancelSubscription("agency_A", { immediately: true });
  for (const days of [31, 30, 25, 5]) { clock.t += days * core.DAY; await lifecycle.tick(clock.t); }

  assert.equal(db.store.has("Agency/A"), false);
  assert.equal(db.store.has("Users/owner"), false);
  assert.deepEqual(deleted, ["owner"]);
  const multi = db.store.get("Users/multi");
  assert.ok(multi, "kept");
  assert.equal(multi.agency_id, "B", "their new home is the agency where they still hold a role");
  assert.equal(multi.role, "staff", "no longer an agency owner of anything");
  assert.deepEqual(multi.assigned_subaccounts, ["elsewhere"]);
  assert.deepEqual(Object.keys(multi.subaccount_access), ["elsewhere"]);
  const visitor = db.store.get("Users/visitor");
  assert.equal(visitor.agency_id, "B");
  assert.deepEqual(visitor.assigned_subaccounts, ["elsewhere"], "the deleted sub-account is gone from members of other agencies too");
  assert.equal(visitor.subaccount_access.s1, undefined);
});
