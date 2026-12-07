/**
 * SLA breach reason codes (service.js setBreachReason / reports, Support Desk > Settings breach_reasons): when a case
 * breaches, an agent picks why from a configurable list (+ an optional note); the timeline records it and Reports
 * counts the reasons per SLA, with "No reason given yet" for the rest. Mail is a fake: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { getDesk } from "../src/support/deskApi.js";
import * as M from "../src/support/desk/model.js";

let db;
let app;
before(async () => {
  process.env.APP_ORIGIN ??= "https://crm.example.test";
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: { send: async () => ({ id: "m" }) }, supportDeskSecret: "x" } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (uid, body) => app.inject({ method: "POST", url: "/v1/callables/support", headers: auth(uid), payload: body });
const ok = async (uid, body) => {
  const r = await call(uid, body);
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};
async function breachedCase(subject) {
  const r = await ok("staff", { action: "create", topic: "bug", subject, message: "Broken.", accountId: "S1" });
  const id = r.request.id;
  await db.pool.query("UPDATE support_sla_milestones SET started_at = now() - interval '400 days', target_minutes = 1 WHERE case_id = $1 AND kind = 'first_response'", [id]);
  await getDesk(db.pool).tick();
  return id;
}

describe("the list", () => {
  test("defaults, a custom list (one label per line), ids kept for unchanged labels, at least one", () => {
    const d = M.defaultSettings();
    assert.ok(d.breach_reasons.some((r) => r.id === "understaffed"));
    const s = M.cleanSettings({ breach_reasons: [{ id: "understaffed", label: "Short-staffed" }, "Carrier outage", "", "Carrier outage"] });
    assert.deepEqual(s.breach_reasons, [{ id: "understaffed", label: "Short-staffed" }, { id: "carrier_outage", label: "Carrier outage" }]);
    assert.throws(() => M.cleanSettings({ breach_reasons: ["", "  "] }), /at least one/);
    assert.equal(M.breachReasonLabel(s, "gone_reason"), "gone reason", "a reason removed from the list still reads");
  });
});

describe("an agent gives the reason; Reports counts it", () => {
  test("breached first response: pick a reason + note; the timeline says it; wrong input is refused", async () => {
    const id = await breachedCase("Calls drop");
    const d = await ok("platform", { action: "desk_case", caseId: id });
    const fr = d.sla.find((m) => m.kind === "first_response");
    assert.ok(fr.breached_at);
    assert.equal(fr.breach_reason, null);
    assert.ok(d.breach_reasons.length >= 3, "the case carries the list the console shows");

    assert.equal((await call("platform", { action: "desk_breach_reason", caseId: id, milestone: "first_response", reason: "made_up" })).statusCode, 400);
    assert.equal((await call("platform", { action: "desk_breach_reason", caseId: id, milestone: "resolution", reason: "other" })).statusCode, 412, "not breached");
    assert.equal((await call("staff", { action: "desk_breach_reason", caseId: id, milestone: "first_response", reason: "other" })).statusCode, 403, "team only");

    const after = await ok("platform", { action: "desk_breach_reason", caseId: id, milestone: "first_response", reason: "third_party", note: "Carrier outage in Mumbai" });
    const m = after.sla.find((x) => x.kind === "first_response");
    assert.deepEqual([m.breach_reason, m.breach_reason_label, m.breach_note], ["third_party", "Waiting on a third party (provider, carrier, Meta)", "Carrier outage in Mumbai"]);
    const ev = after.timeline.find((e) => e.type === "sla_breach_reason");
    assert.equal(ev.payload.reason, "third_party");
  });

  test("Reports: breaches per reason and SLA, the ones without a reason counted apart", async () => {
    await breachedCase("No reason yet");
    const id3 = await breachedCase("Busy day");
    await ok("platform", { action: "desk_breach_reason", caseId: id3, milestone: "first_response", reason: "understaffed" });
    const r = await ok("platform", { action: "desk_reports" });
    const by = Object.fromEntries(r.breach_reasons.map((b) => [b.reason ?? "none", [b.first_response, b.resolution, b.total]]));
    assert.deepEqual(by.third_party, [1, 0, 1]);
    assert.deepEqual(by.understaffed, [1, 0, 1]);
    assert.deepEqual(by.none, [1, 0, 1]);
    assert.equal(r.breach_reasons.at(-1).label, "No reason given yet", "listed last");
  });

  test("Settings: a custom list is what agents can pick", async () => {
    const { settings } = await ok("platform", { action: "desk_settings" });
    await ok("platform", { action: "desk_settings_save", settings: { ...settings, breach_reasons: ["Holiday backlog", "Other"] } });
    const id = await breachedCase("After the holidays");
    assert.equal((await call("platform", { action: "desk_breach_reason", caseId: id, milestone: "first_response", reason: "understaffed" })).statusCode, 400, "no longer in the list");
    await ok("platform", { action: "desk_breach_reason", caseId: id, milestone: "first_response", reason: "holiday_backlog" });
    const r = await ok("platform", { action: "desk_reports" });
    assert.equal(r.breach_reasons.find((b) => b.reason === "holiday_backlog").label, "Holiday backlog");
    assert.equal(r.breach_reasons.find((b) => b.reason === "third_party").label, "third party", "an old reason keeps its count");
  });
});
