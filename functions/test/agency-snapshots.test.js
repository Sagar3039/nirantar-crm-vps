const test = require("node:test");
const assert = require("node:assert");
const { createSnapshotsService, remapRefs, mergePipelineStages, remapStageRefs, captureItem, normalizeComponents, COMPONENTS } = require("../src/snapshots");

function makeDb() {
  const store = new Map();
  let n = 0;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const ref = (coll, id) => ({
    id,
    get: async () => ({ id, exists: store.has(`${coll}/${id}`), data: () => clone(store.get(`${coll}/${id}`)) }),
    set: async (d, opts) => {
      const key = `${coll}/${id}`;
      const prev = opts && opts.merge && store.has(key) ? store.get(key) : {};
      store.set(key, clone({ ...prev, ...d }));
    },
    delete: async () => { store.delete(`${coll}/${id}`); },
  });
  const query = (coll, filters = [], lim = Infinity) => ({
    where: (f, op, v) => query(coll, [...filters, [f, v]], lim),
    limit: (x) => query(coll, filters, x),
    get: async () => {
      const docs = [];
      for (const [k, v] of store) {
        if (!k.startsWith(`${coll}/`)) continue;
        if (filters.every(([f, val]) => v[f] === val)) docs.push({ id: k.slice(coll.length + 1), data: () => clone(v) });
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: sliced.length === 0, size: sliced.length };
    },
  });
  return {
    store,
    collection: (coll) => ({
      doc: (id) => ref(coll, id === undefined ? `auto${++n}` : id),
      add: async (d) => { const id = `auto${++n}`; store.set(`${coll}/${id}`, clone(d)); return { id }; },
      where: (...a) => query(coll).where(...a),
    }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o) }),
  };
}

const all =(db, coll, sub) => [...db.store.entries()]
  .filter(([k, v]) => k.startsWith(`${coll}/`) && (!sub || v.sub_account_id === sub))
  .map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));

function setup() {
  const db = makeDb();
  const audits = [];
  // No billing service: feature gating is covered in snapshots.test.js.
  const svc = createSnapshotsService({ db, billingService: null, clock: () => Date.UTC(2026, 10, 1), audit: async (e) => audits.push(e) });
  db.store.set("Agency/A1", { name: "Agency 1" });
  db.store.set("Agency/A2", { name: "Agency 2" });
  db.store.set("SubAccount/src", { name: "Source", agency_id: "A1", tags: ["VIP"], tags_meta: [{ id: "t1", name: "VIP", color: "#f00" }] });
  db.store.set("SubAccount/tgt", { name: "Target", agency_id: "A1" });
  db.store.set("SubAccount/tgt2", { name: "Target 2", agency_id: "A1" });
  db.store.set("SubAccount/b1", { name: "Other agency", agency_id: "A2" });

  // Source setup with cross references.
  db.store.set("Folder/fold1", { name: "Onboarding", folder_type: "workflow", sub_account_id: "src" });
  db.store.set("CustomField/cf1", { field_name: "Budget", field_type: "number", sub_account_id: "src", created_at: "x" });
  db.store.set("Pipeline/pl1", { name: "Sales", stages: [{ id: "st1", name: "New" }, { id: "st2", name: "Won" }], sub_account_id: "src" });
  db.store.set("EmailTemplate/em1", { name: "Welcome", subject: "Hi", body: "<p>Hi</p>", sub_account_id: "src" });
  db.store.set("SmsTemplate/sms1", { name: "Ping", body: "Hello {{first_name}}", sub_account_id: "src" });
  db.store.set("TriggerLink/tl1", { name: "Pricing", target_url: "https://x.test/p", key: "abc123", click_count: 99, sub_account_id: "src" });
  db.store.set("BookingCalendar/cal1", { name: "Demo", slug: "demo", duration_minutes: 30, google_calendar_id: "secret@group", team_members: ["u1"], group_id: "grp1", sub_account_id: "src" });
  db.store.set("CalendarGroup/grp1", { name: "Sales team", sub_account_id: "src" });
  db.store.set("Form/form1", { name: "Lead form", steps: [{ id: "s", fields: [{ id: "f", map_to: "cf:cf1" }] }], settings: { notify_emails: ["owner@src.test"] }, submission_count: 12, sub_account_id: "src" });
  db.store.set("Automation/wf2", { name: "Nurture", status: "active", triggers: [], steps: [], sub_account_id: "src" });
  db.store.set("Automation/wf1", {
    name: "Main",
    status: "active",
    folder_id: "fold1",
    run_count: 50,
    enrolled_total: 7,
    sub_account_id: "src",
    triggers: [
      { id: "trg1", type: "opportunity_stage_changed", config: { pipeline_id: "pl1", stage: "Won" } },
      { id: "trg2", type: "trigger_link_clicked", config: { link_id: "tl1" } },
      { id: "trg3", type: "inbound_webhook", config: { webhook_secret: "s3cr3t" } },
    ],
    steps: [
      { id: "a", kind: "action", type: "send_email", config: { template_id: "em1" } },
      {
        id: "b", kind: "if_else",
        branches: [{ id: "br", conditions: [{ field: "contact.custom_fields.cf1", operator: "gt", value: "10" }], steps: [{ id: "c", kind: "action", type: "send_sms", config: { template_id: "sms1" } }] }],
        else_steps: [{ id: "d", kind: "action", type: "add_to_workflow", config: { workflow_id: "wf2" } }],
      },
      { id: "e", kind: "action", type: "update_contact_field", config: { field: "custom_fields.cf1", value: "5" } },
      { id: "f", kind: "action", type: "create_update_opportunity", config: { pipeline_id: "pl1", stage: "New" } },
    ],
  });
  return { db, svc, audits };
}

