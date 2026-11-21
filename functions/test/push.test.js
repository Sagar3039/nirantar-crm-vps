// Push notifications: device registry, who gets a push, dead-token cleanup (functions/src/push).
// Run with: cd functions && node --test test/push.test.js
const test = require("node:test");
const assert = require("node:assert");
const { makeDb } = require("./helpers/memoryDb");
const { createPushService, isArrival, pushData, deviceIdFor, MAX_DEVICES } = require("../src/push/service");
const { pushGroupOf, pushBlockedReason, PUSH_GROUPS } = require("../src/push/prefs");

const NOW = Date.parse("2026-11-21T10:00:00.000Z");
const iso = (ms = NOW) => new Date(ms).toISOString();
const tok = (s) => `tok_${s}_${"x".repeat(40)}`;

/** Fake FCM: records every multicast; `dead` tokens answer not-registered, `broken` tokens another error. */
function fakeMessaging({ dead = [], broken = [] } = {}) {
  const sent = [];
  return {
    sent,
    async sendEachForMulticast(msg) {
      sent.push(msg);
      return {
        responses: msg.tokens.map((t) => (dead.includes(t)
          ? { success: false, error: { code: "messaging/registration-token-not-registered", message: "gone" } }
          : broken.includes(t)
            ? { success: false, error: { code: "messaging/internal-error", message: "try later" } }
            : { success: true, messageId: `m_${t.slice(4, 8)}` })),
      };
    },
  };
}

function setup({ users = {}, devices = {}, agencies = {}, messaging = fakeMessaging() } = {}) {
  const seed = {};
  for (const [uid, u] of Object.entries(users)) seed[`Users/${uid}`] = { status: "active", ...u };
  for (const [id, a] of Object.entries(agencies)) seed[`Agency/${id}`] = a;
  for (const [token, d] of Object.entries(devices)) seed[`PushDevice/${deviceIdFor(token)}`] = { token, updated_at: iso(), created_at: iso(), ...d };
  const db = makeDb(seed);
  return { db, messaging, svc: createPushService({ db, messaging, now: () => NOW }) };
}

const entry = (extra = {}) => ({
  user_id: "u1", type: "new_lead", title: "New contact: Ann", body: "Not assigned to anyone yet", sub_account_id: "s1",
  sub_account_name: "Acme", link: "/account/s1/contacts/c1", read: false, created_at: iso(), ...extra,
});

test("a push goes out only for a new or re-armed bell entry, never for a read flip, a delete or an old entry", () => {
  const n = entry();
  assert.strictEqual(isArrival(null, n, NOW), true, "created");
  assert.strictEqual(isArrival(n, { ...n, read: true, read_at: iso() }, NOW), false, "marked read");
  assert.strictEqual(isArrival({ ...n, read: true }, { ...n, read: false }, NOW), false, "marked unread again by the person");
  assert.strictEqual(isArrival(n, { ...n, created_at: iso(NOW + 60000), body: "newer" }, NOW + 60000), true, "a conversation entry re-armed");
  assert.strictEqual(isArrival(n, null, NOW), false, "deleted");
  assert.strictEqual(isArrival(null, { ...n, read: true }, NOW), false, "written already read");
  assert.strictEqual(isArrival(null, { ...n, user_id: "" }, NOW), false, "nobody to tell");
  assert.strictEqual(isArrival(null, { ...n, created_at: iso(NOW - 2 * 3600 * 1000) }, NOW), false, "two hours old (a replay)");
});

