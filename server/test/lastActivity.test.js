/**
 * "Last activity" is communication only (lib/lastActivityRule.cjs, migration 999x, ops/lastActivityBackfill.js), on a
 * real PostgreSQL: an imported or new contact stays blank; notes, tasks, tags, payments, documents, opportunities and
 * workflow notes leave it alone; texts, e-mail, calls and WhatsApp (either way) set it; the JS rule and the SQL
 * function agree; the backfill recomputes old values in chunks, resumably and idempotently, without outbox events.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startPg } from "./helpers/pg.js";
import { createWorker } from "../src/events/worker.js";
import { lastActivityHandler, countsAsLastActivity } from "../src/events/handlers.js";
import { insertContact, updateContact } from "../src/repo/contacts.js";
import { parseContactInput } from "../src/lib/contactModel.js";
import { importRowFields } from "../src/lib/importModel.js";
import { insertActivity } from "../src/conversations/repo.js";
import { backfillAccount, backfillChunk, runLastActivityBackfill, parseArgs, RULE_VERSION } from "../src/ops/lastActivityBackfill.js";

const require = createRequire(import.meta.url);
const rule = require("../src/lib/lastActivityRule.cjs");
const LA = require("../src/apps/fb/lastActivity.cjs");

let db;
before(async () => { db = await startPg(); });
after(async () => { await db?.stop(); });

const q = async (sql, args = []) => (await db.pool.query(sql, args)).rows;
const drain = async () => {
  const w = createWorker({ pool: db.pool, handlers: [lastActivityHandler], batchSize: 500 });
  while ((await w.runOnce()) > 0);
};
let n = 0;
const contact = async (body = {}, accountId = "LA1") =>
  insertContact(db.pool, { accountId, agencyId: "A1", actorUid: "u1", source: "import", input: parseContactInput({ first_name: `C${++n}`, ...body }) });
const activity = (contactId, row, accountId = "LA1") =>
  insertActivity(db.pool, { sub_account_id: accountId, contact_id: contactId, ...row });
const la = async (id) => (await q("SELECT last_activity_at, last_activity_type FROM contacts WHERE id = $1", [id]))[0];

// [row, expected last_activity_type | null]
const CASES = [
  [{ type: "sms", direction: "inbound", status: "received" }, "sms_inbound"],
  [{ type: "sms", direction: "outbound", status: "delivered" }, "sms_outbound"],
  [{ type: "mms", direction: "outbound", status: "sent" }, "sms_outbound"],
  [{ type: "sms", direction: "outbound", status: "failed" }, null],
  [{ type: "sms", direction: "outbound", status: "undelivered" }, null],
  [{ type: "email", direction: "outbound", status: "sent" }, "email_outbound"],
  [{ type: "email", direction: "inbound" }, "email_inbound"],
  [{ type: "email", direction: "outbound", status: "bounced" }, null],
  [{ type: "whatsapp", direction: "inbound" }, "whatsapp_inbound"],
  [{ type: "whatsapp", direction: "outbound", status: "read" }, "whatsapp_outbound"],
  [{ type: "call", direction: "outbound", status: "completed" }, "call_outbound"],
  [{ type: "call", direction: "inbound", status: "completed" }, "call_inbound"],
  [{ type: "call", direction: "inbound", status: "missed" }, "call_missed"],
  [{ type: "call", direction: "inbound", status: "no-answer" }, "call_missed"],
  [{ type: "call", direction: "outbound", status: "no-answer" }, "call_outbound"],
  [{ type: "call", direction: "outbound", status: "canceled" }, null],
  [{ type: "call", direction: "inbound", status: "voicemail" }, "voicemail"],
  [{ type: "voicemail", direction: "inbound" }, "voicemail"],
  [{ type: "live_chat", direction: "inbound" }, "chat_inbound"],
  [{ type: "facebook", direction: "outbound", status: "sent" }, "facebook_outbound"],
  [{ type: "instagram", direction: "inbound" }, "instagram_inbound"],
  [{ type: "gmb", direction: "inbound" }, "gmb_inbound"],
  [{ type: "SMS", direction: "Inbound" }, "sms_inbound"],
  [{ type: "sms", direction: null, data: { direction: "inbound" } }, "sms_inbound"],
  [{ type: "sms", direction: "internal" }, null],
  [{ type: "sms", direction: "inbound", data: { system: true } }, null],
  [{ type: "sms", direction: "inbound", data: { dnd_event: "opt_out" } }, null],
  [{ type: "sms", direction: "inbound", data: { visibility: "system" } }, null],
  [{ type: "note", direction: "internal" }, null],
  [{ type: "note", direction: "inbound" }, null],
  [{ type: "task", direction: "internal", status: "pending" }, null],
  [{ type: "contact_created" }, null],
  [{ type: "payment", direction: "inbound", status: "paid" }, null],
  [{ type: "payment_received" }, null],
  [{ type: "document" }, null],
  [{ type: "opportunity_stage_changed" }, null],
  [{ type: "form", direction: "inbound" }, null],
  [{ type: "lead_ad", direction: "inbound" }, null],
  [{ type: "appointment", direction: "inbound" }, null],
  [{ type: "workflow" }, null],
];

describe("the rule", () => {
  test("JS (handler, vendored helpers) and SQL (backfill) give the same answer for every case", async () => {
    for (const [row, want] of CASES) {
      assert.equal(rule.lastActivityKind(row), want, `JS ${JSON.stringify(row)}`);
      assert.equal(countsAsLastActivity({ contact_id: "c", ...row }), want !== null);
      const [r] = await q("SELECT crm_last_activity_kind($1, $2, $3, $4::jsonb) AS k", [row.type, row.direction ?? null, row.status ?? null, JSON.stringify(row.data || {})]);
      assert.equal(r.k, want, `SQL ${JSON.stringify(row)}`);
    }
    assert.equal(countsAsLastActivity({ type: "sms", direction: "inbound" }), false, "no contact");
  });

  test("vendored helpers: documents and payments are logged elsewhere but never move it", async () => {
    const c = await contact();
    assert.equal(await LA.touchLastActivity(db.pool, { contactId: c.id, subAccountId: "LA1", type: "document" }), "ignored");
    assert.equal(await LA.touchLastActivity(db.pool, { contactId: c.id, subAccountId: "LA1", type: "payment" }), "ignored");
    assert.equal((await la(c.id)).last_activity_at, null);
    assert.deepEqual(LA.lastActivityPatch(null, Date.now(), "payment"), {});
    assert.deepEqual(LA.lastActivityPatch(null, Date.now(), "note"), {});
    assert.equal(await LA.touchLastActivity(db.pool, { contactId: c.id, subAccountId: "LA1", type: "chat_inbound" }), "updated");
    assert.equal((await la(c.id)).last_activity_type, "chat_inbound");
    assert.equal(LA.lastActivityPatch(null, Date.now(), "chat_inbound").last_activity_type, "chat_inbound");
  });
});

describe("live writes (outbox handler)", () => {
  test("an imported contact is blank, even when the file had a Last Activity column", async () => {
    const row = importRowFields({ first_name: "Imported", email: "imp@example.test", last_activity_at: "2026-01-01T00:00:00Z", last_activity_type: "sms_inbound" });
    const c = await contact(row);
    await drain();
    assert.deepEqual(await la(c.id), { last_activity_at: null, last_activity_type: null });
  });

  test("notes, tasks, tags, payments, opportunities and workflow notes leave it unchanged", async () => {
    const c = await contact();
    await activity(c.id, { type: "note", direction: "internal", body: "called" });
    await activity(c.id, { type: "task", direction: "internal", status: "pending", title: "Follow up" });
    await activity(c.id, { type: "payment", status: "paid", title: "Payment received" });
    await activity(c.id, { type: "opportunity_stage_changed", title: "Moved" });
    await activity(c.id, { type: "note", direction: "internal", data: { automated: true, automation_id: "W1" } });
    await updateContact(db.pool, { accountId: "LA1", id: c.id, actorUid: "u1", source: "web", input: parseContactInput({ tags: ["vip"] }) });
    await drain();
    assert.deepEqual(await la(c.id), { last_activity_at: null, last_activity_type: null });

    const sms = await activity(c.id, { type: "sms", direction: "inbound", status: "received", body: "hi", created_at: "2026-11-01T10:00:00.000Z" });
    await drain();
    assert.equal((await la(c.id)).last_activity_type, "sms_inbound");
    await activity(c.id, { type: "note", direction: "internal", body: "later note" });
    await activity(c.id, { type: "payment", status: "paid" });
    await updateContact(db.pool, { accountId: "LA1", id: c.id, actorUid: "u1", source: "web", input: parseContactInput({ tags: ["vip", "paid"] }) });
    await drain();
    const after = await la(c.id);
    assert.equal(after.last_activity_type, "sms_inbound");
    assert.equal(after.last_activity_at.toISOString(), new Date(sms.created_at).toISOString());
  });

  test("SMS in / out, e-mail, calls and WhatsApp set it (newest wins, never moves back)", async () => {
    const c = await contact();
    const steps = [
      [{ type: "sms", direction: "outbound", status: "sent" }, "sms_outbound"],
      [{ type: "sms", direction: "inbound", status: "received" }, "sms_inbound"],
      [{ type: "email", direction: "outbound", status: "sent" }, "email_outbound"],
      [{ type: "email", direction: "inbound" }, "email_inbound"],
      [{ type: "call", direction: "outbound", status: "completed" }, "call_outbound"],
      [{ type: "call", direction: "inbound", status: "missed" }, "call_missed"],
      [{ type: "whatsapp", direction: "outbound", status: "sent" }, "whatsapp_outbound"],
      [{ type: "whatsapp", direction: "inbound" }, "whatsapp_inbound"],
    ];
    let t = Date.parse("2026-11-10T00:00:00Z");
    for (const [row, want] of steps) {
      t += 60000;
      await activity(c.id, { ...row, created_at: new Date(t).toISOString() });
      await drain();
      const got = await la(c.id);
      assert.equal(got.last_activity_type, want);
      assert.equal(got.last_activity_at.getTime(), t);
    }
    await activity(c.id, { type: "sms", direction: "inbound", created_at: "2026-01-01T00:00:00Z" }); // an old message, imported late
    await drain();
    assert.equal((await la(c.id)).last_activity_type, "whatsapp_inbound");
  });
});

describe("backfill", () => {
  test("recomputes from the newest message or call, NULL when none; chunked, resumable, idempotent, no outbox", async () => {
    const A = "LABF";
    const old = "2026-06-01T00:00:00.000Z";
    const ids = [];
    for (let i = 0; i < 7; i++) ids.push((await contact({}, A)).id);
    ids.sort();
    const [noAct, onlyNote, smsThenNote, callAndMail, failedOnly, importedWrong, whatsapp] = ids;
    await activity(onlyNote, { type: "note", direction: "internal", created_at: "2026-10-01T00:00:00Z" }, A);
    await activity(smsThenNote, { type: "sms", direction: "outbound", status: "delivered", created_at: "2026-09-01T00:00:00Z" }, A);
    await activity(smsThenNote, { type: "note", direction: "internal", created_at: "2026-10-05T00:00:00Z" }, A);
    await activity(callAndMail, { type: "email", direction: "inbound", created_at: "2026-08-01T00:00:00Z" }, A);
    await activity(callAndMail, { type: "call", direction: "inbound", status: "completed", created_at: "2026-08-02T00:00:00Z" }, A);
    await activity(failedOnly, { type: "sms", direction: "outbound", status: "failed", created_at: "2026-08-03T00:00:00Z" }, A);
    await activity(whatsapp, { type: "whatsapp", direction: "inbound", created_at: "2026-07-07T00:00:00Z" }, A);
    // What the old rule left behind: notes, forms, creation, imports counted as activity.
    await db.pool.query("UPDATE contacts SET last_activity_at = $2, last_activity_type = 'note' WHERE sub_account_id = $1", [A, old]);
    await db.pool.query("UPDATE contacts SET last_activity_at = NULL, last_activity_type = NULL WHERE id = $1", [noAct]); // already right
    const outboxBefore = (await q("SELECT count(*)::int n FROM outbox WHERE sub_account_id = $1", [A]))[0].n;
    const updatedBefore = await q("SELECT id, updated_at FROM contacts WHERE sub_account_id = $1 ORDER BY id", [A]);

    // Crash after the first chunk: the next run resumes from the saved cursor.
    const conn = await db.pool.connect();
    let first;
    try {
      await conn.query("INSERT INTO last_activity_backfill (sub_account_id, rule_version) VALUES ($1, $2)", [A, RULE_VERSION]);
      await conn.query("BEGIN");
      await conn.query("SELECT set_config('crm.suppress_outbox', 'on', true)");
      first = await backfillChunk(conn, A, "", 3);
      await conn.query("UPDATE last_activity_backfill SET cursor = $2, scanned = $3, changed = $4 WHERE sub_account_id = $1", [A, first.lastId, first.scanned, first.changed]);
      await conn.query("COMMIT");
    } finally { conn.release(); }
    assert.deepEqual([first.scanned, first.lastId], [3, ids[2]]);

    const r = await backfillAccount(db.pool, A, { chunk: 3 });
    assert.equal(r.scanned, 4, "only the contacts after the cursor");
    const state = (await q("SELECT scanned, changed, done_at, cursor FROM last_activity_backfill WHERE sub_account_id = $1", [A]))[0];
    assert.equal(state.scanned, 7);
    assert.ok(state.done_at);
    assert.equal(state.changed, 6, "every contact but the one that was already blank");

    const got = Object.fromEntries((await q("SELECT id, last_activity_at, last_activity_type FROM contacts WHERE sub_account_id = $1", [A])).map((x) => [x.id, [x.last_activity_at?.toISOString() || null, x.last_activity_type]]));
    assert.deepEqual(got[noAct], [null, null]);
    assert.deepEqual(got[onlyNote], [null, null]);
    assert.deepEqual(got[smsThenNote], ["2026-09-01T00:00:00.000Z", "sms_outbound"]);
    assert.deepEqual(got[callAndMail], ["2026-08-02T00:00:00.000Z", "call_inbound"]);
    assert.deepEqual(got[failedOnly], [null, null]);
    assert.deepEqual(got[importedWrong], [null, null]);
    assert.deepEqual(got[whatsapp], ["2026-07-07T00:00:00.000Z", "whatsapp_inbound"]);

    assert.equal((await q("SELECT count(*)::int n FROM outbox WHERE sub_account_id = $1", [A]))[0].n, outboxBefore, "no outbox events (no audit, no workflows)");
    assert.deepEqual(await q("SELECT id, updated_at FROM contacts WHERE sub_account_id = $1 ORDER BY id", [A]), updatedBefore, "updated_at untouched");

    // Done: a normal run skips it; --force runs it again and changes nothing (idempotent).
    const again = await runLastActivityBackfill(db.pool, { accounts: null });
    assert.ok(!again.accounts.some((a) => a.accountId === A));
    const forced = await runLastActivityBackfill(db.pool, { accounts: [A], force: true, chunk: 5000 });
    assert.deepEqual(forced.accounts.map((a) => [a.accountId, a.scanned, a.changed]), [[A, 7, 0]]);
  });

  test("a message that arrives while the backfill runs is kept", async () => {
    const A = "LARACE";
    const c = await contact({}, A);
    await activity(c.id, { type: "sms", direction: "inbound", created_at: "2026-05-01T00:00:00Z" }, A);
    // The live handler moved it forward to a message the backfill's snapshot did not see.
    const now = new Date();
    await db.pool.query("UPDATE contacts SET last_activity_at = $2, last_activity_type = 'email_inbound' WHERE id = $1", [c.id, now]);
    await backfillAccount(db.pool, A, { force: true });
    assert.equal((await la(c.id)).last_activity_type, "email_inbound");
  });

  test("CLI arguments", () => {
    assert.deepEqual(parseArgs([]), { accounts: null, chunk: 5000, force: false });
    assert.deepEqual(parseArgs(["--account", "S1", "--account", "S2", "--chunk", "1000", "--force"]), { accounts: ["S1", "S2"], chunk: 1000, force: true });
    assert.throws(() => parseArgs(["--bogus"]), /Unknown argument/);
    assert.throws(() => parseArgs(["--account"]), /needs a sub-account/);
  });
});
