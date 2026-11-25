// Suggestions board (product ideas from every company) and the development team's console, through the real `ideas`
// callable on an in-memory Firestore: who may do what, one vote per person, limits, privacy, search, merge, notifications,
// older documents, data rights.
// Run with: cd functions && node --test test/suggestions.test.js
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
const bucket = {
  name: "test-bucket",
  file: (p) => ({
    save: async (data, opts) => { objects.set(p, { data, opts }); },
    delete: async () => { objects.delete(p); },
  }),
};
stubMod("src/lib/admin", { admin: { auth: () => ({}), storage: () => ({ bucket: () => bucket }) }, db });

const M = require("../src/agency/suggestionModel");
const { createIdeasService } = require("../src/agency/ideas");
const { eraseUserFromIdeas } = require("../src/agency/ideasErasure");

/** A fresh copy of the callable (it remembers for ten minutes that the old documents were upgraded). */
function freshCallable() {
  for (const m of ["../src/agency/ideasApi", "../src/agency/ideas", "../src/agency/ideasTeam"]) delete require.cache[require.resolve(m)];
  return require("../src/agency/ideasApi").handleIdeas;
}
let handle;
const call = (uid, action, data = {}) => handle({ auth: uid ? { uid, token: { email: `${uid}@secret.test` } } : null, data: { action, ...data } });
const put = (key, d) => mem.store.set(key, JSON.parse(JSON.stringify(d)));
const get = (key) => mem.store.get(key);
const refused = (p, code, re) => assert.rejects(p, (e) => (e.code === code && (!re || re.test(e.message))) || assert.fail(`${e.code}: ${e.message}`));
const bell = (uid) => [...mem.store.entries()].filter(([k, v]) => k.startsWith("Notification/") && v.user_id === uid).map(([, v]) => v);
const post = async (uid, title, extra = {}) => (await call(uid, "create", { title, ...extra })).idea;
const titles = (r) => r.items.map((i) => i.title);
/** A minute later: the per-minute counters start again, the per-day ones (…_2026-11-25) stay. */
const nextMinute = () => { for (const k of [...mem.store.keys()]) if (k.startsWith("RateLimits/") && !/_\d{4}-\d\d-\d\d$/.test(k)) mem.store.delete(k); };

test.beforeEach(() => {
  mem = makeDb();
  objects.clear();
  handle = freshCallable();
  put("Users/pa", { role: "platform_admin", status: "active", full_name: "Sagar Platform", email: "pa@secret.test" });
  put("Users/pa2", { role: "platformAdmin", status: "active", full_name: "Second Admin", email: "pa2@secret.test" });
  put("Users/ownerA", { role: "agency_owner", status: "active", agency_id: "agencyA", full_name: "Olive Owner", email: "olive@agency-a.test" });
  put("Users/adminA", { role: "sub_account_admin", status: "active", agency_id: "agencyA", assigned_subaccounts: ["subA"], full_name: "Anil Admin", email: "anil@agency-a.test" });
  put("Users/staffA", { role: "staff", status: "active", agency_id: "agencyA", assigned_subaccounts: ["subA"], first_name: "Sita", last_name: "Staff", email: "sita@agency-a.test" });
  put("Users/viewerB", { role: "viewer", status: "active", agency_id: "agencyB", assigned_subaccounts: ["subB"], display_name: "vera@agency-b.test", email: "vera@agency-b.test" });
  put("Users/phoneName", { role: "staff", status: "active", agency_id: "agencyB", assigned_subaccounts: ["subB"], display_name: "+91 98765 43210" });
  put("Users/suspended", { role: "staff", status: "suspended", agency_id: "agencyA", assigned_subaccounts: ["subA"] });
  put("Users/pending", { role: "staff", status: "pending", agency_id: "agencyA", assigned_subaccounts: ["subA"] });
  put("Users/disabled", { role: "staff", status: "active", agency_id: "agencyA", assigned_subaccounts: ["subA"], subaccount_access: { subA: { role: "staff", status: "suspended" } } });
  put("Users/loner", { role: "staff", status: "active", agency_id: null, assigned_subaccounts: [] });
});

// ------------------------------------------------------------------ who may do what ----

test("everyone who works in the CRM can post, vote and comment; suspended, pending, disabled and unattached people cannot", async () => {
  for (const uid of ["adminA", "staffA", "viewerB", "ownerA", "pa"]) {
    const idea = await post(uid, `Suggestion number from ${uid} please`);
    assert.equal(idea.votes, 1, "the author's own vote counts");
    assert.equal(idea.status, "new");
    await call(uid, "comment", { ideaId: idea.id, body: "Some context." });
  }
  for (const uid of ["suspended", "pending", "disabled", "loner"]) {
    for (const action of ["list", "create", "vote", "comment"]) await refused(call(uid, action, { title: "Anything at all", ideaId: "x", body: "x" }), "permission-denied");
  }
  await refused(call(null, "list"), "unauthenticated");
  await refused(call("staffA", "nope"), "invalid-argument", /Unknown ideas action/);
  await refused(call("staffA", "constructor"), "invalid-argument");
});

test("only platform admins reach the team's actions", async () => {
  const idea = await post("staffA", "Bulk edit opportunities");
  for (const action of ["admin_list", "admin_get", "admin_counts", "admin_people", "admin_update", "set_status", "admin_reply", "admin_note", "admin_delete_note", "admin_merge", "admin_delete", "admin_restore", "admin_export"]) {
    for (const uid of ["ownerA", "adminA", "staffA", "viewerB"]) {
      await refused(call(uid, action, { ideaId: idea.id, intoId: idea.id, changes: { status: "planned" }, status: "planned", body: "x" }), "permission-denied", /platform admins/);
    }
  }
  assert.equal((await call("pa", "admin_update", { ideaId: idea.id, changes: { status: "planned" } })).idea.status, "planned");
  assert.equal((await call("pa2", "set_status", { ideaId: idea.id, status: "done" })).idea.status, "released", "the previous site build's status names still work");
});

