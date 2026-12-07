/**
 * Support desk, waiting on customer (src/support/desk/waiting.js, service.js waitingScan): after Support Desk > Settings
 * `waiting_nudge_days` business days (default 2) the customer gets ONE "Pending closure" reminder; after
 * `waiting_close_days` (default 5) the case closes as no_response, and the customer can still reopen it. Both settable,
 * 0 = off, the reminder must come first. SLA clocks are untouched. Mail is a fake: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { getDesk, receiveDeskEmail } from "../src/support/deskApi.js";
import { supportInbox } from "../src/support/desk/inbox.js";
import { waitingPlan, closeDateLabel } from "../src/support/desk/waiting.js";
import * as M from "../src/support/desk/model.js";

const SECRET = "desk-wait-secret";
let db;
let app;
const sent = [];
before(async () => {
  process.env.APP_ORIGIN ??= "https://crm.example.test";
  db = await startPg();
  await seedTenancy(db.pool);
  await db.pool.query("UPDATE users SET email = 'staff@example.test' WHERE id = 'staff'");
  const email = { send: async (m) => { sent.push(m); return { id: `m${sent.length}` }; } };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: email, supportDeskSecret: SECRET } });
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
const caseRow = async (id) => (await db.pool.query("SELECT * FROM support_cases WHERE id = $1", [id])).rows[0];
const types = async (id) => (await db.pool.query("SELECT type FROM case_events WHERE case_id = $1 ORDER BY at, id", [id])).rows.map((r) => r.type);
const mailsTo = (re) => sent.filter((m) => m.to === "staff@example.test" && re.test(m.subject));
const inbox = supportInbox({ SES_INBOUND_DOMAIN: "reply.example.test" }, { secret: SECRET });
let n = 0;
async function waitingCase(subject) {
  const r = await receiveDeskEmail(db.pool, inbox, { recipients: ["support@reply.example.test"], fromEmail: "staff@example.test", subject, text: "Help please.", messageId: `<w${(n += 1)}@mail.test>`, inReplyTo: "", references: "", files: [] });
  await ok("platform", { action: "desk_reply", caseId: r.caseId, message: "Can you send a screenshot?" });
  assert.equal((await caseRow(r.caseId)).status, "waiting_on_customer");
  return r.caseId;
}
const waitedDays = (id, days) => db.pool.query("UPDATE support_cases SET waiting_since = now() - make_interval(days => $2) WHERE id = $1", [id, days]);

describe("the rules (business days on the business-hours calendar)", () => {
  const s = M.defaultSettings();
  const mon = Date.parse("2026-12-07T04:30:00Z"); // Mon 10:00 in Asia/Kolkata
  test("defaults: reminder after 2 business days, closed after 5; weekends do not count", () => {
    assert.equal(s.waiting_nudge_days, 2);
    assert.equal(s.waiting_close_days, 5);
    const p = waitingPlan(s, mon, null, mon);
    assert.equal(new Date(p.nudge_at).toISOString(), "2026-12-09T04:30:00.000Z", "Wed 10:00");
    assert.equal(new Date(p.close_at).toISOString(), "2026-12-14T04:30:00.000Z", "next Mon 10:00 (Sat / Sun skipped)");
    assert.equal(p.action, null);
    assert.equal(waitingPlan(s, mon, null, p.nudge_at).action, "nudge");
    assert.equal(waitingPlan(s, mon, p.nudge_at, p.nudge_at + 1).action, null, "nudged once per wait");
    assert.equal(waitingPlan(s, mon, mon - 1000, p.nudge_at).action, "nudge", "a reminder from an earlier wait does not count");
    assert.equal(waitingPlan(s, mon, p.nudge_at, p.close_at).action, "close");
    assert.equal(closeDateLabel(s, p.close_at), "Mon, 14 Dec 2026");
  });

  test("settings: 0 switches either off; the reminder must come before the close", () => {
    const off = M.cleanSettings({ waiting_nudge_days: 0, waiting_close_days: 0 });
    assert.equal(waitingPlan(off, Date.parse("2026-01-01T00:00:00Z"), null, Date.now()).action, null);
    assert.equal(M.cleanSettings({ waiting_nudge_days: 3, waiting_close_days: 0 }).waiting_nudge_days, 3);
    assert.throws(() => M.cleanSettings({ waiting_nudge_days: 5, waiting_close_days: 5 }), /reminder must come before/);
  });
});

describe("the worker minute", () => {
  test("2+ business days waiting: one 'Pending closure' e-mail; 5+: closed as No response, the customer can reopen", async () => {
    await ok("platform", { action: "desk_agent_save", agent: { uid: "platform", levels: ["L1", "L2"], capacity: 8, is_manager: true } });
    const id = await waitingCase("Export is empty");
    const breachesBefore = (await db.pool.query("SELECT kind, breached_at, pause_started_at FROM support_sla_milestones WHERE case_id = $1 ORDER BY kind", [id])).rows;
    sent.length = 0;
    await waitedDays(id, 4); // 4 calendar days: 2-4 business days, never 5
    const t1 = await getDesk(db.pool).tick();
    assert.equal(t1.nudged, 1);
    const nudge = mailsTo(/Pending closure: Export is empty/);
    assert.equal(nudge.length, 1, JSON.stringify(sent.map((m) => m.subject)));
    assert.match(nudge[0].text, /If we don't hear back by \w{3}, \d{1,2} \w{3} \d{4}, it will close automatically/);
    assert.ok((await caseRow(id)).waiting_nudged_at);
    assert.ok((await types(id)).includes("waiting_nudge"));
    await getDesk(db.pool).tick();
    assert.equal(mailsTo(/Pending closure/).length, 1, "one reminder per wait");
    assert.equal((await caseRow(id)).status, "waiting_on_customer");
    const breachesAfter = (await db.pool.query("SELECT kind, breached_at, pause_started_at FROM support_sla_milestones WHERE case_id = $1 ORDER BY kind", [id])).rows;
    assert.deepEqual(breachesAfter, breachesBefore, "the SLA clocks are not touched");

    await waitedDays(id, 30);
    const t2 = await getDesk(db.pool).tick();
    assert.equal(t2.waiting_closed, 1);
    const c = await caseRow(id);
    assert.deepEqual([c.status, c.close_reason], ["closed", "no_response"]);
    const closed = mailsTo(/Closed: Export is empty/);
    assert.equal(closed.length, 1);
    assert.match(closed[0].text, /did not hear back from you/);

    await getDesk(db.pool).onCustomerMessage(id, { type: "customer", uid: "staff", name: "Staff" }, { channel: "email" });
    assert.ok(M.isOpenState((await caseRow(id)).status), "the customer can still reopen it");
    assert.ok((await db.pool.query("SELECT 1 FROM case_events WHERE case_id = $1 AND type = 'status' AND to_status = 'reopened'", [id])).rows[0]);
  });

  test("Support Desk > Settings: saved values drive the worker; a reminder after the close is refused; 0 = off", async () => {
    const { settings } = await ok("platform", { action: "desk_settings" });
    assert.equal((await call("platform", { action: "desk_settings_save", settings: { ...settings, waiting_nudge_days: 6, waiting_close_days: 5 } })).statusCode, 400);
    await ok("platform", { action: "desk_settings_save", settings: { ...settings, waiting_nudge_days: 0, waiting_close_days: 10 } });
    const id = await waitingCase("Slow reply");
    sent.length = 0;
    await waitedDays(id, 8); // at most 6 business days: under 10
    const t = await getDesk(db.pool).tick();
    assert.deepEqual([t.nudged, t.waiting_closed], [0, 0]);
    assert.equal((await caseRow(id)).status, "waiting_on_customer");
    assert.deepEqual(mailsTo(/Pending closure|Closed:/), []);
  });
});
