/** The HTTP API against a real PostgreSQL (see helpers/pg.js). */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { buildApp } from "../src/app.js";

let db;
let app;
let restrictedApp;
const identity = fakeIdentity({ locks: {}, maintenance: false });
const config = { logger: false, streamSecret: "test-secret", corsOrigins: ["https://app.example.test"] };

before(async () => {
  db = await startPg();
  app = buildApp({ pool: db.pool, identity, hub: null, config });
  restrictedApp = buildApp({ pool: db.pool, identity, hub: null, config: { ...config, restrictAssignedContacts: true } });
  await app.ready();
  await restrictedApp.ready();
});
after(async () => {
  await app?.close();
  await restrictedApp?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body, headers = {}, on = app) =>
  on.inject({ method, url, headers: { ...(uid ? auth(uid) : {}), ...headers }, ...(body !== undefined ? { payload: body } : {}) });
const make = async (body, uid = "agencyOwner", account = "S1") => {
  const r = await call("POST", `/v1/accounts/${account}/contacts`, uid, body);
  assert.equal(r.statusCode, 201, r.body);
  return r.json().contact;
};

/** n contacts with created_at spread one minute apart (fast: one INSERT ... SELECT). */
async function seed(account, n, prefix) {
  const client = await db.pool.connect();
  await client.query("BEGIN");
  await client.query("SELECT set_config('crm.suppress_outbox', 'on', true)"); // like the one-time Firestore import
  await client.query(
    `INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, email, phone, status, tags, created_at)
     SELECT $2 || lpad(g::text, 6, '0'), $1, 'A1', 'Name' || g, $2, lower($2) || g || '@example.test', '+9198' || lpad(g::text, 8, '0'),
            CASE WHEN g % 3 = 0 THEN 'customer' ELSE 'lead' END,
            CASE WHEN g % 5 = 0 THEN ARRAY['VIP'] ELSE '{}'::text[] END,
            now() - make_interval(mins => g)
       FROM generate_series(1, $3) AS g`,
    [account, prefix, n],
  );
  await client.query("COMMIT");
  client.release();
}

describe("auth", () => {
  test("no token / bad token -> 401", async () => {
    assert.equal((await call("GET", "/v1/accounts/S1/contacts", null)).statusCode, 401);
    assert.equal((await call("GET", "/v1/accounts/S1/contacts", null, undefined, { authorization: "Bearer nope" })).statusCode, 401);
  });
  test("another agency's sub-account -> 403; unknown -> 404; pending profile -> 403", async () => {
    assert.equal((await call("GET", "/v1/accounts/S1/contacts", "outsider")).statusCode, 403);
    assert.equal((await call("GET", "/v1/accounts/NOPE/contacts", "agencyOwner")).statusCode, 404);
    assert.equal((await call("GET", "/v1/accounts/S1/contacts", "pending")).statusCode, 403);
  });
  test("CORS: only configured origins", async () => {
    const ok = await call("OPTIONS", "/v1/accounts/S1/contacts", null, undefined, { origin: "https://app.example.test" });
    assert.equal(ok.statusCode, 204);
    assert.equal(ok.headers["access-control-allow-origin"], "https://app.example.test");
    const bad = await call("OPTIONS", "/v1/accounts/S1/contacts", null, undefined, { origin: "https://evil.example" });
    assert.equal(bad.headers["access-control-allow-origin"], undefined);
  });
});

describe("contacts CRUD", () => {
  test("create returns the app's document shape; server keys are ignored", async () => {
    const c = await make({ first_name: " Asha ", last_name: "Rao", email: "asha@example.test", phone: "+91 98765 43210", company: "Acme", tags: ["Lead", "lead ", "LEAD", "VIP"], city: "Pune", favourite_colour: "teal", "custom_fields.f1": "x", last_activity_at: "2030-01-01", sub_account_id: "S2" });
    assert.equal(c.first_name, "Asha");
    assert.equal(c.sub_account_id, "S1");
    assert.equal(c.agency_id, "A1");
    assert.deepEqual(c.tags, ["Lead", "VIP"]);
    assert.equal(c.company, "Acme");
    assert.equal(c.city, "Pune");
    assert.equal(c.favourite_colour, "teal");
    assert.deepEqual(c.custom_fields, { f1: "x" });
    assert.equal(c.last_activity_at, null);
    assert.match(c.created_date, /^\d{4}-\d\d-\d\dT/);
    assert.equal(c.id.length, 20);
    const tags = (await call("GET", "/v1/accounts/S1/tags")).json().tags.map((t) => t.name);
    assert.deepEqual(tags.sort(), ["Lead", "VIP"]);
  });

  test("get / patch (merge, version check) / soft delete / restore / purge", async () => {
    const c = await make({ first_name: "Ravi", custom_fields: { a: 1 } });
    const url = `/v1/accounts/S1/contacts/${c.id}`;
    assert.equal((await call("GET", url, "viewer")).json().contact.first_name, "Ravi");
    const p = await call("PATCH", url, "staff", { last_name: "K", "custom_fields.b": 2 }, { "if-match": String(c.version) });
    assert.equal(p.statusCode, 200, p.body);
    assert.deepEqual(p.json().contact.custom_fields, { a: 1, b: 2 });
    assert.equal(p.json().contact.version, c.version + 1);
    assert.equal((await call("PATCH", url, "staff", { last_name: "L" }, { "if-match": String(c.version) })).statusCode, 409);
    assert.equal((await call("PATCH", url, "viewer", { last_name: "L" })).statusCode, 403);
    assert.equal((await call("DELETE", url, "staff")).statusCode, 403, "staff need an explicit delete grant");
    assert.equal((await call("DELETE", url, "staffDelete")).statusCode, 200);
    assert.equal((await call("GET", url)).statusCode, 404);
    const bin = (await call("GET", "/v1/accounts/S1/recycle-bin/contacts?total=1")).json();
    assert.ok(bin.contacts.some((x) => x.id === c.id && x.deleted_via === "manual"));
    assert.equal((await call("POST", "/v1/accounts/S1/recycle-bin/contacts/restore", "staffDelete", { ids: [c.id] })).json().restored[0], c.id);
    assert.equal((await call("GET", url)).statusCode, 200);
    await call("DELETE", url);
    assert.equal((await call("POST", "/v1/accounts/S1/recycle-bin/contacts/purge", "staffDelete", { ids: [c.id] })).statusCode, 403, "delete forever = sub-account admin");
    assert.deepEqual((await call("POST", "/v1/accounts/S1/recycle-bin/contacts/purge", "subAdmin", { ids: [c.id] })).json().purged, [c.id]);
  });

  test("tenant isolation: a contact of S1 is not reachable through S2", async () => {
    const c = await make({ first_name: "Isolated" });
    assert.equal((await call("GET", `/v1/accounts/S2/contacts/${c.id}`, "platform")).statusCode, 404);
    assert.equal((await call("PATCH", `/v1/accounts/S2/contacts/${c.id}`, "platform", { first_name: "x" })).statusCode, 404);
  });

  test("bad input -> 400", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/contacts", "agencyOwner", { first_name: { x: 1 } })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts", "agencyOwner", { "bad key": 1 })).statusCode, 400);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts", "agencyOwner", { "address.x": 1 })).statusCode, 400);
    assert.equal((await call("GET", "/v1/accounts/S1/contacts?cursor=garbage")).statusCode, 400);
    assert.equal((await call("GET", "/v1/accounts/S1/contacts?sort=password")).statusCode, 400);
  });

  test("imports need the import permission; locks and maintenance", async () => {
    assert.equal((await call("POST", "/v1/accounts/S1/contacts", "staffNoImport", { first_name: "I", created_source: "import" })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts", "staffNoImport", { first_name: "I" })).statusCode, 201);
    identity.state.maintenance = true;
    try {
      assert.equal((await call("POST", "/v1/accounts/S1/contacts", "agencyOwner", { first_name: "M" })).statusCode, 503);
      assert.equal((await call("GET", "/v1/accounts/S1/contacts")).statusCode, 200);
    } finally {
      identity.state.maintenance = false;
    }
    identity.state.locks.S1 = { users: true };
    try {
      assert.equal((await call("GET", "/v1/accounts/S1/contacts", "staff")).statusCode, 423);
      assert.equal((await call("GET", "/v1/accounts/S1/contacts", "agencyOwner")).statusCode, 200);
    } finally {
      delete identity.state.locks.S1;
    }
  });
});

