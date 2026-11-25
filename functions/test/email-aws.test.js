// Email on AWS SES: whose account carries an email, from which address, what AWS refusals turn into, sending domains,
// Platform Settings > Email. In-memory Firestore, a fake SES, no network.
// Run with: cd functions && node --test test/email-aws.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { makeDb } = require("./helpers/memoryDb");

const stub = (abs, exp) => { require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exp }; };
const stubMod = (rel, exp) => stub(require.resolve(path.join(__dirname, "..", rel)), exp);

let mem = makeDb();
const db = { collection: (n) => mem.collection(n), getAll: (...r) => mem.getAll(...r), runTransaction: (fn) => mem.runTransaction(fn) };
stubMod("src/lib/admin", { admin: { auth: () => ({}) }, db });
const audits = [];
stubMod("src/lib/audit", { writeAudit: async (a) => { audits.push(a); } });
const billing = { tickets: [], recorded: [], released: [] };
stubMod("src/billing/hooks", {
  checkCanSend: async (id, o) => { billing.tickets.push({ id, ...o }); return { id: "t1" }; },
  recordEmail: async (id, n, ref, o) => { billing.recorded.push({ id, n, ref, ...o }); },
  releaseUsage: async (t, why) => { billing.released.push(why); },
});

// ---- fake SES ----
const aws = { calls: [], clients: [], on: {} };
const awsError = (name, message, status = 400) => Object.assign(new Error(message), { name, $metadata: { httpStatusCode: status } });
class SESv2Client {
  constructor(config) { this.config = config; aws.clients.push(config); }
  async send(cmd) {
    const name = cmd.constructor.name;
    aws.calls.push({ name, input: cmd.input, client: this.config });
    const h = aws.on[name];
    if (h) return h(cmd.input, this.config);
    if (name === "SendEmailCommand") return { MessageId: `ses-${aws.calls.length}` };
    return {};
  }
}
const command = (name) => ({ [name]: class { constructor(input) { this.input = input; } } })[name];
const sdk = { SESv2Client };
for (const n of ["SendEmail", "GetAccount", "CreateEmailIdentity", "GetEmailIdentity", "GetConfigurationSet", "CreateConfigurationSet", "GetConfigurationSetEventDestinations", "CreateConfigurationSetEventDestination", "UpdateConfigurationSetEventDestination"]) sdk[`${n}Command`] = command(`${n}Command`);
stub(require.resolve("@aws-sdk/client-sesv2"), sdk);

const S = require("../src/lib/emailSender");
const ses = require("../src/lib/sesProvider");
const awsReq = require("../src/lib/awsRequest");
const domains = require("../src/lib/emailDomains");
const email = require("../src/email");
const P = require("../src/platformEmail");

const ROLE = "arn:aws:iam::123456789012:role/nirantar-ses-sender";
const put = (key, d) => mem.store.set(key, JSON.parse(JSON.stringify(d)));
const get = (key) => mem.store.get(key);
const platformRole = (extra = {}) => put("EmailSettings/plat", { sub_account_id: "agency_default", provider: "ses", from_email: "no-reply@platform.test", sender_name: "Nirantar CRM", ses: { auth_mode: "role", role_arn: ROLE, region: "ap-southeast-2" }, ...extra });
const ownKeys = { access_key_id: "AKIAABCDEFGHIJKLMNOP", secret_access_key: "s".repeat(40), region: "ap-south-1" };
const sends = () => aws.calls.filter((c) => c.name === "SendEmailCommand");

let identityToken = `x.${Buffer.from(JSON.stringify({ sub: "104296088264347764600" })).toString("base64url")}.y`;
const fetched = [];
function fakeFetch(answers = {}) {
  awsReq.deps.fetch = async (url, init = {}) => {
    fetched.push({ url: String(url), init });
    const u = String(url);
    for (const [part, answer] of Object.entries(answers)) if (u.includes(part)) return answer(u, init);
    if (u.startsWith("http://metadata.google.internal")) return { ok: true, status: 200, text: async () => identityToken };
    if (u.includes("sts.")) return { ok: true, status: 200, text: async () => "<r><AccessKeyId>ASIATEMP</AccessKeyId><SecretAccessKey>tmpsecret</SecretAccessKey><SessionToken>tok&amp;en</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration></r>" };
    throw new Error(`unexpected fetch ${u}`);
  };
}

