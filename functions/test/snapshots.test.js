const test = require("node:test");
const assert = require("node:assert");
const { createSnapshotsService, PREBUILT_SNAPSHOTS } = require("../src/snapshots");
const { createBillingService } = require("../src/billing/service");
const { mock } = require("../src/billing/provider");

function makeDb() {
  const store = new Map();
  let n = 0;
  const ref = (coll, id) => {
    const key = `${coll}/${id}`;
    return {
      id,
      get: async () => ({ id, exists: store.has(key), data: () => JSON.parse(JSON.stringify(store.get(key))) }),
      set: async (d, opts) => {
        const prev = opts && opts.merge && store.has(key) ? store.get(key) : {};
        store.set(key, JSON.parse(JSON.stringify({ ...prev, ...d })));
      },
      create: async (d) => { if (store.has(key)) throw new Error("exists"); store.set(key, JSON.parse(JSON.stringify(d))); },
      delete: async () => { store.delete(key); },
    };
  };
  const query = (coll, filters = [], lim = Infinity) => ({
    where: (f, op, v) => query(coll, [...filters, [f, v]], lim),
    limit: (x) => query(coll, filters, x),
    get: async () => {
      const docs = [];
      for (const [k, v] of store) {
        if (!k.startsWith(`${coll}/`)) continue;
        if (filters.every(([f, val]) => v[f] === val)) {
          docs.push({ id: k.slice(coll.length + 1), data: () => JSON.parse(JSON.stringify(v)) });
        }
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: sliced.length === 0, size: sliced.length };
    },
  });
  return {
    store,
    collection: (coll) => ({
      doc: (id) => ref(coll, id === undefined ? `auto${++n}` : id),
      add: async (d) => { const id = `auto${++n}`; store.set(`${coll}/${id}`, JSON.parse(JSON.stringify(d))); return { id }; },
      where: (...a) => query(coll).where(...a),
    }),
    runTransaction: async (fn) => fn({
      get: (r) => r.get(),
      set: (r, d, o) => r.set(d, o),
      delete: (r) => r.delete(),
    }),
  };
}

const GOOD_CARD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };

function setup() {
  const db = makeDb();
  const clock = { t: Date.UTC(2026, 10, 1) };
  const bSvc = createBillingService({ db, provider: mock, clock: () => clock.t });
  const sSvc = createSnapshotsService({ db, billingService: bSvc, clock: () => clock.t });

  db.store.set("Agency/A1", { name: "Agency 1" });
  db.store.set("Agency/A2", { name: "Agency 2" });
  db.store.set("SubAccount/sub_src", { name: "Dental Clinic Source", agency_id: "A1" });
  db.store.set("SubAccount/sub_tgt", { name: "Dental Clinic Target", agency_id: "A1" });
  db.store.set("SubAccount/sub_other", { name: "Other Agency Client", agency_id: "A2" });

  return { db, bSvc, sSvc, clock };
}

test("snapshots: list returns pre-built industry templates", async () => {
  const { sSvc } = setup();
  const list = await sSvc.listSnapshots("A1");
  assert.ok(list.length >= 4);
  const dental = list.find((s) => s.id === "dental-starter");
  assert.ok(dental);
  assert.equal(dental.name, "Dental Practice Starter");
  assert.equal(dental.is_prebuilt, true);
  assert.equal(dental.stats.pipelines_count, 1);
});

test("snapshots: creation is plan-gated (rejected on Starter, allowed on Unlimited)", async () => {
  const { sSvc, bSvc } = setup();

  // On Starter plan -> rejected
  await bSvc.addPaymentMethod("agency_A1", GOOD_CARD);
  await bSvc.subscribe("agency_A1", { planId: "starter", interval: "monthly" });

  await assert.rejects(
    sSvc.createSnapshot("A1", { name: "My First Snapshot", sourceSubAccountId: "sub_src" }),
    /Account Snapshots is not included in your Starter plan/
  );

  // Upgrade to Unlimited -> allowed
  await bSvc.subscribe("agency_A1", { planId: "unlimited", interval: "monthly" });

  // Add source pipeline and workflow
  const { db } = setup();
  db.store.set("Pipeline/p1", { name: "Sales Pipeline", sub_account_id: "sub_src", stages: [{ id: "st1", name: "Lead" }] });
  db.store.set("Automation/w1", { name: "Welcome Email", sub_account_id: "sub_src", triggers: [], steps: [] });
  db.store.set("SmsTemplate/t1", { name: "Appointment SMS", body: "Hello", sub_account_id: "sub_src" });

  const customSnapSvc = createSnapshotsService({ db, billingService: bSvc });
  const created = await customSnapSvc.createSnapshot("A1", {
    name: "Custom Agency Snapshot",
    description: "Template for dental onboarding",
    sourceSubAccountId: "sub_src",
  });

  assert.equal(created.name, "Custom Agency Snapshot");
  assert.equal(created.agency_id, "A1");
  assert.equal(created.stats.pipelines_count, 1);
  assert.equal(created.stats.workflows_count, 1);
  assert.equal(created.stats.templates_count, 1);

  // Custom snapshot appears in list
  const listAfter = await customSnapSvc.listSnapshots("A1");
  assert.ok(listAfter.some((s) => s.id === created.id));
});

test("snapshots: deploy clones pipelines, workflows, and templates into target sub-account", async () => {
  const { db, bSvc, sSvc } = setup();
  await bSvc.addPaymentMethod("agency_A1", GOOD_CARD);
  await bSvc.subscribe("agency_A1", { planId: "unlimited", interval: "monthly" });

  // Deploy pre-built dental-starter to sub_tgt
  const deployRes = await sSvc.deploySnapshot("A1", "dental-starter", "sub_tgt");
  assert.equal(deployRes.ok, true);
  assert.equal(deployRes.deployed.pipelines, 1);
  assert.equal(deployRes.deployed.workflows, 2);
  assert.equal(deployRes.deployed.templates, 4);

  // Verify records exist in target sub-account
  const pipelines = await db.collection("Pipeline").where("sub_account_id", "==", "sub_tgt").get();
  assert.equal(pipelines.docs.length, 1);
  assert.equal(pipelines.docs[0].data().name, "Patient Consultations");

  const workflows = await db.collection("Automation").where("sub_account_id", "==", "sub_tgt").get();
  assert.equal(workflows.docs.length, 2);

  // Deploying again does not duplicate identical pipeline
  const secondDeploy = await sSvc.deploySnapshot("A1", "dental-starter", "sub_tgt");
  assert.equal(secondDeploy.deployed.pipelines, 0); // already exists
});

test("snapshots: tenant security checks and pre-built deletion protection", async () => {
  const { bSvc, sSvc } = setup();
  await bSvc.addPaymentMethod("agency_A1", GOOD_CARD);
  await bSvc.subscribe("agency_A1", { planId: "unlimited", interval: "monthly" });

  // Cannot deploy to another agency's sub-account
  await assert.rejects(
    sSvc.deploySnapshot("A1", "dental-starter", "sub_other"),
    /Target sub-account not found or not in your agency/
  );

  // Cannot delete prebuilt industry template
  await assert.rejects(
    sSvc.deleteSnapshot("A1", "dental-starter"),
    /Pre-built platform templates cannot be deleted/
  );
});
