/** Conversations: pure helpers (DND, STOP/START, attachments, reply routing, multipart, scheduling). */
const test = require("node:test");
const assert = require("node:assert");
const H = require("../src/conversations/helpers");

test("DND: channel flag, global `all`, and the legacy `dnd` field all block", () => {
  assert.equal(H.isChannelDnd({ dnd_settings: { sms: true } }, "sms"), true);
  assert.equal(H.isChannelDnd({ dnd_settings: { sms: true } }, "email"), false);
  assert.equal(H.isChannelDnd({ dnd_settings: { all: true } }, "whatsapp"), true);
  assert.equal(H.isChannelDnd({ dnd: { email: true } }, "email"), true);
  assert.equal(H.isChannelDnd({ dnd: { sms: true }, dnd_settings: { sms: false } }, "sms"), false, "dnd_settings wins over the legacy copy");
  assert.equal(H.isChannelDnd({}, "sms"), false);
  assert.match(H.dndRefusalMessage({ first_name: "Ann", dnd_settings: { sms: true } }, "sms"), /Ann has Do Not Disturb turned on for SMS/);
  assert.match(H.dndRefusalMessage({ first_name: "Ann", dnd_settings: { all: true } }, "email"), /all channels/);
});

test("STOP / START keywords: whole-message only, case and punctuation tolerant", () => {
  for (const w of ["STOP", "stop", " Stop. ", "UNSUBSCRIBE", "cancel", "End", "QUIT!", "stopall"]) assert.equal(H.parseOptKeyword(w), "stop", w);
  for (const w of ["START", "unstop", "Start."]) assert.equal(H.parseOptKeyword(w), "start", w);
  for (const w of ["please stop calling", "don't stop", "", "yes", "stopping"]) assert.equal(H.parseOptKeyword(w), null, w);
  assert.deepEqual(H.applyOptKeyword({ email: true }, "sms", "stop"), { email: true, sms: true });
  assert.deepEqual(H.applyOptKeyword({ sms: true, all: true }, "sms", "start"), { sms: false, all: true });
  assert.equal(H.twimlMessage(null), "<Response></Response>");
  assert.equal(H.twimlMessage("a & <b>"), "<Response><Message>a &amp; &lt;b&gt;</Message></Response>");
  assert.match(H.optConfirmationText("stop", "Acme"), /unsubscribed.*Acme.*START/);
});

test("Inbound MMS media from the Twilio webhook body", () => {
  const out = H.twilioMediaAttachments({ NumMedia: "2", MediaUrl0: "https://api.twilio.com/m/1", MediaContentType0: "image/jpeg", MediaUrl1: "http://insecure", MediaContentType1: "image/png" });
  assert.equal(out.length, 1);
  assert.equal(out[0].content_type, "image/jpeg");
  assert.equal(out[0].name, "attachment-1.jpeg");
  assert.deepEqual(H.twilioMediaAttachments({}), []);
});

test("cleanAttachments: only this sub-account's conversation files in our bucket, 10 MB total", () => {
  const path = "accounts/acc1/conversations/c1/1_photo.png";
  const url = `https://firebasestorage.googleapis.com/v0/b/proj.appspot.com/o/${encodeURIComponent(path)}?alt=media&token=t`;
  const ok = H.cleanAttachments([{ path, url, name: "photo.png", content_type: "image/png", size: 1000 }], "acc1");
  assert.equal(ok.length, 1);
  assert.equal(ok[0].name, "photo.png");
  assert.deepEqual(H.cleanAttachments(undefined, "acc1"), []);
  assert.throws(() => H.cleanAttachments([{ path, url }], "acc2"), /not in this sub-account/);
  assert.throws(() => H.cleanAttachments([{ path, url: "https://evil.example.com/x" }], "acc1"), /Firebase Storage/);
  const otherPath = "accounts/acc1/conversations/c1/2_other.png";
  assert.throws(() => H.cleanAttachments([{ path: otherPath, url }], "acc1"), /does not match/);
  assert.throws(() => H.cleanAttachments([{ path, url, size: 11 * 1024 * 1024 }], "acc1"), /10 MB/);
  assert.throws(() => H.cleanAttachments(Array.from({ length: 11 }, () => ({ path, url })), "acc1"), /at most 10/);
});