test.beforeEach(() => {
  mem = makeDb();
  S.clearSenderCache();
  ses.missingSets.clear();
  awsReq._roleCache.clear();
  aws.calls.length = 0;
  aws.on = {};
  audits.length = 0;
  fetched.length = 0;
  for (const k of Object.keys(billing)) billing[k].length = 0;
  domains.deps.resolveTxt = async () => [];
  fakeFetch();
  delete process.env.SENDGRID_API_KEY;
  put("SubAccount/s1", { name: "Acme Dental", agency_id: "ag1", email: "front@acme.test" });
  put("SubAccount/s2", { name: "Other Shop", agency_id: "ag2" });
  put("Users/admin", { role: "platform_admin", status: "active", email: "admin@platform.test" });
  put("Users/owner", { role: "agency_owner", agency_id: "ag1", status: "active", email: "owner@acme.test" });
  put("Users/owner2", { role: "agency_owner", agency_id: "ag2", status: "active", email: "owner@other.test" });
  put("Users/staff", { role: "staff", agency_id: "ag1", status: "active", email: "staff@acme.test", assigned_subaccounts: ["s1"] });
});

test("a workspace with nothing set up sends on the platform's AWS: platform address, its own name, replies to itself", async () => {
  platformRole();
  const s = await S.resolveSender("s1");
  assert.deepEqual([s.ready, s.provider, s.account, s.managed, s.fromEmail, s.fromName, s.replyTo], [true, "ses", "platform", true, "no-reply@platform.test", "Acme Dental", "front@acme.test"]);
});

test("order: own AWS keys, then the agency's, then the platform; mode platform skips saved keys", async () => {
  platformRole();
  put("EmailSettings/ag", { sub_account_id: "agency_default:ag1", agency_id: "ag1", provider: "ses", from_email: "hello@agency.test", ses: ownKeys });
  assert.deepEqual(await S.resolveSender("s1").then((s) => [s.level, s.account, s.fromEmail]), ["agency", "customer", "hello@agency.test"]);
  put("EmailSettings/own", { sub_account_id: "s1", agency_id: "ag1", provider: "ses", from_email: "hi@acme.test", ses: ownKeys });
  S.clearSenderCache();
  assert.deepEqual(await S.resolveSender("s1").then((s) => [s.level, s.account, s.fromEmail, s.managed]), ["own", "customer", "hi@acme.test", false]);
  put("EmailSettings/own", { sub_account_id: "s1", provider: "ses", mode: "platform", from_email: "hi@acme.test", ses: ownKeys });
  put("EmailSettings/ag", { sub_account_id: "agency_default:ag1", agency_id: "ag1", provider: "ses", mode: "platform", ses: ownKeys });
  S.clearSenderCache();
  assert.deepEqual(await S.resolveSender("s1").then((s) => [s.level, s.fromEmail, s.replyTo]), ["platform", "no-reply@platform.test", "hi@acme.test"]);
});

test("provider ses without keys, or a SendGrid choice without a key, is not an own account", async () => {
  platformRole();
  put("EmailSettings/own", { sub_account_id: "s1", provider: "ses", from_email: "hi@acme.test", ses: { auth_mode: "platform_managed" } });
  assert.equal((await S.resolveSender("s1")).account, "platform");
  put("EmailSettings/own", { sub_account_id: "s1", provider: "sendgrid" });
  S.clearSenderCache();
  assert.equal((await S.resolveSender("s1")).account, "platform");
  put("EmailSettings/own", { sub_account_id: "s1", api_key: "SG.x", from_email: "hi@acme.test" });
  S.clearSenderCache();
  assert.deepEqual(await S.resolveSender("s1").then((s) => [s.provider, s.account]), ["sendgrid", "customer"]);
});