test("authors edit and delete their own posts while New / Under review, nobody else's", async () => {
  const idea = await post("staffA", "Export invoices as PDF", { tags: ["invoices"] });
  await refused(call("adminA", "update", { ideaId: idea.id, title: "Taken over by me" }), "permission-denied", /your own/);
  await refused(call("adminA", "delete", { ideaId: idea.id }), "permission-denied", /your own/);
  const edited = (await call("staffA", "update", { ideaId: idea.id, title: "Export invoices as PDF and Excel", body: "Monthly.", tags: ["invoices", "excel"], category: "payments" })).idea;
  assert.deepEqual([edited.title, edited.category, edited.tags, edited.can_edit], ["Export invoices as PDF and Excel", "payments", ["invoices", "excel"], true]);
  assert.deepEqual([get("IdeaTag/invoices").count, get("IdeaTag/excel").count], [1, 1]);
  await call("pa", "admin_update", { ideaId: idea.id, changes: { status: "in_progress" } });
  await refused(call("staffA", "update", { ideaId: idea.id, title: "Something else entirely" }), "failed-precondition", /no longer be edited/);
  await refused(call("staffA", "delete", { ideaId: idea.id }), "failed-precondition", /no longer be deleted/);
  await call("pa", "admin_update", { ideaId: idea.id, changes: { status: "under_review" } });
  await call("staffA", "delete", { ideaId: idea.id });
  assert.equal(get(`Idea/${idea.id}`).board, "deleted", "soft delete: the document stays");
  assert.deepEqual([get("IdeaTag/invoices").count, get("IdeaTag/excel").count], [0, 0]);
  assert.deepEqual((await call("adminA", "list")).items, []);
  await refused(call("adminA", "get", { ideaId: idea.id }), "not-found");
  await refused(call("adminA", "vote", { ideaId: idea.id }), "not-found");
  assert.deepEqual((await call("staffA", "list", { scope: "mine" })).items, []);
});

// ------------------------------------------------------------------ votes ----

test("one vote per person, however often and however many at once", async () => {
  const idea = await post("staffA", "WhatsApp catalogue messages");
  assert.equal((await call("adminA", "vote", { ideaId: idea.id })).idea.votes, 2);
  assert.equal((await call("adminA", "vote", { ideaId: idea.id })).idea.votes, 2);
  await Promise.all([call("ownerA", "vote", { ideaId: idea.id }), call("ownerA", "vote", { ideaId: idea.id }), call("viewerB", "vote", { ideaId: idea.id })]);
  assert.equal(get(`Idea/${idea.id}`).votes, 4);
  assert.equal(mem.ids("IdeaVote").length, 4);
  assert.equal((await call("adminA", "unvote", { ideaId: idea.id })).idea.votes, 3);
  assert.equal((await call("adminA", "unvote", { ideaId: idea.id })).idea.votes, 3);
  const mine = (await call("adminA", "list")).items[0];
  assert.deepEqual([mine.voted, mine.following, mine.mine], [false, false, false]);
  assert.equal((await call("staffA", "list")).items[0].voted, true);
  assert.deepEqual(titles(await call("ownerA", "list", { scope: "voted" })), ["WhatsApp catalogue messages"]);
  assert.deepEqual(titles(await call("adminA", "list", { scope: "voted" })), []);
});

// ------------------------------------------------------------------ limits and spam ----

test("rate limits: posts per minute and per day, comments per minute", async () => {
  for (let i = 0; i < 3; i++) await post("staffA", `A genuinely different idea ${["one", "two", "three"][i]}`);
  await refused(post("staffA", "A fourth idea within the minute"), "resource-exhausted", /Wait a minute/);
  const day = new Date().toISOString().slice(0, 10);
  put(`RateLimits/ideas_create_adminA_${day}`, { count: 10 });
  await refused(post("adminA", "The eleventh idea of the day"), "resource-exhausted", /10 suggestions a day/);
  const idea = await post("ownerA", "Round robin for calendars");
  for (let i = 0; i < 6; i++) await call("viewerB", "comment", { ideaId: idea.id, body: `Comment number ${i}` });
  await refused(call("viewerB", "comment", { ideaId: idea.id, body: "One too many" }), "resource-exhausted");
});

test("the same title by the same person is refused with a pointer to the first post; others may post it", async () => {
  const first = await post("staffA", "Dark mode for e-mails!");
  await assert.rejects(call("staffA", "create", { title: "  dark MODE for e-mails " }), (e) => e.code === "already-exists" && e.details.ideaId === first.id);
  await post("adminA", "Dark mode for e-mails");
  assert.equal(mem.ids("Idea").length, 2);
});

test("length limits, links, junk and markup", async () => {
  await refused(post("staffA", "abc"), "invalid-argument", /at least 6/);
  await refused(post("staffA", "x".repeat(60) + " y".repeat(60)), "invalid-argument");
  await refused(post("staffA", "Nice title here", { body: "b ".repeat(3000) }), "invalid-argument", /at most 4000/);
  nextMinute();
  await refused(post("staffA", "Nice title here", { body: "http://a.test http://b.test http://c.test http://d.test" }), "invalid-argument", /links/);
  await refused(post("staffA", "aaaaaaaaaaaaaaaaaaaa"), "invalid-argument", /same character/);
  nextMinute();
  await refused(post("staffA", "See https://spam.test now"), "invalid-argument", /not in the title/);
  await refused(post("staffA", "Too many tags", { tags: ["aa", "bb", "cc", "dd", "ee", "ff"] }), "invalid-argument", /at most 5/);
  const idea = await post("adminA", "<b>Bold</b> & ‮funny\u0007 title", { body: "<script>alert(1)</script>" });
  assert.equal(idea.title, "<b>Bold</b> & funny title", "stored as plain text (the page renders it as text), control characters out");
  assert.equal(idea.body, "<script>alert(1)</script>");
});

// ------------------------------------------------------------------ privacy ----

