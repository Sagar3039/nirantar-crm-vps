// Customer support through the real `support` callable on an in-memory Firestore: who sees which request, internal notes,
// private screenshots, limits, notifications, the e-mail to the support address, the team's inbox, data rights.
// Run with: cd functions && node --test test/support.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stubMod = (rel, exp) => {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp };
};

// One db object for the modules; each test swaps what is behind it.
let mem = makeDb();
const db = {
  collection: (n) => mem.collection(n),
  getAll: (...r) => mem.getAll(...r),
  runTransaction: (fn) => mem.runTransaction(fn),
};
const objects = new Map();
let saveFails = false;
const bucket = {
  name: "test-bucket",
  file: (p) => ({
    save: async (data, opts) => { if (saveFails) throw new Error("storage down"); objects.set(p, { data, opts }); },
    download: async () => { if (!objects.has(p)) throw new Error("No such object"); return [objects.get(p).data]; },
    delete: async () => { objects.delete(p); },
  }),
};
stubMod("src/lib/admin", { admin: { auth: () => ({}), storage: () => ({ bucket: () => bucket }) }, db });
const mail = { settings: null, sent: [], error: null };
stubMod("src/email", {
  platformEmailSettings: async () => mail.settings,
  sendEmailInternal: async (m) => { if (mail.error) throw mail.error; mail.sent.push(m); },
});

const M = require("../src/support/model");
const { handleSupport } = require("../src/support/api");
const { eraseUserFromSupport } = require("../src/support/erasure");
const { createLifecycle, TENANT_COLLECTIONS } = require("../src/billing/lifecycle");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const call = (uid, action, data = {}) => handleSupport({
  auth: uid ? { uid, token: { email: `${uid}@login.test` } } : null, data: { action, ...data }, rawRequest: { headers: { "user-agent": UA } },
});
const put = (key, d) => mem.store.set(key, JSON.parse(JSON.stringify(d)));
const get = (key) => mem.store.get(key);
const all = (coll) => [...mem.store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...v }));
const refused = (p, code, re) => assert.rejects(p, (e) => (e.code === code && (!re || re.test(e.message))) || assert.fail(`${e.code}: ${e.message}`));
const bell = (uid) => all("Notification").filter((n) => n.user_id === uid);
const audits = () => all("AuditLog").filter((a) => /^support\./.test(a.action));
const send = async (uid, subject = "The save button does nothing", extra = {}) => (await call(uid, "create", { topic: "bug", subject, message: `Details about: ${subject}`, ...extra })).request;
/** A minute later: the per-minute counters start again, the per-day ones (…_2026-11-25) stay. */
const nextMinute = () => { for (const k of [...mem.store.keys()]) if (k.startsWith("RateLimits/") && !/_\d{4}-\d\d-\d\d$/.test(k)) mem.store.delete(k); };
const today = () => new Date().toISOString().slice(0, 10);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 2, 0, 0, 0, 1, 0]), Buffer.alloc(40, 1)]);
const shot = { data: PNG.toString("base64") };
const settle = () => new Promise((r) => setTimeout(r, 3)); // the next message gets a later time

const USER_ACTIONS = ["config", "list", "get", "messages", "create", "reply", "solve", "file"];
const TEAM_ACTIONS = ["admin_list", "admin_counts", "admin_people", "admin_get", "admin_messages", "admin_reply", "admin_note", "admin_delete_note", "admin_update", "admin_export"];

test.beforeEach(() => {
  mem = makeDb();
  objects.clear();
  saveFails = false;
  Object.assign(mail, { settings: null, sent: [], error: null });
  put("Agency/agencyA", { name: "Bright Agency", company_settings: { white_label: { support_email: "help@bright.test" } } });
  put("Agency/agencyB", { name: "Other Agency" });
  put("SubAccount/subA", { name: "Acme Dental", agency_id: "agencyA" });
  put("SubAccount/subB", { name: "Beta Gym", agency_id: "agencyB" });
  put("Users/pa", { role: "platform_admin", status: "active", full_name: "Sagar Platform", email: "pa@x.test" });
  put("Users/pa2", { role: "platformAdmin", status: "active", full_name: "Second Admin" });
  put("Users/ownerA", { role: "agency_owner", status: "active", agency_id: "agencyA", full_name: "Olive Owner" });
  put("Users/adminA", { role: "sub_account_admin", status: "active", agency_id: "agencyA", assigned_subaccounts: ["subA"], full_name: "Anil Admin" });
  put("Users/staffA", { role: "staff", status: "active", agency_id: "agencyA", assigned_subaccounts: ["subA"], first_name: "Sita", last_name: "Staff" });
  put("Users/viewerB", { role: "viewer", status: "active", agency_id: "agencyB", assigned_subaccounts: ["subB"], full_name: "Vera Viewer" });
  put("Users/suspended", { role: "staff", status: "suspended", agency_id: "agencyA", assigned_subaccounts: ["subA"] });
  put("Users/pending", { role: "staff", status: "pending", agency_id: "agencyA", assigned_subaccounts: ["subA"] });
  put("Users/disabled", { role: "staff", status: "active", agency_id: "agencyA", assigned_subaccounts: ["subA"], subaccount_access: { subA: { role: "staff", status: "suspended" } } });
  put("Users/loner", { role: "staff", status: "active", agency_id: null, assigned_subaccounts: [] });
});