test("the payload: strings only, in-app links only, the workspace name in the body, one tag per bell entry", () => {
  const d = pushData("form_submitted_f1_u1", entry({ link: "//evil.example/x" }), { icon: "https://cdn.example/icon.png" });
  for (const v of Object.values(d)) assert.strictEqual(typeof v, "string");
  assert.strictEqual(d.link, "/account/s1/dashboard", "another site's link falls back to the workspace");
  assert.strictEqual(d.body, "Acme · Not assigned to anyone yet");
  assert.strictEqual(d.tag, "nirantar-form_submitted_f1_u1");
  assert.strictEqual(d.icon, "https://cdn.example/icon.png");
  assert.strictEqual(pushData("x", entry({ link: "/\\evil.example" })).link, "/account/s1/dashboard");
  assert.strictEqual(pushData("x", entry({ link: "/account/s1/conversations?contactId=c1" })).link, "/account/s1/conversations?contactId=c1");
  assert.strictEqual(pushData("x", entry(), { icon: "http://insecure.example/i.png" }).icon, "");
  assert.ok(pushData("x", entry({ title: "T".repeat(500) })).title.length <= 120);
});

test("per-event switches: each bell type has its group, unknown types fall back sensibly", () => {
  assert.strictEqual(pushGroupOf("new_lead"), "push_leads");
  assert.strictEqual(pushGroupOf("client_reply"), "push_messages");
  assert.strictEqual(pushGroupOf("appointment_booked"), "push_appointments");
  assert.strictEqual(pushGroupOf("task_assigned"), "push_tasks");
  assert.strictEqual(pushGroupOf("task_due"), "push_tasks");
  assert.strictEqual(pushGroupOf("payment_received"), "push_payments");
  assert.strictEqual(pushGroupOf("whatsapp_reply"), "push_messages");
  assert.strictEqual(pushGroupOf("review_received"), "push_other");
  assert.strictEqual(pushGroupOf("workflow"), "push_other");
  for (const [group, types] of Object.entries(PUSH_GROUPS)) for (const t of types) assert.strictEqual(pushGroupOf(t), group);
  const u = (notifications) => ({ status: "active", notifications });
  assert.strictEqual(pushBlockedReason(u({}), "new_lead"), null, "everything is on unless switched off");
  assert.strictEqual(pushBlockedReason(u({ push: false }), "new_lead"), "push_off");
  assert.strictEqual(pushBlockedReason(u({ push_leads: false }), "new_lead"), "type_off");
  assert.strictEqual(pushBlockedReason(u({ push_leads: false }), "client_reply"), null, "another group is unaffected");
  assert.strictEqual(pushBlockedReason(u({ in_app: false }), "new_lead"), "bell_off");
  assert.strictEqual(pushBlockedReason({ status: "disabled" }, "new_lead"), "inactive");
  assert.strictEqual(pushBlockedReason(null, "new_lead"), "inactive");
});

test("register: one doc per browser (hashed token), refreshed in place, moved to whoever registers it last", async () => {
  const { db, svc } = setup();
  const r1 = await svc.register("u1", { token: tok("a"), label: "Chrome on Android\u0007", platform: "android" });
  assert.deepStrictEqual(r1, { ok: true, id: deviceIdFor(tok("a")), moved: false });
  const doc = db.store.get(`PushDevice/${r1.id}`);
  assert.strictEqual(doc.user_id, "u1");
  assert.strictEqual(doc.token, tok("a"));
  assert.strictEqual(doc.label, "Chrome on Android");
  assert.strictEqual(doc.platform, "android");
  assert.ok(!r1.id.includes("tok_"), "the doc id doesn't reveal the token");
  await svc.register("u1", { token: tok("a"), platform: "weird" });
  assert.strictEqual(db.ids("PushDevice").length, 1, "same browser, same doc");
  assert.strictEqual(db.store.get(`PushDevice/${r1.id}`).platform, "other");
  const r2 = await svc.register("u2", { token: tok("a") });
  assert.strictEqual(r2.moved, true, "a shared computer: the device now belongs to the person who switched push on");
  assert.strictEqual(db.store.get(`PushDevice/${r1.id}`).user_id, "u2");
  await assert.rejects(svc.register("u1", { token: "short" }), (e) => e.code === "invalid-argument");
  await assert.rejects(svc.register("u1", { token: `${tok("b")}<script>` }), (e) => e.code === "invalid-argument");
  await assert.rejects(svc.register("", { token: tok("b") }), (e) => e.code === "unauthenticated");
});

