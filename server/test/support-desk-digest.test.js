/**
 * The daily manager digest (src/support/desk/digest.js, service.js managerDigest): once a day at Support Desk > Settings
 * digest_hour (business-hours calendar clock) every support manager gets one e-mail with the SLA breaches of the last 24
 * hours, the backlog by priority and CSAT; off when digest_enabled is false. Mail is a fake: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { getDesk } from "../src/support/deskApi.js";
import { buildDigest, digestDue } from "../src/support/desk/digest.js";
import * as M from "../src/support/desk/model.js";

let db;
let app;
const sent = [];
before(async () => {
  process.env.APP_ORIGIN ??= "https://crm.example.test";
  db = await startPg();
  await seedTenancy(db.pool);
  for (const uid of ["platform", "staff"]) await db.pool.query("UPDATE users SET email = $2 WHERE id = $1", [uid, `${uid}@example.test`]);
  const email = { send: async (m) => { sent.push(m); return { id: `m${sent.length}` }; } };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: email, supportDeskSecret: "x" } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const ok = async (uid, body) => {
  const r = await app.inject({ method: "POST", url: "/v1/callables/support", headers: auth(uid), payload: body });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};
const digests = () => sent.filter((m) => /Support desk daily summary/.test(m.subject));
const saveSettings = async (patch) => {
  const { settings } = await ok("platform", { action: "desk_settings" });
  await ok("platform", { action: "desk_settings_save", settings: { ...settings, ...patch } });
};

describe("when and what", () => {
  const s = M.defaultSettings();
  test("due from 09:00 on the business-hours clock (Asia/Kolkata), off when switched off", () => {
    assert.deepEqual([s.digest_enabled, s.digest_hour], [true, 9]);
    assert.equal(digestDue(s, Date.parse("2026-12-07T03:00:00Z")), null, "08:30 IST");
    assert.equal(digestDue(s, Date.parse("2026-12-07T03:30:00Z")), "2026-12-07", "09:00 IST");
    assert.equal(digestDue(s, Date.parse("2026-12-07T18:00:00Z")), "2026-12-07", "23:30 IST: still that day");
    assert.equal(digestDue(s, Date.parse("2026-12-07T20:00:00Z")), null, "01:30 IST the next day: not yet (UTC is still the 7th)");
    assert.equal(digestDue({ ...s, digest_enabled: false }, Date.parse("2026-12-07T12:00:00Z")), null);
    assert.equal(M.cleanSettings({ digest_hour: 30 }).digest_hour, 9);
  });

  test("the e-mail: breaches, backlog by priority, CSAT", () => {
    const m = buildDigest({
      day: "2026-12-07",
      breaches: { first_response: 1, resolution: 1, cases: [{ number: 12, subject: "Calls drop", severity: "P1", kind: "first_response" }, { number: 9, subject: "Export", severity: "P3", kind: "resolution" }] },
      backlog: [{ severity: "P1", open: 2, breached: 1, unassigned: 0 }, { severity: "P2", open: 0, breached: 0, unassigned: 0 }, { severity: "P3", open: 5, breached: 1, unassigned: 2 }, { severity: "P4", open: 1, breached: 0, unassigned: 1 }],
      csat: { day: { count: 2, avg: 4.5 }, week: { count: 0, avg: null } },
    });
    assert.equal(m.subject, "Support desk daily summary 2026-12-07: 2 SLA breaches, 8 open");
    const text = JSON.stringify(m.blocks);
    for (const s2 of ["#12 Calls drop", "first response missed", "P3 - Medium", "5 open · 1 breached · 2 unassigned", "4.5 / 5 (2 ratings)", "no ratings (0 ratings)"]) assert.ok(text.includes(s2), s2);
  });
});

describe("the worker minute", () => {
  test("off: nothing; on: one e-mail per manager per day with today's numbers", async () => {
    await ok("platform", { action: "desk_agent_save", agent: { uid: "platform", levels: ["L1", "L2"], capacity: 8, is_manager: true } });
    const r = await ok("staff", { action: "create", topic: "bug", subject: "Calls drop", message: "Broken.", accountId: "S1" });
    await db.pool.query("UPDATE support_sla_milestones SET started_at = now() - interval '400 days', target_minutes = 1 WHERE case_id = $1 AND kind = 'first_response'", [r.request.id]);
    await db.pool.query("UPDATE support_cases SET csat_score = 5, csat_at = now() - interval '2 hours' WHERE id = $1", [r.request.id]);

    await saveSettings({ digest_enabled: false });
    sent.length = 0;
    await getDesk(db.pool).tick();
    assert.deepEqual(digests(), [], "switched off");

    await saveSettings({ digest_enabled: true, digest_hour: 0 }); // due all day
    const t = await getDesk(db.pool).tick();
    assert.equal(t.digest, 1);
    const [d] = digests();
    assert.equal(d.to, "platform@example.test", "the support manager");
    assert.match(d.subject, /1 SLA breach, 1 open/);
    assert.match(d.text, /Calls drop/);
    assert.match(d.text, /5\.0 \/ 5 \(1 ratings\)/);
    assert.ok(!sent.some((m) => m.to === "staff@example.test" && /daily summary/.test(m.subject)), "customers never get it");

    await getDesk(db.pool).tick();
    assert.equal(digests().length, 1, "once a day");
    const row = (await db.pool.query("SELECT recipients, summary FROM support_digests")).rows;
    assert.equal(row.length, 1);
    assert.equal(row[0].recipients, 1);
    assert.equal(row[0].summary.breaches, 1);
  });
});