// ------------------------------------------------------------------ who may do what ----

test("every role can send a request and follow it, viewers included; suspended, pending, disabled and unattached people cannot", async () => {
  for (const uid of ["viewerB", "staffA", "adminA", "ownerA", "pa"]) {
    const r = await send(uid, `A request by ${uid}`);
    assert.deepEqual([r.status, r.unread, r.message_count, r.ref.length], ["open", false, 1, 6]);
    assert.deepEqual((await call(uid, "list")).items.map((i) => i.subject), [`A request by ${uid}`]);
    assert.equal((await call(uid, "get", { requestId: r.id })).messages.items[0].body, `Details about: A request by ${uid}`);
  }
  for (const uid of ["suspended", "pending", "disabled", "loner"]) {
    for (const action of [...USER_ACTIONS, ...TEAM_ACTIONS]) await refused(call(uid, action, { topic: "bug", subject: "abc", message: "abc", requestId: "x" }), "permission-denied");
  }
  await refused(call(null, "list"), "unauthenticated");
  await refused(call("loner", "create"), "permission-denied", /Customer support is for people/);
  await refused(call("staffA", "nope"), "invalid-argument", /Unknown support action/);
  await refused(call("staffA", "constructor"), "invalid-argument");
});

test("a request is private: nobody else can read, answer, solve or list it - not a colleague, an admin, the agency owner, or a platform admin outside the inbox", async () => {
  const r = await send("staffA", "My private problem", { accountId: "subA", screenshots: [shot] });
  const m = (await call("staffA", "get", { requestId: r.id })).messages.items[0];
  for (const uid of ["adminA", "ownerA", "viewerB", "pa"]) {
    await refused(call(uid, "get", { requestId: r.id }), "not-found", /no longer exists/);
    await refused(call(uid, "messages", { requestId: r.id }), "not-found");
    await refused(call(uid, "reply", { requestId: r.id, message: "Let me in" }), "not-found");
    await refused(call(uid, "solve", { requestId: r.id }), "not-found");
    assert.deepEqual((await call(uid, "list")).items, []);
  }
  for (const uid of ["adminA", "ownerA", "viewerB"]) await refused(call(uid, "file", { requestId: r.id, messageId: m.id, fileId: m.files[0].id }), "not-found");
  await refused(call("staffA", "get", { requestId: "doesNotExist" }), "not-found", /no longer exists/);
  await refused(call("staffA", "get", { requestId: "a/b" }), "invalid-argument");
  assert.equal(all("SupportMessage").length, 1, "nothing was written");
  assert.equal(get(`SupportRequest/${r.id}`).status, "open");
});

test("only platform admins reach the inbox", async () => {
  const r = await send("staffA");
  for (const action of TEAM_ACTIONS) {
    for (const uid of ["ownerA", "adminA", "staffA", "viewerB"]) {
      await refused(call(uid, action, { requestId: r.id, message: "x y", body: "x", noteId: "n", changes: { status: "solved" } }), "permission-denied", /platform admins/);
    }
  }
  assert.equal((await call("pa", "admin_list")).items.length, 1);
  assert.equal((await call("pa2", "admin_get", { requestId: r.id })).request.id, r.id);
});

// ------------------------------------------------------------------ what is recorded ----

test("a new request records who, from where, the page without ids, the app build and the browser - for the team only", async () => {
  const r = await send("staffA", "Deal notes are gone", { accountId: "subA", path: "/account/subA/opportunities/deal9?tab=notes", version: "20261125-1010-abc123" });
  const d = get(`SupportRequest/${r.id}`);
  assert.deepEqual(d.requester, { name: "Sita Staff", email: "staffA@login.test", role: "staff" });
  assert.deepEqual([d.agency_id, d.agency_name, d.sub_account_id, d.sub_account_name], ["agencyA", "Bright Agency", "subA", "Acme Dental"]);
  assert.deepEqual([d.page_path, d.app_version, d.browser], ["/account/:id/opportunities/:id", "20261125-1010-abc123", "Chrome 131 on Windows"]);
  const mine = JSON.stringify([await call("staffA", "list"), await call("staffA", "get", { requestId: r.id })]);
  for (const internal of ["requester", "priority", "assignee", "page_path", "browser", "keywords", "dup_key", "created_by", "team_unread"]) assert.ok(!mine.includes(`"${internal}"`), `${internal} is for the team only`);
  // a sub-account the person cannot open is not taken over from the browser
  const x = await send("viewerB", "Trying another account", { accountId: "subA" });
  assert.deepEqual([get(`SupportRequest/${x.id}`).sub_account_id, get(`SupportRequest/${x.id}`).agency_id], [null, "agencyB"]);
  // the role they have in the sub-account they write from
  put("Users/staffA", { ...get("Users/staffA"), subaccount_access: { subA: { role: "sub_account_admin" } } });
  const y = await send("staffA", "Scoped role", { accountId: "subA" });
  assert.equal(get(`SupportRequest/${y.id}`).requester.role, "sub_account_admin");
});

