// Run with: cd functions && node --test test/callables-tightened.test.js
// Callables that used to answer any signed-in user (even one with no role / agency):
//   billing card_setup, ideas, validateTwilioCredentials, getEmailStatus / validateSendGridKey without an account.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const stubMod = (rel, exp) => { const abs = require.resolve(path.join(__dirname, "..", rel)); require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };

const store = new Map();
let seq = 0;
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const ref = (c, id) => ({
  id,
  async get() { const k = `${c}/${id}`; return { id, exists: store.has(k), data: () => clone(store.get(k)), ref: ref(c, id) }; },
  async set(d, o = {}) { const k = `${c}/${id}`; store.set(k, o.merge && store.has(k) ? { ...store.get(k), ...clone(d) } : clone(d)); },
  async delete() { store.delete(`${c}/${id}`); },
});
const query = (c, f = [], lim = Infinity) => ({
  where: (a, op, v) => query(c, [...f, [a, v]], lim),
  limit: (x) => query(c, f, x),
  orderBy: () => query(c, f, lim),
  async get() {
    const docs = [];
    for (const [k, d] of store) {
      if (!k.startsWith(`${c}/`)) continue;
      const id = k.slice(c.length + 1);
      if (f.every(([a, v]) => d[a] === v)) docs.push({ id, data: () => clone(d), ref: ref(c, id) });
    }
    const s = docs.slice(0, lim);
    return { docs: s, empty: !s.length, size: s.length };
  },
});
const db = {
  collection: (c) => ({
    doc: (id) => ref(c, id ?? `auto${++seq}`),
    where: (...a) => query(c).where(...a),
    limit: (n) => query(c).limit(n),
    get: () => query(c).get(),
    async add(d) { const id = `auto${++seq}`; store.set(`${c}/${id}`, clone(d)); return { id }; },
  }),
  async runTransaction(fn) { return fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, u) => r.set(u, { merge: true }), delete: (r) => r.delete() }); },
};
stubMod("src/lib/admin", { admin: { auth: () => ({}) }, db });
stubMod("src/lib/rateLimit", { enforceRateLimit: async () => {} });

const { billing } = require("../src/billing/api");
const { ideas } = require("../src/wave/agency");
const { validateTwilioCredentials } = require("../src/twilioNumbers");
const { getEmailStatus, validateSendGridKey } = require("../src/email");

const put = (c, id, d) => store.set(`${c}/${id}`, clone(d));
const call = (fn, uid, data = {}) => fn.run({ auth: { uid, token: {} }, data });
const denied = (p, re) => assert.rejects(p, (e) => e.code === "permission-denied" && (!re || re.test(e.message)));

test.beforeEach(() => {
  store.clear();
  delete process.env.SENDGRID_API_KEY;
  put("SubAccount", "S1", { name: "One", agency_id: "A" });
  put("SubAccount", "S2", { name: "Two", agency_id: "A", owner_uid: "subOwner" });
  put("Users", "pa", { role: "platform_admin", status: "active" });
  put("Users", "ownerA", { role: "agency_owner", status: "active", agency_id: "A" });
  put("Users", "subAdmin", { role: "sub_account_admin", status: "active", agency_id: "A", assigned_subaccounts: ["S1"] });
  put("Users", "scopedAdmin", { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "sub_account_admin" } } });
  put("Users", "subOwner", { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S2"] });
  put("Users", "staffA", { role: "staff", status: "active", agency_id: "A", assigned_subaccounts: ["S1"] });
  put("Users", "viewerA", { role: "viewer", status: "active", agency_id: "A", assigned_subaccounts: ["S1"] });
  put("Users", "loner", { role: "staff", status: "active", agency_id: null, assigned_subaccounts: [] });
  put("Users", "noRole", { status: "active", agency_id: "A" });
});

// ---- billing card_setup ----

test("card_setup: only billing admins get a SetupIntent (staff, viewers, role-less users are refused)", async () => {
  for (const uid of ["pa", "ownerA", "subAdmin", "scopedAdmin", "subOwner"]) {
    assert.deepEqual(await call(billing, uid, { action: "card_setup" }), { mode: "test" }, uid);
  }
  await denied(call(billing, "staffA", { action: "card_setup" }), /account admins/);
  await denied(call(billing, "viewerA", { action: "card_setup" }), /account admins/);
  await denied(call(billing, "loner", { action: "card_setup" }), /account admins/);
  await denied(call(billing, "noRole", { action: "card_setup" }));
});

