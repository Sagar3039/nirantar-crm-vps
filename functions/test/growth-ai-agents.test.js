/**
 * Conversation AI: pure helpers (agent sanitising, prompt, history -> messages, business hours, handoff,
 * HTML stripping, SSRF guard) and the inbound flow (auto reply vs suggestion) against an in-memory Firestore.
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
const sent = { sms: [], email: [] };
stub("../src/twilioMessaging.js", { deliverSms: async (sub, m) => { sent.sms.push({ sub, ...m }); return { sid: "SM1", formattedTo: m.to, isWhatsApp: String(m.to).startsWith("whatsapp:") }; } });
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "gmail" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail" }; },
});

const ai = require("../src/growth/aiAgents");

const calls = [];
let nextReply = { stop_reason: "end_turn", content: [{ type: "text", text: "We open at 9am." }] };
ai.deps.createClient = () => ({
  beta: { messages: { create: async (req) => { calls.push(req); return { model: req.model, usage: { input_tokens: 100, output_tokens: 12 }, ...nextReply }; } } },
});
ai.deps.apiKey = () => "sk-test";
ai.deps.deliverSms = require("../src/twilioMessaging.js").deliverSms;
ai.deps.resolveSendingMailbox = require("../src/mailbox.js").resolveSendingMailbox;
ai.deps.sendFromMailbox = require("../src/mailbox.js").sendFromMailbox;
// Monday 2026-11-16 12:00 UTC
ai.deps.now = () => Date.parse("2026-11-16T12:00:00Z");
ai.deps.checkModule = async () => {};
ai.deps.checkCanSend = async () => {};
const aiCharges = [];
ai.deps.recordAiMessage = async (acc, ref) => { aiCharges.push([acc, ref]); };
// Prepay before every model call (billing/hooks.authorizeAi), give it back when no reply comes out.
const aiPrepaid = [];
const aiReleased = [];
let prepayError = null;
ai.deps.authorizeAi = async (acc, ref, meta) => { if (prepayError) throw prepayError; aiPrepaid.push([acc, ref, meta?.kind]); };
ai.deps.releaseAi = async (acc, ref, why) => { aiReleased.push([acc, ref, why]); };
const rateHits = [];
ai.deps.rateLimit = async (bucket, key, perMinute) => { rateHits.push([bucket, key, perMinute]); };

const docs = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

function seed(agentOverrides = {}) {
  store.clear(); sent.sms.length = 0; sent.email.length = 0; calls.length = 0;
  nextReply = { stop_reason: "end_turn", content: [{ type: "text", text: "We open at 9am." }] };
  store.set("SubAccount/s1", { name: "Acme Dental", agency_id: "ag1" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", phone: "+15551230001", email: "jane@x.com" });
  store.set("AIAgent/a1", {
    sub_account_id: "s1", name: "Front desk", status: "active", channels: ["sms", "email"], mode: "auto", prompt: "Be friendly.",
    knowledge: { text: "Open 9-5 Mon-Fri.", faqs: [{ q: "Parking?", a: "Free lot." }], urls: [] },
    business_hours: { enabled: false }, max_auto_replies_per_contact_per_day: 2, handoff_keywords: ["human"], owner_uid: "u1", ...agentOverrides,
  });
  store.set("Activity/old1", { sub_account_id: "s1", contact_id: "c1", type: "sms", direction: "outbound", description: "Thanks for booking!", created_date: "2026-11-16T10:00:00Z" });
}
const inbound = (text, extra = {}) => ({ sub_account_id: "s1", contact_id: "c1", type: "sms", direction: "inbound", description: text, from_number: "+15551230001", created_date: "2026-11-16T11:59:00Z", ...extra });

test("sanitizeAgent validates and normalises", () => {
  assert.throws(() => ai.sanitizeAgent({ name: "", channels: ["sms"] }), /name/);
  assert.throws(() => ai.sanitizeAgent({ name: "x", channels: ["fax"] }), /channel/);
  assert.throws(() => ai.sanitizeAgent({ name: "x", channels: ["sms"], knowledge: { urls: ["ftp://a"] } }), /http/);
  const a = ai.sanitizeAgent({ name: " Bot ", channels: ["sms", "sms", "email"], mode: "weird", handoff_keywords: "Human, Agent ,", business_hours: { enabled: true, timezone: "Nope/Zone", days: [1, 9] } });
  assert.deepStrictEqual(a.channels, ["sms", "email"]);
  assert.strictEqual(a.mode, "suggest");
  assert.strictEqual(a.status, "paused");
  assert.deepStrictEqual(a.handoff_keywords, ["human", "agent"]);
  assert.strictEqual(a.business_hours.timezone, "UTC");
  assert.deepStrictEqual(a.business_hours.days, [1]);
});

test("historyToMessages: oldest first, merges same role, starts and ends with user", () => {
  const msgs = ai.historyToMessages([
    { type: "sms", direction: "inbound", description: "c", created_date: "3" },
    { type: "sms", direction: "outbound", description: "a", created_date: "1" },
    { type: "note", direction: "internal", description: "skip", created_date: "2" },
    { type: "sms", direction: "inbound", description: "b", created_date: "2" },
    { type: "sms", direction: "outbound", description: "z", created_date: "4" },
  ]);
  assert.deepStrictEqual(msgs, [{ role: "user", content: "b\n\nc" }]);
});

test("business hours and handoff", () => {
  const agent = { business_hours: { enabled: true, timezone: "UTC", days: [1], start: "09:00", end: "17:00" }, handoff_keywords: ["human"] };
  assert.strictEqual(ai.withinBusinessHours(agent, Date.parse("2026-11-16T12:00:00Z")), true);
  assert.strictEqual(ai.withinBusinessHours(agent, Date.parse("2026-11-16T20:00:00Z")), false);
  assert.strictEqual(ai.withinBusinessHours({}, 0), true);
  assert.strictEqual(ai.needsHandoff(agent, "Can I talk to a HUMAN?"), true);
  assert.strictEqual(ai.needsHandoff(agent, "hours?"), false);
});

test("system prompt carries instructions, knowledge, FAQs and URL snapshots", () => {
  const p = ai.buildSystemPrompt({ name: "Bot", prompt: "Be brief.", knowledge: { text: "Open 9-5", faqs: [{ q: "Q1", a: "A1" }], url_snapshots: [{ url: "https://x.com", text: "Page text" }] } }, "Acme");
  for (const s of ["Acme", "Be brief.", "Open 9-5", "Q: Q1", "Page text", "untrusted"]) assert.ok(p.includes(s), s);
});

test("htmlToText strips scripts and tags", () => {
  assert.strictEqual(ai.htmlToText("<html><script>x()</script><p>Hi &amp; bye</p><div>Next</div></html>"), "Hi & bye\nNext");
});

test("assertPublicUrl blocks private and internal hosts", async () => {
  ai.deps.lookup = async (h) => (h === "internal.example" ? [{ address: "10.0.0.5" }] : [{ address: "93.184.216.34" }]);
  await assert.rejects(ai.assertPublicUrl("http://localhost/x"), /private/);
  await assert.rejects(ai.assertPublicUrl("http://169.254.169.254/"), /private/);
  await assert.rejects(ai.assertPublicUrl("http://internal.example/"), /private/);
  await assert.rejects(ai.assertPublicUrl("file:///etc/passwd"), /http/);
  const u = await ai.assertPublicUrl("https://example.com/faq");
  assert.strictEqual(u.hostname, "example.com");
});

test("fetchUrlText fetches public pages and caps length", async () => {
  ai.deps.lookup = async () => [{ address: "93.184.216.34" }];
  ai.deps.fetch = async () => ({ ok: true, headers: { get: () => "text/html" }, text: async () => `<p>${"a".repeat(30000)}</p>` });
  const t = await ai.fetchUrlText("https://example.com");
  assert.strictEqual(t.length, 20000);
});

test("auto mode sends the reply by SMS and logs usage", async () => {
  seed();
  store.set("Activity/in1", inbound("When do you open?"));
  const outcome = await ai.handleInboundActivity("in1", inbound("When do you open?"));
  assert.strictEqual(outcome, "sent");
  assert.strictEqual(sent.sms.length, 1);
  assert.strictEqual(sent.sms[0].message, "We open at 9am.");
  const req = calls[0];
  assert.strictEqual(req.model, "claude-opus-5-5");
  assert.ok(!("temperature" in req) && !("thinking" in req));
  assert.strictEqual(req.messages[0].role, "user");
  assert.strictEqual(req.messages[req.messages.length - 1].role, "user");
  const out = docs("Activity").filter((a) => a.ai_agent_id === "a1");
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].automated, true);
  assert.strictEqual(docs("AIUsage")[0].kind, "auto");
  // the AI's own outbound message never triggers another reply
  assert.strictEqual(await ai.handleInboundActivity(out[0].id, out[0]), "ignored");
});

test("suggest mode, handoff, outside hours and daily cap create a suggestion instead of sending", async () => {
  seed({ mode: "suggest" });
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "suggested");
  seed();
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("I want a human")), "suggested");
  assert.match(docs("AISuggestion")[0].reason, /handoff/);
  seed({ business_hours: { enabled: true, timezone: "UTC", days: [2], start: "09:00", end: "17:00" } });
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "suggested");
  seed({ max_auto_replies_per_contact_per_day: 1 });
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "sent");
  assert.strictEqual(await ai.handleInboundActivity("in2", inbound("again")), "suggested");
  assert.match(docs("AISuggestion")[0].reason, /daily_cap/);
  assert.strictEqual(sent.sms.length, 1);
});

test("no key, no agent for the channel, refusal and DND are handled without sending", async () => {
  seed();
  ai.deps.apiKey = () => "";
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "no_key");
  ai.deps.apiKey = () => "sk-test";
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi", { type: "whatsapp" })), "no_agent");
  nextReply = { stop_reason: "refusal", content: [] };
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "refused");
  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { sms: true } });
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "dnd");
  // The older `dnd` map and the global switch count too (same test as manual sends).
  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd: { all: true } });
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "dnd");
  assert.strictEqual(sent.sms.length, 0);
  assert.strictEqual(docs("AISuggestion").length, 0, "no reply is drafted for an opted-out contact");
  assert.strictEqual(calls.length, 0, "the model is not called for an opted-out contact");
});

test("a bare STOP / START is never answered, even before the webhook turned DND on", async () => {
  seed();
  for (const word of ["STOP", "stop.", "Unsubscribe", "START"]) {
    assert.strictEqual(await ai.handleInboundActivity("in1", inbound(word)), "opt_keyword");
  }
  assert.strictEqual(sent.sms.length, 0);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(docs("AISuggestion").length, 0);
  // A message that merely contains the word is a normal message.
  assert.strictEqual(await ai.handleInboundActivity("in2", inbound("please don't stop the reminders")), "sent");
});

test("email replies go out from the owner's mailbox with a Re: subject", async () => {
  seed();
  const email = inbound("Do you take insurance?", { type: "email", title: "Insurance question" });
  assert.strictEqual(await ai.handleInboundActivity("e1", email), "sent");
  assert.strictEqual(sent.email[0].subject, "Re: Insurance question");
  assert.strictEqual(sent.email[0].to, "jane@x.com");
});

test("an agent of another sub-account never answers", async () => {
  seed();
  store.set("Contact/c9", { sub_account_id: "s2", phone: "+1555" });
  assert.strictEqual(await ai.handleInboundActivity("x", inbound("hi", { sub_account_id: "s2", contact_id: "c9" })), "no_agent");
});

test("plan gate: without AI agents in the plan the agent stays silent; each reply is charged once", async () => {
  seed();
  aiCharges.length = 0;
  ai.deps.checkModule = async () => { throw new Error("AI agents is not included in this account's plan."); };
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "not_in_plan");
  assert.strictEqual(aiCharges.length, 0);
  ai.deps.checkModule = async () => {};
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "sent");
  assert.deepStrictEqual(aiCharges, [["s1", "in1"]]);
  // Empty wallet: the reply becomes a suggestion instead of being sent.
  seed();
  ai.deps.checkCanSend = async () => { throw new Error("Wallet balance is too low"); };
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "suggested");
  ai.deps.checkCanSend = async () => {};
});

test("every model call is prepaid first (suggest mode too); an empty wallet means no model call; no reply gives it back", async () => {
  seed({ mode: "suggest" });
  aiPrepaid.length = 0; aiReleased.length = 0; aiCharges.length = 0;
  assert.strictEqual(await ai.handleInboundActivity("in1", inbound("hi")), "suggested");
  assert.deepStrictEqual(aiPrepaid, [["s1", "in1", "suggest"]], "suggest mode is billed: the platform paid for the model call");
  assert.deepStrictEqual(aiCharges, [["s1", "in1"]], "captured once a reply exists");
  // Empty wallet: refused before the model is called, nothing drafted.
  seed();
  calls.length = 0;
  prepayError = Object.assign(new Error("Your agency wallet balance is too low"), { code: "resource-exhausted" });
  assert.strictEqual(await ai.handleInboundActivity("in2", inbound("hi")), "wallet_empty");
  assert.strictEqual(calls.length, 0, "no model call without a prepaid charge");
  assert.strictEqual(docs("AISuggestion").length, 0);
  prepayError = null;
  // A refusal (no reply) is not charged.
  seed();
  nextReply = { stop_reason: "refusal", content: [] };
  assert.strictEqual(await ai.handleInboundActivity("in3", inbound("hi")), "refused");
  assert.deepStrictEqual(aiReleased.at(-1), ["s1", "in3", "refused"]);
});

test("aiAgentTest is rate-limited, prepaid and captured like any other model call", async () => {
  seed();
  store.set("Users/owner1", { role: "agency_owner", status: "active", agency_id: "ag1", email: "o@x.com" });
  aiPrepaid.length = 0; aiCharges.length = 0; rateHits.length = 0;
  const out = await ai.cloudFunctions.aiAgentTest.run({ auth: { uid: "owner1", token: {} }, data: { accountId: "s1", agentId: "a1", message: "Are you open?" } });
  assert.strictEqual(out.reply, "We open at 9am.");
  assert.deepStrictEqual(rateHits, [["ai_agent_test", "s1", 10]]);
  assert.strictEqual(aiPrepaid.length, 1);
  assert.match(aiPrepaid[0][1], /^test:a1:/);
  assert.deepStrictEqual(aiCharges, [["s1", aiPrepaid[0][1]]]);
  prepayError = Object.assign(new Error("Wallet balance is too low"), { code: "resource-exhausted" });
  const before = calls.length;
  await assert.rejects(ai.cloudFunctions.aiAgentTest.run({ auth: { uid: "owner1", token: {} }, data: { accountId: "s1", agentId: "a1", message: "Hi" } }), /too low/);
  assert.strictEqual(calls.length, before, "refused before the model is called");
  prepayError = null;
});