test("length limits, unknown topics and plain text", async () => {
  await refused(call("staffA", "create", { topic: "hacking", subject: "Hello", message: "Hello" }), "invalid-argument", /topic/);
  await refused(call("staffA", "create", { topic: "bug", subject: "", message: "Hello" }), "invalid-argument", /Subject is required/);
  await refused(call("staffA", "create", { topic: "bug", subject: "x".repeat(151), message: "Hello" }), "invalid-argument", /at most 150/);
  await refused(call("adminA", "create", { topic: "bug", subject: "Hello", message: "   " }), "invalid-argument", /Message is required/);
  await refused(call("adminA", "create", { topic: "bug", subject: "Hello", message: "y ".repeat(3000) }), "invalid-argument", /at most 5000/);
  assert.ok(!mem.store.has(`RateLimits/support_create_staffA_${today()}`), "a refused message does not count against the day");
  const r = (await call("ownerA", "create", { topic: "question", subject: "<b>Hi</b>\u0007‮ there", message: "<script>alert(1)</script>\n\n\n\nCall me: +91 98765 43210, a@b.test" })).request;
  assert.equal(r.subject, "<b>Hi</b> there", "stored as plain text (the page renders it as text), control characters out");
  assert.equal((await call("ownerA", "get", { requestId: r.id })).messages.items[0].body, "<script>alert(1)</script>\n\nCall me: +91 98765 43210, a@b.test", "contact details stay: the request is private");
  await refused(call("ownerA", "reply", { requestId: r.id, message: "" }), "invalid-argument", /required/);
});

// ------------------------------------------------------------------ limits ----

test("rate limits: 5 new requests and 60 replies a day, a few a minute; the same message twice is refused", async () => {
  const r = await send("staffA", "First");
  await assert.rejects(call("staffA", "create", { topic: "bug", subject: "First", message: "Details about: First" }), (e) => e.code === "already-exists" && e.details.requestId === r.id);
  await send("staffA", "Second");
  await send("staffA", "Third");
  await refused(send("staffA", "Fourth, all within a minute"), "resource-exhausted", /Wait a minute/);
  nextMinute();
  put(`RateLimits/support_create_staffA_${today()}`, { count: 5 });
  await refused(send("staffA", "Sixth of the day"), "resource-exhausted", /5 new requests a day/);
  put(`RateLimits/support_reply_staffA_${today()}`, { count: 60 });
  await refused(call("staffA", "reply", { requestId: r.id, message: "One more" }), "resource-exhausted", /60 replies a day/);
  const v = await send("viewerB", "A viewer's");
  for (let i = 0; i < 10; i++) await call("viewerB", "reply", { requestId: v.id, message: `Reply ${i}` });
  await refused(call("viewerB", "reply", { requestId: v.id, message: "Reply 11" }), "resource-exhausted", /Wait a minute/);
});

// ------------------------------------------------------------------ the conversation ----

test("answers, unread markers, solving and reopening", async () => {
  const r = await send("staffA", "Where is my invoice?", { topic: "billing" });
  assert.equal((await call("pa", "admin_list")).items[0].unread, true);
  assert.equal((await call("pa", "admin_get", { requestId: r.id })).request.unread, false);
  assert.equal((await call("pa", "admin_list")).items[0].unread, false, "read by the team");
  await settle();
  const a = await call("pa", "admin_reply", { requestId: r.id, message: "Under Payments." });
  assert.deepEqual([a.request.status, a.notified, a.message.team, a.message.author], ["answered", 1, true, "Sagar Platform"]);
  let list = await call("staffA", "list");
  assert.deepEqual([list.unread, list.items[0].unread, list.items[0].status, list.items[0].message_count], [1, true, "answered", 2]);
  assert.equal((await call("staffA", "config")).unread, 1);
  const seen = await call("staffA", "get", { requestId: r.id });
  assert.deepEqual(seen.messages.items.map((m) => [m.kind, m.body, m.mine]), [["user", "Details about: Where is my invoice?", true], ["team", "Under Payments.", false]]);
  list = await call("staffA", "list");
  assert.deepEqual([list.unread, list.items[0].unread], [0, false], "opening it reads it");
  await settle();
  const b = await call("staffA", "reply", { requestId: r.id, message: "Not there." });
  assert.deepEqual([b.request.status, b.message.mine, b.message.author], ["open", true, "Sita Staff"]);
  assert.equal((await call("pa", "admin_list")).items[0].unread, true);
  await settle();
  assert.equal((await call("staffA", "solve", { requestId: r.id })).request.status, "solved");
  assert.equal((await call("staffA", "solve", { requestId: r.id })).request.status, "solved", "twice changes nothing");
  await settle();
  await call("staffA", "reply", { requestId: r.id, message: "It is back again." });
  const full = (await call("staffA", "get", { requestId: r.id }));
  assert.equal(full.request.status, "open", "replying reopens it");
  assert.deepEqual(full.messages.items.map((m) => (m.kind === "status" ? `${m.by}:${m.status}` : m.body)), [
    "Details about: Where is my invoice?", "Under Payments.", "Not there.", "user:solved", "user:open", "It is back again.",
  ]);
  await settle();
  const c = await call("pa2", "admin_reply", { requestId: r.id, message: "Fixed now.", solve: true });
  assert.equal(c.request.status, "solved");
  assert.deepEqual((await call("staffA", "get", { requestId: r.id })).messages.items.slice(-2).map((m) => (m.kind === "status" ? `${m.by}:${m.status}` : m.body)), ["Fixed now.", "team:solved"]);
});

