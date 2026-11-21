/**
 * India SMS, pure parts: DLT template matching ({#var#} -> values), refusal messages, the promotional time window in
 * IST, DLT portal CSV import, and the MSG91 client / delivery-report parsing (with a fake fetch).
 */
const test = require("node:test");
const assert = require("node:assert");
const dlt = require("../src/sms/dlt");
const msg91 = require("../src/sms/msg91");

const T = [
  { id: "s1_1107161234567890123", name: "Order ready", template_id: "1107161234567890123", category: "service_implicit", content: "Dear {#var#}, your order {#var#} is ready for pickup. - NIRANTAR", headers: ["NIRNTR"] },
  { id: "s1_1107161234567890124", name: "Weekend offer", template_id: "1107161234567890124", category: "promotional", content: "Flat {#numeric#}% off this weekend at {#var#}. T&C apply.", headers: ["123456"] },
  { id: "s1_1107161234567890125", name: "Login OTP", template_id: "1107161234567890125", category: "transactional", content: "{#var#} is your OTP. Do not share it with anyone.", headers: ["NIRNTR"] },
  { id: "s1_1107161234567890126", name: "Reminder", template_id: "1107161234567890126", category: "service_explicit", content: "Hi {#var#}, reminder: your appointment is on {#var#} at {#var#}.\nCall {#cbn#} to change it.", headers: ["NIRNTR"] },
  { id: "s1_1107161234567890127", name: "Old", template_id: "1107161234567890127", category: "promotional", content: "Old offer {#var#}", active: false },
];

test("template matching: variables become values, whitespace runs and line breaks are tolerated, text is case-sensitive", () => {
  const r = dlt.findTemplate("Dear Ann Lee,  your order #A-123 is ready for pickup.\r\n- NIRANTAR", T);
  assert.equal(r.ok, true);
  assert.equal(r.template.template_id, "1107161234567890123");
  assert.deepStrictEqual(r.values, ["Ann Lee", "#A-123"]);
  assert.equal(r.category, "service_implicit");
  assert.equal(r.rendered, "Dear Ann Lee, your order #A-123 is ready for pickup. - NIRANTAR", "rendered from the approved text");

  const multi = dlt.findTemplate("Hi Ravi, reminder: your appointment is on 21 Nov at 10:30 AM.\nCall +91 98765 43210 to change it.", T);
  assert.equal(multi.ok, true);
  assert.deepStrictEqual(multi.values, ["Ravi", "21 Nov", "10:30 AM", "+91 98765 43210"]);

  assert.equal(dlt.findTemplate("dear Ann, your order 1 is ready for pickup. - NIRANTAR", T).ok, false, "case matters");
  assert.equal(dlt.findTemplate("1234 is your OTP. Do not share it with anyone.", T).template.name, "Login OTP");
  // a variable may be empty, a value may contain the template's own words
  assert.deepStrictEqual(dlt.matchTemplate("Dear , your order is ready is ready for pickup. - NIRANTAR", T[0].content).values, ["", "is ready"]);
});

test("template matching: inactive templates are ignored; the most specific template wins", () => {
  assert.equal(dlt.findTemplate("Old offer 10", T).ok, false);
  const generic = { id: "g", name: "Generic", template_id: "1107161234567890999", category: "service_implicit", content: "{#var#} is your OTP. {#var#}" };
  const r = dlt.findTemplate("1234 is your OTP. Do not share it with anyone.", [generic, ...T]);
  assert.equal(r.template.name, "Login OTP", "more fixed text beats a looser template");
  assert.equal(r.alternatives, 1);
});

