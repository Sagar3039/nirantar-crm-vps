/** Outbox worker and the LISTEN/NOTIFY -> SSE stream, against a real PostgreSQL. */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { buildApp, signTicket } from "../src/app.js";
import { createHub } from "../src/events/hub.js";
import { createWorker } from "../src/events/worker.js";
import { auditHandler, lastActivityHandler, forwardHandler, housekeeping } from "../src/events/handlers.js";

let db;
let hub;
let app;
let base;
const config = { logger: false, streamSecret: "stream-test-secret", corsOrigins: [], pingMs: 60000 };

before(async () => {
  db = await startPg();
  hub = createHub({ pool: db.pool, connect: () => db.connect(), debounceMs: 5 });
  await hub.start();
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub, config });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => {
  await app?.close();
  await hub?.close();
  await db?.stop();
});

const api = async (method, path, uid, body) => {
  const res = await fetch(base + path, { method, headers: { ...auth(uid), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json() };
};

/** Opens the SSE stream and collects events until `until(events)` is true. */
function openStream(path, { headers = {} } = {}) {
  const events = [];
  let waiters = [];
  let req;
  const ready = new Promise((resolve, reject) => {
    req = http.get(base + path, { headers }, (res) => {
      if (res.statusCode !== 200) {
        resolve({ status: res.statusCode });
        res.resume();
        return;
      }
      res.setEncoding("utf8");
      let buf = "";
      res.on("data", (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = {};
          for (const line of block.split("\n")) {
            const m = /^(\w+): ?(.*)$/.exec(line);
            if (m) ev[m[1]] = m[2];
          }
          if (ev.data) {
            events.push({ event: ev.event, id: ev.id, data: JSON.parse(ev.data) });
            waiters = waiters.filter((w) => !w());
          }
        }
      });
      resolve({ status: 200 });
    });
    req.on("error", reject);
  });
  return {
    ready,
    events,
    waitFor(pred, ms = 5000) {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout; got ${JSON.stringify(events.map((e) => e.data.topic || e.event))}`)), ms);
        const check = () => { if (pred(events)) { clearTimeout(t); resolve(events); return true; } return false; };
        if (!check()) waiters.push(check);
      });
    },
    close: () => req.destroy(),
  };
}

describe("SSE live updates", () => {
  test("a ticket is needed, and only for a sub-account the person can read", async () => {
    assert.equal((await openStream("/v1/accounts/S1/stream").ready).status, 401);
    assert.equal((await api("POST", "/v1/stream-tickets", "outsider", { accountId: "S1" })).status, 403);
    const exp = Math.floor(Date.now() / 1000) + 60;
    const forOther = signTicket(config.streamSecret, { uid: "staff", accountId: "S2", exp });
    assert.equal((await openStream(`/v1/accounts/S1/stream?ticket=${forOther}`).ready).status, 401, "ticket of another sub-account");
    const expired = signTicket(config.streamSecret, { uid: "staff", accountId: "S1", exp: 1 });
    assert.equal((await openStream(`/v1/accounts/S1/stream?ticket=${expired}`).ready).status, 401);
    const forged = signTicket("wrong-secret", { uid: "staff", accountId: "S1", exp });
    assert.equal((await openStream(`/v1/accounts/S1/stream?ticket=${forged}`).ready).status, 401);
    const stale = signTicket(config.streamSecret, { uid: "outsider", accountId: "S1", exp });
    assert.equal((await openStream(`/v1/accounts/S1/stream?ticket=${stale}`).ready).status, 403, "access is checked again when the stream opens");
  });

  test("writes in this sub-account arrive as change events; other sub-accounts' do not; bulk = one wake-up", async () => {
    const { json } = await api("POST", "/v1/stream-tickets", "staff", { accountId: "S1" });
    const s = openStream(`/v1/accounts/S1/stream?ticket=${json.ticket}`);
    assert.equal((await s.ready).status, 200);
    await s.waitFor((ev) => ev.some((e) => e.event === "ready"));
    const created = (await api("POST", "/v1/accounts/S1/contacts", "staff", { first_name: "Live" })).json.contact;
    await api("POST", "/v1/accounts/S2/contacts", "otherOwner", { first_name: "Elsewhere" });
    await api("PATCH", `/v1/accounts/S1/contacts/${created.id}`, "staff", { status: "customer" });
    await s.waitFor((ev) => ev.some((e) => e.data.topic === "contact.updated"));
    const changes = s.events.filter((e) => e.event === "change").map((e) => e.data);
    assert.deepEqual(changes.map((c) => c.topic), ["contact.created", "contact.updated"]);
    assert.ok(changes.every((c) => c.entity_id === created.id));
    assert.deepEqual(changes[1].changed, ["status"]);
    assert.ok(!("after" in changes[0]), "events carry ids, never field values");

    // 30 contacts tagged in one request: every event arrives (fewer than MAX_BATCH)
    const ids = [];
    for (let i = 0; i < 30; i++) ids.push((await api("POST", "/v1/accounts/S1/contacts", "staff", { first_name: `B${i}` })).json.contact.id);
    await api("POST", "/v1/accounts/S1/contacts/bulk/tags", "staff", { op: "add", tags: ["Live"], ids });
    await s.waitFor((ev) => ev.filter((e) => e.data.topic === "contact.updated").length >= 31);
    s.close();
  });

  test("reconnecting with Last-Event-ID replays what was missed", async () => {
    const c = (await api("POST", "/v1/accounts/S1/contacts", "staff", { first_name: "Before" })).json.contact;
    const { rows } = await db.pool.query("SELECT max(id)::int AS id FROM outbox WHERE sub_account_id = 'S1'");
    await api("PATCH", `/v1/accounts/S1/contacts/${c.id}`, "staff", { last_name: "Missed" });
    const { json } = await api("POST", "/v1/stream-tickets", "staff", { accountId: "S1" });
    const s = openStream(`/v1/accounts/S1/stream?ticket=${json.ticket}`, { headers: { "last-event-id": String(rows[0].id) } });
    await s.waitFor((ev) => ev.some((e) => e.data.topic === "contact.updated" && e.data.entity_id === c.id));
    s.close();
  });

  test("a big change sends one resync instead of thousands of events", async () => {
    const { json } = await api("POST", "/v1/stream-tickets", "otherOwner", { accountId: "S2" });
    const s = openStream(`/v1/accounts/S2/stream?ticket=${json.ticket}`);
    await s.waitFor((ev) => ev.some((e) => e.event === "ready"));
    await db.pool.query(
      `INSERT INTO contacts (id, sub_account_id, first_name) SELECT 'R' || g, 'S2', 'R' || g FROM generate_series(1, 1200) g`,
    );
    await s.waitFor((ev) => ev.some((e) => e.event === "resync"));
    assert.ok(s.events.filter((e) => e.event === "change").length < 600);
    s.close();
  });
});

describe("outbox worker", () => {
  test("delivers events to handlers once, retries failures, parks after max attempts", async () => {
    // Drain what earlier tests produced.
    const worker = createWorker({ pool: db.pool, handlers: [auditHandler, lastActivityHandler] });
    while ((await worker.runOnce()) > 0);
    const c = (await api("POST", "/v1/accounts/S1/contacts", "staff", { first_name: "Audited" })).json.contact;
    await api("PATCH", `/v1/accounts/S1/contacts/${c.id}`, "subAdmin", { email: "a@example.test" });
    await api("POST", `/v1/accounts/S1/contacts/${c.id}/notes`, "staff", { body: "Called, will buy" });

    let calls = 0;
    const flaky = { name: "flaky", topics: ["contact.created"], async handle() { calls += 1; if (calls < 2) throw new Error("boom"); } };
    const w = createWorker({ pool: db.pool, handlers: [auditHandler, flaky, lastActivityHandler] });
    while ((await w.runOnce()) > 0);

    const audit = (await db.pool.query("SELECT action, changed, actor FROM audit_log WHERE entity_id = $1 ORDER BY id", [c.id])).rows;
    assert.deepEqual(audit.map((a) => a.action), ["create", "update"], "create, the email change; a note is not last activity");
    assert.equal(audit[1].actor.id, "subAdmin");
    const { rows: [ev] } = await db.pool.query("SELECT attempts, last_error, processed_at FROM outbox WHERE entity_id = $1 AND topic = 'contact.created'", [c.id]);
    assert.equal(ev.attempts, 1);
    assert.match(ev.last_error, /flaky: boom/);
    assert.equal(ev.processed_at, null, "waits for its retry");

    await db.pool.query("UPDATE outbox SET available_at = now() WHERE entity_id = $1", [c.id]);
    while ((await w.runOnce()) > 0);
    const after = (await db.pool.query("SELECT processed_at, last_error FROM outbox WHERE entity_id = $1 AND topic = 'contact.created'", [c.id])).rows[0];
    assert.ok(after.processed_at);
    assert.equal(after.last_error, null);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'create'", [c.id])).rows[0].n, 1, "audit ran once although the event was retried");
    const contact = (await api("GET", `/v1/accounts/S1/contacts/${c.id}`, "staff")).json.contact;
    assert.equal(contact.last_activity_type, null, "a note is logged on the timeline but is not last activity");
    assert.equal(contact.last_activity_at, null);

    const dead = { name: "dead", topics: ["company.created"], async handle() { throw new Error("always"); } };
    const wd = createWorker({ pool: db.pool, handlers: [dead], maxAttempts: 2 });
    const co = (await api("POST", "/v1/accounts/S1/companies", "staff", { name: "Parked" })).json.company;
    while ((await wd.runOnce()) > 0);
    await db.pool.query("UPDATE outbox SET available_at = now() WHERE entity_id = $1", [co.id]);
    while ((await wd.runOnce()) > 0);
    const parked = (await db.pool.query("SELECT attempts, processed_at, last_error FROM outbox WHERE entity_id = $1", [co.id])).rows[0];
    assert.equal(parked.attempts, 2);
    assert.ok(parked.processed_at && parked.last_error, "parked: shows up as dead in /metrics");
    const metrics = await (await fetch(`${base}/metrics`)).text();
    assert.match(metrics, /crm_outbox_dead [1-9]/);
  });

  test("two workers never take the same event", async () => {
    for (let i = 0; i < 40; i++) await api("POST", "/v1/accounts/S1/contacts", "staff", { first_name: `W${i}` });
    const seen = [];
    const h = { name: "count", topics: ["contact.created"], async handle(ev) { seen.push(ev.id); await new Promise((r) => setTimeout(r, 2)); } };
    const a = createWorker({ pool: db.pool, handlers: [h], batchSize: 10 });
    const b = createWorker({ pool: db.pool, handlers: [h], batchSize: 10 });
    await Promise.all([a.drain(), b.drain()]);
    assert.equal(new Set(seen).size, seen.length);
  });

  test("forward handler signs the body; housekeeping empties the old Recycle Bin", async () => {
    let got;
    const fwd = forwardHandler({ url: "https://hooks.example.test/x", secret: "s", fetchImpl: async (url, init) => { got = init; return { ok: true }; } });
    await fwd.handle({ id: "7", topic: "contact.updated", sub_account_id: "S1", entity_type: "contact", entity_id: "c1", changed: ["status"], after: { status: "x" } });
    assert.equal(got.headers["x-nirantar-event-id"], "7");
    assert.match(got.headers["x-nirantar-signature"], /^[0-9a-f]{64}$/);

    const c = (await api("POST", "/v1/accounts/S1/contacts", "staff", { first_name: "Old" })).json.contact;
    await db.pool.query("UPDATE contacts SET deleted_at = now() - interval '31 days' WHERE id = $1", [c.id]);
    const r = await housekeeping(db.pool);
    assert.ok(r.purgedContacts >= 1);
    assert.equal((await db.pool.query("SELECT 1 FROM contacts WHERE id = $1", [c.id])).rows.length, 0);
  });
});