test(`register: at most ${MAX_DEVICES} devices per person, the longest unused go first`, async () => {
  const devices = {};
  for (let i = 0; i < MAX_DEVICES; i++) devices[tok(`old${i}`)] = { user_id: "u1", updated_at: iso(NOW - (i + 1) * 86400000) };
  devices[tok("other")] = { user_id: "u2", updated_at: iso(NOW - 999 * 86400000) };
  const { db, svc } = setup({ devices });
  await svc.register("u1", { token: tok("new") });
  const mine = db.ids("PushDevice").map((id) => db.store.get(`PushDevice/${id}`)).filter((d) => d.user_id === "u1");
  assert.strictEqual(mine.length, MAX_DEVICES);
  assert.ok(mine.some((d) => d.token === tok("new")));
  assert.ok(!mine.some((d) => d.token === tok(`old${MAX_DEVICES - 1}`)), "the oldest one was dropped");
  assert.ok(db.store.has(`PushDevice/${deviceIdFor(tok("other"))}`), "someone else's devices are untouched");
});

test("unregister: holding the token removes that browser, whoever it belonged to; unknown tokens are fine", async () => {
  const { db, svc } = setup({ devices: { [tok("a")]: { user_id: "u1" }, [tok("b")]: { user_id: "u2" } } });
  assert.deepStrictEqual(await svc.unregister("u1", { token: tok("a") }), { ok: true, removed: true });
  assert.deepStrictEqual(await svc.unregister("u1", { token: tok("b") }), { ok: true, removed: true }, "previous person's registration on this browser");
  assert.deepStrictEqual(await svc.unregister("u1", { token: tok("zzz") }), { ok: true, removed: false });
  assert.strictEqual(db.ids("PushDevice").length, 0);
  await assert.rejects(svc.unregister("u1", {}), (e) => e.code === "invalid-argument");
});

test("a new bell entry goes to every device of its owner (with the agency's app icon), nobody else's", async () => {
  const { messaging, svc } = setup({
    users: { u1: { agency_id: "A" }, u2: {} },
    agencies: { A: { mobile_app_icon: { url: "https://brand.example/icon-512.png", size: 512 } } },
    devices: { [tok("phone")]: { user_id: "u1" }, [tok("laptop")]: { user_id: "u1" }, [tok("u2")]: { user_id: "u2" } },
  });
  const out = await svc.sendForNotification("new_lead_c1_u1", entry());
  assert.deepStrictEqual(out, { sent: 2, failed: 0, removed: 0 });
  assert.strictEqual(messaging.sent.length, 1);
  const msg = messaging.sent[0];
  assert.deepStrictEqual(msg.tokens.slice().sort(), [tok("laptop"), tok("phone")].sort());
  assert.strictEqual(msg.data.title, "New contact: Ann");
  assert.strictEqual(msg.data.link, "/account/s1/contacts/c1");
  assert.strictEqual(msg.data.icon, "https://brand.example/icon-512.png");
  assert.strictEqual(msg.webpush.headers.Urgency, "high");
  assert.ok(!("notification" in msg), "a data message: the service worker shows it (and stays quiet while the app is in front)");
});

test("switches are respected: push off, the event's switch off, the bell off, a disabled account, no devices", async () => {
  const devices = { [tok("phone")]: { user_id: "u1" } };
  for (const [notifications, reason] of [[{ push: false }, "push_off"], [{ push_leads: false }, "type_off"], [{ in_app: false }, "bell_off"]]) {
    const { messaging, svc } = setup({ users: { u1: { notifications } }, devices });
    assert.deepStrictEqual(await svc.sendForNotification("n1", entry()), { skipped: reason });
    assert.strictEqual(messaging.sent.length, 0);
  }
  const { svc: s2, messaging: m2 } = setup({ users: { u1: { notifications: { push_leads: false } } }, devices });
  assert.strictEqual((await s2.sendForNotification("n2", entry({ type: "client_reply" }))).sent, 1, "other events still arrive");
  assert.strictEqual(m2.sent.length, 1);
  const { svc: s3 } = setup({ users: { u1: { status: "disabled" } }, devices });
  assert.deepStrictEqual(await s3.sendForNotification("n3", entry()), { skipped: "inactive" });
  const { svc: s4 } = setup({ users: { u1: {} } });
  assert.deepStrictEqual(await s4.sendForNotification("n4", entry()), { skipped: "no_devices" });
  const { svc: s5 } = setup({ devices });
  assert.deepStrictEqual(await s5.sendForNotification("n5", entry()), { skipped: "inactive" }, "a deleted login gets nothing");
});

