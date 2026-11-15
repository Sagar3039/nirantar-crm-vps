/**
 * One-time migration for the November 2026 changes (run once after deploying them; safe to re-run).
 *
 *  1. Staff permissions: re-save every Users doc's permissions through normalizeStaffPermissions, so the
 *     view / create / edit / delete / publish / import keys that firestore.rules and the functions enforce exist
 *     (people saved before the fix only had the editor's checkbox keys, so their limits weren't enforced).
 *  2. Billing accounts: agencies that existed before billing have no BillingAccount, which now means
 *     "incomplete" (locked to the start-trial screen, sending blocked). Each gets an active account on `plan`
 *     until `grandfatherDays` from now, with "pause sending at $0" OFF so their texts and emails keep working.
 *     They need to add a card before that date, like any other agency.
 *  3. Locks: Agency / SubAccount `billing_locked` and the TenantLock markers firestore.rules read are derived
 *     for every agency and SaaS client (sub-accounts paused before the deploy included).
 *
 * `dryRun` (default true) only reports what would change.
 */
const { normalizeStaffPermissions } = require("../auth");
const { syncAgency } = require("../billing/lockMarkers");
const core = require("../billing/core");

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function migratePermissions(db, { dryRun }) {
  const out = { checked: 0, updated: 0, examples: [] };
  const snap = await db.collection("Users").get();
  for (const d of snap.docs) {
    out.checked++;
    const u = d.data() || {};
    const patch = {};
    if (u.permissions && typeof u.permissions === "object") {
      const next = normalizeStaffPermissions(u.permissions);
      if (!same(next, u.permissions)) patch.permissions = next;
    }
    if (u.subaccount_access && typeof u.subaccount_access === "object") {
      const access = {};
      let changed = false;
      for (const [acc, entry] of Object.entries(u.subaccount_access)) {
        if (entry && typeof entry === "object" && entry.permissions && typeof entry.permissions === "object") {
          const next = normalizeStaffPermissions(entry.permissions);
          if (!same(next, entry.permissions)) changed = true;
          access[acc] = { ...entry, permissions: next };
        } else {
          access[acc] = entry;
        }
      }
      if (changed) patch.subaccount_access = access;
    }
    if (!Object.keys(patch).length) continue;
    out.updated++;
    if (out.examples.length < 5) out.examples.push(u.email || d.id);
    if (!dryRun) await db.collection("Users").doc(d.id).set({ ...patch, updated_at: new Date().toISOString() }, { merge: true });
  }
  return out;
}

async function seedBillingAccounts(db, svc, { dryRun, plan, grandfatherDays, now }) {
  if (!core.getPlan(plan)) throw new Error(`Unknown plan "${plan}". Use one of: ${core.PLANS.map((p) => p.id).join(", ")}.`);
  const out = { agencies: 0, seeded: [], already: 0 };
  const agencies = await db.collection("Agency").get();
  for (const a of agencies.docs) {
    out.agencies++;
    const key = `agency_${a.id}`;
    const existing = await db.collection("BillingAccount").doc(key).get();
    if (existing.exists) { out.already++; continue; }
    out.seeded.push(a.data().name || a.id);
    if (dryRun) continue;
    const acc = await svc.ensureAccount(key);
    Object.assign(acc, {
      status: "active", plan_kind: "platform", plan_id: plan, interval: "monthly",
      current_period_start: now, current_period_end: now + grandfatherDays * core.DAY,
      grandfathered: true, grandfathered_until: new Date(now + grandfatherDays * core.DAY).toISOString(),
      wallet: { ...acc.wallet, block_on_empty: false },
    });
    acc.updated_at = new Date(now).toISOString();
    const { id, ...data } = acc;
    await db.collection("BillingAccount").doc(id).set(data);
  }
  return out;
}

async function syncLocks(db, svc, { dryRun }) {
  const out = { agencies: 0, saasClients: 0 };
  if (dryRun) {
    out.agencies = (await db.collection("Agency").get()).size;
    return out;
  }
  const accounts = await db.collection("BillingAccount").get();
  for (const d of accounts.docs) {
    if (d.id.startsWith("sub_") && d.data().plan_kind !== "saas") continue;
    await svc.syncBillingLock(d.id).catch((err) => console.warn(`lock sync ${d.id}:`, err.message));
    if (d.id.startsWith("sub_")) out.saasClients++;
  }
  const agencies = await db.collection("Agency").get();
  for (const a of agencies.docs) {
    await syncAgency(db, a.id);
    out.agencies++;
  }
  return out;
}

async function runMigration({ db, svc, dryRun = true, plan = "unlimited", grandfatherDays = 365, now = Date.now() }) {
  return {
    dryRun,
    permissions: await migratePermissions(db, { dryRun }),
    billing: await seedBillingAccounts(db, svc, { dryRun, plan, grandfatherDays, now }),
    locks: await syncLocks(db, svc, { dryRun }),
  };
}

module.exports = { runMigration, migratePermissions, seedBillingAccounts, syncLocks };
