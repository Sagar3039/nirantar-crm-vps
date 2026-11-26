// Run with: cd functions && node --test test/connection-lost.test.js
// lib/connectionLost.js: a mailbox, calendar or Facebook Page that has to be connected again, in the bell and by email.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const shared = { db: makeDb() };
const adminPath = require.resolve(path.join(__dirname, "../src/lib/admin.js"));
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { admin: {}, get db() { return shared.db; } } };
const { connectionLost, pageLost } = require("../src/lib/connectionLost");

function seed(extra = {}) {
  shared.db = makeDb({
    "SubAccount/s1": { name: "Client One", agency_id: "A" },
    "Users/u1": { email: "pat@team.test", status: "active", assigned_subaccounts: ["s1"] },
    "Users/adm": { email: "adm@team.test", status: "active", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } } },
    "Users/left": { email: "left@team.test", status: "active", assigned_subaccounts: ["s9"] },
    ...extra,
  });
}
const rows = (coll) => shared.db.ids(coll).map((id) => shared.db.store.get(`${coll}/${id}`));

test("a lost mailbox is the person's own business: from the platform, once a day, not again while it is marked", async () => {
  seed();
  const conn = { id: "u1_google", uid: "u1", provider: "google", email: "pat@gmail.test", status: "connected" };
  assert.equal(await connectionLost(conn, { kind: "mailbox", label: "Gmail" }), true);
  await connectionLost(conn, { kind: "mailbox", label: "Gmail" });
  await connectionLost({ ...conn, status: "needs_reauth" }, { kind: "mailbox", label: "Gmail" });
  const [bell] = rows("Notification");
  assert.deepEqual([bell.user_id, bell.type, bell.title, bell.link], ["u1", "connection_lost", "Reconnect your Gmail mailbox", "/account/s1/settings-account?tab=email-sync"]);
  const mails = rows("NotificationEmail");
  assert.deepEqual([mails.length, mails[0].sub_account_id], [1, null]);
});

test("a lost calendar is sent from its workspace; nobody else hears it; nothing throws", async () => {
  seed();
  await connectionLost({ id: "u1_s1_outlook", uid: "u1", sub_account_id: "s1", provider: "outlook", status: "error" }, { kind: "calendar", label: "Outlook" });
  assert.deepEqual(rows("NotificationEmail").map((m) => [m.user_id, m.sub_account_id]), [["u1", "s1"]]);
  assert.equal(await connectionLost({ id: "x", uid: "ghost" }, { kind: "calendar", label: "Google" }), false);
  assert.equal(await connectionLost(null, { kind: "calendar", label: "Google" }), false);
});

test("a lost Facebook Page reaches the workspace's admins and whoever connected it, while they are on the team", async () => {
  seed({ "MetaConnection/p1": { sub_account_id: "s1", page_name: "One Page", status: "connected", connected_by: "left" }, "MetaConnection/p2": { sub_account_id: "s1", page_name: "Two", status: "connected", connected_by: "u1" } });
  assert.equal(await pageLost("p1"), 1);
  assert.deepEqual(rows("Notification").map((n) => n.user_id), ["adm"]);
  assert.equal(await pageLost("p2"), 2);
  shared.db.store.set("MetaConnection/p1", { ...shared.db.store.get("MetaConnection/p1"), status: "needs_reconnect" });
  shared.db.store.set("MetaConnection/p2", { ...shared.db.store.get("MetaConnection/p2"), leads_error: "expired" });
  assert.equal(await pageLost("p1") + await pageLost("p2"), 0, "marked already");
  assert.equal(await pageLost("missing"), 0);
});