test("card_setup with a named target uses the target's own admin check", async () => {
  assert.deepEqual(await call(billing, "subAdmin", { action: "card_setup", scope: "subaccount", accountId: "S1" }), { mode: "test" });
  await denied(call(billing, "staffA", { action: "card_setup", scope: "subaccount", accountId: "S1" }));
  await denied(call(billing, "subAdmin", { action: "card_setup", scope: "agency", agencyId: "A" }));
});

// ---- ideas ----

test("ideas: someone with no agency (and not an owner / platform admin) is refused", async () => {
  await denied(call(ideas, "loner", { action: "list" }), /agency teams/);
  await denied(call(ideas, "noRole", { action: "list" }));
  assert.ok(Array.isArray((await call(ideas, "staffA", { action: "list" })).items));
  assert.ok(Array.isArray((await call(ideas, "pa", { action: "list" })).items));
});

test("ideas: other agencies never see an author's e-mail; new ideas store the display name only", async () => {
  put("Idea", "old", { title: "Legacy idea", status: "open", votes: 1, voter_uids: [], created_by: "x", created_by_name: "someone@agency-b.com", created_by_agency_id: "B", created_at: "2026-01-01" });
  put("Idea", "named", { title: "Named idea", status: "open", votes: 1, voter_uids: [], created_by: "y", created_by_name: "Priya", created_by_agency_id: "B", created_at: "2026-01-02" });
  const names = async (uid) => Object.fromEntries((await call(ideas, uid, { action: "list" })).items.map((i) => [i.id, i.created_by_name]));
  assert.deepEqual(await names("staffA"), { old: "An agency", named: "Priya" });
  assert.equal((await names("pa")).old, "someone@agency-b.com", "platform admins still see who wrote it");
  put("Users", "staffB", { role: "staff", status: "active", agency_id: "B", assigned_subaccounts: [] });
  assert.equal((await names("staffB")).old, "someone@agency-b.com", "the author's own agency still sees it");

  put("Users", "emailOnly", { role: "staff", status: "active", agency_id: "A", email: "me@agency-a.com", assigned_subaccounts: [] });
  const { idea } = await call(ideas, "emailOnly", { action: "create", title: "Please add dark mode", body: "" });
  assert.equal(get("Idea", idea.id).created_by_name, null, "no e-mail stored as the author name");
});

const get = (c, id) => store.get(`${c}/${id}`);

// ---- validateTwilioCredentials ----

test("validateTwilioCredentials: no 'any signed-in user' fallback; owners / platform admins / sub-account admins only", async () => {
  // refused before any Twilio call is made
  await denied(call(validateTwilioCredentials, "staffA", { account_sid: "AC1", auth_token: "t" }));
  await denied(call(validateTwilioCredentials, "staffA", { accountId: "S1", account_sid: "AC1", auth_token: "t" }));
  await denied(call(validateTwilioCredentials, "loner", { account_sid: "AC1", auth_token: "t" }));
  await denied(call(validateTwilioCredentials, "subAdmin", { account_sid: "AC1", auth_token: "t" }), /agency owner/);
  // allowed callers get past the guard (and stop at input validation, no network)
  const pastGuard = (e) => e.code === "invalid-argument" && /Account SID/.test(e.message);
  await assert.rejects(call(validateTwilioCredentials, "ownerA", {}), pastGuard);
  await assert.rejects(call(validateTwilioCredentials, "pa", {}), pastGuard);
  await assert.rejects(call(validateTwilioCredentials, "subAdmin", { accountId: "S1" }), pastGuard);
  await assert.rejects(call(validateTwilioCredentials, "ownerA", { accountId: "agency_default" }), pastGuard);
});

// ---- email status / key check without an account ----

test("getEmailStatus / validateSendGridKey without a sub-account are platform-admin only", async () => {
  await denied(call(getEmailStatus, "ownerA", {}), /platform admin/);
  await denied(call(getEmailStatus, "staffA", {}), /platform admin/);
  assert.equal((await call(getEmailStatus, "pa", {})).connected, false);
  await denied(call(validateSendGridKey, "ownerA", { api_key: "SG.x" }), /platform admin/);
  await denied(call(validateSendGridKey, "staffA", {}), /platform admin/);
  await assert.rejects(call(validateSendGridKey, "pa", {}), (e) => e.code === "invalid-argument" && /No SendGrid API key/.test(e.message));
  // with a sub-account the usual account check applies (unchanged)
  assert.equal(typeof (await call(getEmailStatus, "staffA", { subAccountId: "S1" })).connected, "boolean");
});
