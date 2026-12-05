/**
 * Platform events on real PostgreSQL (src/platformEvents, 999zz_platform_events.sql): events written in the same
 * transaction as the change (invite, accept, disable / enable, sub-account pause, support tickets via triggers), the
 * idempotent consumer, System workflows (default + admin rules, conditions, delay) -> email / bell / pop-up / highlight,
 * the sweeps (invitation expiring, trial ending), broadcasts (audience, test send, send, schedule, statistics,
 * maintenance banner, cancel), the delivery log, preferences and the newsletter unsubscribe.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { withTx } from "../src/db/tx.js";
import { emitPlatformEvent } from "../src/platformEvents/emit.js";
import { createPlatformEventConsumer, dispatchDue, sweepInvitations, sweepTrials, sendDueBroadcasts, signerFor } from "../src/platformEvents/worker.js";
import { ensureDefaultRules, audienceCount } from "../src/platformEvents/store.js";

let db;
let app;
const mails = [];
const platformMails = [];
const email = { async send(m) { platformMails.push(m); return { id: `ses_${platformMails.length}` }; } };
const SECRET = "test-secret";
const signer = signerFor(SECRET);
const cfg = { email, appUrl: "https://app.example.test", apiUrl: "https://api.example.test", signer };

function identity(pool) {
  const read = createTenancyReader(pool, 0);
  return {
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test`, email_verified: true };
      throw new Error("bad token");
    },
    loadAccess: (uid, accountId) => loadAccessWith(read, uid, accountId),
    clearCache: () => {},
  };
}
const as = (uid) => ({ authorization: `Bearer tok:${uid}` });
async function call(name, headers, body = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/callables/${name}`, headers, payload: body });
  return { status: res.statusCode, json: res.json() };
}
async function api(method, url, headers, body) {
  const res = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body } : {}) });
  return { status: res.statusCode, json: res.body && /json/.test(res.headers["content-type"] || "") ? res.json() : null, body: res.body };
}
const consume = async () => {
  const w = createPlatformEventConsumer({ pool: db.pool, appUrl: cfg.appUrl });
  let n = 0;
  for (let k; (k = await w.runOnce()) > 0;) n += k;
  return n;
};
const dispatch = async () => { while ((await dispatchDue(db.pool, cfg)) > 0); };
const events = async (topic) => (await db.pool.query("SELECT * FROM platform_events WHERE topic = $1 ORDER BY id", [topic])).rows;
const messages = async (where = "true", args = []) => (await db.pool.query(`SELECT * FROM platform_messages WHERE ${where} ORDER BY created_at, id`, args)).rows;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  await db.pool.query("UPDATE users SET email = id || '@example.test' WHERE email IS NULL");
  await ensureDefaultRules(db.pool);
  const config = {
    logger: false, streamSecret: SECRET, corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files: { dir: "", secret: "" },
    adminMailer: { async send(m) { mails.push(m); return { id: "m1" }; } }, adminSms: async () => ({ id: "sms1" }),
    platformEventsEmail: email, publicApiUrl: cfg.apiUrl,
  };
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config });
});
after(async () => { await app?.close(); await db?.stop(); });

describe("event bus", () => {
  test("an event is written in the caller's transaction: rolled back with it, kept when it commits", async () => {
    await assert.rejects(withTx(db.pool, { type: "system" }, async (tx) => {
      await emitPlatformEvent(tx, "account.enabled", { scope: "agency", target: { name: "X" } }, { agencyId: "A1", dedupeKey: "rollback-1" });
      throw new Error("the change failed");
    }));
    assert.equal((await db.pool.query("SELECT 1 FROM platform_events WHERE dedupe_key = 'rollback-1'")).rowCount, 0);
    await withTx(db.pool, { type: "user", id: "platform", name: "Pat" }, (tx) => emitPlatformEvent(tx, "account.enabled", { scope: "agency", target: { name: "X" } }, { agencyId: "A1", dedupeKey: "commit-1" }));
    const { rows } = await db.pool.query("SELECT * FROM platform_events WHERE dedupe_key = 'commit-1'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor.id, "platform", "the actor comes from crm.actor");
  });

  test("a dedupe key makes a repeated occurrence one event; an unknown type throws", async () => {
    const a = await emitPlatformEvent(db.pool, "trial.ending", { trial: { days_left: 3 } }, { agencyId: "A1", dedupeKey: "dup-1" });
    const b = await emitPlatformEvent(db.pool, "trial.ending", { trial: { days_left: 3 } }, { agencyId: "A1", dedupeKey: "dup-1" });
    assert.ok(a);
    assert.equal(b, null);
    await assert.rejects(emitPlatformEvent(db.pool, "nope.nothing", {}), /Unknown platform event/);
    // scope keys inside the payload (the support desk's call style) are moved out of it
    const id = await emitPlatformEvent(db.pool, "ticket.closed", { agencyId: "A1", subAccountId: "S1", userId: "staff", ticket: { id: "t1", subject: "Hi" } });
    const { rows } = await db.pool.query("SELECT * FROM platform_events WHERE id = $1", [id]);
    assert.deepEqual([rows[0].agency_id, rows[0].sub_account_id, rows[0].user_id], ["A1", "S1", "staff"]);
    assert.equal(rows[0].payload.agencyId, undefined);
    await consume();
  });

  test("the consumer is idempotent: a redelivered event queues nothing twice", async () => {
    const r = await call("inviteSubAccountStaff", as("subAdmin"), { accountId: "S1", email: "idem@example.test", firstName: "Idem", role: "staff" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const [ev] = (await events("account.invited")).filter((e) => e.payload.invitee.email === "idem@example.test");
    assert.ok(ev, "account.invited written by the invite");
    await consume();
    const first = await messages("event_id = $1", [ev.id]);
    assert.ok(first.length >= 1);
    await db.pool.query("DELETE FROM platform_event_deliveries WHERE event_id = $1", [ev.id]);
    await db.pool.query("UPDATE platform_events SET processed_at = NULL WHERE id = $1", [ev.id]);
    await consume();
    assert.equal((await messages("event_id = $1", [ev.id])).length, first.length);
  });
});

describe("events from the existing flows -> default system workflows", () => {
  test("invite sent: the agency owner gets a bell item (not the person who invited)", async () => {
    const r = await call("inviteSubAccountStaff", as("subAdmin"), { accountId: "S1", email: "new.one@example.test", firstName: "New", lastName: "One", role: "staff" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await consume();
    const ev = (await events("account.invited")).find((e) => e.payload.invitee.email === "new.one@example.test");
    assert.equal(ev.sub_account_id, "S1");
    assert.equal(ev.actor.id, "subAdmin");
    const ms = await messages("event_id = $1", [ev.id]);
    assert.deepEqual(ms.map((m) => [m.channel, m.user_id]), [["in_app", "agencyOwner"]]);
    assert.match(ms[0].title, /New invitation: new\.one@example\.test/);
    assert.match(ms[0].body, /invited New One to Sub One as Staff/);
    await dispatch();
    const { rows } = await db.pool.query("SELECT * FROM staff_notifications WHERE id = $1", [`pm_${ms[0].id}`]);
    assert.equal(rows[0].user_id, "agencyOwner");
    assert.equal(rows[0].type, "platform_account");
    assert.equal((await messages("id = $1", [ms[0].id]))[0].status, "sent");
  });

  test("invitation accepted (invite link): bell + email to the agency owner", async () => {
    const link = await call("createSubAccountInvite", as("agencyOwner"), { accountId: "S1", role: "staff", restrictEmail: "joiner@example.test" });
    assert.equal(link.status, 200, JSON.stringify(link.json));
    assert.ok((await events("account.invited")).some((e) => e.payload.invitee.email === "joiner@example.test"), "an email-restricted link is an invitation");
    await db.pool.query("INSERT INTO users (id, email, status, role, agency_id) VALUES ('joiner', 'joiner@example.test', 'active', 'staff', 'A1') ON CONFLICT DO NOTHING");
    const res = await app.inject({ method: "POST", url: "/v1/callables/acceptSubAccountInvite", headers: { authorization: "Bearer tok:joiner" }, payload: { token: link.json.token } });
    assert.equal(res.statusCode, 200, res.body);
    await consume();
    const [ev] = await events("account.invitation_accepted");
    assert.equal(ev.user_id, "joiner");
    const ms = await messages("event_id = $1", [ev.id]);
    assert.deepEqual(ms.map((m) => m.channel).sort(), ["email", "in_app"]);
    platformMails.length = 0;
    await dispatch();
    assert.equal(platformMails.length, 1);
    assert.equal(platformMails[0].to.toLowerCase(), "agencyowner@example.test");
    assert.match(platformMails[0].subject, /joined Sub One/);
    assert.equal(platformMails[0].idempotencyKey, `pm:${ms.find((m) => m.channel === "email").id}`);
    assert.match(platformMails[0].html, /\/v1\/pm\/open\?t=/, "open pixel");
  });

  test("user disabled / enabled: account.disabled emails the person; enabling is its own event", async () => {
    platformMails.length = 0;
    const off = await call("setUserStatus", as("platform"), { uid: "staffNoEdit", status: "suspended" });
    assert.equal(off.status, 200, JSON.stringify(off.json));
    const on = await call("setUserStatus", as("platform"), { uid: "staffNoEdit", status: "active" });
    assert.equal(on.status, 200, JSON.stringify(on.json));
    await consume();
    assert.equal((await events("account.disabled")).filter((e) => e.user_id === "staffNoEdit").length, 1);
    assert.equal((await events("account.enabled")).filter((e) => e.user_id === "staffNoEdit").length, 1);
    await dispatch();
    const mail = platformMails.find((m) => m.to.toLowerCase() === "staffnoedit@example.test");
    assert.ok(mail, JSON.stringify(platformMails.map((m) => m.to)));
    assert.match(mail.subject, /Your access to Agency One was turned off/);
  });

  test("sub-account paused: account.disabled about the sub-account reaches its admins", async () => {
    const r = await call("subAccountLifecycle", as("agencyOwner"), { accountId: "S1", action: "pause", reason: "Holiday" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    await call("subAccountLifecycle", as("agencyOwner"), { accountId: "S1", action: "resume" });
    await consume();
    const ev = (await events("account.disabled")).find((e) => e.payload.scope === "sub_account");
    assert.equal(ev.sub_account_id, "S1");
    const to = (await messages("event_id = $1", [ev.id])).map((m) => m.user_id).sort();
    assert.ok(to.includes("subAdmin") && to.includes("owner1"), to.join(","));
    assert.ok((await events("account.enabled")).some((e) => e.payload.scope === "sub_account"));
  });
});

describe("support tickets (triggers) -> highlight and pop-up", () => {
  const doc = (extra) => JSON.stringify({ subject: "Phone not ringing", status: "open", created_by: "staff", agency_id: "A1", sub_account_id: "S1", requester: { name: "Sam", email: "staff@example.test" }, message_count: 1, last_from: "user", ...extra });
  test("created, replied, resolved, reopened", async () => {
    await db.pool.query("INSERT INTO app_support_requests (id, sub_account_id, doc) VALUES ('req1', 'S1', $1)", [doc({})]);
    await db.pool.query("INSERT INTO app_support_messages (id, sub_account_id, doc) VALUES ('msg1', 'S1', $1)", [JSON.stringify({ request_id: "req1", kind: "team", internal: false, body: "Fixed it.", created_by_name: "Support" })]);
    await db.pool.query("INSERT INTO app_support_messages (id, sub_account_id, doc) VALUES ('note1', 'S1', $1)", [JSON.stringify({ request_id: "req1", kind: "note", internal: true, body: "internal" })]);
    await db.pool.query("UPDATE app_support_requests SET doc = $1 WHERE id = 'req1'", [doc({ status: "solved", last_from: "team" })]);
    await db.pool.query("UPDATE app_support_requests SET doc = $1 WHERE id = 'req1'", [doc({ status: "open", message_count: 3 })]);
    const topics = (await db.pool.query("SELECT topic FROM platform_events WHERE payload #>> '{ticket,id}' = 'req1' ORDER BY id")).rows.map((r) => r.topic);
    assert.deepEqual(topics, ["ticket.created", "ticket.replied", "ticket.resolved", "ticket.reopened"]);
    await consume();
    await dispatch();
    const mine = await api("GET", "/v1/me/platform-messages", as("staff"));
    assert.equal(mine.status, 200);
    const hl = mine.json.highlights.find((m) => /Support replied/.test(m.title));
    assert.ok(hl, JSON.stringify(mine.json));
    assert.equal(hl.link, "/account/S1/support");
    const pop = mine.json.popups.find((m) => /resolved/.test(m.title));
    assert.ok(pop);
    assert.equal(pop.options.popup_mode, "once");
    // a pop-up shown once is gone on the next page load; a highlight clears after its click
    assert.equal((await api("POST", `/v1/me/platform-messages/${pop.id}/seen`, as("staff"))).json.ok, true);
    assert.equal((await api("POST", `/v1/me/platform-messages/${hl.id}/click`, as("staff"))).json.ok, true);
    const again = await api("GET", "/v1/me/platform-messages", as("staff"));
    assert.ok(!again.json.popups.some((m) => m.id === pop.id));
    assert.ok(!again.json.highlights.some((m) => m.id === hl.id));
    // nobody else can mark someone's message
    assert.equal((await api("POST", `/v1/me/platform-messages/${hl.id}/dismiss`, as("viewer"))).json.ok, false);
    const log = await api("GET", `/v1/platform/delivery-log?channel=popup`, as("platform"));
    assert.equal(log.json.messages.find((m) => m.id === pop.id).status, "read");
  });
});

describe("system workflows (Platform Settings)", () => {
  test("platform admins only; shipped rules listed; validation; edit, disable, restore", async () => {
    assert.equal((await api("GET", "/v1/platform/system-workflows", as("agencyOwner"))).status, 403);
    const list = await api("GET", "/v1/platform/system-workflows", as("platform"));
    assert.equal(list.status, 200);
    const keys = list.json.rules.map((r) => r.default_key).filter(Boolean).sort();
    assert.deepEqual(keys, ["account_disabled", "invite_accepted", "invite_expiring", "invite_sent", "ticket_reply", "ticket_resolved", "trial_ending_3"]);
    const bad = await api("POST", "/v1/platform/system-workflows", as("platform"), { name: "", event_type: "nope", actions: [] });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.error.details.errors.length >= 3);
    const shipped = list.json.rules.find((r) => r.default_key === "invite_sent");
    const edited = await api("PUT", `/v1/platform/system-workflows/${shipped.id}`, as("platform"), { ...shipped, name: "Invites (edited)", actions: [{ ...shipped.actions[0], title: "Edited {{invitee.email}}" }] });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.json.rule.name, "Invites (edited)");
    assert.equal((await api("POST", `/v1/platform/system-workflows/${shipped.id}/enabled`, as("platform"), { enabled: false })).json.rule.enabled, false);
    assert.equal((await api("DELETE", `/v1/platform/system-workflows/${shipped.id}`, as("platform"))).status, 400, "shipped rules are turned off, not deleted");
    const restored = await api("POST", `/v1/platform/system-workflows/${shipped.id}/restore`, as("platform"));
    assert.equal(restored.json.rule.name, "Invitation sent: tell the agency owners");
    assert.equal(restored.json.rule.enabled, true);
  });

  test("an admin's rule: audience role + agency conditions, delay, and a test send to the admin", async () => {
    const r = await api("POST", "/v1/platform/system-workflows", as("platform"), {
      name: "Trial started: welcome", event_type: "trial.started", delay_minutes: 60,
      conditions: { roles: ["agency_admin"], agency_ids: ["A1"] },
      actions: [{ channel: "popup", to: ["agency_admins", "platform_admins"], title: "Welcome to your {{trial.days_left}}-day trial", body: "Hi {{recipient.first_name|there}}", popup_mode: "until_dismissed" }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const id = r.json.rule.id;
    await emitPlatformEvent(db.pool, "trial.started", { scope: "agency", trial: { days_left: 14 } }, { agencyId: "A1", dedupeKey: "ts-a1" });
    await emitPlatformEvent(db.pool, "trial.started", { scope: "agency", trial: { days_left: 14 } }, { agencyId: "A2", dedupeKey: "ts-a2" });
    await consume();
    const ms = await messages("rule_id = $1", [id]);
    assert.deepEqual(ms.map((m) => m.user_id), ["agencyOwner"], "agency A1 only, agency admins only (not the platform admin)");
    assert.equal(ms[0].title, "Welcome to your 14-day trial");
    assert.ok(Date.parse(ms[0].send_at) > Date.now() + 50 * 60000, "the delay sets send_at");
    await dispatch();
    assert.equal((await messages("id = $1", [ms[0].id]))[0].status, "queued", "not sent before its time");
    const t = await api("POST", `/v1/platform/system-workflows/${id}/test`, as("platform"));
    assert.equal(t.status, 200, JSON.stringify(t.json));
    assert.deepEqual(t.json.sent.map((x) => [x.channel, x.status]), [["popup", "sent"]]);
    const mine = await api("GET", "/v1/me/platform-messages", as("platform"));
    assert.ok(mine.json.popups.some((m) => /^\[Test\] Welcome to your 3-day trial/.test(m.title)), JSON.stringify(mine.json.popups));
    assert.equal((await api("DELETE", `/v1/platform/system-workflows/${id}`, as("platform"))).json.deleted, true);
  });
});

describe("sweeps", () => {
  test("invitation expiring within 2 days: one event, an email to the invited address", async () => {
    await db.pool.query(`INSERT INTO sub_account_invitations (id, token, sub_account_id, agency_id, role, restrict_email, expires_at, max_uses, data)
      VALUES ('inv_exp', 'inv_tok_exp', 'S1', 'A1', 'staff', 'later@example.test', now() + interval '1 day', 1, '{"sub_account_name":"Sub One"}')`);
    assert.equal(await sweepInvitations(db.pool, { appUrl: cfg.appUrl }), 1);
    assert.equal(await sweepInvitations(db.pool, { appUrl: cfg.appUrl }), 0, "once per invitation");
    await consume();
    platformMails.length = 0;
    await dispatch();
    const mail = platformMails.find((m) => m.to === "later@example.test");
    assert.ok(mail);
    assert.match(mail.subject, /Your invitation to Sub One expires soon/);
    assert.match(mail.html, /https:\/\/app\.example\.test\/join\/inv_tok_exp/);
  });

  test("trial ending in 3 days: once; bell + highlight banner for the agency owner", async () => {
    const now = Date.now();
    await db.pool.query(`INSERT INTO billing_accounts (id, scope, owner_id, agency_id, status, plan_id, doc) VALUES ('agency_A2', 'agency', 'A2', 'A2', 'trialing', 'pro', $1)
      ON CONFLICT (id) DO UPDATE SET status = 'trialing', doc = EXCLUDED.doc`, [JSON.stringify({ trial_end: now + 2.5 * 86400000 })]);
    assert.equal(await sweepTrials(db.pool, { now }), 1);
    assert.equal(await sweepTrials(db.pool, { now: now + 60000 }), 0);
    await consume();
    const [ev] = (await events("trial.ending")).filter((e) => e.agency_id === "A2");
    assert.equal(ev.payload.trial.days_left, 3);
    const ms = await messages("event_id = $1", [ev.id]);
    assert.deepEqual(ms.map((m) => [m.channel, m.user_id]).sort(), [["highlight", "otherOwner"], ["in_app", "otherOwner"]]);
  });
});

describe("broadcasts", () => {
  test("audiences: all, role, agency, sub-account, plan status", async () => {
    const all = await audienceCount(db.pool, {});
    const owners = await audienceCount(db.pool, { roles: ["agency_admin"] });
    const a2 = await audienceCount(db.pool, { agency_ids: ["A2"] });
    const s2 = await audienceCount(db.pool, { sub_account_ids: ["S2"] });
    const trial = await audienceCount(db.pool, { trial_status: "trialing" });
    assert.ok(all > owners && owners >= 2, `${all} / ${owners}`);
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM users WHERE agency_id = 'A2' AND coalesce(status, 'active') = 'active' AND id NOT LIKE 'pending%' AND coalesce((data->>'pending_signup')::boolean, false) = false");
    assert.equal(a2, rows[0].n);
    assert.ok(s2 >= 2, "S2's team and its agency's owner");
    assert.equal(trial, a2, "A2 is the agency on a trial");
    assert.equal(await audienceCount(db.pool, { roles: ["agency_admin"], agency_ids: ["A1"] }), 1);
    const preview = await api("POST", "/v1/platform/broadcasts/audience", as("platform"), { audience: { roles: ["agency_admin"] } });
    assert.equal(preview.json.count, owners);
    assert.ok(preview.json.sample.every((p) => p.role === "Agency Owner"));
  });

  test("compose, test send, send now, statistics, unsubscribe", async () => {
    const bad = await api("POST", "/v1/platform/broadcasts", as("platform"), { type: "offer", title: "", body: "", channels: [] });
    assert.equal(bad.status, 400);
    const c = await api("POST", "/v1/platform/broadcasts", as("platform"), {
      type: "newsletter", title: "December news", body: "Hello!\n\nWhat's new this month.", cta_label: "Read more", cta_url: "/dashboard",
      channels: ["email", "in_app", "highlight"], audience: { agency_ids: ["A1"], roles: ["agency_admin"] },
    });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const id = c.json.broadcast.id;
    assert.equal(c.json.broadcast.status, "draft");
    platformMails.length = 0;
    const t = await api("POST", `/v1/platform/broadcasts/${id}/test`, as("platform"));
    assert.equal(t.status, 200, JSON.stringify(t.json));
    assert.deepEqual(t.json.sent.map((x) => x.status), ["sent", "sent", "sent"]);
    assert.equal(platformMails[0].to, "platform@example.test");
    assert.match(platformMails[0].subject, /^\[Test\] December news/);
    const s = await api("POST", `/v1/platform/broadcasts/${id}/send`, as("platform"));
    assert.equal(s.status, 200, JSON.stringify(s.json));
    assert.equal(s.json.recipients, 1);
    assert.equal((await api("POST", `/v1/platform/broadcasts/${id}/send`, as("platform"))).status, 400, "never sent twice");
    platformMails.length = 0;
    await dispatch();
    const mail = platformMails.find((m) => m.to.toLowerCase() === "agencyowner@example.test");
    assert.ok(mail);
    assert.match(mail.html, /Unsubscribe from the newsletter/);
    assert.match(mail.headers["List-Unsubscribe"], /\/v1\/unsubscribe\/platform\?t=/);
    const stats = await api("GET", `/v1/platform/broadcasts/${id}/stats`, as("platform"));
    assert.equal(stats.json.total.sent, 3);
    assert.equal(stats.json.total.read, 0);
    // the bell item read -> counted as read
    await db.pool.query("UPDATE staff_notifications SET read = true WHERE id IN (SELECT 'pm_' || id FROM platform_messages WHERE broadcast_id = $1 AND channel = 'in_app' AND source = 'broadcast')", [id]);
    // the email opened (pixel)
    const pixel = /\/v1\/pm\/open\?t=([^"]+)"/.exec(mail.html)[1];
    assert.equal((await app.inject({ method: "GET", url: `/v1/pm/open?t=${pixel}` })).statusCode, 200);
    const stats2 = await api("GET", `/v1/platform/broadcasts/${id}/stats`, as("platform"));
    assert.equal(stats2.json.total.read, 2);
    // unsubscribe: GET asks, POST does it; the next newsletter email is skipped, maintenance cannot be turned off
    const tok = decodeURIComponent(/t=([^>]+)>/.exec(mail.headers["List-Unsubscribe"])[1]);
    const ask = await app.inject({ method: "GET", url: `/v1/unsubscribe/platform?t=${encodeURIComponent(tok)}` });
    assert.match(ask.body, /Unsubscribe from the newsletter\?/);
    assert.equal((await db.pool.query("SELECT 1 FROM platform_notification_prefs WHERE user_id = 'agencyOwner'")).rowCount, 0, "GET never unsubscribes");
    const done = await app.inject({ method: "POST", url: `/v1/unsubscribe/platform?t=${encodeURIComponent(tok)}`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "List-Unsubscribe=One-Click" });
    assert.equal(done.statusCode, 200, done.body);
    assert.match(done.body, /You're unsubscribed/);
    const forged = await app.inject({ method: "POST", url: `/v1/unsubscribe/platform?t=${encodeURIComponent(signerFor("other").sign({ u: "agencyOwner", c: "newsletter" }))}` });
    assert.equal(forged.statusCode, 400);
    const prefs = await api("GET", "/v1/me/notification-preferences", as("agencyOwner"));
    assert.equal(prefs.json.categories.find((x) => x.id === "newsletter").email, false);
    assert.equal(prefs.json.categories.find((x) => x.id === "maintenance").locked, true);
    const c2 = await api("POST", "/v1/platform/broadcasts", as("platform"), { type: "newsletter", title: "January news", body: "More news.", channels: ["email", "in_app"], audience: { agency_ids: ["A1"], roles: ["agency_admin"] } });
    await api("POST", `/v1/platform/broadcasts/${c2.json.broadcast.id}/send`, as("platform"));
    await dispatch();
    const next = await messages("broadcast_id = $1 AND source = 'broadcast'", [c2.json.broadcast.id]);
    assert.deepEqual(next.map((m) => [m.channel, m.status]).sort(), [["email", "skipped"], ["in_app", "sent"]]);
    // a person's own preferences: the maintenance switch cannot be stored as off
    await api("PUT", "/v1/me/notification-preferences", as("agencyOwner"), { prefs: { maintenance: { email: false }, offer: { in_app: false } } });
    const p2 = await api("GET", "/v1/me/notification-preferences", as("agencyOwner"));
    assert.equal(p2.json.categories.find((x) => x.id === "maintenance").email, true);
    assert.equal(p2.json.categories.find((x) => x.id === "offer").in_app, false);
  });

  test("a scheduled maintenance notice: announced, banner for everyone (signed out too), sent on schedule, cancel ends it", async () => {
    const start = new Date(Date.now() + 2 * 3600000).toISOString();
    const end = new Date(Date.now() + 4 * 3600000).toISOString();
    const sendAt = new Date(Date.now() + 3600000).toISOString();
    const c = await api("POST", "/v1/platform/broadcasts", as("platform"), { type: "maintenance", title: "Database upgrade", body: "The app is read-only for about 2 hours.", channels: ["email"], starts_at: start, ends_at: end, send_at: sendAt });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const id = c.json.broadcast.id;
    const s = await api("POST", `/v1/platform/broadcasts/${id}/send`, as("platform"));
    assert.equal(s.json.scheduled, true);
    assert.deepEqual((await app.inject({ method: "GET", url: "/v1/platform-notices" })).json().maintenance, [], "not announced before its send time");
    assert.equal(await sendDueBroadcasts(db.pool, { now: Date.now() }), 0);
    assert.equal(await sendDueBroadcasts(db.pool, { now: Date.now() + 3601000 }), 1, "sent when its time comes");
    const people = (await messages("broadcast_id = $1 AND source = 'broadcast'", [id])).length;
    assert.equal(people, await audienceCount(db.pool, {}), "maintenance goes to everyone");
    const notices = (await app.inject({ method: "GET", url: "/v1/platform-notices" })).json().maintenance;
    assert.deepEqual(notices.map((n) => [n.id, n.state]), [[id, "upcoming"]]);
    // maintenance email: no unsubscribe line
    platformMails.length = 0;
    await dispatch();
    assert.ok(platformMails.length > 0 && platformMails.every((m) => !/Unsubscribe/.test(m.html) && !m.headers));
    const cancel = await api("POST", `/v1/platform/broadcasts/${id}/cancel`, as("platform"));
    assert.equal(cancel.status, 200, JSON.stringify(cancel.json));
    assert.deepEqual((await app.inject({ method: "GET", url: "/v1/platform-notices" })).json().maintenance, []);
  });

  test("delivery log: filters, who got what", async () => {
    const all = await api("GET", "/v1/platform/delivery-log?limit=5", as("platform"));
    assert.equal(all.status, 200);
    assert.equal(all.json.messages.length, 5);
    assert.ok(all.json.nextCursor);
    const more = await api("GET", `/v1/platform/delivery-log?limit=5&cursor=${encodeURIComponent(all.json.nextCursor)}`, as("platform"));
    assert.ok(!more.json.messages.some((m) => all.json.messages.some((x) => x.id === m.id)));
    const skipped = await api("GET", "/v1/platform/delivery-log?status=skipped", as("platform"));
    assert.ok(skipped.json.messages.length >= 1 && skipped.json.messages.every((m) => m.status === "skipped" && m.error));
    const emails = await api("GET", "/v1/platform/delivery-log?channel=email&q=agencyOwner", as("platform"));
    assert.ok(emails.json.messages.length >= 1 && emails.json.messages.every((m) => m.channel === "email"));
    assert.equal((await api("GET", "/v1/platform/delivery-log", as("agencyOwner"))).status, 403);
  });
});