test("on the platform's account a workspace can't send as a domain it has not verified for itself", async () => {
  platformRole();
  put("EmailSettings/own", { sub_account_id: "s1", from_email: "ceo@platform.test" });
  assert.equal((await S.resolveSender("s1")).fromEmail, "no-reply@platform.test", "the platform's own domain is not theirs");
  put("EmailSettings/own", { sub_account_id: "s1", from_email: "hi@acme.test" });
  put("EmailDomain/acme.test", { domain: "acme.test", owner_key: "s2", verified: true });
  S.clearSenderCache();
  assert.equal((await S.resolveSender("s1")).fromEmail, "no-reply@platform.test", "verified by somebody else");
  put("EmailDomain/acme.test", { domain: "acme.test", owner_key: "s1", verified: false });
  S.clearSenderCache();
  assert.equal((await S.resolveSender("s1")).fromEmail, "no-reply@platform.test", "not verified yet");
  put("EmailDomain/acme.test", { domain: "acme.test", owner_key: "s1", verified: true });
  S.clearSenderCache();
  const s = await S.resolveSender("s1");
  assert.deepEqual([s.fromEmail, s.replyTo], ["hi@acme.test", ""]);
  put("EmailDomain/acme.test", { domain: "acme.test", owner_key: "agency_default:ag1", verified: true });
  S.clearSenderCache();
  assert.equal((await S.resolveSender("s1")).fromEmail, "hi@acme.test", "verified by its agency");
  const other = await S.resolveSender("s1", { from: "me@elsewhere.test" });
  assert.deepEqual([other.fromEmail, other.replyTo], ["no-reply@platform.test", "me@elsewhere.test"], "any other address becomes the reply address");
});

test("on a customer's own account a From of another domain is refused", async () => {
  put("EmailSettings/own", { sub_account_id: "s1", provider: "ses", from_email: "hi@acme.test", ses: ownKeys });
  const s = await S.resolveSender("s1", { from: "x@evil.test" });
  assert.equal(s.ready, false);
  assert.match(s.problem, /not permitted/);
  assert.equal((await S.resolveSender("s1", { from: "Sales@Acme.test" })).fromEmail, "sales@acme.test");
});