test("variables: unfilled placeholders, the 30-character DLT limit and typed placeholders are refused with the reason", () => {
  const unfilled = dlt.findTemplate("Dear {#var#}, your order 12 is ready for pickup. - NIRANTAR", T);
  assert.equal(unfilled.ok, false);
  assert.equal(unfilled.code, "unfilled");
  assert.match(unfilled.message, /follows template "Order ready" \(DLT ID 1107161234567890123\), but \{#var#\} number 1 still needs its real value/);

  const long = dlt.findTemplate(`Dear ${"x".repeat(31)}, your order 1 is ready for pickup. - NIRANTAR`, T);
  assert.equal(long.code, "too_long");
  assert.match(long.message, /is 31 characters; DLT allows at most 30/);
  assert.equal(dlt.findTemplate(`Dear ${"x".repeat(30)}, your order 1 is ready for pickup. - NIRANTAR`, T).ok, true, "exactly 30 is fine");

  const typed = dlt.findTemplate("Flat twenty% off this weekend at Acme. T&C apply.", T);
  assert.equal(typed.code, "type");
  assert.match(typed.message, /\{#numeric#\} number 1 \("twenty"\) must be numbers only/);
  assert.equal(dlt.findTemplate("Flat 12.5% off this weekend at Acme. T&C apply.", T).ok, true);

  // adjacent placeholders share the text: each takes up to 30 characters
  const adj = dlt.matchTemplate(`Code ${"a".repeat(45)}.`, "Code {#var#}{#var#}.");
  assert.equal(adj.ok, true);
  assert.deepStrictEqual(adj.values.map((v) => v.length), [30, 15]);
  assert.equal(dlt.matchTemplate(`Code ${"a".repeat(61)}.`, "Code {#var#}{#var#}.").code, "too_long");
});

test("draft mode (composers, bulk / workflow pre-checks): {{merge tags}} may fill variables; the length is judged at send", () => {
  const draft = "Dear {{contact.first_name}} {{contact.last_name}} {{contact.company_name}} and family, your order {{custom_values.order}} is ready for pickup. - NIRANTAR";
  assert.equal(dlt.findTemplate(draft, T, { draft: true }).ok, true);
  assert.equal(dlt.findTemplate(draft, T).ok, false, "a real send never passes a 30+ character value");
  assert.equal(dlt.findTemplate("Dear {{contact.first_name}}, your order {#var#} is ready for pickup. - NIRANTAR", T, { draft: true }).code, "unfilled");
});

test("refusal messages name the closest template and what differs", () => {
  const end = dlt.findTemplate("Dear Ann, your order 12 is ready for pickup - NIRANTAR", T);
  assert.equal(end.ok, false);
  assert.equal(end.code, "no_match");
  assert.match(end.message, /does not match any approved DLT template, so Indian carriers would block it\. Closest is "Order ready" \(DLT ID 1107161234567890123\): it should end with "is ready for pickup\. - NIRANTAR"/);
  const missing = dlt.findTemplate("Hi Ravi, your appointment is on 21 Nov at 10:30.\nCall 98765 43210 to change it.", T);
  assert.equal(missing.template.name, "Reminder");
  assert.match(missing.message, /the template text ", reminder: your appointment is on" is missing after "Hi"/);
  assert.match(dlt.findTemplate("Hello there", T).message, /it should start with/);
  assert.equal(dlt.findTemplate("", T).code, "empty");
  const none = dlt.findTemplate("Anything", []);
  assert.equal(none.code, "no_templates");
  assert.match(none.message, /Settings → Compliance → India \(DLT\)/);
  // a template without variables must match word for word
  const fixed = dlt.matchTemplate("Thanks for visiting us today!", "Thanks for visiting us today.");
  assert.equal(fixed.ok, false);
  assert.match(fixed.reason, /differs from the approved text after "Thanks for visiting us today"/);
});

test("matching stays fast on long texts that do not match (no regex blow-up)", () => {
  const tpl = "{#var#} {#var#} {#var#} {#var#} {#var#} {#var#} end of message";
  const started = Date.now();
  for (let i = 0; i < 50; i += 1) dlt.matchTemplate(`${"word ".repeat(300)}not the end`, tpl);
  assert.ok(Date.now() - started < 1000);
});

test("categories: DLT portal spellings normalize; only promotional has a time window", () => {
  for (const [raw, want] of [["Service Implicit", "service_implicit"], ["SERVICE-EXPLICIT", "service_explicit"], ["Transactional", "transactional"], ["Promotional", "promotional"], ["SE", "service_explicit"], ["service_implicit", "service_implicit"], ["Text", null], ["", null]]) {
    assert.equal(dlt.normalizeCategory(raw), want, raw);
  }
  assert.deepStrictEqual(dlt.CATEGORY_KEYS.filter((k) => dlt.CATEGORIES[k].window), ["promotional"]);
});

test("promotional window: 10:00 to 21:00 IST, queued until the next 10:00 IST otherwise", () => {
  const at = (iso) => new Date(iso);
  // 09:59 IST = 04:29 UTC
  assert.equal(dlt.promotionalWindowOpen(at("2026-11-21T04:29:59Z")), false);
  assert.equal(dlt.promotionalWindowOpen(at("2026-11-21T04:30:00Z")), true, "10:00 IST opens");
  assert.equal(dlt.promotionalWindowOpen(at("2026-11-21T15:29:59Z")), true, "20:59:59 IST still open");
  assert.equal(dlt.promotionalWindowOpen(at("2026-11-21T15:30:00Z")), false, "21:00 IST closes");
  const early = dlt.sendTiming("promotional", at("2026-11-21T01:00:00Z")); // 06:30 IST
  assert.equal(early.now, false);
  assert.equal(early.sendAfter.toISOString(), "2026-11-21T04:30:00.000Z", "same day 10:00 IST");
  assert.match(early.reason, /only be sent between 10:00 and 21:00 IST, so this message waits until 21 Nov, 10:00 IST/);
  const late = dlt.sendTiming("Promotional", at("2026-11-21T17:00:00Z")); // 22:30 IST
  assert.equal(late.sendAfter.toISOString(), "2026-11-22T04:30:00.000Z", "next day 10:00 IST");
  const afterMidnight = dlt.sendTiming("promotional", at("2026-11-21T19:00:00Z")); // 00:30 IST on the 22nd
  assert.equal(afterMidnight.sendAfter.toISOString(), "2026-11-22T04:30:00.000Z");
  const yearEnd = dlt.sendTiming("promotional", at("2026-12-31T18:45:00Z")); // 00:15 IST on 1 Jan
  assert.equal(yearEnd.sendAfter.toISOString(), "2027-01-01T04:30:00.000Z");
  for (const c of ["transactional", "service_implicit", "service_explicit"]) assert.deepStrictEqual(dlt.sendTiming(c, at("2026-11-21T20:00:00Z")), { now: true }, c);
  assert.equal(dlt.formatIst(at("2026-11-21T15:30:00Z")), "21 Nov, 21:00 IST");
});

test("CSV import: operator column names, quoted multi-line text, approved rows only, reasons for skipped rows", () => {
  const csv = [
    String.fromCharCode(0xfeff) + "Sr No,Template Id,Template Name,Template Message,Template Type,Category,Header,Status,Entity ID",
    "1,1107161234567890123,Order ready,\"Dear {#var#}, your order {#var#} is ready.\",Service Implicit,Retail,NIRNTR,Approved,1201160000000000001",
    "2,1107161234567890124,Offer,\"Flat {#var#}% off\"\"!\"\" Visit {#url#}\",Promotional,Retail,\"123456, 654321\",APPROVED,1201160000000000001",
    "3,1107161234567890125,Reminder,\"Hi {#var#},",
    "see you at {#var#}.\",Service Explicit,Health,NIRNTR,Approved,1201160000000000001",
    "4,1107161234567890126,Rejected one,Some text,Promotional,Retail,123456,Rejected,1201160000000000001",
    "5,,No id,Some text,Promotional,Retail,123456,Approved,1201160000000000001",
    "6,1107161234567890127,No type,Some text {#var#},Other,Retail,NIRNTR,Approved,1201160000000000001",
    "7,1107161234567890123,Duplicate,\"Dear {#var#}, your order {#var#} is ready.\",Service Implicit,Retail,NIRNTR,Approved,1201160000000000001",
    "8,1107161234567890128,Bad header,Hello {#var#},Transactional,Bank,NIR,Approved,1201160000000000001",
    "",
  ].join("\r\n");
  const r = dlt.parseDltCsv(csv);
  assert.equal(r.error, undefined);
  assert.deepStrictEqual(r.columns, { template_id: "Template Id", content: "Template Message", headers: "Header", name: "Template Name", status: "Status", entity_id: "Entity ID", category: "Template Type / Category" });
  assert.deepStrictEqual(r.templates.map((t) => [t.template_id, t.category, t.headers]), [
    ["1107161234567890123", "service_implicit", ["NIRNTR"]],
    ["1107161234567890124", "promotional", ["123456", "654321"]],
    ["1107161234567890125", "service_explicit", ["NIRNTR"]],
  ]);
  assert.equal(r.templates[1].content, 'Flat {#var#}% off"!" Visit {#url#}');
  assert.equal(r.templates[2].content, "Hi {#var#},\nsee you at {#var#}.");
  assert.deepStrictEqual(r.skipped.map((s) => s.line), [6, 7, 8, 9, 10]);
  assert.match(r.skipped[0].reason, /Status is "Rejected"/);
  assert.match(r.skipped[1].reason, /Enter the DLT template ID/);
  assert.match(r.skipped[2].reason, /No category/);
  assert.match(r.skipped[3].reason, /Same template ID as line 2/);
  assert.match(r.skipped[4].reason, /"NIR" is not a DLT header/);
  assert.deepStrictEqual(r.entityIds, ["1201160000000000001"]);

  // semicolon files, an optional MSG91 column, no status column
  const semi = dlt.parseDltCsv("CT ID;Content;Type;Sender ID;MSG91 Template ID\n1107161234567890200;Your code is {#var#};Transactional;NIRNTR;65a1b2c3d4e5f60718293a4b\n");
  assert.equal(semi.templates.length, 1);
  assert.equal(semi.templates[0].msg91_template_id, "65a1b2c3d4e5f60718293a4b");
  assert.match(dlt.parseDltCsv("Name,Text\nx,y\n").error, /Could not find the template ID/);
  assert.match(dlt.parseDltCsv("").error, /empty/);
});

test("registry checks: entity ID, headers, template fields, MSG91 variable names", () => {
  assert.equal(dlt.entityIdProblem("1201 1600 0000 0000 001"), "");
  assert.match(dlt.entityIdProblem("12345"), /usually 19 digits/);
  assert.equal(dlt.headerProblem("nirntr"), "");
  assert.match(dlt.headerProblem("NIRANTAR"), /6 letters or digits/);
  assert.deepStrictEqual(dlt.splitHeaders("nirntr, ABCDEF / nirntr"), ["NIRNTR", "ABCDEF"]);
  const v = dlt.validateTemplate({ template_id: "1107161234567890123", content: "Hi {#var#}, see you {#var#}", category: "Service Implicit", headers: "nirntr", msg91_vars: "name, when" });
  assert.equal(v.ok, true);
  assert.deepStrictEqual(v.value.msg91_vars, ["name", "when"]);
  assert.equal(v.value.name, "Hi {#var#}, see you {#var#}");
  const badVars = dlt.validateTemplate({ template_id: "1107161234567890123", content: "Hi {#var#}", category: "promotional", msg91_vars: "a,b" });
  assert.match(badVars.errors.msg91_vars, /has 1 variable, so list 1 name/);
  const empty = dlt.validateTemplate({});
  assert.deepStrictEqual(Object.keys(empty.errors).sort(), ["category", "content", "template_id"]);
  assert.match(dlt.validateTemplate({ template_id: "1107161234567890123", content: "{#var#}", category: "promotional" }).errors.content, /fixed text/);
  assert.deepStrictEqual(dlt.msg91VarNames({ content: "A {#var#} B {#numeric#}" }), ["VAR1", "VAR2"]);
  assert.deepStrictEqual(dlt.msg91VarNames({ content: "A {#var#} B {#numeric#}", msg91_vars: ["name", "amount"] }), ["name", "amount"]);
});

// ---- MSG91 client ---------------------------------------------------------------------------------------------------

function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const r = typeof reply === "function" ? reply(url, init) : reply;
    if (r instanceof Error) throw r;
    return { status: r.status ?? 200, ok: (r.status ?? 200) < 300, text: async () => (typeof r.body === "string" ? r.body : JSON.stringify(r.body)) };
  };
  fn.calls = calls;
  return fn;
}

test("MSG91 send: Flow API v5 with the template ID, the number without + and the variables; errors are plain", async () => {
  const f = fakeFetch({ body: { type: "success", message: "5e1e93cad6fc054d8e759a5b" } });
  const r = await msg91.sendFlow({ authKey: "KEY123", templateId: "65a1b2c3d4e5f60718293a4b", mobile: "+91 98765 43210", vars: { VAR1: "Ann" }, fetchImpl: f });
  assert.deepStrictEqual(r, { requestId: "5e1e93cad6fc054d8e759a5b" });
  assert.equal(f.calls[0].url, "https://control.msg91.com/api/v5/flow");
  assert.equal(f.calls[0].init.method, "POST");
  assert.equal(f.calls[0].init.headers.authkey, "KEY123");
  assert.deepStrictEqual(f.calls[0].body, { template_id: "65a1b2c3d4e5f60718293a4b", short_url: "0", recipients: [{ mobiles: "919876543210", VAR1: "Ann" }] });

  await assert.rejects(msg91.sendFlow({ authKey: "bad", templateId: "t1", mobile: "+919876543210", fetchImpl: fakeFetch({ status: 401, body: { type: "error", message: "Authentication failure" } }) }),
    (e) => e.code === "auth" && /rejected the auth key/.test(e.message));
  await assert.rejects(msg91.sendFlow({ authKey: "k", templateId: "t1", mobile: "+919876543210", fetchImpl: fakeFetch({ body: { type: "error", message: "Template not approved" } }) }),
    (e) => e.status === 400 && /did not send the message: Template not approved/.test(e.message));
  await assert.rejects(msg91.sendFlow({ authKey: "k", templateId: "t1", mobile: "+919876543210", fetchImpl: fakeFetch({ status: 503, body: "busy" }) }), (e) => e.status === 503);
  await assert.rejects(msg91.sendFlow({ authKey: "k", templateId: "t1", mobile: "+919876543210", fetchImpl: fakeFetch(Object.assign(new Error("x"), { name: "AbortError" })) }), (e) => e.code === "timeout" && e.status === 503);
});

test("MSG91 test connection lists templates without sending; a wrong key is reported", async () => {
  const f = fakeFetch({ body: { msg_type: "Success", data: [{ flow_id: "645b6443d6fc0503960dff32", flow_name: "Multipart" }] } });
  assert.deepStrictEqual(await msg91.listTemplates({ authKey: "k", fetchImpl: f }), [{ id: "645b6443d6fc0503960dff32", name: "Multipart" }]);
  assert.equal(f.calls[0].url, "https://control.msg91.com/api/v5/flows");
  assert.equal(f.calls[0].init.method, "GET");
  await assert.rejects(msg91.listTemplates({ authKey: "k", fetchImpl: fakeFetch({ status: 401, body: { status: "fail", errors: "Unauthorized", code: "401" } }) }), /rejected this auth key/);
});

test("delivery reports: Webhook (New) JSON, the legacy push `data` form field, and the upgraded numbers map", () => {
  const fresh = msg91.parseDeliveryReports({ requestId: "r1", telNum: "919876543210", status: "1", eventName: "delivered", failureReason: "" });
  assert.deepStrictEqual(fresh, [{ requestId: "r1", number: "919876543210", status: "delivered", code: 1, label: "Delivered", failureReason: null, at: null }]);
  const many = msg91.parseDeliveryReports([{ requestId: "r2", telNum: "91", status: "2", failureReason: "Template Id not found on DLT" }, { requestId: "r3", status: "9" }, { requestId: "r4", status: "16" }, { requestId: "r5", status: "17" }, { requestId: "r6", status: "0" }]);
  assert.deepStrictEqual(many.map((r) => [r.requestId, r.status, r.code]), [["r2", "failed", 2], ["r3", "undelivered", 9], ["r4", "failed", 16], ["r5", "undelivered", 17], ["r6", "sent", 0]]);
  assert.equal(many[0].failureReason, "Template Id not found on DLT");
  const legacy = msg91.parseDeliveryReports({ data: JSON.stringify([{ requestId: "35666a716868323535323239", userId: "u", senderId: "tester", report: [{ desc: "REJECTED", status: "16", number: "91XXXXXXXXXX", date: "2015-06-10 17:09:32.0" }, { desc: "DELIVERED", status: "1", number: "919999999999", date: "x" }] }]) });
  assert.deepStrictEqual(legacy.map((r) => [r.requestId, r.status, r.failureReason]), [["35666a716868323535323239", "failed", "REJECTED"], ["35666a716868323535323239", "delivered", null]]);
  const upgraded = msg91.parseDeliveryReports(JSON.stringify({ requestId: "r9", numbers: { 919999999999: { status: "1", desc: "DELIVERED" } } }));
  assert.deepStrictEqual(upgraded.map((r) => [r.requestId, r.number, r.status]), [["r9", "919999999999", "delivered"]]);
  // by event name only, unknown codes and reports without a request ID are left out
  assert.equal(msg91.parseDeliveryReports({ requestId: "r7", eventName: "Rejected" })[0].status, "failed");
  assert.deepStrictEqual(msg91.parseDeliveryReports([{ requestId: "r8", status: "77" }, { status: "1" }, "junk", null]), []);
  assert.deepStrictEqual(msg91.parseDeliveryReports(Buffer.from(JSON.stringify({ requestId: "rb", status: "1" }))).map((r) => r.requestId), ["rb"]);
  assert.equal(msg91.parseDeliveryReports(Array.from({ length: 900 }, (_, i) => ({ requestId: `x${i}`, status: "1" }))).length, 500, "capped");
});

test("delivery statuses never move backwards", () => {
  assert.ok(msg91.STATUS_RANK.delivered > msg91.STATUS_RANK.sent);
  assert.ok(msg91.isTerminal("failed") && msg91.isTerminal("undelivered") && msg91.isTerminal("delivered"));
  assert.ok(!msg91.isTerminal("sent") && !msg91.isTerminal("queued"));
  assert.match(msg91.WEBHOOK_PAYLOAD_TEMPLATE, /"requestId": "\{\{requestId\}\}"/);
});