test("remapRefs: rewrites exact ids, custom-field paths and object keys; leaves other strings alone", () => {
  const map = new Map([["old1", "new1"], ["cfA", "cfB"]]);
  const out = remapRefs({
    template_id: "old1",
    nested: [{ workflow_id: "old1" }, "keep"],
    field: "contact.custom_fields.cfA",
    map_to: "cf:cfA",
    custom_fields: { cfA: 3 },
    stage: "Won",
    body: "Hello old1 friend",
    n: 5,
    nil: null,
  }, map);
  assert.deepStrictEqual(out, {
    template_id: "new1",
    nested: [{ workflow_id: "new1" }, "keep"],
    field: "contact.custom_fields.cfB",
    map_to: "cf:cfB",
    custom_fields: { cfB: 3 },
    stage: "Won",
    body: "Hello old1 friend",
    n: 5,
    nil: null,
  });
  // Plain objects work as maps too.
  assert.equal(remapRefs("old1", { old1: "x" }), "x");
});

test("captureItem: strips tenant stamps, counters, secrets and connections", () => {
  const cal = captureItem(COMPONENTS.find((c) => c.key === "calendars"), "cal1", {
    name: "Demo", sub_account_id: "s", agency_id: "a", created_at: "x", google_calendar_id: "g", team_members: ["u"], duration_minutes: 30,
  });
  assert.deepStrictEqual(cal, { name: "Demo", duration_minutes: 30, _sid: "cal1" });
  const wf = captureItem(COMPONENTS.find((c) => c.key === "workflows"), "w", {
    name: "W", status: "active", run_count: 4, triggers: [{ type: "inbound_webhook", config: { webhook_secret: "x", a: 1 } }],
  });
  assert.equal(wf.status, "draft");
  assert.equal(wf.run_count, undefined);
  assert.deepStrictEqual(wf.triggers[0].config, { a: 1 });
});

test("normalizeComponents: upgrades the legacy snapshot format", () => {
  const c = normalizeComponents({
    templates: [{ name: "E", type: "email", subject: "s", body: "b" }, { name: "S", type: "sms", body: "b" }],
    calendars: [{ name: "C", slot_duration: 45 }],
    tags: ["A", "B"],
  });
  assert.equal(c.email_templates.length, 1);
  assert.equal(c.sms_templates.length, 1);
  assert.equal(c.calendars[0].duration_minutes, 45);
  assert.deepStrictEqual(c.tags, [{ name: "A" }, { name: "B" }]);
  assert.ok(c.email_templates[0]._sid);
});