describe("lists at scale (S2: 20,000 contacts)", () => {
  before(async () => seed("S2", 20000, "BIG"));

  test("cursor pagination walks every contact exactly once, newest first", async () => {
    const seen = new Set();
    let cursor = null;
    let prev = null;
    let pages = 0;
    do {
      const r = await call("GET", `/v1/accounts/S2/contacts?limit=200${cursor ? `&cursor=${cursor}` : ""}${pages === 0 ? "&total=1" : ""}`, "otherOwner");
      assert.equal(r.statusCode, 200, r.body);
      const body = r.json();
      if (pages === 0) assert.equal(body.total, 20000);
      for (const c of body.contacts) {
        assert.ok(!seen.has(c.id));
        seen.add(c.id);
        if (prev) assert.ok(c.created_date <= prev);
        prev = c.created_date;
      }
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor && pages < 200);
    assert.equal(seen.size, 20000);
    assert.equal(pages, 100);
  });

  test("filters, sort by name, counts", async () => {
    const r = (await call("GET", "/v1/accounts/S2/contacts?status=customer&tag=vip&total=1&limit=5", "otherOwner")).json();
    assert.equal(r.total, 1333); // multiples of 15 up to 20,000
    assert.ok(r.contacts.every((c) => c.status === "customer" && c.tags.includes("VIP")));
    const asc = (await call("GET", "/v1/accounts/S2/contacts?sort=first_name&direction=asc&limit=3", "otherOwner")).json();
    assert.deepEqual(asc.contacts.map((c) => c.first_name), ["Name1", "Name10", "Name100"]);
    const next = (await call("GET", `/v1/accounts/S2/contacts?sort=first_name&direction=asc&limit=3&cursor=${asc.nextCursor}`, "otherOwner")).json();
    assert.deepEqual(next.contacts.map((c) => c.first_name), ["Name1000", "Name10000", "Name10001"]);
    assert.equal((await call("GET", `/v1/accounts/S2/contacts?sort=created_date&cursor=${asc.nextCursor}`, "otherOwner")).statusCode, 400, "cursor of another sort");
    assert.equal((await call("GET", "/v1/accounts/S2/contacts/count?status=lead", "otherOwner")).json().total, 13334);
  });

  test("search: name words, email, phone with or without +91, fast", async () => {
    const t = Date.now();
    const byName = (await call("GET", "/v1/accounts/S2/contacts/search?q=name1234", "otherOwner")).json().contacts;
    assert.equal(byName[0].first_name, "Name1234");
    const byPhone = (await call("GET", "/v1/accounts/S2/contacts?q=98%2000001234&total=1", "otherOwner")).json();
    assert.equal(byPhone.total, 1);
    const withCode = (await call("GET", "/v1/accounts/S2/contacts?q=%2B91%209800001234&total=1", "otherOwner")).json();
    assert.equal(withCode.total, 1);
    const byEmail = (await call("GET", "/v1/accounts/S2/contacts?q=big77%40&total=1", "otherOwner")).json();
    assert.ok(byEmail.total >= 1);
    const words = (await call("GET", "/v1/accounts/S2/contacts?q=name42%20big&total=1", "otherOwner")).json();
    assert.equal(words.total, 111); // Name42, Name420-429, Name4200-4299
    assert.equal((await call("GET", "/v1/accounts/S2/contacts?q=%25&total=1", "otherOwner")).json().total, 0, "LIKE wildcards are escaped");
    assert.ok(Date.now() - t < 5000, `search took ${Date.now() - t} ms`);
  });

  test("the search uses the trigram index", async () => {
    // At 20,000 rows a sequential scan is cheaper; at 160,000 it is not. Check the index CAN serve the search.
    const client = await db.pool.connect();
    let rows;
    try {
      await client.query("SET enable_seqscan = off");
      ({ rows } = await client.query("EXPLAIN SELECT id FROM contacts c WHERE c.search_text LIKE '%name1234%'"));
      await client.query("RESET enable_seqscan");
    } finally {
      client.release();
    }
    assert.match(rows.map((r) => r["QUERY PLAN"]).join("\n"), /contacts_search/);
  });

  test("bulk tag add / remove over a filter (chunked)", async () => {
    const add = await call("POST", "/v1/accounts/S2/contacts/bulk/tags", "otherOwner", { op: "add", tags: ["Diwali 2026"], filters: { status: "customer" } });
    assert.deepEqual(add.json(), { matched: 6666, changed: 6666 }, add.body);
    const again = await call("POST", "/v1/accounts/S2/contacts/bulk/tags", "otherOwner", { op: "add", tags: ["diwali 2026"], filters: { status: "customer" } });
    assert.equal(again.json().changed, 0, `same tag in another case is not added twice: ${again.body}`);
    const cnt = await call("GET", "/v1/accounts/S2/contacts/count?tag=DIWALI%202026", "otherOwner");
    assert.equal(cnt.json().total, 6666, cnt.body);
    const rm = (await call("POST", "/v1/accounts/S2/contacts/bulk/tags", "otherOwner", { op: "remove", tags: ["diwali 2026"], filters: { tag: "diwali 2026" } })).json();
    assert.equal(rm.changed, 6666);
    assert.equal((await call("GET", "/v1/accounts/S2/contacts/count?tag=diwali%202026", "otherOwner")).json().total, 0);
  });
});