test("nothing connected: not ready, in plain words; an agency-owned agency_default record is never the platform's", async () => {
  put("EmailSettings/x", { sub_account_id: "agency_default", agency_id: "ag9", provider: "ses", from_email: "a@b.test", ses: ownKeys });
  const s = await S.resolveSender("s1");
  assert.equal(s.ready, false);
  assert.match(s.problem, /isn't set up yet/);
  assert.equal(await email.platformEmailSettings(), null);
  await assert.rejects(email.sendEmailInternal({ to: "a@b.test", subject: "s", text: "t", subAccountId: "s1" }), /isn't set up yet/);
  assert.equal(aws.calls.length, 0);
});

test("platformSender ignores the workspace: platform account, platform address, no tenant billing, no tracking", async () => {
  platformRole({ ses: { auth_mode: "role", role_arn: ROLE, region: "ap-southeast-2", private_configuration_set: "priv" } });
  put("EmailSettings/own", { sub_account_id: "s1", provider: "ses", from_email: "hi@acme.test", ses: ownKeys });
  const r = await email.sendEmailInternal({ to: "m@x.test", subject: "Set your password", html: '<a href="https://app/reset?x=1">Go</a>', subAccountId: "s1", from: "evil@acme.test", senderName: "Acme", platformSender: true, disableTracking: true, category: "password_reset" });
  assert.equal(r.provider, "ses");
  const c = sends()[0];
  assert.equal(c.input.FromEmailAddress, '"Acme" <no-reply@platform.test>');
  assert.equal(c.input.ConfigurationSetName, "priv");
  assert.match(c.input.Content.Simple.Body.Html.Data, /<a ses:no-track href="https:\/\/app\/reset\?x=1">/);
  assert.deepEqual(c.input.EmailTags.find((t) => t.Name === "category"), { Name: "category", Value: "password_reset" });
  assert.equal(billing.tickets.length, 0);
  assert.equal((await c.client.credentials()).sessionToken, "tok&en", "signed in with the role, no key");
});

test("tenant mail is prepaid on the platform's account, given back when AWS refuses", async () => {
  platformRole();
  await email.sendEmailInternal({ to: ["a@b.test", "c@d.test"], subject: "Hi", text: "<b>hi</b>", subAccountId: "s1", replyTo: "desk@acme.test" });
  assert.equal(billing.tickets[0].account, "platform");
  assert.equal(billing.recorded[0].n, 2);
  const c = sends()[0].input;
  assert.deepEqual(c.ReplyToAddresses, ["desk@acme.test"]);
  assert.match(c.Content.Simple.Body.Html.Data, /&lt;b&gt;hi/, "plain text is not markup");
  assert.equal(c.ConfigurationSetName, "nirantar-crm-events");
  aws.on.SendEmailCommand = () => { throw awsError("MessageRejected", "Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: a@b.test"); };
  await assert.rejects(email.sendEmailInternal({ to: "a@b.test", subject: "Hi", text: "x", subAccountId: "s1" }), (e) => e.code === "sandbox" && /test mode/.test(e.userMessage) && e.providerUnavailable === false);
  assert.deepEqual(billing.released, ["provider_rejected"]);
});

test("what AWS refusals mean", () => {
  const from = { from: "no-reply@platform.test" };
  const code = (name, msg, status) => ses.explainSesError(awsError(name, msg, status), from).code;
  assert.equal(code("MessageRejected", "Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: no-reply@platform.test, a@b.test"), "from_not_verified");
  assert.equal(code("MessageRejected", "Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: a@notplatform.test"), "sandbox");
  assert.equal(code("TooManyRequestsException", "Maximum sending rate exceeded.", 429), "throttled");
  assert.equal(code("LimitExceededException", "Daily message quota exceeded."), "quota");
  assert.equal(code("SendingPausedException", "paused"), "account_paused");
  assert.equal(code("UnrecognizedClientException", "The security token included in the request is invalid.", 403), "credentials");
  assert.equal(code("RoleSignInError", "AWS did not let the role sign in"), "credentials");
  assert.equal(code("BadRequestException", "Illegal address"), "bad_request");
  assert.equal(code("Boom", "x", 500), "other");
});

test("SES busy: waits and sends once; a missing configuration set is left out and remembered", async () => {
  platformRole();
  let n = 0;
  aws.on.SendEmailCommand = (input) => {
    n += 1;
    if (input.ConfigurationSetName) throw awsError("NotFoundException", "Configuration set <nirantar-crm-events> does not exist.", 404);
    if (n === 2) throw awsError("TooManyRequestsException", "Maximum sending rate exceeded.", 429);
    return { MessageId: "ok" };
  };
  const s = await S.resolveSender(null, { platform: true });
  assert.equal((await s.send({ to: "a@b.test", subject: "x", html: "y" })).id, "ok");
  assert.equal(sends().length, 3);
  await s.send({ to: "a@b.test", subject: "x", html: "y" });
  assert.equal(sends().length, 4, "not tried with the missing set again");
});

test("no private set in the account: untracked mail uses the tracking set (bounces are reported), links still untouched", async () => {
  platformRole();
  aws.on.SendEmailCommand = (input) => {
    if (input.ConfigurationSetName === "nirantar-crm-private") throw awsError("NotFoundException", "Configuration set <nirantar-crm-private> does not exist.", 404);
    return { MessageId: "ok" };
  };
  await email.sendEmailInternal({ to: "a@b.test", subject: "x", html: '<a class="b" href="https://app/reset">Go</a>', platformSender: true, disableTracking: true });
  const last = sends().at(-1).input;
  assert.equal(last.ConfigurationSetName, "nirantar-crm-events");
  assert.match(last.Content.Simple.Body.Html.Data, /<a ses:no-track class="b" href="https:\/\/app\/reset">/);
  assert.equal(aws.clients.every((c) => c.maxAttempts === 1), true, "the SDK never resends by itself");
});

test("names, headers and tags are safe", async () => {
  assert.equal(ses.formatAddress({ email: "a@b.test", name: 'Q "X"\r\nBcc: evil@x.test' }), '"Q \\"X\\" Bcc: evil@x.test" <a@b.test>');
  assert.match(ses.formatAddress({ email: "a@b.test", name: "निरंतर" }), /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <a@b\.test>$/);
  for (const w of ses.encodeWords("निरंतर सीआरएम ग्रूप इंडिया प्राइवेट लिमिटेड").split(" ")) assert.ok(w.length <= 75);
  assert.deepEqual(ses.cleanTags({ "a b": "x@y", empty: "", n: 5 }), [{ Name: "a_b", Value: "x_y" }, { Name: "n", Value: "5" }]);
  platformRole();
  await email.sendEmailInternal({ to: "a@b.test", subject: "Line\r\nBcc: x@y.test", text: "x", platformSender: true, headers: { "List-Unsubscribe": "<https://x.test/u>", Bcc: "evil@x.test" }, attachments: [{ filename: "a.pdf", data: Buffer.from("pdf"), content_type: "application/pdf" }] });
  const raw = Buffer.from(sends()[0].input.Content.Raw.Data).toString("utf8");
  assert.match(raw, /^Subject: Line Bcc: x@y\.test$/m);
  assert.match(raw, /List-Unsubscribe: <https:\/\/x\.test\/u>/);
  assert.doesNotMatch(raw, /^Bcc:/m);
  assert.match(raw, /a\.pdf/);
});

test("role sign-in: one STS call for many emails, plain error when AWS refuses the role", async () => {
  platformRole();
  const s = await S.resolveSender(null, { platform: true });
  const creds = s.client().credentials;
  await creds(); await creds();
  const sts = fetched.filter((f) => f.url.includes("sts.ap-southeast-2"));
  assert.equal(sts.length, 1);
  const body = new URLSearchParams(sts[0].init.body);
  assert.equal(body.get("RoleArn"), ROLE);
  assert.equal(body.get("Action"), "AssumeRoleWithWebIdentity");
  assert.equal(fetched.find((f) => f.url.includes("metadata")).url.includes("audience=nirantar-ses-sender"), true);
  awsReq._roleCache.clear();
  fakeFetch({ "sts.": () => ({ ok: false, status: 403, text: async () => "<Error><Message>Not authorized to perform sts:AssumeRoleWithWebIdentity</Message></Error>" }) });
  await assert.rejects(creds(), (e) => e.name === "RoleSignInError" && /Not authorized/.test(e.message));
});

test("signed requests match the AWS example", () => {
  const h = awsReq.signedHeaders({
    service: "iam", region: "us-east-1", method: "GET", url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" }, date: new Date("2015-08-30T12:36:00Z"),
  });
  assert.ok(h.authorization.endsWith("Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"));
});

// ---- callables ----
const req = (uid, data) => ({ auth: uid ? { uid, token: { email: `${uid}@login.test` } } : null, data });
const refused = (p, code, re) => assert.rejects(p, (e) => (e.code === code && (!re || re.test(e.message))) || assert.fail(`${e.code}: ${e.message}`));

test("Platform Settings > Email: platform admins only, keys never come back", async () => {
  for (const uid of [null, "owner", "staff"]) await assert.rejects(P.handle(req(uid, { action: "get" })));
  let v = await P.handle(req("admin", { action: "get" }));
  assert.equal(v.configured, false);
  assert.deepEqual(v.trust, { audience: "nirantar-ses-sender", subject: "104296088264347764600" });
  await refused(P.handle(req("admin", { action: "save", auth_mode: "role", role_arn: "nope" })), "invalid-argument");
  await refused(P.handle(req("admin", { action: "save", access_key_id: "AKIAABCDEFGHIJKLMNOP" })), "invalid-argument", /secret/);
  await refused(P.handle(req("admin", { action: "save", from_email: "not an email" })), "invalid-argument");
  v = await P.handle(req("admin", { action: "save", auth_mode: "role", role_arn: ROLE, region: "ap-southeast-2", from_email: "No-Reply@Platform.test", sender_name: "Nirantar" }));
  assert.deepEqual([v.configured, v.auth_mode, v.role_arn, v.from_email, v.has_keys], [true, "role", ROLE, "no-reply@platform.test", false]);
  assert.equal(audits.length, 1);
  v = await P.handle(req("admin", { action: "save", auth_mode: "keys", access_key_id: "AKIAABCDEFGHIJKLMNOP", secret_access_key: "z".repeat(40) }));
  assert.deepEqual([v.has_keys, v.key_hint, v.auth_mode], [true, "MNOP", "keys"]);
  assert.doesNotMatch(JSON.stringify(v) + JSON.stringify(audits), /z{40}|AKIAABCDEFGH/);
  v = await P.handle(req("admin", { action: "save", sender_name: "New name" }));
  assert.equal(v.has_keys, true, "blank secret keeps the saved one");
  v = await P.handle(req("admin", { action: "disconnect" }));
  assert.deepEqual([v.configured, v.has_keys, v.role_arn], [false, false, ""]);
  assert.equal(await email.platformEmailSettings(), null);
});

test("saving the platform's AWS keeps an older agency-owned record apart and replaces the old SendGrid default", async () => {
  put("EmailSettings/plat", { sub_account_id: "agency_default", provider: "sendgrid", api_key: "SG.old", from_email: "x@example.com" });
  put("EmailSettings/agx", { sub_account_id: "agency_default", agency_id: "agX", api_key: "SG.x", provider: "sendgrid" });
  await P.handle(req("admin", { action: "save", auth_mode: "role", role_arn: ROLE, from_email: "no-reply@platform.test" }));
  assert.equal(get("EmailSettings/agx").provider, "sendgrid");
  assert.deepEqual(await S.resolveSender("s1").then((s) => [s.provider, s.fromEmail]), ["ses", "no-reply@platform.test"]);
});

test("check: sandbox, limits, identity of the From domain (a parent domain counts), configuration sets", async () => {
  platformRole({ from_email: "no-reply@mail.platform.test" });
  aws.on.GetAccountCommand = () => ({ SendingEnabled: true, ProductionAccessEnabled: false, SendQuota: { Max24HourSend: 200, MaxSendRate: 1, SentLast24Hours: 3 }, Details: { ReviewDetails: { Status: "DENIED" } } });
  aws.on.GetEmailIdentityCommand = (i) => { if (i.EmailIdentity !== "platform.test") throw awsError("NotFoundException", "x", 404); return { IdentityType: "DOMAIN", VerifiedForSendingStatus: true, DkimAttributes: { Status: "SUCCESS", Tokens: ["t1"] } }; };
  aws.on.GetConfigurationSetCommand = (i) => { if (i.ConfigurationSetName === "nirantar-crm-private") throw awsError("NotFoundException", "x", 404); return {}; };
  const r = await P.handle(req("admin", { action: "check" }));
  assert.deepEqual([r.valid, r.production_access, r.review_status, r.max_24h, r.sent_24h], [true, false, "DENIED", 200, 3]);
  assert.deepEqual([r.identity.name, r.identity.verified, r.identity.records[0].name], ["platform.test", true, "t1._domainkey.platform.test"]);
  assert.deepEqual(r.configuration_sets, { tracking: true, private: false });
  aws.on.GetAccountCommand = () => { throw awsError("AccessDeniedException", "no", 403); };
  assert.equal((await P.handle(req("admin", { action: "check" }))).valid, false);
});

test("set up delivery tracking: uses what exists, says which permission is missing and skips the rest", async () => {
  platformRole();
  const sets = new Set(["nirantar-crm-events"]);
  aws.on.GetConfigurationSetCommand = (i) => { if (!sets.has(i.ConfigurationSetName)) throw awsError("NotFoundException", "x", 404); return {}; };
  aws.on.GetConfigurationSetEventDestinationsCommand = (i) => ({ EventDestinations: i.ConfigurationSetName === "nirantar-crm-events" ? [{ Name: "sns-events", Enabled: true, MatchingEventTypes: ["SEND", "DELIVERY", "BOUNCE", "COMPLAINT", "REJECT", "RENDERING_FAILURE", "DELIVERY_DELAY", "OPEN", "CLICK"], SnsDestination: { TopicArn: "arn:aws:sns:ap-southeast-2:1:nirantar-ses-events" } }] : [] });
  aws.on.CreateConfigurationSetCommand = () => { throw awsError("AccessDeniedException", "User: arn is not authorized to perform: ses:CreateConfigurationSet on resource", 403); };
  const r = await P.handle(req("admin", { action: "setup_events" }));
  assert.deepEqual(r.steps.map((s) => s.ok), [true, true, true, false, false]);
  assert.match(r.steps[3].error, /Add ses:CreateConfigurationSet/);
  assert.equal(get("EmailSettings/plat").ses.events_topic_arn, "arn:aws:sns:ap-southeast-2:1:nirantar-ses-events");
  aws.on.CreateConfigurationSetCommand = (i) => { sets.add(i.ConfigurationSetName); return {}; };
  const again = await P.handle(req("admin", { action: "setup_events" }));
  assert.equal(again.ok, true);
  const made = aws.calls.find((c) => c.name === "CreateConfigurationSetEventDestinationCommand");
  assert.equal(made.input.ConfigurationSetName, "nirantar-crm-private");
  assert.ok(!made.input.EventDestination.MatchingEventTypes.includes("CLICK"));
});

test("platform test email: limited, plain sandbox message", async () => {
  platformRole();
  assert.equal((await P.handle(req("admin", { action: "send_test" }))).to, "admin@platform.test");
  aws.on.SendEmailCommand = () => { throw awsError("MessageRejected", "Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: z@z.test"); };
  await refused(P.handle(req("admin", { action: "send_test", to: "z@z.test" })), "failed-precondition", /sandbox/);
  for (let i = 0; i < 3; i++) await assert.rejects(P.handle(req("admin", { action: "send_test" })));
  await refused(P.handle(req("admin", { action: "send_test" })), "resource-exhausted");
});

test("workspace email settings: modes, reply-to, nothing secret comes back, staff refused", async () => {
  platformRole();
  await assert.rejects(email.saveEmailSettings.run(req("staff", { subAccountId: "s1", sender_name: "x" })));
  await assert.rejects(email.saveEmailSettings.run(req("owner2", { subAccountId: "s1", sender_name: "x" })));
  let v = await email.saveEmailSettings.run(req("owner", { subAccountId: "s1", mode: "own_ses", from_email: "hi@acme.test", ses: { ...ownKeys } }));
  assert.deepEqual([v.mode, v.effective_from, v.ses.has_custom_keys, v.connected], ["own_ses", "hi@acme.test", true, true]);
  assert.doesNotMatch(JSON.stringify(v), /s{40}|AKIAABCD/);
  v = await email.saveEmailSettings.run(req("owner", { subAccountId: "s1", mode: "platform", reply_to: "desk@acme.test" }));
  assert.deepEqual([v.mode, v.effective_from, v.effective_reply_to, v.ses.has_custom_keys], ["platform", "no-reply@platform.test", "desk@acme.test", true]);
  v = await email.saveEmailSettings.run(req("owner", { subAccountId: "s1", reply_to: "" }));
  assert.equal(v.effective_reply_to, "hi@acme.test");
  v = await email.getEmailStatus.run(req("owner", { subAccountId: "s1" }));
  assert.deepEqual([v.platform_available, v.problem, v.mode], [true, null, "platform"]);
  await assert.rejects(email.getEmailStatus.run(req("owner", {})), "the platform's own status is for platform admins");
});

test("first save never copies the agency's keys into the sub-account", async () => {
  put("EmailSettings/ag", { sub_account_id: "agency_default:ag1", agency_id: "ag1", provider: "ses", from_email: "hello@agency.test", ses: ownKeys });
  await email.saveEmailSettings.run(req("owner", { subAccountId: "s1", sender_name: "Acme", ses: { region: "ap-south-1" } }));
  const own = [...mem.store.entries()].find(([k, v]) => k.startsWith("EmailSettings/") && v.sub_account_id === "s1")[1];
  assert.equal(own.ses.secret_access_key, undefined);
});

test("domains on the platform's account: AWS verification AND the workspace's own TXT record", async () => {
  platformRole();
  aws.on.GetEmailIdentityCommand = () => ({ IdentityType: "DOMAIN", VerifiedForSendingStatus: true, DkimAttributes: { Status: "SUCCESS", Tokens: ["a", "b", "c"] } });
  aws.on.CreateEmailIdentityCommand = () => { throw awsError("AlreadyExistsException", "exists"); };
  await refused(email.createEmailIdentity.run(req("owner", { subAccountId: "s1", domainOrEmail: "gmail.com" })), "invalid-argument");
  await refused(email.createEmailIdentity.run(req("owner", { subAccountId: "s1", domainOrEmail: "platform.test" })), "permission-denied");
  await refused(email.createEmailIdentity.run(req("owner", { subAccountId: "s1", domainOrEmail: "mail.platform.test" })), "permission-denied");
  const r = await email.createEmailIdentity.run(req("owner", { subAccountId: "s1", domainOrEmail: "https://www.Acme.test/" }));
  assert.equal(r.verified, false, "already verified in AWS by someone else is not enough");
  const txt = r.records.find((x) => x.type === "TXT" && x.name === "_nirantar.acme.test").value;
  domains.deps.resolveTxt = async (n) => (n === "_nirantar.acme.test" ? [[txt.slice(0, 10), txt.slice(10)]] : []);
  assert.equal((await email.getEmailIdentityStatus.run(req("owner", { subAccountId: "s1", domainOrEmail: "acme.test" }))).verified, true);
  await refused(email.getEmailIdentityStatus.run(req("owner2", { subAccountId: "s2", domainOrEmail: "acme.test" })), "not-found");
  await refused(email.createEmailIdentity.run(req("owner2", { subAccountId: "s2", domainOrEmail: "acme.test" })), "already-exists");
  put("EmailSettings/own", { ...[...mem.store.entries()].find(([k, v]) => k.startsWith("EmailSettings/") && v.sub_account_id === "s1")[1], from_email: "hi@acme.test" });
});

test("an unverified claim can be taken over, with a new token", async () => {
  platformRole();
  aws.on.GetEmailIdentityCommand = () => ({ IdentityType: "DOMAIN", VerifiedForSendingStatus: false, DkimAttributes: { Status: "PENDING", Tokens: [] } });
  await email.createEmailIdentity.run(req("owner", { subAccountId: "s1", domainOrEmail: "taken.test" }));
  const first = get("EmailDomain/taken.test").token;
  await email.createEmailIdentity.run(req("owner2", { subAccountId: "s2", domainOrEmail: "taken.test" }));
  assert.equal(get("EmailDomain/taken.test").owner_key, "s2");
  assert.notEqual(get("EmailDomain/taken.test").token, first);
});

test("test email from a workspace: admins only, says who it came from", async () => {
  platformRole();
  await assert.rejects(email.sendTestEmail.run(req("staff", { subAccountId: "s1" })));
  const r = await email.sendTestEmail.run(req("owner", { subAccountId: "s1" }));
  assert.deepEqual([r.sent, r.to, r.provider, r.from], [true, "owner@acme.test", "ses", "no-reply@platform.test"]);
});

test("AWS keys can only be tested by the workspace that typed or saved them", async () => {
  platformRole({ ses: { auth_mode: "keys", ...ownKeys } });
  await refused(email.validateSesCredentials.run(req("owner", { subAccountId: "s1" })), "invalid-argument", /Enter the AWS keys/);
  aws.on.GetAccountCommand = () => ({ SendingEnabled: true, ProductionAccessEnabled: true, SendQuota: { Max24HourSend: 50000, MaxSendRate: 14, SentLast24Hours: 0 } });
  const r = await email.validateSesCredentials.run(req("owner", { subAccountId: "s1", access_key_id: ownKeys.access_key_id, secret_access_key: ownKeys.secret_access_key, region: "us-east-1" }));
  assert.equal(r.productionAccess, true);
});