test("create + deploy: every component lands in the real collections with references remapped", async () => {
  const { db, svc, audits } = setup();
  const snap = await svc.createSnapshot("A1", { name: "Full", sourceSubAccountId: "src" }, "uid1", { actor: { uid: "uid1", email: "o@a.test" } });
  assert.equal(snap.stats.workflows_count, 2);
  assert.equal(snap.stats.calendars_count, 1);
  assert.equal(snap.stats.tags_count, 1);
  assert.equal(snap.components, undefined, "list/create responses never carry component bodies");
  const stored = db.store.get(`AccountSnapshot/${snap.id}`);
  assert.equal(JSON.stringify(stored.components).includes("s3cr3t"), false);
  assert.equal(JSON.stringify(stored.components).includes("secret@group"), false);
  assert.equal(JSON.stringify(stored.components).includes("owner@src.test"), false);

  const res = await svc.deploySnapshot("A1", snap.id, "tgt", { callerUid: "uid9" });
  assert.equal(res.ok, true);
  assert.equal(res.results.workflows.created, 2);

  const pick = (coll) => all(db, coll, "tgt");
  const [pipeline] = pick("Pipeline");
  const [email] = pick("EmailTemplate");
  const [sms] = pick("SmsTemplate");
  const [link] = pick("TriggerLink");
  const [field] = pick("CustomField");
  const [folder] = pick("Folder");
  const [cal] = pick("BookingCalendar");
  const [group] = pick("CalendarGroup");
  const [form] = pick("Form");
  const main = pick("Automation").find((w) => w.name === "Main");
  const nurture = pick("Automation").find((w) => w.name === "Nurture");

  for (const d of [pipeline, email, sms, link, field, folder, cal, group, form, main]) {
    assert.equal(d.agency_id, "A1");
    assert.equal(d.created_via, "snapshot");
    assert.equal(d.snapshot_id, snap.id);
  }
  assert.deepStrictEqual(pipeline.stages.map((s) => s.id), ["st1", "st2"]);
  assert.notEqual(link.key, "abc123");
  assert.equal(link.click_count, 0);
  assert.equal(cal.group_id, group.id);
  assert.equal(cal.google_calendar_id, undefined);
  assert.equal(form.steps[0].fields[0].map_to, `cf:${field.id}`);
  assert.equal(form.submission_count, 0);

  assert.equal(main.status, "draft");
  assert.equal(main.run_count, 0);
  assert.equal(main.owner_uid, "uid9");
  assert.equal(main.folder_id, folder.id);
  assert.equal(main.triggers[0].config.pipeline_id, pipeline.id);
  assert.equal(main.triggers[1].config.link_id, link.id);
  assert.ok(main.triggers[2].config.webhook_secret && main.triggers[2].config.webhook_secret !== "s3cr3t");
  assert.deepStrictEqual(main.trigger_types, ["opportunity_stage_changed", "trigger_link_clicked", "inbound_webhook"]);
  assert.equal(main.steps[0].config.template_id, email.id);
  assert.equal(main.steps[1].branches[0].conditions[0].field, `contact.custom_fields.${field.id}`);
  assert.equal(main.steps[1].branches[0].steps[0].config.template_id, sms.id);
  assert.equal(main.steps[1].else_steps[0].config.workflow_id, nurture.id);
  assert.equal(main.steps[2].config.field, `custom_fields.${field.id}`);
  assert.equal(main.steps[3].config.pipeline_id, pipeline.id);

  // Tags: Tag docs + SubAccount tag list.
  assert.deepStrictEqual(all(db, "Tag", "tgt").map((t) => t.name), ["VIP"]);
  assert.deepStrictEqual(db.store.get("SubAccount/tgt").tags, ["VIP"]);
  assert.equal(db.store.get("SubAccount/tgt").name, "Target", "tag merge keeps the rest of the sub-account");

  assert.equal(db.store.get(`AccountSnapshot/${snap.id}`).stats.deployments_count, 1);
  assert.deepStrictEqual(audits.map((a) => a.action), ["snapshot.create", "snapshot.deploy"]);
});