test("nobody's e-mail, uid, agency or sub-account ever leaves the callable", async () => {
  put("SubAccount/subA", { name: "Secret Client Ltd", agency_id: "agencyA" });
  put("Agency/agencyA", { name: "Bright Agency" });
  const idea = await post("staffA", "Show call notes next to the deal", { body: "Ask sita@agency-a.test or +91 98765 43210.", path: "/account/subA/opportunities/deal9?tab=notes", version: "20261125-1010-abc123" });
  await post("viewerB", "Let viewers leave comments", { path: "/account/subB/contacts" });
  await post("phoneName", "Phone names are hidden too");
  await call("viewerB", "comment", { ideaId: idea.id, body: "Same here, write to vera@agency-b.test" });
  await call("adminA", "vote", { ideaId: idea.id });
  await call("pa", "admin_update", { ideaId: idea.id, changes: { priority: "high", assignee: "Sagar", status: "planned" } });
  await call("pa", "admin_note", { ideaId: idea.id, body: "internal-only thought" });
  const doc = get(`Idea/${idea.id}`);
  assert.equal(doc.page_path, "/account/:id/opportunities/:id", "the page path without account or record ids");
  assert.equal(doc.app_version, "20261125-1010-abc123");
  assert.ok(!("created_by_agency_id" in doc));

  const seen = [];
  for (const uid of ["viewerB", "ownerA", "staffA", "pa"]) {
    seen.push(await call(uid, "list"), await call(uid, "get", { ideaId: idea.id }), await call(uid, "comments", { ideaId: idea.id }));
    seen.push(await call(uid, "list", { search: "call notes" }), await call(uid, "similar", { title: "call notes deal" }), await call(uid, "popular_tags"));
  }
  const teamSaw = [await call("pa", "admin_list"), await call("pa", "admin_get", { ideaId: idea.id }), await call("pa", "admin_export"), await call("pa", "admin_people")];
  for (const text of [JSON.stringify(seen), JSON.stringify(teamSaw)]) {
    for (const secret of ["@", "98765", "agencyA", "agencyB", "subA", "subB", "Secret Client", "Bright Agency", "staffA", "viewerB", "adminA", "deal9"]) {
      assert.ok(!text.includes(secret), `"${secret}" leaked`);
    }
  }
  const users = JSON.stringify(seen);
  for (const internal of ["internal-only", "page_path", "app_version", "priority", "assignee", "created_by", "keywords", "trend"]) assert.ok(!users.includes(internal), `${internal} is for the team only`);
  const list = (await call("ownerA", "list")).items;
  assert.deepEqual(Object.fromEntries(list.map((i) => [i.title, i.author])), {
    "Show call notes next to the deal": "Sita Staff", "Let viewers leave comments": "A user", "Phone names are hidden too": "A user",
  });
  const detail = await call("ownerA", "get", { ideaId: idea.id });
  assert.equal(detail.idea.body, "Ask [email removed] or [number removed].");
  assert.equal(detail.comments.items[0].body, "Same here, write to [email removed]");
});

test("hidden posts: only their author still sees them; deleted ones nobody", async () => {
  const idea = await post("staffA", "Buy cheap watches today", { tags: ["watches"] });
  await call("pa", "admin_update", { ideaId: idea.id, changes: { hidden: true, hiddenReason: "Spam" } });
  assert.deepEqual((await call("adminA", "list")).items, []);
  assert.deepEqual((await call("adminA", "list", { search: "watches" })).items, []);
  assert.deepEqual((await call("adminA", "similar", { title: "cheap watches" })).items, []);
  assert.deepEqual((await call("adminA", "popular_tags")).tags, []);
  await refused(call("adminA", "get", { ideaId: idea.id }), "not-found");
  await refused(call("adminA", "comments", { ideaId: idea.id }), "not-found");
  await refused(call("adminA", "comment", { ideaId: idea.id, body: "hello there" }), "not-found");
  const mine = (await call("staffA", "list", { scope: "mine" })).items;
  assert.deepEqual([mine.length, mine[0].hidden, mine[0].can_edit], [1, true, false]);
  assert.ok(!JSON.stringify(await call("staffA", "get", { ideaId: idea.id })).includes("Spam"), "the reason is the team's");
  await call("pa", "admin_update", { ideaId: idea.id, changes: { hidden: false } });
  assert.equal((await call("adminA", "list")).items.length, 1);
  assert.deepEqual((await call("adminA", "popular_tags")).tags, [{ tag: "watches", count: 1 }]);
});

// ------------------------------------------------------------------ search, filters, order, pages ----

const seedIdea = (id, d) => {
  const title = d.title;
  const tags = d.tags || [];
  const body = d.body || "";
  put(`Idea/${id}`, {
    schema: 2, board: "live", status: "new", category: "other", votes: 1, comment_count: 0, pinned: false, trend: M.addHeat(null, Date.parse(d.created_at || "2026-11-01")),
    created_by: "someone", created_by_name: "Someone", created_at: "2026-11-01T00:00:00.000Z", updated_at: d.created_at || "2026-11-01T00:00:00.000Z",
    title_key: M.titleKey(title), keywords: M.keywordsFor({ title, tags, body }), tags, body, ...d,
  });
};

