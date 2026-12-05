/**
 * Row-level security, phase 1 (migrations/999zy_rls_phase1.sql, src/db/rls.js, src/db/tx.js): with RLS switched on and
 * the request's sub-account set, another sub-account's contacts / conversations / messages / opportunities can be
 * neither read nor written, even by SQL that forgets the sub-account filter. Off (the default) changes nothing.
 *
 * The checks run as a non-superuser role like nirantar_api (superusers and table owners bypass RLS).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { startPg } from "./helpers/pg.js";
import { seedTenantRows } from "./helpers/crossTenant.js";
import { rlsStatus, setRls, RLS_TABLES } from "../src/db/rls.js";
import { withTx, RLS_ACCOUNT } from "../src/db/tx.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createFirebaseIdentity } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";

const A = { agency: "RAGA", sub: "RSA", id: "rlsRecA0000000000001", marker: "RLSMARKA" };
const B = { agency: "RAGB", sub: "RSB", id: "rlsRecB0000000000001", marker: "RLSLEAKB" };
const ROLE = "crm_rls_app";

let db;
let app; // a pool connected as the runtime-like role
let appPool;

before(async () => {
  db = await startPg();
  for (const t of [A, B]) {
    await tenancy.upsertAgencyDoc(db.pool, t.agency, { name: t.agency, status: "active", owner_uid: `own${t.sub}` });
    await tenancy.upsertSubAccountDoc(db.pool, t.sub, { id: t.sub, agency_id: t.agency, name: t.sub, owner_uid: `own${t.sub}` });
    await tenancy.upsertUserDoc(db.pool, `own${t.sub}`, { status: "active", role: "agency_owner", agency_id: t.agency, email: `own${t.sub}@example.test` });
    await seedTenantRows(db.pool, t);
    await db.pool.query(
      `INSERT INTO activities (id, sub_account_id, agency_id, contact_id, type, direction, status, body, from_number, to_number)
       VALUES ($1, $2, $3, $4, 'sms', 'inbound', 'received', $5, '+15550001111', '+15550000001')`,
      [`${t.id}_sms`, t.sub, t.agency, t.id, `${t.marker} text`],
    );
  }
  await db.pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS NOLOGIN; END IF; END $$`);
  await db.pool.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}; GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${ROLE}`);
  appPool = new pg.Pool({ connectionString: db.url, max: 4, options: `-c role=${ROLE}` });
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await db?.stop();
});

/** One transaction as the runtime-like role with the given settings. */
async function as(settings, fn) {
  const c = await appPool.connect();
  try {
    await c.query("BEGIN");
    for (const [k, v] of Object.entries(settings)) await c.query("SELECT set_config($1, $2, true)", [k, v]);
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}
const count = (c, table, sub) => c.query(`SELECT count(*)::int AS n FROM ${table} WHERE sub_account_id = $1`, [sub]).then((r) => r.rows[0].n);

test("the migration creates the policies but leaves RLS off (the production default)", async () => {
  const s = await rlsStatus(db.pool);
  assert.deepEqual(s.tables.map((t) => t.table).sort(), [...RLS_TABLES].sort());
  for (const t of s.tables) {
    assert.equal(t.policy, true, `${t.table} has the policy`);
    assert.equal(t.enabled, false, `${t.table} RLS is off by default`);
  }
  // off: the runtime role sees both tenants whatever the session says
  await as({ "app.sub_account_id": A.sub }, async (c) => {
    for (const t of RLS_TABLES) assert.ok((await count(c, t, B.sub)) >= 1, `${t}: RLS off changes nothing`);
  });
});

test("on: a session of sub-account A reads none of B's rows, even without a sub-account filter", async () => {
  await setRls(db.pool, true);
  try {
    await as({ "app.sub_account_id": A.sub }, async (c) => {
      for (const t of RLS_TABLES) {
        assert.equal(await count(c, t, B.sub), 0, `${t}: B's rows hidden`);
        assert.ok((await count(c, t, A.sub)) >= 1, `${t}: A's own rows visible`);
        const { rows } = await c.query(`SELECT row_to_json(x)::text AS j FROM ${t} x`);
        assert.ok(rows.length >= 1 && rows.every((r) => !r.j.includes(B.marker)), `${t}: an unfiltered SELECT shows nothing of B`);
      }
      // by id too
      assert.equal((await c.query("SELECT 1 FROM contacts WHERE id = $1", [B.id])).rowCount, 0);
      assert.equal((await c.query("SELECT 1 FROM activities WHERE id = $1", [`${B.id}_sms`])).rowCount, 0);
    });
  } finally {
    await setRls(db.pool, false);
  }
});

test("on: a session of A can neither change nor delete B's rows, nor write rows into B", async () => {
  await setRls(db.pool, true);
  try {
    await as({ "app.sub_account_id": A.sub }, async (c) => {
      assert.equal((await c.query("UPDATE contacts SET first_name = 'x' WHERE id = $1", [B.id])).rowCount, 0);
      assert.equal((await c.query("UPDATE deals SET updated_at = now() WHERE sub_account_id = $1", [B.sub])).rowCount, 0);
      assert.equal((await c.query("DELETE FROM activities WHERE sub_account_id = $1", [B.sub])).rowCount, 0);
      await c.query("SAVEPOINT s");
      await assert.rejects(c.query("UPDATE contacts SET sub_account_id = $1 WHERE id = $2", [B.sub, A.id]), /row-level security/);
      await c.query("ROLLBACK TO SAVEPOINT s");
      await assert.rejects(
        c.query("INSERT INTO activities (id, sub_account_id, type, direction, status) VALUES ('rlsX', $1, 'note', 'internal', 'x')", [B.sub]),
        /row-level security/,
      );
    });
    // B's rows are all still there
    for (const t of RLS_TABLES) assert.ok((await count(db.pool, t, B.sub)) >= 1);
    assert.equal((await db.pool.query("SELECT first_name FROM contacts WHERE id = $1", [B.id])).rows[0].first_name, B.marker);
  } finally {
    await setRls(db.pool, false);
  }
});

test("on: unset session = every row in phase 1, none in strict mode; system sessions see all", async () => {
  await setRls(db.pool, true);
  try {
    await as({}, async (c) => assert.ok((await count(c, "contacts", B.sub)) >= 1, "phase 1: code that does not set the sub-account keeps working"));
    await as({ "crm.rls_strict": "on" }, async (c) => {
      for (const t of RLS_TABLES) assert.equal(await count(c, t, B.sub) + await count(c, t, A.sub), 0, `${t}: strict + unset = nothing`);
    });
    await as({ "crm.rls_strict": "on", "app.rls_system": "on" }, async (c) => assert.ok((await count(c, "contacts", B.sub)) >= 1));
  } finally {
    await setRls(db.pool, false);
  }
});

test("withTx sets app.sub_account_id for actors of a guarded request when RLS_SESSION=on (and only then)", async () => {
  const actor = { type: "user", id: "u", source: "web", [RLS_ACCOUNT]: A.sub };
  assert.equal(JSON.stringify(actor).includes(A.sub), false, "the sub-account is not written into crm.actor / audit rows");
  const read = () => withTx(appPool, actor, async (c) => (await c.query("SELECT current_setting('app.sub_account_id', true) AS v")).rows[0].v);
  const prev = process.env.RLS_SESSION;
  try {
    delete process.env.RLS_SESSION;
    assert.ok(!(await read()));
    process.env.RLS_SESSION = "on";
    assert.equal(await read(), A.sub);
    assert.equal(await withTx(appPool, { type: "system" }, async (c) => (await c.query("SELECT current_setting('app.sub_account_id', true) AS v")).rows[0].v) || "", "");
  } finally {
    if (prev === undefined) delete process.env.RLS_SESSION; else process.env.RLS_SESSION = prev;
  }
});

test("on + RLS_SESSION=on: the API keeps working for A and a guarded write cannot reach B", async () => {
  const prev = process.env.RLS_SESSION;
  process.env.RLS_SESSION = "on";
  await setRls(db.pool, true);
  try {
    const real = createFirebaseIdentity({ firebaseProjectId: "x" }, { pool: db.pool, fetchCerts: async () => ({ keys: {} }) });
    const identity = { ...real, async verifyToken(t) { return { uid: t.slice(4), email: `${t.slice(4)}@example.test`, auth_time: Math.floor(Date.now() / 1000) + 5 }; } };
    app = buildApp({ pool: appPool, identity, hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [] } });
    await app.ready();
    const h = { authorization: `Bearer tok:own${A.sub}`, "content-type": "application/json" };
    const own = await app.inject({ method: "GET", url: `/v1/accounts/${A.sub}/contacts/${A.id}`, headers: h });
    assert.equal(own.statusCode, 200, own.body);
    assert.ok(own.body.includes(A.marker));
    const list = await app.inject({ method: "GET", url: `/v1/accounts/${A.sub}/contacts`, headers: h });
    assert.equal(list.statusCode, 200, list.body);
    const theirs = await app.inject({ method: "PATCH", url: `/v1/accounts/${A.sub}/contacts/${B.id}`, headers: h, payload: JSON.stringify({ first_name: "x" }) });
    assert.equal(theirs.statusCode, 404);
    const note = await app.inject({ method: "POST", url: `/v1/accounts/${A.sub}/contacts/${A.id}/notes`, headers: h, payload: JSON.stringify({ body: "rls note" }) });
    assert.ok(note.statusCode < 300, note.body);
    assert.equal((await db.pool.query("SELECT first_name FROM contacts WHERE id = $1", [B.id])).rows[0].first_name, B.marker);
  } finally {
    await setRls(db.pool, false);
    if (prev === undefined) delete process.env.RLS_SESSION; else process.env.RLS_SESSION = prev;
  }
});