test("deploy: skip keeps existing docs, overwrite updates them in place and references point at them", async () => {
  const { db, svc } = setup();
  const snap = await svc.createSnapshot("A1", { name: "Full", sourceSubAccountId: "src", includeComponents: ["templates", "workflows"] });
  db.store.set("EmailTemplate/existing", { name: "Welcome", subject: "Old", body: "old", sub_account_id: "tgt", agency_id: "A1" });

  const skip = await svc.deploySnapshot("A1", snap.id, "tgt", { onConflict: "skip" });
  assert.equal(skip.results.email_templates.skipped, 1);
  assert.equal(db.store.get("EmailTemplate/existing").subject, "Old");
  let main = all(db, "Automation", "tgt").find((w) => w.name === "Main");
  assert.equal(main.steps[0].config.template_id, "existing");
  assert.equal(all(db, "Pipeline", "tgt").length, 0, "pipelines were not included");

  const over = await svc.deploySnapshot("A1", snap.id, "tgt", { onConflict: "overwrite" });
  assert.equal(over.results.email_templates.overwritten, 1);
  assert.equal(over.results.workflows.overwritten, 2);
  assert.equal(db.store.get("EmailTemplate/existing").subject, "Hi");
  assert.equal(all(db, "EmailTemplate", "tgt").length, 1);
  assert.equal(all(db, "Automation", "tgt").length, 2, "no duplicates");
  main = all(db, "Automation", "tgt").find((w) => w.name === "Main");
  assert.equal(main.steps[0].config.template_id, "existing");
});

test("pre-built templates deploy with their workflow → template/pipeline references remapped", async () => {
  const { db, svc } = setup();
  await svc.deploySnapshot("A1", "dental-starter", "tgt");
  const review = all(db, "Automation", "tgt").find((w) => w.name === "Post-Treatment Review Request");
  const reviewSms = all(db, "SmsTemplate", "tgt").find((t) => t.name === "Review Request");
  const pipeline = all(db, "Pipeline", "tgt")[0];
  assert.equal(review.steps[0].config.template_id, reviewSms.id);
  assert.equal(review.triggers[0].config.pipeline_id, pipeline.id);
  assert.equal(all(db, "BookingCalendar", "tgt").length, 1);
});

test("deployMany: per-target results; a foreign target fails alone", async () => {
  const { db, svc } = setup();
  const res = await svc.deployMany("A1", "home-services", ["tgt", "tgt2", "b1"], { onConflict: "skip" });
  assert.equal(res.succeeded, 2);
  assert.equal(res.failed, 1);
  assert.match(res.results.find((r) => r.target_sub_account_id === "b1").error, /not in your agency/);
  assert.equal(all(db, "Pipeline", "tgt2").length, 1);
  assert.equal(all(db, "Pipeline", "b1").length, 0);
  await assert.rejects(svc.deployMany("A1", "home-services", []), /at least one/);
});

test("share links: create, preview, import into another agency, revoke", async () => {
  const { db, svc } = setup();
  const snap = await svc.createSnapshot("A1", { name: "Shareable", sourceSubAccountId: "src" });
  await assert.rejects(svc.createShareLink("A2", snap.id), /not found/);
  await assert.rejects(svc.createShareLink("A1", "dental-starter"), /already available/);

  const { token } = await svc.createShareLink("A1", snap.id);
  assert.ok(token.length >= 20);
  const stored = db.store.get(`AccountSnapshot/${snap.id}`);
  assert.notEqual(stored.share_token_hash, token, "only the hash is stored");

  const preview = await svc.sharePreview(token);
  assert.equal(preview.name, "Shareable");
  assert.equal(preview.from_agency_name, "Agency 1");
  assert.equal(preview.stats.workflows_count, 2);

  const imported = await svc.importShared("A2", token, "uidB");
  assert.equal(imported.agency_id, "A2");
  assert.equal(imported.imported_from.snapshot_id, snap.id);
  assert.equal(imported.share_token_hash, undefined);

  // The importing agency can deploy its copy into its own sub-account.
  const dep = await svc.deploySnapshot("A2", imported.id, "b1");
  assert.equal(dep.results.workflows.created, 2);

  const list = await svc.listSnapshots("A1");
  assert.equal(list.find((s) => s.id === snap.id).share_token_hash, undefined);

  await svc.revokeShareLink("A1", snap.id);
  await assert.rejects(svc.sharePreview(token), /not valid/);
  await assert.rejects(svc.importShared("A2", "short"), /not valid/);
});

