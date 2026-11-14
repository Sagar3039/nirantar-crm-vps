const test = require("node:test");
const assert = require("node:assert");
const { makeAgencyDb } = require("./helpers/agencyFakeDb");
const { buildAuditDoc, writeAudit, sanitizeMetadata, categoryOf } = require("../src/lib/audit");
const { createAuditQuery } = require("../src/agency/auditQuery");
const t = require("../src/agency/auditTriggers");

test("audit: buildAuditDoc fills category, actor and strips secrets", () => {
  const d = buildAuditDoc({
    agencyId: "A1", actor: { uid: "u1", token: { email: "o@x.com" } }, action: "team.invite",
    metadata: { role: "staff", password: "hunter2", nested: { api_key: "k", ok: 1 } },
  }, Date.UTC(2026, 0, 1));
  assert.equal(d.category, "team");
  assert.equal(d.actor_email, "o@x.com");
  assert.equal(d.metadata.password, undefined);
  assert.deepEqual(d.metadata.nested, { ok: 1 });
  assert.equal(d.created_at, "2026-01-01T00:00:00.000Z");
  assert.equal(categoryOf("api_key.created"), "security");
  assert.equal(categoryOf("weird"), "other");
  assert.equal(sanitizeMetadata("x".repeat(600)).length, 500);
});

test("audit: writeAudit never throws and skips unscoped events", async () => {
  const db = makeAgencyDb();
  assert.equal(await writeAudit({ action: "team.invite" }, { db }), null);
  assert.equal(await writeAudit({ agencyId: "A1" }, { db }), null); // missing action -> swallowed
  const id = await writeAudit({ agencyId: "A1", action: "team.invite" }, { db });
  assert.ok(db.store.has(`AuditLog/${id}`));
});

test("audit: query pages newest first and filters by category/search", async () => {
  const db = makeAgencyDb();
  for (let i = 0; i < 30; i++) {
    await writeAudit({
      agencyId: i % 10 === 0 ? "A2" : "A1",
      subAccountId: i % 3 === 0 ? "S1" : null,
      action: i % 2 ? "team.invite" : "billing.account_changed",
      summary: `event ${i}`,
    }, { db, now: Date.UTC(2026, 0, 1) + i * 1000 });
  }
  const q = createAuditQuery({ db });
  const p1 = await q.list({ field: "agency_id", value: "A1", pageSize: 10 });
  assert.equal(p1.items.length, 10);
  assert.equal(p1.items[0].summary, "event 29");
  assert.ok(p1.items.every((x, i, a) => i === 0 || a[i - 1].created_at >= x.created_at));
  const p2 = await q.list({ field: "agency_id", value: "A1", pageSize: 10, cursor: p1.nextCursor });
  const p3 = await q.list({ field: "agency_id", value: "A1", pageSize: 10, cursor: p2.nextCursor });
  const all = [...p1.items, ...p2.items, ...p3.items];
  assert.equal(all.length, 27);
  assert.equal(new Set(all.map((x) => x.id)).size, 27);
  assert.equal(p3.nextCursor, null);

  const team = await q.list({ field: "agency_id", value: "A1", category: "team", pageSize: 100 });
  assert.ok(team.items.length > 0 && team.items.every((x) => x.category === "team"));
  const s = await q.list({ field: "agency_id", value: "A1", search: "EVENT 2", pageSize: 100 });
  assert.ok(s.items.every((x) => x.summary.startsWith("event 2")));
  const sub = await q.list({ field: "sub_account_id", value: "S1", pageSize: 100 });
  assert.ok(sub.items.every((x) => x.sub_account_id === "S1"));
  // A cursor from another tenant is ignored rather than leaking position.
  const foreign = (await q.list({ field: "agency_id", value: "A2", pageSize: 1 })).items[0].id;
  const fromForeign = await q.list({ field: "agency_id", value: "A1", pageSize: 5, cursor: foreign });
  assert.equal(fromForeign.items[0].summary, "event 29");
  await assert.rejects(q.list({ field: "owner", value: "x" }));
});

test("audit triggers: api keys", () => {
  assert.equal(t.apiKeyEntry("k", null, { agency_id: "A1", name: "CI" }).action, "api_key.created");
  assert.equal(t.apiKeyEntry("k", { agency_id: "A1", revoked_at: null }, { agency_id: "A1", revoked_at: "x" }).action, "api_key.revoked");
  assert.equal(t.apiKeyEntry("k", { agency_id: "A1" }, { agency_id: "A1", last_used_at: "x" }), null);
});

test("audit triggers: agency settings only for client writes, ignoring status/updated_at", () => {
  const before = { name: "A", status: "active", company_settings: { white_label: { a: 1 }, x: 1 }, updated_at: "1" };
  const after = { name: "A", status: "suspended", company_settings: { white_label: { a: 2 }, x: 1 }, labs: { f: true }, updated_at: "2" };
  assert.equal(t.agencyEntry("A1", before, after, { clientWrite: false }), null);
  const e = t.agencyEntry("A1", before, after, { clientWrite: true });
  assert.deepEqual(e.metadata.keys, ["company_settings", "labs"]);
  assert.deepEqual(e.metadata.sub_keys, ["company_settings.white_label"]);
  assert.equal(t.agencyEntry("A1", before, { ...before, status: "suspended", updated_at: "3" }, { clientWrite: true }), null);
  assert.equal(t.agencyEntry("A1", null, after, { clientWrite: true }), null);
});

test("audit triggers: sub-account lifecycle always, settings only from clients", () => {
  assert.equal(t.subAccountEntry("S1", null, { agency_id: "A1", name: "S" }, { clientWrite: false }).action, "subaccount.created");
  assert.equal(t.subAccountEntry("S1", { agency_id: "A1" }, null, { clientWrite: false }).action, "subaccount.deleted");
  assert.equal(t.subAccountEntry("S1", { agency_id: "A1" }, { agency_id: "A1", lifecycle_status: "paused", paused_at: "x" }, { clientWrite: false }).action, "subaccount.paused");
  assert.equal(t.subAccountEntry("S1", { agency_id: "A1", x: 1 }, { agency_id: "A1", x: 2 }, { clientWrite: false }), null);
  assert.equal(t.subAccountEntry("S1", { agency_id: "A1", x: 1 }, { agency_id: "A1", x: 2 }, { clientWrite: true }).action, "settings.subaccount_updated");
  assert.equal(t.isClientWrite("service_account"), false);
  assert.equal(t.isClientWrite("unknown"), true);
});

test("audit triggers: billing and platform", () => {
  const b = t.billingEntry("agency_A1", { plan_id: "starter", status: "active" }, { plan_id: "unlimited", status: "active" });
  assert.equal(b.agencyId, "A1");
  assert.match(b.summary, /starter -> unlimited/);
  assert.equal(t.billingEntry("agency_A1", { plan_id: "s", status: "active", balance: 1 }, { plan_id: "s", status: "active", balance: 2 }), null);
  const s = t.billingEntry("sub_S1", { status: "active" }, { status: "past_due" });
  assert.equal(s.subAccountId, "S1");
  const p = t.platformEntry("platform_config", { maintenanceMode: false, twilioAuthToken: "a" }, { maintenanceMode: true, twilioAuthToken: "b" });
  assert.equal(p.agencyId, "platform");
  assert.match(p.summary, /maintenance mode on/);
  assert.match(p.summary, /credentials changed/);
  assert.ok(!JSON.stringify(p).includes("twilioAuthToken"));
});
