/**
 * Support desk ticket events reach the platform event system (src/support/desk/events.js platformEventOf):
 *   - a resolved case writes ONE platform_events row (ticket.resolved) and the built-in "Ticket resolved: pop-up" is
 *     queued for the requester; the customer's "We resolved your case" e-mail goes out once, and no System workflow
 *     queues a second e-mail;
 *   - an agent reply is ticket.replied (built-in "Support replied" highlight);
 *   - every desk case has a request thread row (app_support_requests) whose triggers already raise ticket.*: the desk
 *     does not emit the same event a second time (that would be two pop-ups);
 *   - an SLA breach is sla.breached;
 *   - a requester without a login is never "reached" through the agency's admins.
 * Mail is a fake: nothing leaves the machine.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { getDesk, receiveDeskEmail } from "../src/support/deskApi.js";
import { supportInbox } from "../src/support/desk/inbox.js";
import { platformEventOf, createTicketEvents } from "../src/support/desk/events.js";
import { createPlatformEventConsumer } from "../src/platformEvents/worker.js";
import { ensureDefaultRules, recipientsFor } from "../src/platformEvents/store.js";
import { DEFAULT_RULES, EVENT_TYPES } from "../src/platformEvents/model.js";

const SECRET = "desk-pe-secret";
let db;
let app;
const sent = [];
before(async () => {
  process.env.APP_ORIGIN ??= "https://crm.example.test";
  db = await startPg();
  await seedTenancy(db.pool);
  for (const uid of ["staff", "subAdmin", "owner1"]) await db.pool.query("UPDATE users SET email = $2 WHERE id = $1", [uid, `${uid}@example.test`]);
  await ensureDefaultRules(db.pool);
  const email = { send: async (m) => { sent.push(m); return { id: `m${sent.length}` }; } };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: email, supportDeskSecret: SECRET } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const ok = async (uid, body) => {
  const r = await app.inject({ method: "POST", url: "/v1/callables/support", headers: auth(uid), payload: body });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};
const eventsOf = async (caseId, topic) => (await db.pool.query("SELECT * FROM platform_events WHERE topic = $1 AND payload #>> '{ticket,id}' = $2 ORDER BY id", [topic, caseId])).rows;
const consume = async () => {
  const w = createPlatformEventConsumer({ pool: db.pool, appUrl: "https://crm.example.test" });
  for (let k; (k = await w.runOnce()) > 0;);
};
const messagesOf = async (eventIds) => (await db.pool.query("SELECT * FROM platform_messages WHERE event_id = ANY($1::bigint[]) ORDER BY id", [eventIds])).rows;
const caseRow = async (id) => (await db.pool.query("SELECT * FROM support_cases WHERE id = $1", [id])).rows[0];

describe("the built-in ticket workflows are in-app only", () => {
  test("no default ticket rule sends an e-mail (the desk already e-mails the customer)", () => {
    const ticketRules = DEFAULT_RULES.filter((r) => /^(ticket|sla)\./.test(r.event_type));
    assert.deepEqual(ticketRules.map((r) => r.event_type).sort(), ["ticket.replied", "ticket.resolved"]);
    for (const r of ticketRules) for (const a of r.actions) assert.notEqual(a.channel, "email", r.default_key);
    assert.ok(EVENT_TYPES.has("sla.breached"));
  });
});

describe("a desk case (e-mail to support) -> platform events", () => {
  const inbox = supportInbox({ SES_INBOUND_DOMAIN: "reply.example.test" }, { secret: SECRET });
  let id;

  test("opened by e-mail: ticket.created once", async () => {
    await ok("platform", { action: "desk_agent_save", agent: { uid: "platform", levels: ["L1", "L2"], capacity: 8, is_manager: true } });
    const r = await receiveDeskEmail(db.pool, inbox, { recipients: ["support@reply.example.test"], fromEmail: "staff@example.test", subject: "Invoices are blank", text: "The PDF has no lines.", messageId: "<pe1@mail.test>", inReplyTo: "", references: "", files: [] });
    assert.equal(r.outcome, "case_created");
    id = r.caseId;
    const created = await eventsOf(id, "ticket.created");
    assert.equal(created.length, 1, "one ticket.created, not one from the desk and one from the old request row");
    assert.equal(created[0].user_id, "staff");
  });

  test("resolved: one platform_events row, the pop-up is queued for the requester, the e-mail goes out once", async () => {
    sent.length = 0;
    await ok("platform", { action: "desk_reply", caseId: id, message: "Fixed: regenerate the invoice.", then: "resolved", summary: "Template cache cleared." });
    assert.equal((await caseRow(id)).status, "resolved");

    const resolved = await eventsOf(id, "ticket.resolved");
    assert.equal(resolved.length, 1, JSON.stringify(resolved.map((e) => e.dedupe_key)));
    const ev = resolved[0];
    assert.equal(ev.user_id, "staff");
    assert.equal(ev.agency_id, (await caseRow(id)).agency_id);
    assert.equal(ev.payload.ticket.subject, "Invoices are blank");
    assert.ok(ev.payload.ticket.link, "the pop-up's button has somewhere to go");

    const replied = await eventsOf(id, "ticket.replied");
    assert.equal(replied.length, 1, "the agent's answer is ticket.replied, once");

    await consume();
    const msgs = await messagesOf([ev.id, replied[0].id]);
    const popups = msgs.filter((m) => m.channel === "popup");
    assert.equal(popups.length, 1, "built-in 'Ticket resolved: pop-up' queued");
    assert.equal(popups[0].user_id, "staff");
    assert.match(popups[0].title, /resolved/);
    assert.equal(msgs.filter((m) => m.channel === "highlight" && m.user_id === "staff").length, 1, "built-in 'Support replied' highlight");
    assert.deepEqual(msgs.filter((m) => m.channel === "email"), [], "no System workflow e-mail on top of the desk's");

    const resolvedMails = sent.filter((m) => m.to === "staff@example.test" && /Resolved:/.test(m.subject));
    assert.equal(resolvedMails.length, 1, JSON.stringify(sent.map((m) => [m.to, m.subject])));
  });

  test("an SLA breach raises sla.breached (no built-in rule: nobody is messaged by default)", async () => {
    const r = await receiveDeskEmail(db.pool, inbox, { recipients: ["support@reply.example.test"], fromEmail: "staff@example.test", subject: "Late one", text: "Still waiting.", messageId: "<pe2@mail.test>", inReplyTo: "", references: "", files: [] });
    const late = r.caseId;
    await db.pool.query("UPDATE support_sla_milestones SET started_at = now() - interval '400 days', target_minutes = 1 WHERE case_id = $1 AND kind = 'first_response'", [late]);
    await getDesk(db.pool).tick();
    const breached = (await db.pool.query("SELECT * FROM platform_events WHERE topic = 'sla.breached' AND payload #>> '{ticket,id}' = $1", [late])).rows;
    assert.equal(breached.length, 1);
    assert.equal(breached[0].payload.sla.milestone, "first_response");
    await getDesk(db.pool).tick();
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM platform_events WHERE topic = 'sla.breached' AND payload #>> '{ticket,id}' = $1", [late])).rows[0].n, 1, "once per milestone");
    await consume();
    assert.deepEqual(await messagesOf([breached[0].id]), []);
  });
});

describe("a case opened from the in-app Support page", () => {
  test("its old request row already raises the events: the desk adds no second ticket.created / ticket.resolved", async () => {
    const r = await ok("staff", { action: "create", topic: "bug", subject: "Widget case", message: "Something broke.", accountId: "S1", path: "/account/S1/contacts" });
    const id = r.request.id;
    assert.equal((await eventsOf(id, "ticket.created")).length, 1);
    await ok("platform", { action: "desk_transition", caseId: id, to: "resolved", summary: "Done." });
    assert.equal((await eventsOf(id, "ticket.resolved")).length, 1);
    await consume();
    const popups = (await messagesOf((await eventsOf(id, "ticket.resolved")).map((e) => e.id))).filter((m) => m.channel === "popup");
    assert.equal(popups.length, 1, "one pop-up, not two");
  });
});

describe("mapping and scope", () => {
  const c = { id: "c1", number: 7, subject: "S", status: "resolved", requester_uid: null, requester_email: "guest@example.org", requester_name: "Guest Person", agency_id: "A1", sub_account_id: "S1", updated_at: "2026-12-07T10:00:00.000Z" };
  test("types: agent reply -> ticket.replied, sla_breach -> sla.breached, internal moves -> nothing; a dedupe key each", () => {
    assert.equal(platformEventOf("ticket.updated", { case: c, change: "agent_reply", text: "Hi" })[0], "ticket.replied");
    assert.equal(platformEventOf("ticket.updated", { case: c, change: "sla_breach", milestone: "resolution" })[0], "sla.breached");
    assert.equal(platformEventOf("ticket.updated", { case: c, change: "status" }), null);
    assert.equal(platformEventOf("ticket.updated", { case: c, change: "escalated" }), null);
    assert.equal(platformEventOf("ticket.resolved", { case: c, legacy_thread: true }), null, "the old row's trigger carries it");
    assert.equal(platformEventOf("ticket.updated", { case: c, change: "sla_breach", milestone: "resolution", legacy_thread: true })[0], "sla.breached");
    const [, payload, scope] = platformEventOf("ticket.resolved", { case: c });
    assert.equal(payload.ticket.link, "/support/c1");
    assert.equal(scope.dedupeKey, "desk:ticket.resolved:c1:2026-12-07T10:00:00.000Z");
  });

  test("a requester without a login: 'The person it's about' is their address, never the agency's admins", async () => {
    const ev = { topic: "ticket.resolved", user_id: null, agency_id: "A1", sub_account_id: "S1", payload: platformEventOf("ticket.resolved", { case: c })[1] };
    const who = await recipientsFor(db.pool, ["subject"], ev);
    assert.deepEqual(who.map((r) => [r.id, r.email]), [[null, "guest@example.org"]]);
    const none = await recipientsFor(db.pool, ["subject"], { ...ev, payload: { ticket: { id: "c2" } } });
    assert.deepEqual(none, []);
  });

  test("a failed platform write never stops the customer's e-mail", async () => {
    const mails = [];
    const emit = createTicketEvents({ deliver: async (t) => { mails.push(t); return "ok"; }, emitPlatform: async () => { throw new Error("db down"); } });
    assert.equal(await emit({}, "ticket.resolved", { case: c }), "ok");
    assert.deepEqual(mails, ["ticket.resolved"]);
  });
});