// ---- pipelines: default flag, kept stage ids, stranded deals ----

test("mergePipelineStages: keeps existing stage ids by name, never reuses another stage's id", () => {
  const fresh = mergePipelineStages([{ id: "s1", name: "New" }, "Won"]);
  assert.equal(fresh.stages[0].id, "s1");
  assert.ok(fresh.stages[1].id && fresh.stages[1].id !== "s1");
  assert.deepEqual(fresh.stages.map((s) => s.order), [0, 1]);
  assert.equal(typeof fresh.stages[0].probability, "number");
  assert.equal(fresh.idMap.size, 0);

  const existing = [{ id: "t_new", name: "new" }, { id: "s2", name: "Lost stage" }];
  const { stages, idMap } = mergePipelineStages([{ id: "s1", name: "New" }, { id: "s2", name: "Won" }, { id: "s3", name: "Paid" }], existing);
  assert.equal(stages[0].id, "t_new", "same name keeps the existing id");
  assert.equal(stages[0].name, "New");
  assert.notEqual(stages[1].id, "s2", "s2 belongs to another existing stage");
  assert.equal(stages[2].id, "s3");
  assert.equal(idMap.get("s1"), "t_new");
  assert.equal(idMap.get("s2"), stages[1].id);
  assert.equal(idMap.has("s3"), false);
});

test("remapStageRefs: rewrites stage ids only next to a pipeline that has a map", () => {
  const maps = new Map([["P", new Map([["s1", "t1"]])]]);
  const out = remapStageRefs({
    triggers: [{ config: { pipeline_id: "P", stage_id: "s1", from_stage_id: "s1", stage: "New" } }],
    steps: [{ config: { pipeline_id: "Q", stage_id: "s1" } }, { config: { stage_id: "s1" } }, { config: { pipeline_id: "P", stage_ids: ["s1", "x"] } }],
  }, maps);
  assert.deepStrictEqual(out.triggers[0].config, { pipeline_id: "P", stage_id: "t1", from_stage_id: "t1", stage: "New" });
  assert.equal(out.steps[0].config.stage_id, "s1");
  assert.equal(out.steps[1].config.stage_id, "s1");
  assert.deepEqual(out.steps[2].config.stage_ids, ["t1", "x"]);
  assert.equal(remapStageRefs("x", new Map()), "x");
});