describe("bulk permissions and only-assigned data", () => {
  test("bulk tags need edit + the bulk actions checkbox", async () => {
    const c = await make({ first_name: "Bulk" });
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/bulk/tags", "staffNoBulk", { op: "add", tags: ["x"], ids: [c.id] })).statusCode, 403);
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/bulk/tags", "viewer", { op: "add", tags: ["x"], ids: [c.id] })).statusCode, 403);
    const ok = await call("POST", "/v1/accounts/S1/contacts/bulk/tags", "staff", { op: "add", tags: ["x"], ids: [c.id] });
    assert.deepEqual(ok.json(), { matched: 1, changed: 1 });
    assert.equal((await call("POST", "/v1/accounts/S1/contacts/bulk/delete", "staff", { ids: [c.id] })).statusCode, 403);
    const del = (await call("POST", "/v1/accounts/S1/contacts/bulk/delete", "staffDelete", { ids: [c.id] })).json();
    assert.equal(del.deleted, 1);
  });

  test("RESTRICT_ASSIGNED_CONTACTS: a restricted person sees and changes only their contacts", async () => {
    const mine = await make({ first_name: "Mine", assigned_to: "restricted" });
    const theirs = await make({ first_name: "Theirs", assigned_to: "staff" });
    const list = (await call("GET", "/v1/accounts/S1/contacts?limit=200", "restricted", undefined, {}, restrictedApp)).json().contacts;
    assert.ok(list.some((c) => c.id === mine.id));
    assert.ok(!list.some((c) => c.id === theirs.id));
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${theirs.id}`, "restricted", undefined, {}, restrictedApp)).statusCode, 404);
    const created = (await call("POST", "/v1/accounts/S1/contacts", "restricted", { first_name: "New" }, {}, restrictedApp)).json().contact;
    assert.equal(created.assigned_to, "restricted");
    // Default (Firebase behaviour): contacts are not limited.
    const all = (await call("GET", "/v1/accounts/S1/contacts?limit=200", "restricted")).json().contacts;
    assert.ok(all.some((c) => c.id === theirs.id));
  });
});

describe("companies", () => {
  test("CRUD, link / unlink contacts, rename follows, delete unlinks", async () => {
    const r = await call("POST", "/v1/accounts/S1/companies", "staff", { name: "Tata Steel", industry: "Steel", city: "Jamshedpur" });
    assert.equal(r.statusCode, 201, r.body);
    const co = r.json().company;
    assert.equal(co.city, "Jamshedpur");
    const a = await make({ first_name: "A" });
    const b = await make({ first_name: "B" });
    assert.deepEqual((await call("POST", `/v1/accounts/S1/companies/${co.id}/contacts`, "staff", { contactIds: [a.id, b.id] })).json().linked.sort(), [a.id, b.id].sort());
    assert.equal((await call("GET", `/v1/accounts/S1/companies/${co.id}`)).json().company.contact_count, 2);
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${a.id}`)).json().contact.company, "Tata Steel");
    await call("PATCH", `/v1/accounts/S1/companies/${co.id}`, "staff", { name: "Tata Steel Ltd" });
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${a.id}`)).json().contact.company, "Tata Steel Ltd");
    assert.equal((await call("GET", `/v1/accounts/S1/contacts?company_id=${co.id}&total=1`)).json().total, 2);
    await call("POST", `/v1/accounts/S1/companies/${co.id}/contacts/unlink`, "staff", { contactIds: [b.id] });
    const list = (await call("GET", "/v1/accounts/S1/companies?q=tata&total=1")).json();
    assert.equal(list.total, 1);
    assert.equal(list.companies[0].contact_count, 1);
    assert.equal((await call("DELETE", `/v1/accounts/S1/companies/${co.id}`, "staff")).statusCode, 403);
    assert.equal((await call("DELETE", `/v1/accounts/S1/companies/${co.id}`, "subAdmin")).statusCode, 200);
    assert.equal((await call("GET", `/v1/accounts/S1/contacts/${a.id}`)).json().contact.company_id, null);
    assert.equal((await call("GET", `/v1/accounts/S1/companies/${co.id}`)).statusCode, 404);
  });

  test("a contact cannot point at another sub-account's company", async () => {
    const co = (await call("POST", "/v1/accounts/S2/companies", "otherOwner", { name: "Other" })).json().company;
    assert.equal((await call("POST", "/v1/accounts/S1/contacts", "agencyOwner", { first_name: "X", company_id: co.id })).statusCode, 400);
  });

  test("company list pagination by name", async () => {
    for (const n of ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]) await call("POST", "/v1/accounts/S1/companies", "agencyOwner", { name: n });
    const p1 = (await call("GET", "/v1/accounts/S1/companies?limit=2")).json();
    const p2 = (await call("GET", `/v1/accounts/S1/companies?limit=2&cursor=${p1.nextCursor}`)).json();
    assert.deepEqual([...p1.companies, ...p2.companies].map((c) => c.name), ["Alpha", "Bravo", "Charlie", "Delta"]);
  });
});

describe("outbox written in the same transaction", () => {
  test("create / update / delete produce events with the actor; a failed write produces none", async () => {
    const before = Number((await db.pool.query("SELECT coalesce(max(id), 0) AS m FROM outbox")).rows[0].m);
    const c = await make({ first_name: "Evt" }, "staff");
    await call("PATCH", `/v1/accounts/S1/contacts/${c.id}`, "staff", { status: "customer" });
    await call("PATCH", `/v1/accounts/S1/contacts/${c.id}`, "staff", { status: "customer" }); // no real change
    await call("DELETE", `/v1/accounts/S1/contacts/${c.id}`, "subAdmin");
    const { rows } = await db.pool.query("SELECT topic, changed, actor FROM outbox WHERE id > $1 AND entity_id = $2 ORDER BY id", [before, c.id]);
    assert.deepEqual(rows.map((r) => r.topic), ["contact.created", "contact.updated", "contact.deleted"]);
    assert.deepEqual(rows[1].changed, ["status"]);
    assert.equal(rows[0].actor.id, "staff");
    assert.equal(rows[2].actor.id, "subAdmin");
    await call("POST", "/v1/accounts/S1/contacts", "agencyOwner", { first_name: "Bad", company_id: "doesnotexist" });
    const { rows: none } = await db.pool.query("SELECT 1 FROM outbox WHERE id > $1 AND after->>'first_name' = 'Bad'", [before]);
    assert.equal(none.length, 0);
  });
});
