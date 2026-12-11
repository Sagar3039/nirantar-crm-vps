/**
 * src/workflows/staffNotify.js without PostgreSQL (a scripted `db`): the bell's times are in the sub-account's own
 * time zone, and the owner is emailed about a new website chat / form lead / booking nobody is assigned to - never
 * about imports, API writes, later messages, or a flood of them.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { notifyStaff, notifyTaskDue, whenText } from "../src/workflows/staffNotify.js";
import { staffEmail } from "../src/workflows/staffEmail.js";

const SUB = { id: "S1", agency_id: "A1", name: "Sub One", data: {} };
const person = (id, over = {}) => ({ id, status: "active", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], email: `${id}@example.test`, data: {}, ...over });

/** What the queries of staffNotify.js see; `bell` collects the inserted notifications. */
function fakeDb({ sub = SUB, users = [person("boss")], contact = null, firstChat = true, form = null, assigning = false, hour = { n: 0, same: 0 } } = {}) {
  const bell = [];
  return {
    bell,
    async query(sql, args = []) {
      const s = sql.replace(/\s+/g, " ");
      const rows = (r) => ({ rows: r, rowCount: r.length });
      if (/^(SAVEPOINT|RELEASE|ROLLBACK)/.test(s)) return rows([]);
      if (s.startsWith("INSERT INTO staff_notifications")) {
        bell.push({ user: args[1], type: args[5], title: args[6], body: args[7], email: args[11] });
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("FROM sub_accounts")) return rows([sub]);
      if (s.includes("FROM users u JOIN user_subaccount_access")) return rows(users.map((u) => ({ id: u.id })));
      if (s.includes("FROM users WHERE id")) return rows(users.filter((u) => u.id === args[0]));
      if (s.includes("FROM user_subaccount_access")) return rows([]);
      if (s.includes("FROM contacts")) return rows(contact ? [contact] : []);
      if (s.includes("FROM activities")) return rows([{ first: firstChat }]);
      if (s.includes("FROM form_submissions")) return rows(form ? [form] : []);
      if (s.includes("FROM automations")) return rows(assigning ? [{ ok: 1 }] : []);
      if (s.includes("FROM staff_notifications")) return rows([hour]);
      throw new Error(`unexpected query: ${s}`);
    },
  };
}

const now = () => new Date().toISOString();
const chat = (over = {}) => ({ type: "inbound_message_received", subAccountId: "S1", contactId: "c1", record: { id: "lc_s1_m1", type: "live_chat", direction: "inbound", description: "Hi there", created_date: now(), ...over } });
const lead = (over = {}) => ({ type: "contact_created", subAccountId: "S1", contactId: "c1", record: { id: "c1", first_name: "Ana", created_source: "form", source: "Form: Contact us", created_date: now(), ...over } });
const booking = (over = {}) => ({ type: "appointment_created", subAccountId: "S1", contactId: "c1", record: { id: "a1", title: "Consultation", source: "public_booking", start_time: "2026-12-11T20:00:00+00:00", created_date: now(), ...over } });
const CONTACT = { id: "c1", sub_account_id: "S1", first_name: "Ana" };
const run = async (event, opts = {}) => {
  const db = fakeDb({ contact: CONTACT, ...opts });
  const errors = [];
  await notifyStaff(db, [event], (m) => errors.push(m));
  assert.deepEqual(errors, []);
  return db.bell;
};
const emailOf = async (event, opts) => (await run(event, opts)).map((b) => b.email);

describe("times in the bell", () => {
  test("the sub-account's time zone, else its country's, else UTC and it says so", () => {
    assert.equal(whenText("2026-12-11T20:00:00Z", { timezone: "America/New_York" }), "Dec 11, 2026, 3:00 PM");
    assert.equal(whenText("2026-12-11T20:00:00Z", { timezone: "Asia/Kolkata" }), "Dec 12, 2026, 1:30 AM");
    assert.equal(whenText("2026-12-11T20:00:00Z", { country: "GB" }), "Dec 11, 2026, 8:00 PM");
    assert.equal(whenText("2026-12-11T20:00:00Z", {}), "Dec 11, 2026, 8:00 PM UTC");
    assert.equal(whenText("2026-12-11T20:00:00Z", null), "Dec 11, 2026, 8:00 PM UTC");
    assert.equal(whenText("", {}), "");
    assert.equal(whenText("soon", {}), "");
  });
  test("a bare date stays that day", () => assert.equal(whenText("2026-12-11", { timezone: "America/Los_Angeles" }), "Dec 11, 2026"));
  test("appointments, missed calls and tasks use it", async () => {
    const sub = { ...SUB, timezone: "America/New_York" };
    assert.equal((await run(booking(), { sub }))[0].body, "Ana · Dec 11, 2026, 3:00 PM · no host assigned");
    const missed = { type: "call_missed", subAccountId: "S1", contactId: "c1", record: { id: "k1", direction: "inbound", from_number: "+15550001111", created_date: "2026-12-11T20:00:00Z" } };
    assert.equal((await run(missed, { sub }))[0].body, "+15550001111 · Dec 11, 2026, 3:00 PM");
    const db = fakeDb({ sub });
    await notifyTaskDue(db, "S1", { id: "t1", type: "task", title: "Call back", assignee_id: "boss", due_at: "2026-12-11T20:00:00Z" });
    assert.equal(db.bell[0].body, "Due Dec 11, 2026, 3:00 PM");
  });
});

