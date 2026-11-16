const test = require("node:test");
const assert = require("node:assert");
const { renderTemplate, MERGE_TAGS } = require("../src/lib/templateRender");
const engine = require("../src/automation/engine");

test("templateRender replaces known merge tags and handles spacing", () => {
  const contact = {
    first_name: "Jane",
    last_name: "Smith",
    email: "jane@example.com",
    phone: "+15551234567",
    company: "Acme Corp",
    job_title: "VP Growth",
  };

  const template = "Hi {{first_name}} {{ last_name }} from {{company}}! Reach us at {{ phone }}. Unknown: {{custom_foo}}.";
  const rendered = renderTemplate(template, contact);

  assert.strictEqual(
    rendered,
    // unknown tags render empty - "{{...}}" never reaches a sent message
    "Hi Jane Smith from Acme Corp! Reach us at +15551234567. Unknown: ."
  );

  const fullNameTemplate = "Hello {{full_name}}";
  assert.strictEqual(renderTemplate(fullNameTemplate, contact), "Hello Jane Smith");
});

test("templateRender handles empty or null contact gracefully", () => {
  assert.strictEqual(renderTemplate("Hi {{first_name}}!", null), "Hi !");
  assert.strictEqual(renderTemplate("Hi {{first_name}}!", {}), "Hi !");
});

test("detectContactEvents detects creation, updates, and tag changes", () => {
  const contactId = "c123";
  const subAccountId = "sub_1";

  // 1. Creation
  const created = engine.detectContactEvents(contactId, null, {
    sub_account_id: subAccountId,
    first_name: "John",
    status: "lead",
    tags: ["New"],
  });
  // contact_created, plus tag_added for each tag the contact was created with
  assert.deepStrictEqual(created.map((e) => e.type), [engine.TRIGGER_TYPES.CONTACT_CREATED, engine.TRIGGER_TYPES.TAG_ADDED]);
  assert.deepStrictEqual(created[1].payload, { tag: "New", on_create: true });

  // 2. Status change + Tag added
  const updated = engine.detectContactEvents(
    contactId,
    { sub_account_id: subAccountId, status: "lead", tags: ["New"] },
    { sub_account_id: subAccountId, status: "customer", tags: ["New", "VIP"] }
  );

  const types = updated.map((e) => e.type);
  assert.ok(types.includes(engine.TRIGGER_TYPES.CONTACT_UPDATED));
  assert.ok(types.includes(engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED));
  assert.ok(types.includes(engine.TRIGGER_TYPES.TAG_ADDED));

  const statusEvt = updated.find((e) => e.type === engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED);
  assert.deepStrictEqual(statusEvt.payload, { from: "lead", to: "customer" });

  const tagEvt = updated.find((e) => e.type === engine.TRIGGER_TYPES.TAG_ADDED);
  assert.deepStrictEqual(tagEvt.payload, { tag: "VIP" });

  // 3. Automation-originated writes do not loop
  const autoWrite = engine.detectContactEvents(
    contactId,
    { sub_account_id: subAccountId, tags: ["New"] },
    { sub_account_id: subAccountId, tags: ["New", "Auto"], automation_meta: { last_run_id: "run_999" } }
  );
  assert.strictEqual(autoWrite.length, 0);
});

test("detectDealEvents detects deal creation and stage changes", () => {
  const dealId = "d1";
  const subAccountId = "sub_1";

  const created = engine.detectDealEvents(dealId, null, {
    sub_account_id: subAccountId,
    stage: "Discovery",
    pipeline_id: "pipe_1",
    status: "open",
  });
  assert.strictEqual(created.length, 1);
  assert.strictEqual(created[0].type, engine.TRIGGER_TYPES.OPPORTUNITY_CREATED);

  const moved = engine.detectDealEvents(
    dealId,
    { sub_account_id: subAccountId, stage: "Discovery", pipeline_id: "pipe_1", status: "open" },
    { sub_account_id: subAccountId, stage: "Proposal", pipeline_id: "pipe_1", status: "open" }
  );
  // A stage move plus the generic "opportunity changed" event (fields: stage).
  assert.deepStrictEqual(moved.map((e) => e.type), [engine.TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED, engine.TRIGGER_TYPES.OPPORTUNITY_CHANGED]);
  assert.strictEqual(moved[0].payload.stage, "Proposal");
  assert.deepStrictEqual(moved[1].payload.fields, ["stage"]);
});