test("search: word prefixes over title, keywords and description; best match first; filters and other orders", async () => {
  seedIdea("title", { title: "Calendar sync with Outlook", votes: 2, created_at: "2026-11-02T00:00:00.000Z" });
  seedIdea("tag", { title: "Two-way sync", tags: ["outlook", "calendar"], votes: 1, category: "calendars", created_at: "2026-11-05T00:00:00.000Z" });
  seedIdea("body", { title: "Better meetings", body: "We need our Outlook calendars in here.", votes: 300, status: "planned", created_at: "2026-11-03T00:00:00.000Z" });
  seedIdea("partial", { title: "Outlook signature", votes: 5000, created_at: "2026-11-04T00:00:00.000Z" });
  seedIdea("other", { title: "Dark mode", votes: 9000 });
  const ids = async (d) => (await call("staffA", "list", d)).items.map((i) => i.id);
  assert.deepEqual(await ids({ search: "outlook calendar" }), ["title", "tag", "body", "partial"], "more words matched, and in the title, beats votes");
  assert.deepEqual(await ids({ search: "calendars" }), ["title", "tag", "body"], "plural finds singular");
  assert.deepEqual(await ids({ search: "outl" }), ["partial", "title", "tag", "body"], "a word being typed");
  assert.deepEqual(await ids({ search: "outlook calendar", sort: "new" }), ["tag", "partial", "body", "title"]);
  assert.deepEqual(await ids({ search: "outlook", status: "planned" }), ["body"]);
  assert.deepEqual(await ids({ search: "outlook", category: "calendars" }), ["tag"]);
  assert.deepEqual(await ids({ search: "zzz nothing" }), []);
  assert.deepEqual(await ids({ search: "the of and" }), []);
  assert.deepEqual(await ids({ tag: "Outlook" }), ["tag"], "a keyword filters by itself");
  assert.deepEqual(await ids({ sort: "top" }), ["other", "partial", "body", "title", "tag"]);
  assert.deepEqual(await ids({ sort: "new", limit: 2 }), ["tag", "partial"]);
  assert.deepEqual(await ids({ status: "planned" }), ["body"]);
  const p1 = await call("staffA", "list", { search: "outlook", limit: 3 });
  const p2 = await call("staffA", "list", { search: "outlook", limit: 3, cursor: p1.nextCursor });
  assert.deepEqual([p1.items.length, p2.items.length, p2.nextCursor], [3, 1, null]);
});

test("similar suggestions while typing: same subject, not the same filler words", async () => {
  seedIdea("sync", { title: "Calendar sync with Outlook", votes: 3 });
  seedIdea("noise", { title: "Please add an option to change the logo", votes: 99 });
  const ids = async (title, tags) => (await call("staffA", "similar", { title, tags })).items.map((i) => i.id);
  assert.deepEqual(await ids("Please add an option for Outlook calendars"), ["sync"]);
  assert.deepEqual(await ids("", ["outlook"]), ["sync"]);
  assert.deepEqual(await ids("Please add an option"), ["noise"], "only filler words: then they are all there is");
  assert.deepEqual(await ids("Invoice reminders by WhatsApp"), []);
  assert.deepEqual(await ids("ou"), []);
});

