/**
 * Growth automation: new triggers (form submitted, email engagement, calls, payments, inbound email)
 * and actions (review request, formatter, A/B split, goal event, add to campaign).
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const sent = { sms: [], email: [], reviews: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
// These agencies have no billing set up; the send gates (lock / wallet) are covered in billing.test.js.
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getEmailSettingsDoc: async () => ({}), getTwilioCredDoc: async () => ({}) });
stub("../src/twilioMessaging.js", { deliverSms: async (sub, { to, message }) => { sent.sms.push({ sub, to, message }); return { sid: "SM1", formattedTo: to, isWhatsApp: false }; } });
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail", id: `m${sent.email.length}` }; },
});
stub("../src/growth/reputation.js", {
  cloudFunctions: {},
  sendReviewRequestToContact: async (args) => {
    sent.reviews.push(args);
    return args.contact.dnd_settings?.sms ? { ok: false, reason: "Do Not Disturb is on for SMS" } : { ok: true, requestId: "rr1" };
  },
});

const engine = require("../src/automation/engine");
const runner = require("../src/automation/runner");
const { growthHandler } = require("../src/automation/growthTriggers");

function seed() {
  store.clear();
  sent.sms.length = 0; sent.email.length = 0; sent.reviews.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: [], status: "lead", custom_fields: { score: "10" } });
  store.set("Contact/other", { sub_account_id: "s2", first_name: "Eve", email: "jane@x.com", tags: [] });
}
const wf = (over = {}) => ({ id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner", triggers: [], steps: [{ id: "a1", kind: "action", type: "add_tag", config: { tag: "hit" } }], ...over });
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const snap = (d) => (d ? { exists: true, data: () => d } : { exists: false, data: () => undefined });
const fire = (handler, docId, before, after, id = `ev_${Math.random()}`) => handler({ id, params: { docId }, data: { before: snap(before), after: snap(after) } });
const tagged = () => store.get("Contact/c1").tags.includes("hit");

// ---- engine detectors --------------------------------------------------------

test("form submission: fires form_submitted with form_id and answers (snake or camel case)", () => {
  const ev = engine.detectFormSubmissionEvents("fs1", null, { sub_account_id: "s1", form_id: "f1", contact_id: "c1", answers: { q: "a" } });
  assert.strictEqual(ev[0].type, "form_submitted");
  assert.deepStrictEqual(ev[0].payload.answers, { q: "a" });
  const camel = engine.detectFormSubmissionEvents("fs2", null, { sub_account_id: "s1", formId: "f2", contactId: "c1" });
  assert.strictEqual(camel[0].payload.form_id, "f2");
  assert.deepStrictEqual(engine.detectFormSubmissionEvents("fs3", { a: 1 }, { sub_account_id: "s1", form_id: "f1", contact_id: "c1" }), []);
  assert.ok(engine.triggerMatches({ type: "form_submitted", config: { form_id: "f1" } }, ev[0]));
  assert.ok(!engine.triggerMatches({ type: "form_submitted", config: { form_id: "other" } }, ev[0]));
});

test("campaign recipient: each engagement flag fires once on false -> true", () => {
  const base = { sub_account_id: "s1", contact_id: "c1", campaign_id: "cm1", opened: false, clicked: false, bounced: false };
  const ev = engine.detectCampaignRecipientEvents("r1", base, { ...base, opened: true, clicked: true });
  assert.deepStrictEqual(ev.map((e) => e.type), ["email_opened", "email_clicked"]);
  assert.deepStrictEqual(engine.detectCampaignRecipientEvents("r1", { ...base, opened: true }, { ...base, opened: true }), []);
  const bounce = engine.detectCampaignRecipientEvents("r1", base, { ...base, bounced: true });
  assert.strictEqual(bounce[0].type, "email_bounced");
  assert.ok(engine.triggerMatches({ type: "email_opened", config: { campaign_id: "cm1" } }, ev[0]));
  assert.ok(!engine.triggerMatches({ type: "email_opened", config: { campaign_id: "x" } }, ev[0]));
});

test("calls: missed and completed (with min duration filter), inbound email counts as a reply", () => {
  const ringing = { type: "call", sub_account_id: "s1", contact_id: "c1", status: "ringing", direction: "inbound" };
  const missed = engine.detectActivityEvents("a1", ringing, { ...ringing, status: "missed" });
  assert.deepStrictEqual(missed.map((e) => e.type), ["call_missed"]);
  const done = engine.detectActivityEvents("a1", ringing, { ...ringing, status: "completed", duration_seconds: 30 });
  assert.strictEqual(done[0].type, "call_completed");
  assert.ok(engine.triggerMatches({ type: "call_completed", config: { direction: "inbound", min_duration_seconds: 20 } }, done[0]));
  assert.ok(!engine.triggerMatches({ type: "call_completed", config: { min_duration_seconds: 60 } }, done[0]));
  assert.ok(!engine.triggerMatches({ type: "call_completed", config: { direction: "outbound" } }, done[0]));
  assert.deepStrictEqual(engine.detectActivityEvents("a1", { ...ringing, status: "missed" }, { ...ringing, status: "missed" }), []);
  const email = engine.detectActivityEvents("e1", null, { type: "email", direction: "inbound", sub_account_id: "s1", contact_id: "c1" });
  assert.deepStrictEqual(email.map((e) => [e.type, e.payload.channel]), [["inbound_message_received", "email"]]);
});

test("payments: payment_received once on succeeded, invoice_paid once on paid, min amount filter", () => {
  const tx = { account_id: "s1", status: "succeeded", amount_cents: 5000, source: "link", customer_email: "Jane@X.com" };
  const ev = engine.detectPaymentEvents("tx1", null, tx);
  assert.strictEqual(ev[0].type, "payment_received");
  assert.strictEqual(ev[0].contactEmail, "jane@x.com");
  assert.deepStrictEqual(engine.detectPaymentEvents("tx1", tx, tx), []);
  assert.deepStrictEqual(engine.detectPaymentEvents("tx1", null, { ...tx, status: "failed" }), []);
  assert.ok(engine.triggerMatches({ type: "payment_received", config: { min_amount: 50 } }, ev[0]));
  assert.ok(!engine.triggerMatches({ type: "payment_received", config: { min_amount: 50.01 } }, ev[0]));
  const inv = engine.detectInvoiceEvents("i1", { account_id: "s1", status: "sent" }, { account_id: "s1", status: "paid", total_cents: 100, number: "INV-1" });
  assert.strictEqual(inv[0].type, "invoice_paid");
  assert.deepStrictEqual(engine.detectInvoiceEvents("i1", { status: "paid" }, { account_id: "s1", status: "paid" }), []);
});

// ---- pure helpers ------------------------------------------------------------

test("formatter: numbers, dates, text, and clear errors", () => {
  assert.deepStrictEqual(engine.applyFormatter("number_add", "1,000", "5"), { ok: true, value: "1005" });
  assert.deepStrictEqual(engine.applyFormatter("number_multiply", "2.5", "3"), { ok: true, value: "7.5" });
  assert.strictEqual(engine.applyFormatter("number_divide", "1", "0").ok, false);
  assert.strictEqual(engine.applyFormatter("number_add", "abc", "1").ok, false);
  assert.deepStrictEqual(engine.applyFormatter("number_round", "3.14159", "", { decimals: 1 }), { ok: true, value: "3.1" });
  assert.deepStrictEqual(engine.applyFormatter("date_add_days", "2026-12-30", "5"), { ok: true, value: "2027-01-04" });
  assert.deepStrictEqual(engine.applyFormatter("date_format", "2026-03-04", "DD/MM/YYYY"), { ok: true, value: "04/03/2026" });
  assert.deepStrictEqual(engine.applyFormatter("text_title", "jANE o'neil-smith"), { ok: true, value: "Jane O'neil-Smith" });
  assert.deepStrictEqual(engine.applyFormatter("text_replace", "a-b-c", "-", { replacement: "+" }), { ok: true, value: "a+b+c" });
  assert.strictEqual(engine.applyFormatter("nope", "x").ok, false);
});

test("A/B split: weighted paths with remainder to Else", () => {
  const node = { split: true, branches: [{ id: "A", percent: 30 }, { id: "B", percent: 50 }] };
  assert.strictEqual(engine.chooseSplitBranch(node, 0), "A");
  assert.strictEqual(engine.chooseSplitBranch(node, 0.299), "A");
  assert.strictEqual(engine.chooseSplitBranch(node, 0.3), "B");
  assert.strictEqual(engine.chooseSplitBranch(node, 0.81), "else");
  assert.strictEqual(engine.splitRemainder(node), 20);
  assert.strictEqual(engine.chooseBranch(node, {}, 0.5), "B");
});

// ---- end to end through the runner --------------------------------------------

test("form_submitted trigger enrolls the submitting contact", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "form_submitted", config: { form_id: "f1" } }] }));
  const handler = growthHandler(engine.detectFormSubmissionEvents);
  await fire(handler, "fs1", null, { sub_account_id: "s1", form_id: "f2", contact_id: "c1" });
  assert.ok(!tagged(), "other form does not fire");
  await fire(handler, "fs2", null, { sub_account_id: "s1", form_id: "f1", contact_id: "c1", answers: {} });
  assert.ok(tagged());
});

test("payment_received resolves the payer by email inside the same sub-account only", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "payment_received", config: {} }] }));
  const handler = growthHandler(engine.detectPaymentEvents);
  await fire(handler, "tx1", null, { account_id: "s1", status: "succeeded", amount_cents: 100, customer_email: "JANE@x.com" });
  assert.ok(tagged());
  assert.deepStrictEqual(store.get("Contact/other").tags, [], "contact of another sub-account untouched");
  // a payer with no contact enrolls nobody
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: [] });
  await fire(handler, "tx2", null, { account_id: "s1", status: "succeeded", amount_cents: 100, customer_email: "nobody@x.com" });
  assert.ok(!tagged());
});

test("email_opened trigger from a CampaignRecipient flag flip", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "email_opened", config: {} }] }));
  const r = { sub_account_id: "s1", contact_id: "c1", campaign_id: "cm1", opened: false };
  await fire(growthHandler(engine.detectCampaignRecipientEvents), "r1", r, { ...r, opened: true });
  assert.ok(tagged());
});

test("send review request action uses the reputation helper and fails the step on DND", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [{ id: "r", kind: "action", type: "send_review_request", config: { channel: "sms" } }] }));
  const ok = await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evr1");
  assert.deepStrictEqual(ok.map((x) => x.status), ["success"]);
  assert.strictEqual(sent.reviews[0].source, "workflow");
  assert.strictEqual(sent.reviews[0].sentBy.uid, "owner");
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { sms: true } });
  store.set("Automation/w1", { ...store.get("Automation/w1"), settings: { allow_reenrollment: true } });
  const bad = await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evr2");
  assert.deepStrictEqual(bad.map((x) => x.status), ["failed"]);
});

test("formatter action writes the result to a custom field; refuses other fields", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [
    { id: "f", kind: "action", type: "formatter", config: { operation: "number_add", input: "{{custom_fields.score}}", operand: "5", output_field: "custom_fields.score" } },
    { id: "g", kind: "action", type: "formatter", config: { operation: "text_upper", input: "x", output_field: "email" } },
  ] }));
  const res = await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evf");
  assert.deepStrictEqual(res.map((x) => x.status), ["partial"]);
  const c = store.get("Contact/c1");
  assert.strictEqual(c["custom_fields.score"] ?? c.custom_fields.score, "15");
  assert.strictEqual(c.email, "jane@x.com");
});

test("goal event: not met + end stops the workflow; met continues and is counted", async () => {
  seed();
  const goal = { id: "g", kind: "action", type: "goal_event", config: { conditions: [{ field: "contact.tags", operator: "has_tag", value: "paid" }], match: "all", if_not_met: "end" } };
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], settings: { allow_reenrollment: true }, steps: [goal, { id: "a1", kind: "action", type: "add_tag", config: { tag: "hit" } }] }));
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evg1");
  assert.ok(!tagged());
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: ["paid"] });
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evg2");
  assert.ok(tagged());
  assert.strictEqual(store.get("Automation/w1").goal_count, 1);
});

test("goal event: a waiting contact who already meets a later goal skips ahead to it", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [
    { id: "w", kind: "wait", config: { amount: 1, unit: "days" } },
    { id: "skipme", kind: "action", type: "add_tag", config: { tag: "nurture" } },
    { id: "g", kind: "action", type: "goal_event", config: { conditions: [{ field: "contact.tags", operator: "has_tag", value: "paid" }] } },
    { id: "a1", kind: "action", type: "add_tag", config: { tag: "hit" } },
  ] }));
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evs");
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: ["paid"] });
  const run = store.get("AutomationRun/evs_0_w1");
  store.set("AutomationRun/evs_0_w1", { ...run, resume_at: new Date(Date.now() - 1000).toISOString() });
  await runner.resumeDueRuns();
  const tags = store.get("Contact/c1").tags;
  assert.ok(tags.includes("hit"));
  assert.ok(!tags.includes("nurture"), "steps before the goal are skipped");
});

test("A/B split step routes the contact down one path and logs it", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [
    { id: "s", kind: "if_else", split: true, name: "Split", branches: [{ id: "A", name: "Path A", percent: 100, conditions: [], steps: [{ id: "x", kind: "action", type: "add_tag", config: { tag: "hit" } }] }], else_steps: [{ id: "y", kind: "action", type: "add_tag", config: { tag: "b" } }] },
  ] }));
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evab");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["hit"]);
  assert.match(store.get("AutomationRun/evab_0_w1").steps[0].message, /A\/B split: took path "Path A"/);
});

test("add to campaign: draft list campaign gets the contact; tag campaign refuses; other tenant refused", async () => {
  seed();
  store.set("Campaign/cm1", { sub_account_id: "s1", type: "email", status: "draft", name: "Promo", target: { mode: "ids", contactIds: ["zz"] } });
  store.set("Campaign/cm2", { sub_account_id: "s1", type: "email", status: "draft", name: "Tagged", target: { mode: "tagged", tag: "vip" } });
  store.set("Campaign/cm3", { sub_account_id: "s2", type: "email", status: "draft", name: "Foreign", target: { mode: "ids", contactIds: [] } });
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [
    { id: "a", kind: "action", type: "add_to_campaign", config: { campaign_id: "cm1" } },
    { id: "b", kind: "action", type: "add_to_campaign", config: { campaign_id: "cm2" } },
    { id: "c", kind: "action", type: "add_to_campaign", config: { campaign_id: "cm3" } },
  ] }));
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "evc");
  assert.deepStrictEqual(store.get("Campaign/cm1").target.contactIds, ["zz", "c1"]);
  const steps = store.get("AutomationRun/evc_0_w1").steps;
  assert.deepStrictEqual(steps.map((s) => s.status), ["success", "failed", "failed"]);
  assert.deepStrictEqual(store.get("Campaign/cm3").target.contactIds, []);
});

test("send email action sends block-builder templates as HTML", async () => {
  seed();
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hi {{first_name}}", body: "<p>Hello {{first_name}}</p>", body_format: "html" });
  putWf(wf({ triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [{ id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  const res = await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "eve");
  assert.deepStrictEqual(res.map((x) => x.status), ["success"]);
  assert.match(sent.email[0].html, /<p>Hello jane<\/p>/);
  assert.ok(sent.email[0].text.includes("Hello jane"));
});
