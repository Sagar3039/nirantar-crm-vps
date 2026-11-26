// Run with: cd functions && node --test test/notify-email.test.js
// lib/notifyEmail.js: the queue behind every notification email (switches, idempotency, bursts, access, retries).
const test = require("node:test");
const assert = require("node:assert");
const { makeDb } = require("./helpers/memoryDb");
const { createNotifier } = require("../src/lib/notify");
const { createNotificationMailer, EMAIL_SWITCHES, OFF_BY_DEFAULT, WINDOW_MS, DIGEST_MAX, wantsEmail, switchOf } = require("../src/lib/notifyEmail");

const logs = [];
const logger = { warn: (m) => logs.push(["warn", m]), error: (m) => logs.push(["error", m]) };

function setup(users = {}, { fail = null } = {}) {
  logs.length = 0;
  const db = makeDb({
    "SubAccount/s1": { name: "Client One", agency_id: "A", logo_url: "https://cdn.test/logo.png" },
    "SubAccount/s2": { name: "Client Two", agency_id: "A" },
    "Users/u1": { email: "Pat@Team.test", status: "active", assigned_subaccounts: ["s1"] },
    "Users/u2": { email: "sam@team.test", status: "active", assigned_subaccounts: ["s1"] },
    "Users/boss": { email: "boss@agency.test", status: "active", role: "agency_owner", agency_id: "A" },
    ...users,
  });
  const clock = { t: Date.now() + 1000 }; // a second after the events are written
  const sent = [];
  const state = { fail };
  const mailer = createNotificationMailer({
    db, now: () => clock.t, appOrigin: () => "https://app.test", logger,
    send: async (m) => { if (state.fail) throw state.fail; sent.push(m); },
  });
  const notifier = createNotifier(db);
  const items = () => db.ids("NotificationEmail").map((id) => ({ id, ...db.store.get(`NotificationEmail/${id}`) })).filter((x) => x.type);
  return { db, clock, sent, state, mailer, notifier, items };
}

const lead = (n, extra = {}) => ({ type: "new_lead", title: `New contact: Lead ${n}`, body: "A new contact was assigned to you.", link: `/account/s1/contacts/c${n}`, sub_account_id: "s1", sub_account_name: "Client One", agency_id: "A", ...extra });

test("one event: the bell entry and one email from the workspace, with its own name, logo, links and text part", async () => {
  const h = setup();
  assert.equal(await h.notifier.writeNotification("u1", lead(1, { title: "New contact: <b>Ann</b>" }), "new_lead_c1_u1", { email: { rows: [["Phone", "+91 98"], ["Email", ""]] } }), true);
  assert.equal(h.sent.length, 0, "the email never goes out while the event is handled");
  assert.equal((await h.mailer.flush()).emails, 1);
  const [m] = h.sent;
  assert.deepEqual([m.to, m.subAccountId, m.senderName, m.category, m.disableTracking, m.platformSender], ["pat@team.test", "s1", "Client One", "notification", true, undefined]);
  assert.equal(m.subject, "New contact: <b>Ann</b>");
  assert.ok(m.html.includes("&lt;b&gt;Ann&lt;/b&gt;") && !m.html.includes("<b>Ann"));
  assert.ok(m.html.includes("https://cdn.test/logo.png"));
  for (const s of ["https://app.test/account/s1/contacts/c1", "Phone: +91 98", "https://app.test/account/s1/notifications#preferences"]) assert.ok(m.text.includes(s), s);
  assert.ok(!/Nirantar/i.test(m.html + m.text), "a workspace's email never names the platform");
  const [item] = h.items();
  assert.deepEqual([item.state, item.due_at, item.title, item.text, item.rows], ["sent", null, "", "", []], "nothing of the event is kept once it is out");
});