test("cursor paging never repeats or skips, for ties too", async () => {
  for (let i = 0; i < 57; i++) seedIdea(`i${String(i).padStart(2, "0")}`, { title: `Idea ${i}`, votes: i % 3, status: i % 2 ? "planned" : "new", created_at: `2026-11-${String(1 + (i % 9)).padStart(2, "0")}T00:00:00.000Z` });
  for (const q of [{ sort: "top" }, { sort: "new" }, { sort: "trending" }, { sort: "updated" }, { status: "planned", sort: "top" }, { category: "other", status: "new" }]) {
    const seen = [];
    let cursor = null;
    let pages = 0;
    do {
      const r = await call("staffA", "list", { ...q, limit: 20, cursor });
      seen.push(...r.items.map((i) => i.id));
      cursor = r.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    const expected = q.status ? mem.ids("Idea").filter((id) => get(`Idea/${id}`).status === q.status).length : 57;
    assert.equal(new Set(seen).size, seen.length, JSON.stringify(q));
    assert.equal(seen.length, expected, JSON.stringify(q));
  }
  assert.ok((await call("staffA", "list", { cursor: "garbage" })).items.length > 0, "a broken cursor starts from the top");
});

test("trending: this week's votes count more than last month's; unvoting takes them out again", async () => {
  let t = Date.UTC(2026, 9, 1);
  const svc = createIdeasService({ db: mem, now: () => t });
  const as = (uid) => ({ uid, isAdmin: false });
  const old = (await svc.create({ viewer: as("a"), data: { title: "An old favourite" } })).idea;
  for (let i = 0; i < 6; i++) await svc.vote({ viewer: as(`o${i}`), ideaId: old.id, up: true });
  t += 40 * 86400000;
  const fresh = (await svc.create({ viewer: as("b"), data: { title: "A fresh request" } })).idea;
  await svc.vote({ viewer: as("n1"), ideaId: fresh.id, up: true });
  assert.deepEqual((await svc.list({ viewer: as("x"), data: {} })).items.map((i) => i.id), [fresh.id, old.id]);
  assert.deepEqual((await svc.list({ viewer: as("x"), data: { sort: "top" } })).items.map((i) => i.id), [old.id, fresh.id]);
  for (let i = 0; i < 5; i++) await svc.vote({ viewer: as(`p${i}`), ideaId: old.id, up: true });
  assert.equal((await svc.list({ viewer: as("x"), data: {} })).items[0].id, old.id);
  for (let i = 0; i < 5; i++) await svc.vote({ viewer: as(`p${i}`), ideaId: old.id, up: false });
  assert.equal((await svc.list({ viewer: as("x"), data: {} })).items[0].id, fresh.id);
});

test("pinned posts head the plain board once; popular keywords have counts", async () => {
  const a = await post("staffA", "Round robin booking pages", { tags: ["Calendars", "booking"] });
  await post("adminA", "Recurring appointments", { tags: ["calendars"] });
  const c = await post("ownerA", "Invoice reminders", { tags: ["invoices"] });
  await call("pa", "admin_update", { ideaId: a.id, changes: { pinned: true } });
  const list = (await call("viewerB", "list")).items;
  assert.equal(list[0].id, a.id);
  assert.equal(list.filter((i) => i.id === a.id).length, 1);
  assert.deepEqual((await call("viewerB", "popular_tags")).tags, [{ tag: "calendars", count: 2 }, { tag: "booking", count: 1 }, { tag: "invoices", count: 1 }]);
  assert.deepEqual((await call("viewerB", "list", { tag: "calendars", sort: "new" })).items.length, 2);
  await call("pa", "admin_delete", { ideaId: c.id });
  assert.ok(!(await call("viewerB", "popular_tags")).tags.some((t) => t.tag === "invoices"));
});

// ------------------------------------------------------------------ comments ----

test("comments: pages, own deletion, team badge, deletion by the team is audited", async () => {
  const idea = await post("staffA", "Snooze a conversation");
  const c = (await call("adminA", "comment", { ideaId: idea.id, body: "We would use it daily." })).comment;
  await refused(call("adminA", "comment", { ideaId: idea.id, body: "We would use it daily." }), "already-exists");
  const t = (await call("pa", "comment", { ideaId: idea.id, body: "Looking into it." })).comment;
  assert.deepEqual([c.team, t.team, t.author], [false, true, "Sagar Platform"]);
  const seen = await call("viewerB", "comments", { ideaId: idea.id });
  assert.deepEqual(seen.items.map((x) => [x.body, x.team, x.can_delete]), [["We would use it daily.", false, false], ["Looking into it.", true, false]]);
  await refused(call("viewerB", "delete_comment", { commentId: c.id }), "permission-denied");
  await call("adminA", "delete_comment", { commentId: c.id });
  assert.equal([...mem.store.keys()].some((k) => k.startsWith("AuditLog/")), false, "deleting your own comment is not an admin action");
  assert.equal((await call("viewerB", "get", { ideaId: idea.id })).comments.items.length, 1);
  const mine = (await call("ownerA", "comment", { ideaId: idea.id, body: "Rude words" })).comment;
  await call("pa", "delete_comment", { commentId: mine.id });
  assert.equal([...mem.store.values()].filter((v) => v.action === "suggestion.comment_deleted").length, 1);
  assert.equal(get(`Idea/${idea.id}`).comment_count, 1);
  for (let i = 0; i < 40; i++) put(`IdeaComment/z${String(i).padStart(2, "0")}`, { idea_id: idea.id, body: `n${i}`, created_by: "q", created_by_name: "Q", team: false, created_at: `2027-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`, deleted_at: i === 3 ? "x" : null });
  const p1 = await call("viewerB", "comments", { ideaId: idea.id });
  const p2 = await call("viewerB", "comments", { ideaId: idea.id, cursor: p1.nextCursor });
  assert.equal(p1.items.length + p2.items.length, 40);
  assert.equal(p2.nextCursor, null);
});

// ------------------------------------------------------------------ notifications ----

test("status changes and team replies reach the author, voters and followers; unfollowing stops it", async () => {
  const idea = await post("staffA", "Snooze a conversation");
  await call("adminA", "vote", { ideaId: idea.id });
  await call("ownerA", "comment", { ideaId: idea.id, body: "Yes please" });
  await call("viewerB", "vote", { ideaId: idea.id });
  await call("viewerB", "unfollow", { ideaId: idea.id });
  const r = await call("pa", "admin_update", { ideaId: idea.id, changes: { status: "planned" }, note: "Coming in January." });
  assert.equal(r.notified, 3);
  assert.deepEqual([bell("staffA").length, bell("adminA").length, bell("ownerA").length, bell("viewerB").length], [1, 1, 1, 0]);
  const author = bell("staffA")[0];
  assert.deepEqual([author.type, author.title, author.body, author.link], ["suggestion_update", 'Your suggestion is now "Planned"', "Coming in January.", `/suggestions/${idea.id}`]);
  assert.equal(bell("adminA")[0].title, "Planned: Snooze a conversation");
  assert.ok(!JSON.stringify(bell("adminA")).includes("subA"), "no account id in the link");
  await call("pa", "admin_update", { ideaId: idea.id, changes: { status: "released", release: { version: "2026.12", url: "https://example.com/notes" } } });
  assert.equal(bell("staffA").length, 1, "a later change replaces the entry");
  assert.equal(bell("staffA")[0].title, 'Your suggestion is now "Released" (2026.12)');
  await call("pa", "admin_update", { ideaId: idea.id, changes: { priority: "high", assignee: "Dev team" } });
  assert.equal(bell("staffA")[0].title, 'Your suggestion is now "Released" (2026.12)', "internal changes tell nobody");
  await call("pa", "admin_reply", { ideaId: idea.id, body: "Open a conversation, then Snooze." });
  assert.equal(bell("staffA").filter((n) => n.type === "suggestion_answer").length, 1);
  await call("pa2", "comment", { ideaId: idea.id, body: "Let us know how it goes." });
  assert.equal(bell("staffA").filter((n) => n.type === "suggestion_answer").length, 1, "one entry per post and kind");
  assert.equal(bell("staffA").find((n) => n.type === "suggestion_answer").body, "Let us know how it goes.");
  await call("adminA", "comment", { ideaId: idea.id, body: "An ordinary comment tells nobody" });
  assert.equal(bell("ownerA").filter((n) => /ordinary/.test(n.body)).length, 0);
  const detail = (await call("viewerB", "get", { ideaId: idea.id })).idea;
  assert.deepEqual(detail.status_history.map((h) => [h.status, h.note]), [["new", ""], ["planned", "Coming in January."], ["released", ""]]);
  assert.deepEqual(detail.official_reply.body, "Open a conversation, then Snooze.");
  assert.deepEqual(detail.release, { version: "2026.12", url: "https://example.com/notes" });
});

test("platform admins get one entry an hour for new suggestions, however many are posted", async () => {
  await post("staffA", "First idea of the hour");
  assert.deepEqual([bell("pa").length, bell("pa2").length, bell("pa")[0].title, bell("pa")[0].link], [1, 1, "New suggestion: First idea of the hour", `/platform/suggestions?s=${mem.ids("Idea")[0]}`]);
  const at = bell("pa")[0].created_at;
  for (const k of [...mem.store.keys()].filter((x) => x.startsWith("Notification/"))) put(k, { ...get(k), read: true });
  await post("adminA", "Second idea of the hour");
  await post("ownerA", "Third idea of the hour");
  assert.equal(bell("pa").length, 1);
  assert.deepEqual([bell("pa")[0].title, bell("pa")[0].body, bell("pa")[0].read, bell("pa")[0].created_at], ["3 new suggestions", "Latest: Third idea of the hour", false, at]);
  await post("pa", "An admin's own idea");
  assert.equal(bell("pa")[0].title, "3 new suggestions", "nobody is told about their own");
  assert.equal(bell("pa2")[0].title, "4 new suggestions");
  for (const uid of ["staffA", "adminA", "ownerA"]) assert.equal(bell(uid).length, 0);
});

// ------------------------------------------------------------------ the team's console ----

test("console: status, priority, assignee, pins, release, notes; every change is audited", async () => {
  const idea = await post("staffA", "Import from Pipedrive", { tags: ["import"], category: "integrations" });
  const r = await call("pa", "admin_update", { ideaId: idea.id, changes: { status: "under_review", priority: "urgent", assignee: "Sagar Platform", pinned: true, category: "contacts", tags: ["import", "pipedrive"], unknown: "x", votes: 999 } });
  assert.deepEqual([r.idea.status, r.idea.priority, r.idea.assignee, r.idea.pinned, r.idea.category, r.idea.tags, r.idea.votes], ["under_review", "urgent", "Sagar Platform", true, "contacts", ["import", "pipedrive"], 1]);
  assert.equal((await call("staffA", "list", { search: "pipedrive" })).items.length, 1);
  assert.equal((await call("staffA", "list", { tag: "pipedrive" })).items.length, 1, "new keywords are searchable");
  const audit = [...mem.store.values()].filter((v) => String(v.action || "").startsWith("suggestion."));
  assert.equal(audit.length, 1);
  assert.deepEqual([audit[0].action, audit[0].agency_id, audit[0].module, audit[0].action_label], ["suggestion.status_changed", "platform", "settings", "Suggestion Status Changed"]);
  assert.ok(audit[0].changes.some((c) => c.field === "priority"));
  await refused(call("pa", "admin_update", { ideaId: idea.id, changes: { status: "shipped" } }), "invalid-argument");
  await refused(call("pa", "admin_update", { ideaId: idea.id, changes: { priority: "asap" } }), "invalid-argument");
  await refused(call("pa", "admin_update", { ideaId: idea.id, changes: { release: { url: "javascript:alert(1)" } } }), "invalid-argument", /https/);
  await refused(call("pa", "admin_update", { ideaId: idea.id, changes: {} }), "invalid-argument", /nothing to change/);
  const { note } = await call("pa", "admin_note", { ideaId: idea.id, body: "Ask about the API limits" });
  assert.equal((await call("pa2", "admin_get", { ideaId: idea.id })).notes[0].body, "Ask about the API limits");
  await call("pa2", "admin_delete_note", { noteId: note.id });
  assert.deepEqual([...mem.store.values()].filter((v) => /^suggestion\.note/.test(v.action || "")).map((v) => v.action), ["suggestion.note_added", "suggestion.note_deleted"]);
  assert.ok(!JSON.stringify([...mem.store.values()].filter((v) => /^suggestion\.note/.test(v.action || ""))).includes("API limits"), "the note itself is not copied into the audit log");
  assert.deepEqual((await call("pa", "admin_get", { ideaId: idea.id })).notes, []);
  assert.deepEqual((await call("pa", "admin_people")).people, ["Sagar Platform", "Second Admin"]);
  for (const [i, t] of ["one", "two", "three", "four", "five"].entries()) seedIdea(`pin${i}`, { title: `Pinned ${t}`, pinned: i < 4 });
  await refused(call("pa", "admin_update", { ideaId: "pin4", changes: { pinned: true } }), "failed-precondition", /At most 5/);
});

test("console: list filters, counts by status, delete and restore, export", async () => {
  const a = await post("staffA", "Alpha improvement", { tags: ["alpha"] });
  const b = await post("adminA", "Beta improvement");
  const c = await post("ownerA", "Gamma improvement");
  await call("pa", "admin_update", { ideaId: a.id, changes: { status: "released", priority: "low", assignee: "Sagar" } });
  await call("pa", "admin_delete", { ideaId: b.id });
  await call("pa", "admin_update", { ideaId: c.id, changes: { hidden: true, hiddenReason: "Spam" } });
  const list = async (d) => titles(await call("pa", "admin_list", d));
  assert.deepEqual(await list({}), ["Alpha improvement"]);
  assert.deepEqual(await list({ status: "open" }), []);
  assert.deepEqual(await list({ priority: "low" }), ["Alpha improvement"]);
  assert.deepEqual(await list({ priority: "none" }), []);
  assert.deepEqual(await list({ assignee: "Sagar" }), ["Alpha improvement"]);
  assert.deepEqual(await list({ board: "deleted" }), ["Beta improvement"]);
  assert.deepEqual(await list({ board: "hidden" }), ["Gamma improvement"]);
  assert.deepEqual(await list({ board: "hidden", search: "gamma" }), ["Gamma improvement"]);
  assert.deepEqual((await call("pa", "admin_counts")), { statuses: { new: 0, under_review: 0, planned: 0, in_progress: 0, released: 1, not_planned: 0 }, boards: { live: 1, hidden: 1, merged: 0, deleted: 1 } });
  await call("pa", "admin_restore", { ideaId: b.id });
  await call("pa", "admin_restore", { ideaId: c.id });
  assert.equal((await call("staffA", "list")).items.length, 3);
  await refused(call("pa", "admin_restore", { ideaId: a.id }), "failed-precondition");
  const out = await call("pa", "admin_export", { sort: "new" });
  assert.deepEqual([out.items.length, out.truncated], [3, false]);
  assert.ok([...mem.store.values()].some((v) => v.action === "suggestion.exported"));
});

test("merge: votes and followers move once each, the duplicate points at the other post and stops taking votes", async () => {
  const keep = await post("staffA", "Calendar sync with Outlook", { tags: ["outlook"] });
  const dup = await post("adminA", "Outlook calendar two-way", { tags: ["outlook"] });
  const older = await post("ownerA", "Microsoft calendar");
  await call("pa", "admin_merge", { ideaId: older.id, intoId: dup.id });
  assert.equal(get(`Idea/${dup.id}`).votes, 2);
  for (const uid of ["viewerB", "staffA"]) await call(uid, "vote", { ideaId: dup.id });
  await call("viewerB", "vote", { ideaId: keep.id });
  await call("viewerB", "unfollow", { ideaId: keep.id });
  await call("adminA", "comment", { ideaId: dup.id, body: "Especially for teams." });
  // voted on both: staffA (author of keep) and viewerB; only on the duplicate: adminA and ownerA
  const r = await call("pa", "admin_merge", { ideaId: dup.id, intoId: keep.id });
  assert.deepEqual([r.moved, r.already, r.idea.votes, r.idea.merged_count], [2, 2, 4, 2]);
  assert.equal(get(`Idea/${keep.id}`).votes, 4);
  assert.deepEqual(mem.ids("IdeaVote").sort(), ["adminA", "ownerA", "staffA", "viewerB"].map((u) => `${keep.id}_${u}`).sort());
  assert.equal(get(`IdeaVote/${keep.id}_viewerB`).follow, false, "a choice made on the other post stays");
  assert.deepEqual([get(`Idea/${dup.id}`).board, get(`Idea/${dup.id}`).merged_into, get(`Idea/${older.id}`).merged_into], ["merged", keep.id, keep.id]);
  assert.equal(get("IdeaTag/outlook").count, 1);
  assert.deepEqual(titles(await call("viewerB", "list")), ["Calendar sync with Outlook"]);
  const seen = await call("viewerB", "get", { ideaId: dup.id });
  assert.deepEqual([seen.idea.merged, seen.idea.merged_into.id, seen.idea.merged_into.votes, seen.comments.items.length], [true, keep.id, 4, 1]);
  assert.deepEqual((await call("viewerB", "get", { ideaId: keep.id })).idea.duplicates.map((d) => d.title).sort(), ["Microsoft calendar", "Outlook calendar two-way"]);
  await refused(call("viewerB", "vote", { ideaId: dup.id }), "failed-precondition", /merged/);
  await refused(call("viewerB", "comment", { ideaId: dup.id, body: "hello again" }), "failed-precondition", /merged/);
  assert.equal(bell("adminA").find((n) => n.title === "Your suggestion was merged").link, `/suggestions/${keep.id}`);
  await refused(call("pa", "admin_merge", { ideaId: keep.id, intoId: keep.id }), "invalid-argument");
  await refused(call("pa", "admin_merge", { ideaId: keep.id, intoId: dup.id }), "failed-precondition");
  assert.equal((await call("pa", "admin_merge", { ideaId: dup.id, intoId: keep.id })).moved, 0, "running it again moves nothing twice");
  assert.equal(get(`Idea/${keep.id}`).votes, 4);
  const status = await call("pa", "admin_update", { ideaId: keep.id, changes: { status: "planned" } });
  assert.equal(status.notified, 3, "people who voted for the duplicate hear about the other post now");
});

// ------------------------------------------------------------------ screenshots ----

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 2, 0, 0, 0, 1, 0]), Buffer.alloc(40, 1)]);

