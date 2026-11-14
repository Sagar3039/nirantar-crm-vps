// Lead integration of the build wave: cross-module behaviour the agents asked for (integration-proposals/*.md).
const test = require("node:test");
const assert = require("node:assert");
const engine = require("../src/automation/engine");
const bulk = require("../src/bulkMessaging");

test("migrated opportunities do not fire 'Opportunity created'", () => {
  const deal = { sub_account_id: "S1", contact_id: "c1", stage: "New", pipeline_id: "p1" };
  assert.equal(engine.detectDealEvents("d1", null, deal).length, 1);
  assert.deepEqual(engine.detectDealEvents("d1", null, { ...deal, migrated_from: "Opportunity" }), []);
  // later changes of a migrated deal still fire
  const moved = engine.detectDealEvents("d1", { ...deal, migrated_from: "Opportunity" }, { ...deal, migrated_from: "Opportunity", stage: "Won" });
  assert.ok(moved.length >= 1);
});

test("bulk WhatsApp uses the phone number and WhatsApp DND", () => {
  const c = { id: "c1", phone: "+91 98000 00001" };
  assert.equal(bulk.classify("whatsapp", c).ok, true);
  assert.equal(bulk.classify("whatsapp", { ...c, dnd_settings: { whatsapp: true } }).reason, "dnd_whatsapp");
  assert.equal(bulk.classify("whatsapp", { ...c, dnd_settings: { sms: true } }).ok, true, "SMS DND does not block WhatsApp");
  assert.equal(bulk.classify("whatsapp", { ...c, dnd_settings: { all: true } }).ok, false);
  assert.equal(bulk.classify("whatsapp", { id: "c2" }).reason, "no_phone");
});

test("every wave module loads and exports at least one function", () => {
  for (const name of ["crm", "conversations", "calendars", "payments", "growth", "sites", "agency"]) {
    const mod = require(`../src/wave/${name}`);
    assert.ok(Object.keys(mod).length > 0, `wave/${name} exports nothing`);
  }
});