test("cleanAttachments: Media Storage files of the same sub-account may be attached (composer's media picker)", () => {
  const link = (p) => `https://firebasestorage.googleapis.com/v0/b/proj.appspot.com/o/${encodeURIComponent(p)}?alt=media&token=t`;
  const lib = "accounts/acc1/media/f1/1_flyer.pdf";
  assert.equal(H.cleanAttachments([{ path: lib, url: link(lib), name: "flyer.pdf", size: 2000 }], "acc1")[0].path, lib);
  assert.throws(() => H.cleanAttachments([{ path: lib, url: link(lib) }], "acc2"), /not in this sub-account/);
  const pending = "accounts/acc1/media/_replace/1_new.png";
  assert.throws(() => H.cleanAttachments([{ path: pending, url: link(pending) }], "acc1"), /not in this sub-account/);
  const sneaky = "accounts/acc1/media/../../acc2/media/x.pdf";
  assert.throws(() => H.cleanAttachments([{ path: sneaky, url: link(sneaky) }], "acc1"), /not in this sub-account/);
});

test("reply routing: lowercase token round-trips through the Reply-To address", () => {
  const token = H.replyRouteToken("AbC123", "XyZ789", "secret");
  assert.match(token, /^[a-z2-7]{24}$/);
  assert.equal(H.replyRouteToken("AbC123", "XyZ789", "secret"), token, "deterministic");
  assert.notEqual(H.replyRouteToken("AbC123", "OTHER", "secret"), token);
  const addr = H.buildReplyToAddress(token, "@Reply.Example.com");
  assert.equal(addr, `reply+${token}@reply.example.com`);
  assert.equal(H.buildReplyToAddress(token, ""), null);
  const recipients = H.extractAddresses([`"Support" <${addr.toUpperCase()}>`, "someone@else.com"]);
  assert.equal(H.findReplyToken(recipients, "reply.example.com"), token);
  assert.equal(H.findReplyToken(recipients, "other.com"), null);
  assert.equal(H.findReplyToken(["reply+short@reply.example.com"], "reply.example.com"), null);
});