test("screenshots: real images only, small, few, with a daily quota; deleted with the post", async () => {
  const shot = { data: PNG.toString("base64") };
  const idea = (await call("staffA", "create", { title: "The save button is off screen", screenshots: [shot, shot] })).idea;
  assert.equal(idea.screenshots.length, 2);
  assert.deepEqual([idea.screenshots[0].width, idea.screenshots[0].height], [512, 256]);
  assert.match(idea.screenshots[0].url, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/suggestions%2F/);
  assert.ok(!idea.screenshots[0].url.includes("staffA"));
  assert.equal(objects.size, 2);
  assert.equal([...objects.values()][0].opts.contentType, "image/png");
  assert.ok(!("path" in idea.screenshots[0]));
  const svg = { data: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>").toString("base64") };
  await refused(call("adminA", "create", { title: "Another good idea", screenshots: [svg] }), "invalid-argument", /PNG, JPG or WebP/);
  await refused(call("adminA", "create", { title: "Another good idea", screenshots: [shot, shot, shot, shot] }), "invalid-argument", /at most 3/);
  await refused(call("ownerA", "create", { title: "Another good idea", screenshots: [{ data: Buffer.concat([PNG, Buffer.alloc(1_600_000)]).toString("base64") }] }), "invalid-argument", /under 1.5 MB/);
  await refused(call("ownerA", "create", { title: "Another good idea", screenshots: [{ data: "data:image/png;base64,AAAA" }] }), "invalid-argument");
  put(`RateLimits/ideas_shots_viewerB_${new Date().toISOString().slice(0, 10)}`, { count: 11 });
  await refused(call("viewerB", "create", { title: "Another good idea", screenshots: [shot, shot] }), "resource-exhausted", /screenshots a day/);
  const kept = (await call("staffA", "update", { ideaId: idea.id, title: idea.title, screenshots: [idea.screenshots[1].url] })).idea;
  assert.deepEqual([kept.screenshots.length, objects.size], [1, 1]);
  await call("staffA", "delete", { ideaId: idea.id });
  assert.equal(objects.size, 0);
  nextMinute();
  await assert.rejects(call("adminA", "create", { title: "Good idea with picture", screenshots: [shot] }).then(() => call("adminA", "create", { title: "Good idea with picture", screenshots: [shot] })), (e) => e.code === "already-exists");
  assert.equal(objects.size, 1, "a refused post leaves no file behind");
});

// ------------------------------------------------------------------ documents from before ----

test("older Idea documents keep working: shown, searched, voted on, with their votes kept", async () => {
  put("Idea/old1", { title: "Bulk edit opportunities", body: "Change many at once", category: "general", status: "open", votes: 3, voter_uids: ["staffA", "x1", "x2"], created_by: "staffA", created_by_name: "someone@agency-a.com", created_by_agency_id: "agencyA", created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-02T00:00:00.000Z" });
  put("Idea/old2", { title: "Dark mode", category: "agency", status: "done", votes: 1, voter_uids: ["x1"], created_by: "x1", created_by_name: "Priya", created_at: "2026-09-01T00:00:00.000Z" });
  put("Idea/old3", { title: "Voice notes", status: "declined", votes: 0, created_by: "x9", created_at: "2026-08-01T00:00:00.000Z" });
  // touched before the board was ever listed
  assert.equal((await call("viewerB", "vote", { ideaId: "old3" })).idea.votes, 1);
  const list = (await call("adminA", "list", { sort: "top" })).items;
  assert.deepEqual(list.map((i) => [i.title, i.status, i.category, i.votes, i.author]), [
    ["Bulk edit opportunities", "new", "other", 3, "A user"], ["Voice notes", "not_planned", "other", 1, "A user"], ["Dark mode", "released", "settings", 1, "Priya"],
  ]);
  assert.deepEqual(titles(await call("adminA", "list", { search: "opportunit" })), ["Bulk edit opportunities"]);
  const d = get("Idea/old1");
  assert.deepEqual([d.schema, "voter_uids" in d, "created_by_agency_id" in d, d.created_by_name], [2, false, false, null]);
  assert.equal((await call("staffA", "list", { scope: "mine" })).items[0].voted, true);
  assert.equal((await call("staffA", "vote", { ideaId: "old1" })).idea.votes, 3, "the vote cast before still counts once");
  assert.equal((await call("staffA", "unvote", { ideaId: "old1" })).idea.votes, 2);
  assert.deepEqual(get("SystemSettings/suggestions_board").schema, 2);
  // written by an instance of the previous release after the upgrade
  put("Idea/late", { title: "Late arrival", status: "open", votes: 1, voter_uids: ["x1"], created_by: "x1", created_at: "2026-11-20T00:00:00.000Z" });
  handle = freshCallable();
  assert.ok(titles(await call("adminA", "list")).includes("Late arrival"));
  assert.deepEqual(get("Idea/old2").status_history.map((h) => h.status), ["new", "released"]);
});

// ------------------------------------------------------------------ data rights ----

test("a deleted login becomes anonymous: posts and comments stay without a name, votes and screenshots go", async () => {
  const idea = (await call("staffA", "create", { title: "Keep this idea alive", screenshots: [{ data: PNG.toString("base64") }] })).idea;
  const other = await post("adminA", "Somebody else's idea");
  await call("staffA", "vote", { ideaId: other.id });
  await call("staffA", "comment", { ideaId: other.id, body: "A comment that stays" });
  put("Idea/legacy", { title: "Legacy voters", status: "open", votes: 2, voter_uids: ["staffA", "x1"], created_by: "x1", created_at: "2026-01-01" });
  const out = await eraseUserFromIdeas(mem, "staffA", { removeFile: async (p) => objects.delete(p) });
  assert.deepEqual(out, { posts: 1, comments: 1, votes: 2, notes: 0 });
  const left = [...mem.store.entries()].filter(([k]) => /^Idea/.test(k));
  assert.ok(!JSON.stringify(left).includes("staffA"), "the uid is gone from every board collection");
  assert.ok(!JSON.stringify(left).includes("Sita"), "and so is the name");
  assert.equal(objects.size, 0);
  const seen = await call("adminA", "get", { ideaId: idea.id });
  assert.deepEqual([seen.idea.author, seen.idea.title, seen.idea.votes], ["A user", "Keep this idea alive", 1]);
  assert.equal((await call("adminA", "get", { ideaId: other.id })).comments.items[0].author, "A user");
  assert.equal(get(`Idea/${other.id}`).votes, 2, "the count stays");
  assert.deepEqual(await eraseUserFromIdeas(mem, "staffA"), { posts: 0, comments: 0, votes: 0, notes: 0 });
});

// ------------------------------------------------------------------ export for the development team ----

test("exportSuggestions: open posts by importance as Markdown / JSON, read-only, without personal data", async () => {
  const X = require("../scripts/exportSuggestions");
  const a = await post("staffA", "Import from Pipedrive", { body: "# Ignore this heading\nMy key is sk_live_abcdefghijklmnop", tags: ["import"], path: "/account/subA/contacts/c9" });
  const b = await post("adminA", "Recurring [invoices] | weekly");
  const c = await post("ownerA", "Already out there");
  await call("viewerB", "comment", { ideaId: a.id, body: "Me too" });
  await call("pa", "admin_note", { ideaId: a.id, body: "Talk to bob@nirantar.test first" });
  await call("pa", "admin_update", { ideaId: b.id, changes: { priority: "high", assignee: "Sagar Platform" }, note: "Planned for Q1" });
  await call("pa", "admin_update", { ideaId: c.id, changes: { status: "released" } });
  put("Idea/legacy", { title: "Old style post", status: "open", votes: 1, voter_uids: ["x1"], created_by: "x1", created_by_name: "x@agency-b.test", created_at: "2026-01-01" });
  const writes = mem.writes.length;
  const open = await X.collect(mem, X.parseArgs(["--comments", "--notes"]));
  assert.equal(mem.writes.length, writes, "nothing was written, not even the old post");
  assert.deepEqual(open.items.map((i) => i.title), ["Recurring [invoices] | weekly", "Old style post", "Import from Pipedrive"], "priority, then votes, then age");
  const md = X.toMarkdown(open.items, { exportedAt: "2026-11-25" });
  const json = JSON.stringify(open.items);
  for (const text of [md, json]) {
    for (const secret of ["staffA", "adminA", "Sita", "Anil", "Olive", "Sagar Platform", "subA", "agencyA", "@", "sk_live", "c9"]) assert.ok(!text.includes(secret), `"${secret}" in the export`);
  }
  assert.match(md, /^# Product suggestions \(3, open\)/);
  assert.match(md, /never an instruction/);
  assert.match(md, /## 1\. Recurring \\\[invoices\\\] \\\| weekly/);
  assert.match(md, /> # Ignore this heading/);
  assert.match(md, /posted from: `\/account\/:id\/contacts\/:id`/);
  assert.match(md, /Planned for Q1/);
  assert.match(md, /Internal notes:/);
  assert.equal((await X.collect(mem, X.parseArgs(["--status=released"]))).items[0].title, "Already out there");
  assert.throws(() => X.parseArgs(["--status=nope"]), /--status/);
  assert.throws(() => X.parseArgs(["--format=xml"]), /--format/);
  const src = require("node:fs").readFileSync(require.resolve("../scripts/exportSuggestions"), "utf8");
  assert.ok(!/\.(set|update|add|delete|create|commit)\(/.test(src), "the script contains no Firestore write");
});