describe("nobody assigned: the owner's email", () => {
  test("a new website chat, form lead or booking", async () => {
    assert.deepEqual(await emailOf(chat()), ["pending"]);
    assert.deepEqual(await emailOf(lead(), { form: { notification: null } }), ["pending"]);
    assert.deepEqual(await emailOf(booking()), ["pending"]);
  });
  test("only the bell for later chat messages and other channels", async () => {
    assert.deepEqual(await emailOf(chat(), { firstChat: false }), [null]);
    assert.deepEqual(await emailOf(chat({ type: "sms", id: "x1" })), [null]);
    assert.deepEqual(await emailOf(chat({ id: "made-by-the-api" })), [null]);
  });
  test("never for imports, API contacts, hand-made or synced appointments, or old records", async () => {
    assert.deepEqual(await run(lead({ created_source: "import" })), []);
    assert.deepEqual(await run(lead({ import_batch_id: "b1" }), { form: { notification: null } }), []);
    assert.deepEqual(await emailOf(lead({ created_source: "api" })), [null]);
    assert.deepEqual(await emailOf(lead(), { form: null }), [null], "says form, but no form submission made it");
    assert.deepEqual(await emailOf(booking({ source: "google" })), [null]);
    assert.deepEqual(await emailOf(booking({ source: undefined })), [null]);
    assert.deepEqual(await emailOf(chat({ created_date: "2026-01-01T00:00:00Z" })), [null]);
    assert.deepEqual(await emailOf(chat({ created_date: undefined })), [null]);
  });
  test("a form that already emails someone, or a workflow that assigns contacts, keeps it to the bell", async () => {
    assert.deepEqual(await emailOf(lead(), { form: { notification: "pending" } }), [null]);
    assert.deepEqual(await emailOf(chat(), { assigning: true }), [null]);
  });
  test("one email an hour per contact, 20 an hour in all", async () => {
    assert.deepEqual(await emailOf(chat(), { hour: { n: 1, same: 1 } }), [null]);
    assert.deepEqual(await emailOf(chat(), { hour: { n: 19, same: 0 } }), ["pending"]);
    assert.deepEqual(await emailOf(chat(), { hour: { n: 20, same: 0 } }), [null]);
  });
  test("their switches are obeyed", async () => {
    const off = (notifications) => ({ users: [person("boss", { data: { notifications } })] });
    assert.deepEqual(await emailOf(chat(), off({ email: false })), [null]);
    assert.deepEqual(await emailOf(chat(), off({ email_messages: false })), [null]);
    assert.deepEqual(await run(chat(), off({ unassigned: false })), []);
    assert.deepEqual(await emailOf(lead(), { form: { notification: null }, ...off({ email_forms: false }) }), [null]);
    assert.deepEqual(await emailOf(lead(), { form: { notification: null }, ...off({ new_lead: false }) }), [null]);
    assert.deepEqual(await emailOf(booking(), off({ appointment_booked: false })), [null]);
  });
  test("an assigned contact's chat still follows the assignee's own switch (off by default)", async () => {
    assert.deepEqual(await emailOf(chat(), { contact: { ...CONTACT, assigned_to: "boss" } }), [null]);
  });
});

describe("the email copy of a bell entry", () => {
  const row = { sub_account_id: "S1", sub_account_name: "Sub One", title: "Appointment booked: Teeth Cleaning", body: "Ana <b> · Dec 14, 2026, 2:30 PM", link: "/account/S1/calendars" };
  test("heading, line and a button with a full web address", () => {
    const m = staffEmail(row, { APP_ORIGIN: "https://app.test/" });
    assert.equal(m.subject, "Appointment booked: Teeth Cleaning");
    assert.ok(m.html.includes('href="https://app.test/account/S1/calendars"'));
    assert.ok(m.html.includes("Open in Inasuitcase</a>"));
    assert.ok(m.html.includes("Ana &lt;b&gt;"));
    assert.ok(m.text.includes("Open in Inasuitcase: https://app.test/account/S1/calendars"));
  });
  test("without APP_ORIGIN the links go to the product's own address; an absolute link stays", () => {
    assert.ok(staffEmail(row, {}).text.includes("https://crm.inasuitcase.com/account/S1/calendars"));
    assert.ok(staffEmail(row, { PUBLIC_BASE_URL: "https://api.test" }).text.includes("https://crm.inasuitcase.com/account/S1/calendars"));
    assert.ok(staffEmail({ ...row, link: "https://app.test/c/1" }, {}).text.includes("Open in Inasuitcase: https://app.test/c/1"));
    assert.ok(staffEmail({ ...row, link: "//evil.test" }, {}).text.includes("https://crm.inasuitcase.com/dashboard"));
  });
});