test("internal notes never reach the requester, and change nothing they can see", async () => {
  const r = await send("staffA", "Slow page");
  await settle();
  await call("pa", "admin_reply", { requestId: r.id, message: "Looking into it." });
  await call("staffA", "get", { requestId: r.id });
  const before = JSON.stringify(await call("staffA", "list"));
  const { note } = await call("pa", "admin_note", { requestId: r.id, body: "internal-only: they are on the old plan" });
  await call("pa", "admin_update", { requestId: r.id, changes: { priority: "urgent", assignee: "pa2" } });
  assert.equal(JSON.stringify(await call("staffA", "list")), before, "notes, priority and assignee leave no trace");
  const user = JSON.stringify([await call("staffA", "get", { requestId: r.id }), await call("staffA", "messages", { requestId: r.id }), await call("staffA", "list")]);
  for (const secret of ["internal-only", "note", "urgent", "Second Admin", "pa2"]) assert.ok(!user.includes(secret), `"${secret}" leaked`);
  assert.equal(bell("staffA").length, 1, "only the answer was told");
  await refused(call("staffA", "file", { requestId: r.id, messageId: note.id, fileId: "x" }), "not-found");
  const team = (await call("pa2", "admin_get", { requestId: r.id })).messages.items;
  assert.ok(team.some((m) => m.kind === "note" && m.body.startsWith("internal-only")));
  await refused(call("pa", "admin_delete_note", { noteId: team[0].id }), "not-found", /note/);
  await call("pa2", "admin_delete_note", { noteId: note.id });
  assert.ok(!(await call("pa", "admin_get", { requestId: r.id })).messages.items.some((m) => m.kind === "note"));
  assert.ok(!JSON.stringify(audits()).includes("internal-only"), "the note itself is not copied into the audit log");
});

