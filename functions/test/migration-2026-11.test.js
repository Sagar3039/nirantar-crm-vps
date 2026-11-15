// Run with: cd functions && node --test test/migration-2026-11.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");

const store = new Map();
let n = 0;
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const ref = (c, id) => ({
  id,
  get: async () => ({ id, exists: store.has(`${c}/${id}`), data: () => clone(store.get(`${c}/${id}`)) }),
  set: async (d, o) => { const k = `${c}/${id}`; store.set(k, o?.merge && store.has(k) ? { ...store.get(k), ...clone(d) } : clone(d)); },
  create: async (d) => { const k = `${c}/${id}`; if (store.has(k)) throw new Error("exists"); store.set(k, clone(d)); },
  delete: async () => { store.delete(`${c}/${id}`); },
});
const q = (c, f = []) => ({
  where: (a, _o, v) => q(c, [...f, [a, v]]), limit: () => q(c, f), orderBy: () => q(c, f),
  get: async () => { const docs = [...store.entries()].filter(([k, v]) => k.startsWith(`${c}/`) && f.every(([a, val]) => v[a] === val)).map(([k, v]) => ({ id: k.slice(c.length + 1), data: () => clone(v) })); return { docs, size: docs.length, empty: !docs.length }; },
});
const db = {
  collection: (c) => ({ doc: (id) => ref(c, id ?? `auto${++n}`), add: async (d) => { const id = `auto${++n}`; store.set(`${c}/${id}`, clone(d)); return { id }; }, where: (...a) => q(c).where(...a), get: () => q(c).get(), limit: () => q(c) }),
  runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o) }),
};
const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin"));
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { db, admin: {} } };
const { runMigration } = require("../src/migrations/2026-11-staff-billing-locks");

test("migration: dry run writes nothing; apply normalises permissions, seeds billing, derives locks; re-run is a no-op", async () => {
  const NOW = Date.UTC(2026, 10, 20);
  store.set("Users/u1", { email: "s@x.com", role: "staff", subaccount_access: { S1: { role: "staff", permissions: { contacts: { enabled: true, delete_contacts: true, edit_contacts: false } } } } });
  store.set("Users/u2", { email: "plain@x.com", role: "staff" });
  store.set("Agency/A", { name: "Old Agency" });
  store.set("Agency/B", { name: "Locked Agency" });
  store.set("SubAccount/S1", { agency_id: "A", lifecycle_status: "paused" });
  store.set("SubAccount/S2", { agency_id: "B" });
  const svc = createBillingService({ db, provider: mock, clock: () => NOW });
  // Agency B already has billing and was cancelled.
  await svc.ensureAccount("agency_B");
  const b = await svc.getAccount("agency_B");
  const { id: _id, ...bData } = { ...b, status: "canceled", plan_id: "starter" };
  store.set("BillingAccount/agency_B", bData);

  const before = JSON.stringify([...store.entries()]);
  const dry = await runMigration({ db, svc, dryRun: true, now: NOW });
  assert.equal(JSON.stringify([...store.entries()]), before, "dry run changes nothing");
  assert.equal(dry.permissions.updated, 1);
  assert.deepEqual(dry.billing.seeded, ["Old Agency"]);

  await runMigration({ db, svc, dryRun: false, now: NOW });
  const perms = store.get("Users/u1").subaccount_access.S1.permissions.contacts;
  assert.deepEqual([perms.delete, perms.edit, perms.create], [true, false, false]);
  const acc = store.get("BillingAccount/agency_A");
  assert.deepEqual([acc.status, acc.plan_id, acc.wallet.block_on_empty, acc.grandfathered], ["active", "unlimited", false, true]);
  assert.equal(acc.current_period_end, NOW + 365 * 86400000);
  assert.equal(store.get("Agency/B").billing_locked, true, "cancelled agency is locked");
  for (const id of ["agency_B", "S2", "S2__all", "S1"]) assert.ok(store.has(`TenantLock/${id}`), id);
  assert.ok(!store.has("TenantLock/S1__all"), "a paused sub-account doesn't lock out the agency owner");
  assert.ok(!store.has("TenantLock/agency_A"));

  const again = await runMigration({ db, svc, dryRun: false, now: NOW });
  assert.equal(again.permissions.updated, 0);
  assert.deepEqual(again.billing.seeded, []);
});
