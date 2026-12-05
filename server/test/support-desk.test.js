/**
 * Support desk on a real PostgreSQL (src/support/desk, 999zz_support_desk.sql, docs/vps/SUPPORT_DESK.md): a widget
 * request becomes a case (auto-triage, SLA clocks, routing, acknowledgement quoting the SLA), the old request follows
 * the case's status, the agent console actions, entitlement (Free gets the upgrade answer), the reopen window, the
 * immutable timeline, the worker minute (auto-assign, SLA breach -> manager, L1 -> L2 timer, auto-close), the migration
 * of old requests, email-to-case with threading, the public web form and satisfaction survey, reports.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { getDesk, receiveDeskEmail } from "../src/support/deskApi.js";
import { supportStore } from "../src/support/index.js";
import { supportInbox, caseReplyAddress, csatToken } from "../src/support/desk/inbox.js";

const SECRET = "desk-test-secret";
let db;
let app;
const sent = [];
before(async () => {
  process.env.APP_ORIGIN ??= "https://crm.example.test"; // e-mail buttons need the app's address
  db = await startPg();
  await seedTenancy(db.pool);
  for (const uid of ["staff", "subAdmin", "viewer", "owner1", "outsider"]) await db.pool.query("UPDATE users SET email = $2 WHERE id = $1", [uid, `${uid}@example.test`]);
  const email = { send: async (m) => { sent.push(m); return { id: `m${sent.length}` }; } };
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], supportEmail: email, supportDeskSecret: SECRET } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (uid, body) => app.inject({ method: "POST", url: "/v1/callables/support", headers: auth(uid), payload: body });
const ok = async (uid, body, code = 200) => {
  const r = await call(uid, body);
  assert.equal(r.statusCode, code, r.body);
  return r.json();
};
const caseRow = async (id) => (await db.pool.query("SELECT * FROM support_cases WHERE id = $1", [id])).rows[0];
const legacy = async (id) => (await supportStore(db.pool).collection("SupportRequest").doc(id).get()).data();
const events = async (id) => (await db.pool.query("SELECT type, from_status, to_status, payload FROM case_events WHERE case_id = $1 ORDER BY at, id", [id])).rows;
const desk = () => getDesk(db.pool);

describe("a widget request becomes a case", () => {
  let id;
  test("created: auto-triage, severity from the topic, module from the page, SLA clocks, acknowledgement quoting the SLA", async () => {
    sent.length = 0;
    const r = await ok("staff", { action: "create", topic: "bug", subject: "Import is stuck", message: "The CSV import stopped at 40%.", accountId: "S1", path: "/account/S1/contacts" });
    id = r.request.id;
    assert.equal(r.case.severity, "P3");
    const c = await caseRow(id);
    assert.equal(c.status, "triage"); // no agents yet
    assert.equal(c.product_module, "contacts");
    assert.equal(c.tier, "gold");
    assert.equal(c.channel, "widget");
    assert.equal(c.queue_id, "general");
    const ms = (await db.pool.query("SELECT kind, target_minutes, calendar_id FROM support_sla_milestones WHERE case_id = $1 ORDER BY kind", [id])).rows;
    assert.deepEqual(ms.map((m) => [m.kind, m.target_minutes, m.calendar_id]), [["first_response", 540, "business_in"], ["resolution", 2700, "business_in"]]);
    assert.deepEqual((await events(id)).map((e) => e.type), ["created", "status", "queued"]);
    const toRequester = sent.filter((m) => m.to === "staff@example.test");
    assert.equal(toRequester.length, 1, JSON.stringify(sent.map((m) => m.subject)));
    assert.match(toRequester[0].subject, /\[Case #\d+\] We got your request/);
    assert.match(toRequester[0].html + toRequester[0].text, /First response within/);
    assert.match(toRequester[0].text, /1 business day/);
  });

  test("the support team: agents, auto-assignment in the worker minute (load-balanced)", async () => {
    assert.equal((await call("staff", { action: "desk_queue" })).statusCode, 403);
    await ok("platform", { action: "desk_agent_save", agent: { uid: "platform", levels: ["L1", "L2"], capacity: 8, is_manager: true } });
    const out = await desk().tick();
    assert.equal(out.assigned >= 1, true);
    const c = await caseRow(id);
    assert.equal(c.assignee_uid, "platform");
    assert.equal(c.status, "assigned");
    assert.equal((await legacy(id)).assignee, "platform");
    const q = await ok("platform", { action: "desk_queue", view: "mine" });
    assert.ok(q.items.some((i) => i.id === id && i.sla?.kind === "first_response"));
    const counts = await ok("platform", { action: "desk_counts" });
    assert.ok(counts.mine >= 1);
    assert.equal(counts.presence, "online"); // the agent's own presence, for the console's toggle
  });

  test("an answer from the old inbox: first response met, Waiting on Customer; the customer replies: In Progress", async () => {
    await ok("platform", { action: "admin_reply", requestId: id, message: "Which file did you import?" });
    let c = await caseRow(id);
    assert.equal(c.status, "waiting_on_customer");
    assert.ok(c.first_response_at);
    const fr = (await db.pool.query("SELECT met_at FROM support_sla_milestones WHERE case_id = $1 AND kind = 'first_response'", [id])).rows[0];
    assert.ok(fr.met_at);
    const res = (await db.pool.query("SELECT pause_started_at FROM support_sla_milestones WHERE case_id = $1 AND kind = 'resolution'", [id])).rows[0];
    assert.ok(res.pause_started_at, "the resolution clock pauses while waiting on the customer");
    assert.equal((await legacy(id)).status, "answered");
    await ok("staff", { action: "reply", requestId: id, message: "contacts.csv, 3 MB." });
    c = await caseRow(id);
    assert.equal(c.status, "in_progress");
    assert.equal((await legacy(id)).status, "open");
  });

  test("console: detail with customer context and timeline, severity, escalation needs a handoff summary", async () => {
    const d = await ok("platform", { action: "desk_case", caseId: id });
    assert.equal(d.case.id, id);
    assert.equal(d.context.agency.name, "Agency One");
    assert.equal(d.context.sub_account.name, "Sub One");
    assert.equal(d.context.entitlement.tier, "gold");
    assert.ok(d.timeline.some((e) => e.type === "agent_reply"));
    assert.ok(d.messages.items.length >= 3);
    assert.ok(d.allowed.includes("resolved"));
    const up = await ok("platform", { action: "desk_update", caseId: id, changes: { severity: "P2" } });
    assert.equal(up.case.severity, "P2");
    assert.equal((await legacy(id)).priority, "high");
    assert.equal((await call("platform", { action: "desk_escalate", caseId: id, to: "L2", summary: "" })).statusCode, 400);
    const esc = await ok("platform", { action: "desk_escalate", caseId: id, to: "L2", summary: "Import worker stalls on row 4,000; logs attached." });
    assert.equal(esc.case.level, "L2");
    assert.equal(esc.case.status, "escalated");
    await ok("platform", { action: "desk_transition", caseId: id, to: "in_progress" });
  });

  test("resolve with a summary: the customer gets the summary and the CSAT survey; rates 1-5 once", async () => {
    sent.length = 0;
    const r = await ok("platform", { action: "desk_reply", caseId: id, message: "Fixed: the import resumed.", then: "resolved", summary: "Restarted the import worker." });
    assert.equal(r.case.status, "resolved");
    assert.equal((await legacy(id)).status, "solved");
    const mail = sent.find((m) => /Resolved:/.test(m.subject));
    assert.ok(mail, JSON.stringify(sent.map((m) => m.subject)));
    assert.match(mail.html, /help-desk\/feedback\//);
    assert.match(mail.text, /Restarted the import worker/);
    const got = await ok("staff", { action: "get", requestId: id });
    assert.equal(got.case.can_rate, true);
    assert.equal((await call("staff", { action: "csat", requestId: id, score: 9 })).statusCode, 400);
    const rated = await ok("staff", { action: "csat", requestId: id, score: 5, comment: "Quick, thanks" });
    assert.equal(rated.case.csat_score, 5);
    assert.equal((await call("staff", { action: "csat", requestId: id, score: 4 })).statusCode, 409);
    assert.equal((await call("subAdmin", { action: "csat", requestId: id, score: 1 })).statusCode, 404);
  });

  test("reopen: within 14 days a reply reopens (sticky to the last agent); after that it is refused", async () => {
    await ok("staff", { action: "reply", requestId: id, message: "It stopped again." });
    let c = await caseRow(id);
    assert.equal(c.status, "assigned");
    assert.equal(c.assignee_uid, "platform");
    assert.equal(c.reopen_count, 1);
    const ev = await events(id);
    assert.ok(ev.some((e) => e.type === "assigned" && e.payload.reason === "sticky"));
    await ok("platform", { action: "desk_transition", caseId: id, to: "resolved", summary: "Done." });
    await db.pool.query("UPDATE support_cases SET status = 'closed', resolved_at = now() - interval '20 days', closed_at = now() - interval '13 days' WHERE id = $1", [id]);
    const late = await call("staff", { action: "reply", requestId: id, message: "Still there?" });
    assert.equal(late.statusCode, 412, late.body);
    assert.match(late.json().error.message, /more than 14 days/);
    c = await caseRow(id);
    assert.equal(c.status, "closed");
  });

  test("the timeline is append-only", async () => {
    await assert.rejects(db.pool.query("UPDATE case_events SET type = 'x' WHERE case_id = $1", [id]), /append-only/);
    await assert.rejects(db.pool.query("DELETE FROM case_events WHERE case_id = $1", [id]), /append-only/);
  });
});

describe("entitlement", () => {
  test("Free agency: the upgrade answer instead of a case; Gold again opens cases", async () => {
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "free" } });
    const e = await ok("subAdmin", { action: "entitlement", accountId: "S1" });
    assert.equal(e.entitlement.tier, "free");
    assert.equal(e.entitlement.capabilities.open_case, false);
    const r = await call("subAdmin", { action: "create", topic: "question", subject: "How do I export?", message: "Where is the export?" });
    assert.equal(r.statusCode, 412, r.body);
    assert.equal(r.json().error.details.upgrade, true);
    // past due Gold: 14 days of grace
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "gold", past_due_since: new Date(Date.now() - 3 * 86400000).toISOString() } });
    assert.equal((await ok("subAdmin", { action: "entitlement" })).entitlement.status, "grace");
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "platinum" } });
    const list = await ok("platform", { action: "desk_entitlements" });
    assert.equal(list.items.find((x) => x.agency_id === "A1").tier, "platinum");
    const p = await ok("subAdmin", { action: "create", topic: "question", subject: "How do I export?", message: "Where is the export?" });
    const c = await caseRow(p.request.id);
    assert.equal(c.tier, "platinum");
    const ms = (await db.pool.query("SELECT target_minutes FROM support_sla_milestones WHERE case_id = $1 AND kind = 'first_response'", [c.id])).rows[0];
    assert.equal(ms.target_minutes, 1440); // Platinum P4: 1 day, 24x7
    await ok("platform", { action: "desk_entitlement_save", agencyId: "A1", entitlement: { plan: "gold" } });
  });
});

describe("the worker minute", () => {
  test("SLA breach -> manager notified; L1 -> L2 timer; auto-close after 7 days", async () => {
    const r = await ok("viewer", { action: "create", topic: "access", subject: "Cannot sign in", message: "The login page loops." });
    const id = r.request.id;
    assert.equal((await caseRow(id)).severity, "P2");
    await db.pool.query("UPDATE support_cases SET created_at = now() - interval '10 days', assignee_uid = NULL, status = 'triage' WHERE id = $1", [id]);
    await db.pool.query("UPDATE support_sla_milestones SET started_at = now() - interval '10 days' WHERE case_id = $1", [id]);
    await db.pool.query("UPDATE support_agents SET capacity = 0 WHERE uid = 'platform'"); // nobody can take it: it stays unassigned
    const out = await desk().tick();
    assert.ok(out.breaches >= 1, JSON.stringify(out));
    assert.ok(out.escalated >= 1, JSON.stringify(out));
    const c = await caseRow(id);
    assert.equal(c.level, "L2");
    assert.equal(c.status, "escalated");
    assert.equal(c.sla_state, "breached");
    const ev = (await events(id)).map((e) => e.type);
    assert.ok(ev.includes("sla_breach") && ev.includes("escalated"), ev.join(","));
    const bell = (await db.pool.query("SELECT title FROM staff_notifications WHERE user_id = 'platform' AND type = 'support_desk_breach'")).rows;
    assert.ok(bell.some((b) => /SLA breached/.test(b.title)));
    // a second minute sends nothing again
    const again = await desk().tick();
    assert.equal(again.breaches, 0);
    await db.pool.query("UPDATE support_agents SET capacity = 8 WHERE uid = 'platform'");

    await ok("platform", { action: "desk_transition", caseId: id, to: "resolved", summary: "Reset the session." });
    await db.pool.query("UPDATE support_cases SET resolved_at = now() - interval '8 days' WHERE id = $1", [id]);
    const closed = await desk().tick();
    assert.ok(closed.closed >= 1);
    assert.equal((await caseRow(id)).status, "closed");
    assert.equal((await caseRow(id)).close_reason, "auto");
  });
});

describe("console tools", () => {
  test("macros, merge, bulk, reports", async () => {
    const a = (await ok("owner1", { action: "create", topic: "billing", subject: "Invoice wrong", message: "The GST number is missing." })).request.id;
    const b = (await ok("owner1", { action: "create", topic: "billing", subject: "Invoice wrong again", message: "Same as before." })).request.id;
    assert.equal((await caseRow(a)).queue_id, "billing");
    const { macro } = await ok("platform", { action: "desk_macro_save", macro: { name: "Need details", body: "Hi {{name}}, can you send a screenshot for case {{case}}?", set_status: "waiting_on_customer" } });
    const applied = await ok("platform", { action: "desk_apply_macro", caseId: a, macroId: macro.id });
    assert.equal(applied.case.status, "waiting_on_customer");
    assert.ok(applied.messages.items.some((m) => /can you send a screenshot for case #\d+/.test(m.body)));
    const merged = await ok("platform", { action: "desk_merge", caseId: b, into: `#${(await caseRow(a)).number}` });
    assert.equal(merged.case.status, "closed");
    assert.equal(merged.case.merged_into, a);
    assert.ok((await events(a)).some((e) => e.type === "merge_received"));
    assert.equal((await call("owner1", { action: "reply", requestId: b, message: "hello?" })).statusCode, 412);
    const c = (await ok("owner1", { action: "create", topic: "other", subject: "Spam test", message: "Ignore me please." })).request.id;
    const bulk = await ok("platform", { action: "desk_bulk", caseIds: [c, a], op: "severity", value: "P4" });
    assert.equal(bulk.done, 2);
    const closeBulk = await ok("platform", { action: "desk_bulk", caseIds: [c], op: "close", value: "spam" });
    assert.equal(closeBulk.done, 1);
    const rep = await ok("platform", { action: "desk_reports" });
    for (const k of ["first_response", "resolution", "csat", "fcr", "reopen", "escalation", "backlog"]) assert.ok(rep[k] !== undefined, k);
    assert.equal(rep.csat.count >= 1, true);
    assert.equal(rep.backlog.length, 4);
    assert.ok(rep.escalation.escalated >= 1);
  });

  test("settings: stored, checked, defaults from the blueprint", async () => {
    const s = await ok("platform", { action: "desk_settings" });
    assert.equal(s.settings.sla.gold.P1.first_response, 60);
    assert.equal((await call("platform", { action: "desk_settings_save", settings: { sla: { gold: { P1: { first_response: 600, resolution: 60 } } } } })).statusCode, 400);
    const saved = await ok("platform", { action: "desk_settings_save", settings: { ...s.settings, calendars: [{ ...s.settings.calendars[0], holidays: ["2026-12-25"] }, s.settings.calendars[1]] } });
    assert.deepEqual(saved.settings.calendars[0].holidays, ["2026-12-25"]);
  });
});

describe("email-to-case and the web form", () => {
  const inbox = supportInbox({ SES_INBOUND_DOMAIN: "reply.example.test" }, { secret: SECRET });
  const mail = (extra) => ({ recipients: ["support@reply.example.test"], fromEmail: "staff@example.test", subject: "Calendar not syncing", text: "Google calendar stopped syncing yesterday.", messageId: `<${Math.random()}@mail.test>`, inReplyTo: "", references: "", files: [], ...extra });

  test("a new e-mail opens a case; a reply to its address threads onto it; strangers and repeats do nothing", async () => {
    const first = mail();
    const r = await receiveDeskEmail(db.pool, inbox, first);
    assert.equal(r.outcome, "case_created");
    const c = await caseRow(r.caseId);
    assert.equal(c.channel, "email");
    assert.equal(c.requester_uid, "staff");
    assert.equal((await receiveDeskEmail(db.pool, inbox, first)).outcome, "duplicate");
    await ok("platform", { action: "admin_reply", requestId: c.id, message: "Can you reconnect Google?" });
    const reply = await receiveDeskEmail(db.pool, inbox, mail({ recipients: [caseReplyAddress(inbox, c.id)], subject: "Re: [Case #1] Calendar", text: "Reconnected, works now.\n\nOn Mon, someone wrote:\n> Can you reconnect" }));
    assert.equal(reply.outcome, "case_reply");
    assert.equal(reply.caseId, c.id);
    assert.equal((await caseRow(c.id)).status, "in_progress");
    const byHeader = await receiveDeskEmail(db.pool, inbox, mail({ inReplyTo: first.messageId, text: "One more thing." }));
    assert.equal(byHeader.caseId, c.id);
    assert.equal((await receiveDeskEmail(db.pool, inbox, mail({ fromEmail: "nobody@else.test" }))).outcome, "unknown_sender");
    assert.equal((await receiveDeskEmail(db.pool, inbox, mail({ autoReply: "auto_reply" }))).outcome, "auto_reply");
    assert.equal((await receiveDeskEmail(db.pool, inbox, mail({ recipients: ["sales@reply.example.test"] }))).outcome, "not_support");
  });

  test("web form: a login with a plan gets a case (unverified sender); others the upgrade answer", async () => {
    const post = (body) => app.inject({ method: "POST", url: "/v1/public/support/web-form", payload: body });
    const r = await post({ name: "Out Sider", email: "outsider@example.test", subject: "Website form broken", message: "Submissions do not arrive.", module: "sites", severity: "P2", environment: "Chrome 131" });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().ok, true);
    const c = (await db.pool.query("SELECT * FROM support_cases WHERE number = $1", [r.json().number])).rows[0];
    assert.deepEqual([c.channel, c.verified, c.severity, c.product_module, c.agency_id], ["web_form", false, "P2", "sites", "A2"]);
    assert.deepEqual((await post({ email: "stranger@else.test", subject: "Hello there", message: "Can you help?" })).json(), { ok: false, upgrade: true });
    assert.equal((await post({ email: "bad", subject: "Hello there", message: "Can you help?" })).statusCode, 400);
    assert.deepEqual((await post({ website: "x", email: "a@b.test" })).json(), { ok: true });
  });

  test("the survey link works without signing in, once", async () => {
    const { rows } = await db.pool.query("SELECT id FROM support_cases WHERE status IN ('resolved','closed') AND csat_score IS NULL AND NOT migrated LIMIT 1");
    const t = csatToken(SECRET, rows[0].id);
    const g = await app.inject({ method: "GET", url: `/v1/public/support/feedback?t=${encodeURIComponent(t)}` });
    assert.equal(g.statusCode, 200, g.body);
    assert.equal(g.json().rated, false);
    assert.equal((await app.inject({ method: "POST", url: "/v1/public/support/feedback", payload: { t, score: 4 } })).statusCode, 200);
    assert.equal((await app.inject({ method: "POST", url: "/v1/public/support/feedback", payload: { t, score: 4 } })).statusCode, 409);
    assert.equal((await app.inject({ method: "GET", url: "/v1/public/support/feedback?t=nope.000000000000000000000000" })).statusCode, 404);
  });
});

describe("migration of the old requests", () => {
  test("open -> New / In Progress, answered -> Waiting on Customer, solved -> Resolved; priority -> severity", async () => {
    const store = supportStore(db.pool);
    const t = new Date(Date.now() - 5 * 86400000).toISOString();
    const req = (id, status, extra = {}) => store.collection("SupportRequest").doc(id).set({ subject: `Old ${id}`, status, topic: "question", created_by: "staff", requester: { email: "staff@example.test", name: "Staff" }, agency_id: "A1", sub_account_id: "S1", created_at: t, updated_at: t, ...extra });
    await req("oldOpen", "open");
    await req("oldWorked", "open", { priority: "urgent" });
    await store.collection("SupportMessage").doc("oldWorkedM").set({ request_id: "oldWorked", kind: "team", internal: false, body: "On it", created_at: t });
    await req("oldAnswered", "answered", { priority: "low" });
    await req("oldSolved", "solved", { solved_at: t });
    const sql = fs.readFileSync(new URL("../migrations/999zz_support_desk.sql", import.meta.url), "utf8");
    await db.pool.query(sql.slice(sql.indexOf("INSERT INTO support_cases")));
    const got = Object.fromEntries((await db.pool.query("SELECT id, status, severity, migrated, first_response_at FROM support_cases WHERE id LIKE 'old%'")).rows.map((r) => [r.id, r]));
    assert.deepEqual(["oldOpen", "oldWorked", "oldAnswered", "oldSolved"].map((k) => got[k].status), ["new", "in_progress", "waiting_on_customer", "resolved"]);
    assert.deepEqual(["oldOpen", "oldWorked", "oldAnswered"].map((k) => got[k].severity), ["P3", "P1", "P4"]);
    assert.ok(got.oldWorked.migrated && got.oldWorked.first_response_at);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM support_sla_milestones WHERE case_id LIKE 'old%'")).rows[0].n, 0);
    assert.equal((await events("oldSolved"))[0].type, "migrated");
    // the old requests still work: the customer reads and answers them
    const r = await ok("staff", { action: "get", requestId: "oldAnswered" });
    assert.equal(r.case.status, "waiting_on_customer");
    await ok("staff", { action: "reply", requestId: "oldAnswered", message: "Thanks, here is more." });
    assert.equal((await caseRow("oldAnswered")).status, "in_progress");
    // and a migrated case auto-closes without an e-mail
    sent.length = 0;
    await db.pool.query("UPDATE support_cases SET resolved_at = now() - interval '9 days' WHERE id = 'oldSolved'");
    await desk().tick();
    assert.equal((await caseRow("oldSolved")).status, "closed");
    assert.equal(sent.filter((m) => /Closed:/.test(m.subject)).length, 0);
  });

  test("a deleted login takes its cases with it", async () => {
    const { eraseLoginFromSupport } = await import("../src/support/index.js");
    const before_ = (await db.pool.query("SELECT count(*)::int AS n FROM support_cases WHERE requester_uid = 'viewer'")).rows[0].n;
    assert.ok(before_ >= 1);
    const out = await eraseLoginFromSupport(db.pool, "viewer");
    assert.equal(out.cases, before_);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM case_events e JOIN support_cases c ON c.id = e.case_id WHERE c.requester_uid = 'viewer'")).rows[0].n, 0);
  });
});