test("a redelivered trigger or a second write of the same event sends nothing more", async () => {
  const h = setup();
  await h.notifier.writeNotification("u1", lead(1), "new_lead_c1_u1");
  await h.notifier.writeNotification("u1", lead(1), "new_lead_c1_u1");
  await h.mailer.flush();
  h.clock.t += WINDOW_MS * 2;
  await h.notifier.writeNotification("u1", lead(1), "new_lead_c1_u1");
  await h.mailer.flush();
  assert.equal(h.sent.length, 1);
  // The same bell entry used again for another event (a second answer) is another email.
  const answer = { type: "support_reply", title: "Replied", body: "Hi", link: "/support/r1", sub_account_id: "s1" };
  await h.notifier.writeNotification("u1", answer, "support_reply_r1_u1", { email: { id: "support_reply_m1", text: "The whole answer.\n\nSecond paragraph.", platform: true } });
  await h.notifier.writeNotification("u1", answer, "support_reply_r1_u1", { email: { id: "support_reply_m1", platform: true } });
  await h.notifier.writeNotification("u1", answer, "support_reply_r1_u1", { email: { id: "support_reply_m2", platform: true } });
  assert.equal(h.items().filter((i) => i.type === "support_reply").length, 2);
  await h.mailer.flush();
  const m = h.sent[1];
  assert.deepEqual([m.platformSender, m.subAccountId, m.subject], [true, undefined, "2 notifications"]);
  assert.ok(m.text.includes("The whole answer."));
});

test("switches: master, per kind (some off by default), the event's own switch; the bell switch does not stop emails", async () => {
  const h = setup({
    "Users/off": { email: "off@team.test", status: "active", assigned_subaccounts: ["s1"], notifications: { email: false } },
    "Users/nolead": { email: "nolead@team.test", status: "active", assigned_subaccounts: ["s1"], notifications: { new_lead: false } },
    "Users/nobell": { email: "nobell@team.test", status: "active", assigned_subaccounts: ["s1"], notifications: { in_app: false } },
    "Users/gone": { email: "gone@team.test", status: "suspended", assigned_subaccounts: ["s1"] },
    "Users/noaddress": { status: "active", assigned_subaccounts: ["s1"] },
    "Users/chatty": { email: "chatty@team.test", status: "active", assigned_subaccounts: ["s1"], notifications: { email_messages: true } },
    "Users/nopay": { email: "nopay@team.test", status: "active", assigned_subaccounts: ["s1"], notifications: { payment_received: false } },
  });
  for (const uid of ["off", "nolead", "nobell", "gone", "noaddress", "u1"]) await h.notifier.writeNotification(uid, lead(1), `l_${uid}`);
  assert.deepEqual(h.items().map((i) => i.user_id).sort(), ["nobell", "u1"]);
  assert.ok(!h.db.store.has("Notification/l_nobell") && h.db.store.has("Notification/l_off"));
  const reply = { type: "client_reply", title: "New SMS from Ann", body: "Hi", link: "/account/s1/conversations", sub_account_id: "s1" };
  for (const uid of ["u1", "chatty"]) await h.notifier.writeNotification(uid, reply, `r_${uid}`);
  assert.deepEqual(h.items().filter((i) => i.type === "client_reply").map((i) => i.user_id), ["chatty"], "message emails are off until switched on");
  await h.notifier.writeNotification("nopay", { type: "payment_received", title: "Paid", sub_account_id: "s1" }, "p_nopay", { pref: "payment_received" });
  await h.notifier.writeNotification("u1", { type: "workflow", title: "x", sub_account_id: "s1" }, "wf");
  await h.notifier.writeNotification("u1", lead(2), "emailed_elsewhere", { email: false });
  assert.deepEqual(h.items().map((i) => i.type).sort(), ["client_reply", "new_lead", "new_lead"], "kinds without a switch, and events emailed another way, are not emailed");
  assert.equal(wantsEmail({ email: "x@y.test", status: "active", notifications: { email_other: false } }, "access_request"), false);
  assert.equal(wantsEmail({ email: "x@y.test", notifications: null }, "access_request"), true);
});

test("a burst of 500 is two emails: the first right away, then one that says how many", async () => {
  const h = setup();
  await h.notifier.writeNotification("u1", lead(0), "l_0_u1");
  await h.mailer.flush();
  assert.equal(h.sent.length, 1);
  for (let i = 1; i <= 499; i++) await h.notifier.writeNotification("u1", lead(i), `l_${i}_u1`);
  await h.notifier.writeNotification("u2", lead(7), "l_7_u2");
  h.clock.t += 60000;
  const second = await h.mailer.flush();
  assert.deepEqual([second.emails, second.waiting, h.sent.length], [1, 499, 2], "someone else's email is not held up");
  assert.equal(h.sent[1].to, "sam@team.test");
  h.clock.t += 60000;
  assert.equal((await h.mailer.flush()).emails, 0, "still collecting");
  h.clock.t += WINDOW_MS;
  assert.equal((await h.mailer.flush()).emails, 1);
  const digest = h.sent[2];
  assert.equal(digest.subject, "499 contacts for you in Client One");
  assert.ok(digest.text.includes(`and ${499 - DIGEST_MAX} more`));
  assert.equal((digest.text.match(/New contact: Lead/g) || []).length, DIGEST_MAX);
  assert.equal(h.items().filter((i) => i.state === "sent").length, 501);
  h.clock.t += WINDOW_MS * 3;
  assert.equal((await h.mailer.flush()).emails, 0);
});