test("deploy overwrite: keeps the target's stage ids, moves deals of removed stages to the first stage, keeps its default", async () => {
  const { db, svc } = setup();
  db.store.set("Pipeline/pl1", { name: "Sales", is_default: true, stages: [{ id: "st1", name: "New" }, { id: "st2", name: "Won" }], sub_account_id: "src" });
  const wf = db.store.get("Automation/wf1");
  wf.steps[3].config.stage_id = "st1";
  db.store.set("Automation/wf1", wf);
  const snap = await svc.createSnapshot("A1", { name: "Pipes", sourceSubAccountId: "src", includeComponents: ["pipelines", "workflows"] });

  db.store.set("Pipeline/tp", { name: "sales", is_default: true, stages: [{ id: "t_new", name: "New" }, { id: "t_gone", name: "Negotiation" }], sub_account_id: "tgt", agency_id: "A1" });
  db.store.set("Deal/d1", { title: "stays", sub_account_id: "tgt", pipeline_id: "tp", stage_id: "t_new", stage: "New", status: "open" });
  db.store.set("Deal/d2", { title: "stranded", sub_account_id: "tgt", pipeline_id: "tp", stage_id: "t_gone", stage: "Negotiation", status: "open", last_stage_change: "2026-01-01T00:00:00.000Z" });
  db.store.set("Deal/d3", { title: "old by name", sub_account_id: "tgt", pipeline_id: "tp", stage: "Gone too", status: "open" });
  db.store.set("Deal/d4", { title: "other pipeline", sub_account_id: "tgt", pipeline_id: "zz", stage_id: "t_gone", status: "open" });

  const res = await svc.deploySnapshot("A1", snap.id, "tgt", { onConflict: "overwrite" });
  assert.equal(res.results.pipelines.overwritten, 1);
  assert.equal(res.deals_moved, 2);
  const tp = db.store.get("Pipeline/tp");
  assert.deepEqual(tp.stages.map((s) => [s.id, s.name]), [["t_new", "New"], ["st2", "Won"]]);
  assert.equal(tp.is_default, true);
  assert.equal(db.store.get("Deal/d1").stage_id, "t_new");
  for (const id of ["d2", "d3"]) {
    const d = db.store.get(`Deal/${id}`);
    assert.equal(d.stage_id, "t_new", id);
    assert.equal(d.stage, "New", id);
    assert.ok(d.last_stage_change > "2026-01-01", id);
  }
  assert.equal(db.store.get("Deal/d4").stage_id, "t_gone", "other pipelines are untouched");
  // The deployed workflow's stage reference follows the kept id.
  const main = all(db, "Automation", "tgt").find((w) => w.name === "Main");
  assert.equal(main.steps[3].config.pipeline_id, "tp");
  assert.equal(main.steps[3].config.stage_id, "t_new");
});

test("deploy: a snapshot pipeline is only the default when the target has none", async () => {
  const { db, svc } = setup();
  db.store.set("Pipeline/pl1", { name: "Sales", is_default: true, stages: [{ id: "st1", name: "New" }], sub_account_id: "src" });
  const snap = await svc.createSnapshot("A1", { name: "Pipes", sourceSubAccountId: "src", includeComponents: ["pipelines"] });
  db.store.set("Pipeline/cold", { name: "Cold Opportunities", is_default: true, stages: [], sub_account_id: "tgt", agency_id: "A1" });

  await svc.deploySnapshot("A1", snap.id, "tgt");
  const copy = all(db, "Pipeline", "tgt").find((p) => p.name === "Sales");
  assert.equal(copy.is_default, false);
  assert.equal(db.store.get("Pipeline/cold").is_default, true);

  await svc.deploySnapshot("A1", snap.id, "tgt2");
  assert.equal(all(db, "Pipeline", "tgt2")[0].is_default, true, "a target without a default gets the snapshot's");
});

test("deploy skip: workflows point at the existing pipeline's stage of the same name", async () => {
  const { db, svc } = setup();
  const wf = db.store.get("Automation/wf1");
  wf.steps[3].config.stage_id = "st1";
  db.store.set("Automation/wf1", wf);
  const snap = await svc.createSnapshot("A1", { name: "Pipes", sourceSubAccountId: "src", includeComponents: ["pipelines", "workflows"] });
  db.store.set("Pipeline/tp", { name: "Sales", stages: [{ id: "mine_new", name: "New" }], sub_account_id: "tgt", agency_id: "A1" });
  const res = await svc.deploySnapshot("A1", snap.id, "tgt", { onConflict: "skip" });
  assert.equal(res.results.pipelines.skipped, 1);
  assert.deepEqual(db.store.get("Pipeline/tp").stages, [{ id: "mine_new", name: "New" }], "a skipped pipeline is not touched");
  const main = all(db, "Automation", "tgt").find((w) => w.name === "Main");
  assert.equal(main.steps[3].config.stage_id, "mine_new");
});