test("dead tokens are deleted, other delivery errors keep the device, long-silent devices are dropped", async () => {
  const messaging = fakeMessaging({ dead: [tok("gone")], broken: [tok("flaky")] });
  const { db, svc } = setup({
    users: { u1: {} },
    messaging,
    devices: {
      [tok("ok")]: { user_id: "u1" },
      [tok("gone")]: { user_id: "u1" },
      [tok("flaky")]: { user_id: "u1" },
      [tok("ancient")]: { user_id: "u1", updated_at: iso(NOW - 300 * 86400000) },
    },
  });
  const out = await svc.sendForNotification("n1", entry());
  assert.deepStrictEqual(out, { sent: 1, failed: 2, removed: 1 });
  assert.ok(!db.store.has(`PushDevice/${deviceIdFor(tok("gone"))}`), "FCM said it's gone");
  assert.ok(db.store.has(`PushDevice/${deviceIdFor(tok("flaky"))}`), "a temporary error never deletes a device");
  assert.ok(!db.store.has(`PushDevice/${deviceIdFor(tok("ancient"))}`), "not seen for 300 days");
  assert.ok(!messaging.sent[0].tokens.includes(tok("ancient")));
});

test("sending never throws: an FCM outage is logged and reported", async () => {
  const { svc } = setup({ users: { u1: {} }, devices: { [tok("a")]: { user_id: "u1" } }, messaging: { sendEachForMulticast: async () => { throw new Error("FCM down"); } } });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepStrictEqual(await svc.sendForNotification("n1", entry()), { skipped: "error" });
  } finally {
    console.warn = warn;
  }
});

test("test push: only to the caller's own registered browser; an expired one is removed and reported", async () => {
  const messaging = fakeMessaging({ dead: [tok("expired")] });
  const { db, svc } = setup({ users: { u1: {} }, messaging, devices: { [tok("mine")]: { user_id: "u1" }, [tok("theirs")]: { user_id: "u2" }, [tok("expired")]: { user_id: "u1" } } });
  assert.deepStrictEqual(await svc.sendTest("u1", { token: tok("mine"), link: "/account/s1/notifications" }), { ok: true });
  assert.strictEqual(messaging.sent[0].data.test, "1");
  assert.strictEqual(messaging.sent[0].data.link, "/account/s1/notifications");
  assert.deepStrictEqual(messaging.sent[0].tokens, [tok("mine")]);
  await assert.rejects(svc.sendTest("u1", { token: tok("theirs") }), (e) => e.code === "failed-precondition");
  await assert.rejects(svc.sendTest("u1", { token: tok("unknown") }), (e) => e.code === "failed-precondition");
  await assert.rejects(svc.sendTest("u1", { token: tok("expired") }), (e) => e.code === "failed-precondition" && /expired/.test(e.message));
  assert.ok(!db.store.has(`PushDevice/${deviceIdFor(tok("expired"))}`));
  assert.strictEqual(messaging.sent.length, 2, "nothing was sent to someone else's browser");
});

test("the callable refuses signed-out callers before touching anything", async () => {
  const { handlePushDevice } = require("../src/push");
  await assert.rejects(handlePushDevice({ auth: null, data: { action: "register", token: tok("a") } }), (e) => e.code === "unauthenticated");
});