test("detectAppointmentEvents detects appointment creation and status changes", () => {
  const aptId = "apt1";
  const subAccountId = "sub_1";

  const created = engine.detectAppointmentEvents(aptId, null, {
    sub_account_id: subAccountId,
    status: "scheduled",
    type: "meeting",
  });
  assert.strictEqual(created.length, 1);
  assert.strictEqual(created[0].type, engine.TRIGGER_TYPES.APPOINTMENT_CREATED);

  const completed = engine.detectAppointmentEvents(
    aptId,
    { sub_account_id: subAccountId, status: "scheduled" },
    { sub_account_id: subAccountId, status: "completed" }
  );
  assert.strictEqual(completed.length, 1);
  assert.strictEqual(completed[0].type, engine.TRIGGER_TYPES.APPOINTMENT_STATUS_CHANGED);
  assert.deepStrictEqual(completed[0].payload, { from: "scheduled", status: "completed", calendar_id: "", appointment_type: "", start_time: "" });
});

test("detectActivityEvents detects inbound SMS and WhatsApp", () => {
  const inboundSms = engine.detectActivityEvents("act1", null, {
    sub_account_id: "sub_1",
    contact_id: "c1",
    direction: "inbound",
    type: "sms",
  });
  assert.strictEqual(inboundSms.length, 1);
  assert.strictEqual(inboundSms[0].type, engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED);

  // Outbound must not trigger inbound event
  const outbound = engine.detectActivityEvents("act2", null, {
    sub_account_id: "sub_1",
    contact_id: "c1",
    direction: "outbound",
    type: "sms",
  });
  assert.strictEqual(outbound.length, 0);
});

test("triggerMatches validates trigger config criteria", () => {
  // Contact status change
  const trigger = {
    type: engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED,
    config: { from: "lead", to: "customer" },
  };

  assert.strictEqual(
    engine.triggerMatches(trigger, {
      type: engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED,
      payload: { from: "lead", to: "customer" },
    }),
    true
  );

  assert.strictEqual(
    engine.triggerMatches(trigger, {
      type: engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED,
      payload: { from: "prospect", to: "customer" },
    }),
    false
  );

  // Any from status matches when from is empty
  const wildTrigger = {
    type: engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED,
    config: { to: "customer" },
  };
  assert.strictEqual(
    engine.triggerMatches(wildTrigger, {
      type: engine.TRIGGER_TYPES.CONTACT_STATUS_CHANGED,
      payload: { from: "prospect", to: "customer" },
    }),
    true
  );
});

test("detectDealEvents uses stage_id when both versions have one", () => {
  const base = { sub_account_id: "sub_1", pipeline_id: "pipe_1", status: "open" };
  // Renaming the stage rewrites the stored name but keeps the id: not a move.
  assert.strictEqual(engine.detectDealEvents("d1", { ...base, stage: "Qualified", stage_id: "st3" }, { ...base, stage: "Hot", stage_id: "st3" }).length, 0);
  // Backfilling stage_id on a legacy deal is not a move either.
  assert.strictEqual(engine.detectDealEvents("d1", { ...base, stage: "New" }, { ...base, stage: "New", stage_id: "st1" }).length, 0);
  const moved = engine.detectDealEvents("d1", { ...base, stage: "New", stage_id: "st1" }, { ...base, stage: "Hot", stage_id: "st3" }).filter((e) => e.type === engine.TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED);
  assert.strictEqual(moved.length, 1);
  assert.strictEqual(moved[0].payload.stage_id, "st3");
  assert.strictEqual(moved[0].payload.from_stage_id, "st1");
  // Legacy deal moved by name only.
  const legacy = engine.detectDealEvents("d1", { ...base, stage: "New" }, { ...base, stage: "Won" }).filter((e) => e.type === engine.TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED);
  assert.strictEqual(legacy.length, 1);
  assert.strictEqual(legacy[0].payload.stage_id, "");
});