test("only to people who still may see the workspace, checked when the email goes out", async () => {
  const h = setup();
  for (const uid of ["u1", "u2", "boss"]) await h.notifier.writeNotification(uid, lead(1), `l_${uid}`);
  await h.notifier.writeNotification("u1", lead(2, { sub_account_id: "s2", link: "/account/s2/contacts/c2" }), "l_s2_u1");
  h.db.store.set("Users/u2", { ...h.db.store.get("Users/u2"), assigned_subaccounts: [] }); // removed from the workspace meanwhile
  const r = await h.mailer.flush();
  assert.deepEqual(h.sent.map((m) => m.to).sort(), ["boss@agency.test", "pat@team.test"]);
  assert.equal(r.skipped, 2);
  assert.ok(h.items().filter((i) => i.state === "skipped").every((i) => i.reason === "no_access" && i.title === ""));
  // Switched off, suspended or the workspace deleted in between: nothing goes out.
  await h.notifier.writeNotification("boss", lead(3), "l3_boss");
  h.db.store.delete("SubAccount/s1");
  h.clock.t += WINDOW_MS * 2;
  await h.mailer.flush();
  assert.equal(h.sent.length, 2);
});

test("a broken email service: the event is untouched, three more tries, then given up with the reason and no address", async () => {
  const h = setup({}, { fail: Object.assign(new Error("Email address is not verified: pat@team.test"), {}) });
  assert.equal(await h.notifier.writeNotification("u1", lead(1), "l_u1"), true, "the bell entry is there");
  for (const wait of [0, 6, 21, 61]) {
    h.clock.t += wait * 60000;
    await h.mailer.flush();
  }
  const [item] = h.items();
  assert.deepEqual([item.state, item.attempts, item.due_at, item.title], ["failed", 4, null, ""]);
  assert.ok(!/@/.test(JSON.stringify(item)), "no address is kept");
  assert.deepEqual(logs.map(([level]) => level), ["warn", "warn", "warn", "error"]);
  assert.ok(logs.every(([, m]) => !/@team/.test(m)));

  // Works again before that: it goes out once.
  const g = setup({}, { fail: new Error("no sender") });
  await g.notifier.writeNotification("u1", lead(1), "l_u1");
  await g.mailer.flush();
  g.state.fail = null;
  assert.equal((await g.mailer.flush()).emails, 0, "waits a little first");
  g.clock.t += 6 * 60000;
  assert.equal((await g.mailer.flush()).emails, 1);
});

test("a locked workspace or an empty wallet: skipped quietly, not tried again and again", async () => {
  const h = setup({}, { fail: Object.assign(new Error("Your wallet balance is too low, so sending is paused."), { code: "failed-precondition" }) });
  await h.notifier.writeNotification("u1", lead(1), "l_u1");
  assert.equal((await h.mailer.flush()).skipped, 1);
  assert.deepEqual([h.items()[0].state, h.items()[0].reason, logs.length], ["skipped", "not_allowed", 0]);
});

test("two runs at the same time send each email once", async () => {
  const h = setup();
  for (const uid of ["u1", "u2"]) await h.notifier.writeNotification(uid, lead(1), `l_${uid}`);
  await Promise.all([h.mailer.flush(), h.mailer.flush(), h.mailer.flush()]);
  assert.equal(h.sent.length, 2);
});

test("every emailed type has exactly one switch", () => {
  const types = Object.values(EMAIL_SWITCHES).flat();
  assert.equal(new Set(types).size, types.length);
  for (const key of OFF_BY_DEFAULT) assert.ok(EMAIL_SWITCHES[key], key);
  assert.equal(switchOf("task_assigned"), "email_tasks");
  assert.equal(switchOf("account_deletion"), null, "emailed by dataRights/deletion.js itself");
});