test("multipart/form-data parser (SendGrid Inbound Parse shape)", () => {
  const b = "XyZbound";
  const body = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="from"\r\n\r\nAnn <ann@x.com>\r\n`),
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="subject"\r\n\r\nRe: Quote\r\n`),
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="text"\r\n\r\nYes please\r\n\r\nOn Mon, Bob wrote:\r\n> old\r\n`),
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="attachment1"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
    Buffer.from([0x25, 0x50, 0x44, 0x46, 0x0d, 0x0a, 0x00]),
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  const { fields, files } = H.parseMultipart(body, `multipart/form-data; boundary=${b}`);
  assert.equal(fields.from, "Ann <ann@x.com>");
  assert.equal(fields.subject, "Re: Quote");
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, "a.pdf");
  assert.equal(files[0].contentType, "application/pdf");
  assert.deepEqual([...files[0].data], [0x25, 0x50, 0x44, 0x46, 0x0d, 0x0a, 0x00], "binary preserved");
  assert.equal(H.stripQuotedReply(fields.text), "Yes please");
  assert.deepEqual(H.parseMultipart(body, "text/plain"), { fields: {}, files: [] });
});

test("headers, html to text, stable ids", () => {
  const raw = "Received: x\nMessage-ID: <abc@mail.com>\nSubject: Hi";
  assert.equal(H.headerValue(raw, "Message-ID"), "<abc@mail.com>");
  assert.equal(H.headerValue(raw, "X-None"), null);
  assert.equal(H.htmlToPlain("<p>Hi&nbsp;<b>there</b></p><script>x()</script>"), "Hi there");
  assert.equal(H.stableId("email_in", "a"), H.stableId("email_in", "a"));
  assert.notEqual(H.stableId("email_in", "a"), H.stableId("email_in", "b"));
});

test("validateSchedule: channel, time window, body, email subject", () => {
  const now = Date.parse("2026-11-15T10:00:00Z");
  const ok = H.validateSchedule({ channel: "SMS", send_at: "2026-11-15T11:00:00Z", body: " hi " }, now);
  assert.deepEqual(ok, { channel: "sms", sendAtIso: "2026-11-15T11:00:00.000Z", body: "hi", subject: "" });
  assert.throws(() => H.validateSchedule({ channel: "fax", send_at: "2026-11-15T11:00:00Z", body: "x" }, now), /channel/);
  assert.throws(() => H.validateSchedule({ channel: "sms", send_at: "2026-11-15T10:00:30Z", body: "x" }, now), /at least 1 minute/);
  assert.throws(() => H.validateSchedule({ channel: "sms", send_at: "2028-01-01T00:00:00Z", body: "x" }, now), /year/);
  assert.throws(() => H.validateSchedule({ channel: "sms", send_at: "nope", body: "x" }, now), /valid date/);
  assert.throws(() => H.validateSchedule({ channel: "sms", send_at: "2026-11-15T11:00:00Z", body: "" }, now), /Write a message/);
  assert.throws(() => H.validateSchedule({ channel: "email", send_at: "2026-11-15T11:00:00Z", body: "x" }, now), /subject/);
  assert.equal(H.validateSchedule({ channel: "whatsapp", send_at: "2026-11-15T11:00:00Z", body: "", attachments: [{}] }, now).body, "");
});

test("userCanAccessSubAccount: roles, agency isolation, viewers cannot send", () => {
  const sub = { id: "s1", agency_id: "ag1" };
  const A = (p) => ({ status: "active", ...p }); // approved profiles carry status "active" explicitly
  assert.equal(H.userCanAccessSubAccount(A({ role: "agency_owner", agency_id: "ag1" }), sub, "u"), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "agency_owner", agency_id: "ag2" }), sub, "u"), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"] }), sub, "u"), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", assigned_subaccounts: [] }), sub, "u"), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], status: "pending" }), sub, "u"), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "viewer", agency_id: "ag1", assigned_subaccounts: ["s1"] }), sub, "u"), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "viewer", agency_id: "ag1", assigned_subaccounts: ["s1"] }), sub, "u", { forSending: true }), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], permissions: { conversations: { send: false } } }), sub, "u", { forSending: true }), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "platform_admin" }), sub, "u"), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff" }), { ...sub, owner_uid: "u" }, "u"), true);
  // A profile with no status was never approved: no access (before, a missing status counted as active).
  assert.equal(H.userCanAccessSubAccount({ role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"] }, sub, "u"), false);
});

test("userCanAccessSubAccount: a suspended entry is no access; admins pass the sending checks first", () => {
  const sub = { id: "s1", agency_id: "ag1", owner_uid: "own" };
  const A = (p) => ({ status: "active", ...p });
  const suspended = { s1: { role: "staff", status: "suspended" } };
  // My Staff > Disable used to leave an entry that still counted as access (scheduled sends, mailbox poll).
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag2", subaccount_access: suspended }), sub, "u"), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", assigned_subaccounts: ["s1"], subaccount_access: suspended }), sub, "u"), false);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", subaccount_access: suspended }), sub, "own"), false, "its owner too");
  assert.equal(H.userCanAccessSubAccount(A({ role: "agency_owner", agency_id: "ag1", subaccount_access: suspended }), sub, "u"), true, "not the owner of its agency");
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag2", subaccount_access: { s1: { role: "staff" } } }), sub, "u"), true, "an active entry still counts");
  // A stale account-wide "send: false" / viewer role does not hold back an admin of the sub-account.
  const stale = { permissions: { conversations: { send: false } } };
  assert.equal(H.userCanAccessSubAccount(A({ role: "agency_owner", agency_id: "ag1", ...stale }), sub, "u", { forSending: true }), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "staff", agency_id: "ag1", ...stale }), sub, "own", { forSending: true }), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "viewer", agency_id: "ag1", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "sub_account_admin" } } }), sub, "u", { forSending: true }), true);
  assert.equal(H.userCanAccessSubAccount(A({ role: "sub_account_admin", agency_id: "ag1", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "viewer" } } }), sub, "u", { forSending: true }), false, "viewer there");
  assert.equal(H.userCanAccessSubAccount(A({ role: "agency_owner", agency_id: "ag2", subaccount_access: { s1: { role: "viewer" } } }), sub, "u", { forSending: true }), false, "owner of another agency, viewer here");
});