test("stage-changed triggers match on stage_id, falling back to the stage name", () => {
  const T = engine.TRIGGER_TYPES.OPPORTUNITY_STAGE_CHANGED;
  const ev = (payload) => ({ type: T, payload: { pipeline_id: "pipe_1", ...payload } });
  const pipeline = { stages: [{ id: "st1", name: "New" }, { id: "st3", name: "Hot" }] };

  // Trigger saved with an id: a renamed stage still matches; another stage does not.
  const byId = { type: T, config: { pipeline_id: "pipe_1", stage: "Qualified", stage_id: "st3" } };
  assert.strictEqual(engine.triggerMatches(byId, ev({ stage: "Hot", stage_id: "st3" })), true);
  assert.strictEqual(engine.triggerMatches(byId, ev({ stage: "Qualified", stage_id: "st1" })), false);
  // Legacy deal (name only): name match, or the configured id's current name.
  assert.strictEqual(engine.triggerMatches(byId, ev({ stage: "Qualified" })), true);
  assert.strictEqual(engine.triggerMatches(byId, ev({ stage: "Hot" })), false);
  assert.strictEqual(engine.triggerMatches(byId, ev({ stage: "Hot" }), { pipeline }), true);

  // Trigger saved with a name only (current builder).
  const byName = { type: T, config: { stage: "hot" } };
  assert.strictEqual(engine.triggerMatches(byName, ev({ stage: "Hot", stage_id: "st3" })), true);
  assert.strictEqual(engine.triggerMatches(byName, ev({ stage: "New", stage_id: "st1" })), false);
  // Deal carries a stale name but the id of the stage now called "Hot".
  assert.strictEqual(engine.triggerMatches(byName, ev({ stage: "Qualified", stage_id: "st3" })), false);
  assert.strictEqual(engine.triggerMatches(byName, ev({ stage: "Qualified", stage_id: "st3" }), { pipeline }), true);
  assert.strictEqual(engine.triggerMatches(byName, ev({ stage: "Qualified", stage_id: "st1" }), { pipeline }), false);

  // No stage configured: any stage.
  assert.strictEqual(engine.triggerMatches({ type: T, config: { pipeline_id: "pipe_1" } }, ev({ stage: "X" })), true);
  assert.strictEqual(engine.triggerMatches({ type: T, config: { pipeline_id: "other" } }, ev({ stage: "X" })), false);
});

test("evaluateConditions handles equals, has_tag, is_not_empty, and logic branching", () => {
  const ctx = {
    contact: {
      status: "lead",
      tags: ["Hot Lead", "VIP"],
      email: "test@example.com",
      company: "",
    },
  };

  const cond1 = { field: "contact.status", operator: "equals", value: "lead" };
  const cond2 = { field: "contact.tags", operator: "has_tag", value: "hot lead" };
  const cond3 = { field: "contact.company", operator: "is_not_empty" };

  assert.strictEqual(engine.evaluateConditions([cond1, cond2], "all", ctx), true);
  assert.strictEqual(engine.evaluateConditions([cond1, cond3], "all", ctx), false);
  assert.strictEqual(engine.evaluateConditions([cond1, cond3], "any", ctx), true);
});

test("applyTagChange adds and removes tags case-insensitively", () => {
  const tags = ["Newsletter", "Prospect"];

  const addDuplicate = engine.applyTagChange(tags, "prospect", true);
  assert.strictEqual(addDuplicate.changed, false);
  assert.deepStrictEqual(addDuplicate.tags, ["Newsletter", "Prospect"]);

  const addNew = engine.applyTagChange(tags, "VIP", true);
  assert.strictEqual(addNew.changed, true);
  assert.deepStrictEqual(addNew.tags, ["Newsletter", "Prospect", "VIP"]);

  const removeExisting = engine.applyTagChange(tags, "newsletter", false);
  assert.strictEqual(removeExisting.changed, true);
  assert.deepStrictEqual(removeExisting.tags, ["Prospect"]);
});