test("cursor paging: my requests and long threads, newest first, nothing twice", async () => {
  const r = await send("viewerB", "Long one");
  for (let i = 0; i < 120; i++) put(`SupportMessage/m${String(i).padStart(3, "0")}`, { request_id: r.id, kind: i % 5 ? "user" : "note", internal: i % 5 === 0, body: `n${i}`, files: [], created_by: "viewerB", created_at: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z` });
  const p1 = (await call("viewerB", "get", { requestId: r.id })).messages;
  const p2 = await call("viewerB", "messages", { requestId: r.id, cursor: p1.nextCursor });
  assert.equal(p1.items.length, 50);
  assert.deepEqual([p1.items.at(-1).body, p1.items[0].created_at < p1.items.at(-1).created_at], ["Details about: Long one", true], "oldest first inside a page, the newest page first");
  assert.equal(p2.items.length, 47);
  assert.equal(p2.nextCursor, null);
  assert.equal(new Set([...p1.items, ...p2.items].map((m) => m.id)).size, 97);
  assert.ok(![...p1.items, ...p2.items].some((m) => m.kind === "note"));
  for (let i = 0; i < 30; i++) put(`SupportRequest/x${i}`, { created_by: "viewerB", topic: "other", subject: `Old ${i}`, status: "solved", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" });
  const a = await call("viewerB", "list");
  const b = await call("viewerB", "list", { cursor: a.nextCursor });
  assert.deepEqual([a.items.length, b.items.length, b.nextCursor], [20, 11, null]);
  assert.equal(a.items[0].subject, "Long one");
  assert.equal(new Set([...a.items, ...b.items].map((i) => i.id)).size, 31);
  assert.equal((await call("viewerB", "list", { cursor: "garbage" })).items.length, 20);
});

// ------------------------------------------------------------------ screenshots ----

test("screenshots are private: no link, opened by their sender and the team only, real small images, deleted when sending fails", async () => {
  const r = await send("staffA", "See the picture", { accountId: "subA", screenshots: [shot, shot] });
  assert.equal(objects.size, 2);
  const [p, o] = [...objects.entries()][0];
  assert.match(p, new RegExp(`^support/subA/${r.id}/[0-9a-f-]+\\.png$`));
  assert.deepEqual([o.opts.contentType, JSON.stringify(o.opts).includes("firebaseStorageDownloadTokens")], ["image/png", false]);
  const thread = await call("staffA", "get", { requestId: r.id });
  const m = thread.messages.items[0];
  assert.deepEqual([m.files.length, m.files[0].width, m.files[0].height, m.files[0].type], [2, 512, 256, "image/png"]);
  assert.ok(!/support\/subA|https?:|"path"|"url"/.test(JSON.stringify(thread)), "neither a path nor a link leaves the server");
  const f = await call("staffA", "file", { requestId: r.id, messageId: m.id, fileId: m.files[1].id });
  assert.deepEqual([f.type, f.data], ["image/png", shot.data]);
  assert.equal((await call("pa", "file", { requestId: r.id, messageId: m.id, fileId: m.files[0].id })).data, shot.data, "the team can open it");
  // a file of one request cannot be reached through another one
  const own = await send("adminA", "My own request");
  await refused(call("adminA", "file", { requestId: own.id, messageId: m.id, fileId: m.files[0].id }), "not-found");
  await refused(call("staffA", "file", { requestId: r.id, messageId: m.id, fileId: "nope" }), "not-found");

  const svg = { data: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>").toString("base64") };
  await refused(send("ownerA", "An svg", { screenshots: [svg] }), "invalid-argument", /PNG, JPG or WebP/);
  await refused(send("ownerA", "Too many", { screenshots: [shot, shot, shot, shot] }), "invalid-argument", /at most 3/);
  await refused(send("ownerA", "Too big", { screenshots: [{ data: Buffer.concat([PNG, Buffer.alloc(1_600_000)]).toString("base64") }] }), "invalid-argument", /under 1.5 MB/);
  put(`RateLimits/support_shots_viewerB_${today()}`, { count: 11 });
  await refused(send("viewerB", "Over the day's pictures", { screenshots: [shot, shot] }), "resource-exhausted", /screenshots a day/);
  nextMinute();
  const reply = await call("staffA", "reply", { requestId: r.id, message: "And this one", screenshots: [shot] });
  assert.equal(reply.message.files.length, 1);
  assert.equal(objects.size, 3);
  await refused(call("staffA", "create", { topic: "bug", subject: "See the picture", message: "Details about: See the picture", screenshots: [shot] }), "already-exists");
  assert.equal(objects.size, 3, "a refused message leaves no file behind");
  saveFails = true;
  await refused(send("adminA", "Storage is down", { screenshots: [shot] }), "unavailable", /without it/);
  assert.equal(all("SupportRequest").filter((x) => x.subject === "Storage is down").length, 0);
});

// ------------------------------------------------------------------ contact card ----

test("config: only what is set up and safe; the agency's address for people of its sub-accounts", async () => {
  assert.deepEqual(await call("viewerB", "config", { accountId: "subB" }), { agency: null, nirantar: null, unread: 0 });
  put("SystemSettings/platform_config", { maintenanceMode: false, twilioAuthToken: "secret", support_contact: { email: " care@nirantar.test ", phone: "+91 98765 43210", whatsapp: "+91 98765-43210", help_url: "https://help.nirantar.test/", hours: "Mon-Fri 10:00-18:00 IST" } });
  const staff = await call("staffA", "config", { accountId: "subA" });
  assert.deepEqual(staff, {
    agency: { name: "Bright Agency", email: "help@bright.test" },
    nirantar: { email: "care@nirantar.test", phone: "+91 98765 43210", whatsapp: "919876543210", help_url: "https://help.nirantar.test/", hours: "Mon-Fri 10:00-18:00 IST" }, unread: 0,
  });
  assert.equal((await call("staffA", "config", { accountId: "subB" })).agency.email, "help@bright.test", "a sub-account they cannot open tells them nothing: their own agency's");
  assert.equal((await call("viewerB", "config", { accountId: "subA" })).agency, null);
  for (const uid of ["ownerA", "pa"]) assert.equal((await call(uid, "config", { accountId: "subA" })).agency, null, "agency owners are their agency's support");
  put("SystemSettings/platform_config", { support_contact: { email: "javascript:alert(1)", phone: "call me", whatsapp: "123", help_url: "http://insecure.test", hours: "Always" } });
  assert.equal((await call("staffA", "config")).nirantar, null);
  put("SystemSettings/platform_config", { support_contact: { help_url: "javascript:alert(1)", email: "ok@nirantar.test" } });
  assert.deepEqual((await call("staffA", "config")).nirantar, { email: "ok@nirantar.test", phone: "", whatsapp: "", help_url: "", hours: "" });
});

// ------------------------------------------------------------------ notifications and e-mail ----

test("the requester hears about answers and status changes, through a link without an account id", async () => {
  const r = await send("staffA", "Round robin is wrong", { accountId: "subA" });
  await call("pa", "admin_reply", { requestId: r.id, message: "Which   calendar?\nPlease tell us." });
  const answer = bell("staffA")[0];
  assert.deepEqual([answer.type, answer.title, answer.body, answer.link, answer.sub_account_id], ["support_reply", "Nirantar support replied: Round robin is wrong", "Which calendar? Please tell us.", `/support/${r.id}`, "subA"]);
  await call("pa", "admin_reply", { requestId: r.id, message: "Never mind, found it." });
  assert.deepEqual(bell("staffA").map((n) => n.body), ["Never mind, found it."], "a second answer replaces the entry");
  const u = await call("pa", "admin_update", { requestId: r.id, changes: { status: "solved" } });
  assert.equal(u.notified, 1);
  assert.deepEqual(bell("staffA").filter((n) => n.type === "support_status").map((n) => [n.title, n.body]), [['Your support request is now "Solved"', "Round robin is wrong"]]);
  assert.equal((await call("staffA", "list")).unread, 1);
  assert.equal((await call("pa", "admin_update", { requestId: r.id, changes: { priority: "low" } })).notified, 0, "priority tells nobody");
  const own = await send("pa", "An admin's own request");
  await call("pa", "admin_reply", { requestId: own.id, message: "Talking to myself" });
  assert.equal(bell("pa").filter((n) => n.type === "support_reply").length, 0);
});

test("platform admins get one entry an hour for new requests and replies, however many come in", async () => {
  const r = await send("staffA", "First of the hour", { topic: "billing" });
  assert.deepEqual([bell("pa").length, bell("pa2").length, bell("pa")[0].title, bell("pa")[0].body, bell("pa")[0].link], [1, 1, "New support request", "Billing: First of the hour", `/platform/support?r=${r.id}`]);
  const at = bell("pa")[0].created_at;
  for (const n of all("Notification")) put(`Notification/${n.id}`, { ...get(`Notification/${n.id}`), read: true });
  await send("adminA", "Second of the hour");
  await call("staffA", "reply", { requestId: r.id, message: "And one more thing" });
  assert.equal(bell("pa").length, 1);
  assert.deepEqual([bell("pa")[0].title, bell("pa")[0].read, bell("pa")[0].created_at, bell("pa")[0].link], ["3 new support messages", false, at, "/platform/support"]);
  assert.ok(!JSON.stringify(bell("pa")).includes("of the hour"), "the raised entry names no request");
  await send("pa", "An admin's own request");
  assert.equal(bell("pa")[0].title, "3 new support messages", "nobody is told about their own");
  assert.equal(bell("pa2")[0].title, "4 new support messages");
  for (const uid of ["staffA", "adminA", "ownerA"]) assert.equal(bell(uid).length, 0);
});

test("e-mail to the support address: only for new requests, only when one is set and the platform can send; a failure blocks nothing", async () => {
  await send("staffA", "No address yet");
  put("SystemSettings/platform_config", { support_contact: { email: "care@nirantar.test" } });
  await send("adminA", "No sender yet");
  assert.equal(mail.sent.length, 0);
  mail.settings = { provider: "sendgrid", api_key: "x" };
  const r = await send("ownerA", "<img src=x onerror=alert(1)>", { message: "Line one\n<b>bold</b> & more", screenshots: [shot] });
  assert.equal(mail.sent.length, 2);
  const copy = mail.sent.find((x) => x.to === "ownerA@login.test");
  assert.deepEqual([copy.platformSender, copy.category, copy.replyTo, copy.subject], [true, "support", "care@nirantar.test", `[Support ${M.refOf(r.id)}] We got your request: <img src=x onerror=alert(1)>`]);
  assert.ok(copy.text.includes(`/support/${r.id}`) && copy.text.includes("<b>bold</b>") && !/<img|<b>/.test(copy.html));
  const m = mail.sent.find((x) => x.to === "care@nirantar.test");
  assert.deepEqual([m.to, m.platformSender, m.disableTracking, m.replyTo, m.subject], ["care@nirantar.test", true, true, "ownerA@login.test", `[Support ${M.refOf(r.id)}] <img src=x onerror=alert(1)>`]);
  assert.ok(m.text.includes("Olive Owner, ownerA@login.test (Bright Agency) sent a support request.") && m.text.includes("<b>bold</b>") && m.text.includes("1 screenshot"));
  assert.ok(m.text.includes(`/platform/support?r=${r.id}`));
  assert.ok(!/<img|<b>/.test(m.html) && m.html.includes("&lt;b&gt;bold&lt;/b&gt; &amp; more"), "what people wrote is never markup");
  await call("ownerA", "reply", { requestId: r.id, message: "More" });
  put("Users/ownerA", { ...get("Users/ownerA"), email: "ownerA@login.test" });
  const answer = "Thanks.\n\nThe second paragraph of a long answer.";
  await call("pa", "admin_reply", { requestId: r.id, message: answer });
  await call("pa", "admin_reply", { requestId: r.id, message: "One more thing" });
  assert.equal(mail.sent.length, 2);
  // The answers go out through the notification emails: one each, whole, from the platform.
  const queued = all("NotificationEmail").filter((q) => q.type === "support_reply");
  assert.deepEqual(queued.map((q) => [q.user_id, q.sub_account_id, q.text]).sort(), [["ownerA", null, "One more thing"], ["ownerA", null, answer]].sort());
  mail.error = new Error("SendGrid is down");
  assert.equal((await send("viewerB", "Still arrives")).status, "open");
});

// ------------------------------------------------------------------ the team's inbox ----

test("inbox: tabs, counts, filters, search by subject and requester, requester details", async () => {
  const a = await send("staffA", "Calendar sync is late", { accountId: "subA", topic: "bug" });
  await settle();
  const b = await send("viewerB", "Invoice question", { accountId: "subB", topic: "billing" });
  await settle();
  const c = await send("ownerA", "Please add a user", { topic: "access" });
  await call("pa", "admin_reply", { requestId: b.id, message: "Here it is." });
  await call("pa", "admin_update", { requestId: c.id, changes: { status: "solved", assignee: "pa2", priority: "high" } });
  const ids = async (d) => (await call("pa", "admin_list", d)).items.map((i) => i.subject).sort();
  assert.equal((await ids({})).length, 3);
  assert.deepEqual(await ids({ status: "open" }), ["Calendar sync is late"]);
  assert.deepEqual(await ids({ status: "answered" }), ["Invoice question"]);
  assert.deepEqual(await ids({ topic: "access" }), ["Please add a user"]);
  assert.deepEqual(await ids({ assignee: "pa2" }), ["Please add a user"]);
  assert.deepEqual(await ids({ assignee: "none" }), ["Calendar sync is late", "Invoice question"]);
  assert.deepEqual(await ids({ assignee: "none", status: "open", topic: "billing" }), []);
  assert.deepEqual(await ids({ search: "calendar" }), ["Calendar sync is late"]);
  assert.deepEqual(await ids({ search: "vera" }), ["Invoice question"], "by name");
  assert.deepEqual(await ids({ search: "staffA@login.test" }), ["Calendar sync is late"], "by e-mail");
  assert.deepEqual(await ids({ search: "acme" }), ["Calendar sync is late"], "by sub-account");
  assert.deepEqual(await ids({ search: "bright" }), ["Calendar sync is late", "Please add a user"], "by agency");
  assert.deepEqual(await ids({ search: "bright", status: "solved" }), ["Please add a user"]);
  assert.deepEqual(await ids({ search: "nothing like it" }), []);
  assert.deepEqual(await call("pa", "admin_counts"), { statuses: { open: 1, answered: 1, solved: 1 }, all: 3 });
  assert.deepEqual((await call("pa", "admin_people")).people, [{ uid: "pa", name: "Sagar Platform" }, { uid: "pa2", name: "Second Admin" }]);
  const full = (await call("pa", "admin_get", { requestId: a.id })).request;
  assert.deepEqual([full.requester, full.agency_name, full.sub_account_name, full.sub_account_id, full.browser], [{ name: "Sita Staff", email: "staffA@login.test", role: "staff", status: "active" }, "Bright Agency", "Acme Dental", "subA", "Chrome 131 on Windows"]);
  const p1 = await call("pa", "admin_list", { limit: 2 });
  const p2 = await call("pa", "admin_list", { limit: 2, cursor: p1.nextCursor });
  assert.deepEqual([p1.items.length, p2.items.length, p2.nextCursor], [2, 1, null]);
  assert.equal(new Set([...p1.items, ...p2.items].map((i) => i.id)).size, 3);
  const s1 = await call("pa", "admin_list", { search: "login", limit: 2 });
  assert.deepEqual([s1.items.length, (await call("pa", "admin_list", { search: "login", limit: 2, cursor: s1.nextCursor })).items.length], [2, 1]);
});

test("inbox: every change is validated and audited, without what people wrote", async () => {
  const r = await send("staffA", "A secret subject", { accountId: "subA" });
  await refused(call("pa", "admin_update", { requestId: r.id, changes: { status: "closed" } }), "invalid-argument");
  await refused(call("pa", "admin_update", { requestId: r.id, changes: { priority: "asap" } }), "invalid-argument");
  await refused(call("pa", "admin_update", { requestId: r.id, changes: { assignee: "staffA" } }), "invalid-argument", /platform admin/);
  await refused(call("pa", "admin_update", { requestId: r.id, changes: {} }), "invalid-argument", /nothing to change/);
  await refused(call("pa", "admin_update", { requestId: "gone", changes: { priority: "low" } }), "not-found");
  const u = await call("pa", "admin_update", { requestId: r.id, changes: { priority: "urgent", assignee: "pa2", created_by: "pa", subject: "changed" } });
  assert.deepEqual([u.request.priority, u.request.assignee, u.request.assignee_name, u.request.subject, get(`SupportRequest/${r.id}`).created_by], ["urgent", "pa2", "Second Admin", "A secret subject", "staffA"]);
  await call("pa", "admin_update", { requestId: r.id, changes: { priority: "urgent" } });
  assert.equal(audits().length, 1, "no change, no entry");
  await call("pa", "admin_update", { requestId: r.id, changes: { status: "solved" } });
  await call("pa", "admin_update", { requestId: r.id, changes: { status: "open", assignee: "" } });
  await call("pa", "admin_reply", { requestId: r.id, message: "a secret answer" });
  await call("pa", "admin_note", { requestId: r.id, body: "a secret note" });
  const out = await call("pa", "admin_export", { status: "answered" });
  assert.deepEqual([out.items.length, out.truncated, out.items[0].requester.email], [1, false, "staffA@login.test"]);
  assert.ok(!JSON.stringify(out).includes("a secret answer") && !JSON.stringify(out).includes("a secret note"), "no message text in the export");
  assert.deepEqual(audits().map((a) => a.action).sort(), ["support.exported", "support.note_added", "support.replied", "support.status_changed", "support.status_changed", "support.updated"]);
  const text = JSON.stringify(audits());
  for (const secret of ["secret", "Sita", "login.test", "Acme"]) assert.ok(!text.includes(secret), `"${secret}" in the audit log`);
  assert.deepEqual([audits()[0].agency_id, audits()[0].module, audits()[0].document_name], ["platform", "settings", `Request ${M.refOf(r.id)}`]);
  assert.deepEqual(audits().find((a) => a.action === "support.status_changed").changes, [{ field: "status", label: "Status", before: "Open", after: "Solved" }]);
});

// ------------------------------------------------------------------ data rights ----

test("a deleted login: their requests go with every message, note, screenshot and bell entry; a team member's answers stay without a name", async () => {
  const r = await send("staffA", "Delete me", { accountId: "subA", screenshots: [shot] });
  await call("staffA", "reply", { requestId: r.id, message: "Second message", screenshots: [shot] });
  await call("pa", "admin_note", { requestId: r.id, body: "About Sita" });
  await call("pa", "admin_reply", { requestId: r.id, message: "Hello Sita" });
  const other = await send("adminA", "Somebody else's");
  await call("pa", "admin_reply", { requestId: other.id, message: "Stays" });
  await call("pa", "admin_update", { requestId: other.id, changes: { assignee: "pa" } });
  const out = await eraseUserFromSupport(mem, "staffA", { removeFile: async (p) => objects.delete(p) });
  assert.deepEqual(out, { requests: 1, messages: 4, made_anonymous: 0 });
  assert.equal(objects.size, 0);
  const left = JSON.stringify([...all("SupportRequest"), ...all("SupportMessage"), ...all("Notification")]);
  for (const s of ["staffA", "Sita", "Delete me", "Second message", r.id]) assert.ok(!left.includes(s), `"${s}" is still there`);
  assert.equal((await call("adminA", "get", { requestId: other.id })).messages.items.length, 2, "nobody else's is touched");
  assert.deepEqual(await eraseUserFromSupport(mem, "staffA"), { requests: 0, messages: 0, made_anonymous: 0 });

  assert.deepEqual(await eraseUserFromSupport(mem, "pa"), { requests: 0, messages: 0, made_anonymous: 1 });
  const team = (await call("adminA", "get", { requestId: other.id })).messages.items[1];
  assert.deepEqual([team.body, team.author, team.team], ["Stays", "Nirantar support", true]);
  assert.deepEqual([get(`SupportRequest/${other.id}`).assignee, get(`SupportRequest/${other.id}`).assignee_name], [null, null]);
  assert.deepEqual(await eraseUserFromSupport(mem, ""), { requests: 0, messages: 0, made_anonymous: 0 });

  const again = await send("staffA", "Once more", { screenshots: [shot] });
  await assert.rejects(eraseUserFromSupport(mem, "staffA", { removeFile: async () => { throw new Error("storage down"); } }));
  assert.ok(mem.store.has(`SupportRequest/${again.id}`), "a screenshot that cannot be deleted stops it, and the next run finds the request again");
  assert.equal((await eraseUserFromSupport(mem, "staffA", { removeFile: async (p) => objects.delete(p) })).requests, 1);
});

test("a purged sub-account takes the requests sent from it, their threads and their screenshot folder; a purged agency those of its people", async () => {
  for (const c of ["SupportRequest", "SupportMessage"]) assert.ok(TENANT_COLLECTIONS.includes(c), c);
  const r = await send("staffA", "From the sub-account", { accountId: "subA", screenshots: [shot] });
  await call("pa", "admin_note", { requestId: r.id, body: "note" });
  await call("pa", "admin_reply", { requestId: r.id, message: "answer" });
  const o = await send("ownerA", "From the agency view", { screenshots: [shot] });
  const v = await send("viewerB", "Another agency");
  assert.ok([...objects.keys()].some((p) => p.startsWith(`support/~/${o.id}/`)));
  const purged = [];
  const lc = createLifecycle({ db: mem, purgeRecordingMedia: null, purgeFiles: async (p) => { purged.push(p); for (const k of [...objects.keys()]) if (k.startsWith(p)) objects.delete(k); } });
  await lc.purgeSubAccount("subA");
  assert.ok(purged.includes("support/subA/"));
  assert.deepEqual(all("SupportRequest").map((x) => x.id).sort(), [o.id, v.id].sort());
  assert.ok(!all("SupportMessage").some((m) => m.request_id === r.id));
  await lc.purgeAgency("agencyA");
  assert.deepEqual(all("SupportRequest").map((x) => x.id), [v.id]);
  assert.equal(objects.size, 0);
});
