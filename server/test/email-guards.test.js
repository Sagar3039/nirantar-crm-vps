/**
 * Sender-reputation guards of bulk email, without a database: the dispatcher's bounce / spam-report breakers, the
 * SES account limits read again every hour (production access, a raised quota, a pause by AWS), and a sending pause
 * answered by SES treated as "wait", not as a failure of every recipient.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { BREAKERS, breakerVerdict } from "../src/email/dispatcher.js";
import { plainReason } from "../src/email/failureReasons.js";
import { copyRecipients, createEmailService } from "../src/email/service.js";
import { buildMime, createSesTransport, createFakeTransport } from "../src/email/transport.js";
import { buildMimeMessage } from "../src/email/mailboxMail.js";
import { createSendGridTransport } from "../src/email/ownProviders.js";

describe("breakers", () => {
  test("a bounce rate of 4 % after 50 sends pauses; less, or fewer sends, does not", () => {
    assert.equal(breakerVerdict({ sent: 49, hard: 10 }), null);
    assert.equal(breakerVerdict({ sent: 100, hard: 3 }), null);
    const v = breakerVerdict({ sent: 100, hard: 4 });
    assert.equal(v.reason, "high_bounce_rate_protection");
    assert.match(v.message, /4\.0% of these emails bounced/);
    assert.equal(breakerVerdict({ sent: 100, hard: 4 }, "BulkAction").reason, "deliverability");
  });

  test("spam reports of 0.3 % after 1,000 sends pause the campaign (SES reviews accounts above 0.1 %)", () => {
    assert.equal(BREAKERS.complaint.minSent, 1000);
    assert.equal(breakerVerdict({ sent: 999, spam: 50 }), null, "too few sends to judge");
    assert.equal(breakerVerdict({ sent: 1000, spam: 2 }), null, "0.2 % is under the limit");
    const v = breakerVerdict({ sent: 1000, spam: 3 });
    assert.equal(v.reason, "high_complaint_rate_protection");
    assert.match(v.message, /0\.30% of the people who got these emails reported them as spam/);
    assert.equal(breakerVerdict({ sent: 5000, spam: 20 }, "BulkAction").reason, "deliverability");
    // string counters (jobs.stats is jsonb) count too
    assert.equal(breakerVerdict({ sent: "2000", spam: "6" }).reason, "high_complaint_rate_protection");
  });

  test("bounces are judged first", () => {
    assert.equal(breakerVerdict({ sent: 2000, hard: 100, spam: 10 }).reason, "high_bounce_rate_protection");
  });
});

const fakePool = () => ({ query: async () => ({ rows: [{ n: 0 }] }) });

describe("SES account limits", () => {
  test("read again after an hour: sandbox limits do not stick after production access", async () => {
    let clock = 1_000_000;
    let account = { max24h: 200, maxRate: 1, sendingEnabled: true };
    let reads = 0;
    const transport = { ...createFakeTransport(), account: async () => { reads += 1; return account; } };
    const email = createEmailService({ pool: fakePool(), transport, env: {}, now: () => clock, billing: null, senders: null });
    assert.deepEqual(await email.limits(), { max24h: 200, ratePerSecond: 1, sentLast24h: 0, sendingEnabled: true });
    account = { max24h: 50000, maxRate: 14, sendingEnabled: true };
    clock += 59 * 60 * 1000;
    assert.equal((await email.limits()).max24h, 200, "within the hour: the cached limits");
    assert.equal(reads, 1);
    clock += 2 * 60 * 1000;
    const l = await email.limits();
    assert.equal(l.max24h, 50000);
    assert.equal(l.ratePerSecond, 11, "80 % of the SES rate");
    assert.equal(reads, 2);
  });

  test("EMAIL_MAX_RATE / EMAIL_MAX_24H win over the account", async () => {
    const transport = { ...createFakeTransport(), account: async () => ({ max24h: 50000, maxRate: 14 }) };
    const email = createEmailService({ pool: fakePool(), transport, env: { EMAIL_MAX_RATE: "5", EMAIL_MAX_24H: "1000" }, billing: null, senders: null });
    const l = await email.limits();
    assert.equal(l.max24h, 1000);
    assert.equal(l.ratePerSecond, 5);
  });

  test("an account paused by AWS: nothing is claimed and a send waits (retryable), the provider is not called", async () => {
    const fake = createFakeTransport();
    const transport = { ...fake, account: async () => ({ max24h: 50000, maxRate: 14, sendingEnabled: false }) };
    const email = createEmailService({ pool: fakePool(), transport, env: {}, billing: null, senders: null });
    assert.equal(await email.quotaLeft(), 0);
    await assert.rejects(email.send({ to: "a@example.test", subject: "Hi", text: "Hi" }), (err) => err.retryable === true && err.paused === true);
    assert.equal(fake.sent.length, 0);
  });

  test("an account the sender may not read (no ses:GetAccount): the configured limits stay", async () => {
    const transport = { ...createFakeTransport(), account: async () => { throw new Error("not authorized to perform: ses:GetAccount"); } };
    const email = createEmailService({ pool: fakePool(), transport, env: { EMAIL_MAX_RATE: "3" }, billing: null, senders: null });
    const l = await email.limits();
    assert.equal(l.ratePerSecond, 3);
    assert.equal(l.max24h, null);
    assert.equal(await email.quotaLeft(), Infinity);
  });
});

describe("SES transport", () => {
  const transportAnswering = (status, json) => createSesTransport(
    { EMAIL_FROM: "no-reply@example.test", SES_REGION: "ap-southeast-2" },
    { credentials: async () => ({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "test-secret" }), fetchImpl: async () => new Response(JSON.stringify(json), { status }) },
  );

  test("'Sending paused for this account' is a pause (retryable), not a permanent failure", async () => {
    const t = transportAnswering(400, { message: "Sending paused for this account. For more information, please check the AWS Health Dashboard." });
    await assert.rejects(t.send({ to: "a@example.test", subject: "Hi", text: "Hi" }), (err) => err.retryable === true && err.paused === true);
  });

  test("an unverified address stays a permanent failure", async () => {
    const t = transportAnswering(400, { message: "Email address is not verified. The following identities failed the check: a@example.test" });
    await assert.rejects(t.send({ to: "a@example.test", subject: "Hi", text: "Hi" }), (err) => err.retryable === false && err.permanent === true && !err.paused);
  });
});

describe("CC and BCC", () => {
  const list = (n) => Array.from({ length: n }, (_, i) => `p${i}@example.test`);

  test("addresses are checked, nobody is listed twice, at most 10 each", () => {
    assert.deepEqual(copyRecipients({ to: "a@example.test", cc: "B@example.test, a@example.test; c@example.test", bcc: ["b@example.test", "d@example.test"] }),
      { cc: ["B@example.test", "c@example.test"], bcc: ["d@example.test"] });
    assert.deepEqual(copyRecipients({ to: "a@example.test" }), { cc: [], bcc: [] });
    assert.throws(() => copyRecipients({ to: "a@example.test", cc: "nope" }), /CC: "nope" is not a valid email address/);
    assert.throws(() => copyRecipients({ to: "a@example.test", bcc: "x@example.test\r\nBcc:evil" }), /BCC: "Bcc:evil" is not a valid/);
    assert.throws(() => copyRecipients({ to: "a@example.test", cc: list(11) }), /CC: add at most 10/);
    assert.equal(copyRecipients({ to: "a@example.test", cc: list(10) }).cc.length, 10);
  });

  test("the service hands them to the carrier, counts each one for billing and refuses a suppressed one", async () => {
    const fake = createFakeTransport();
    let blocked = [];
    const pool = { query: async (sql) => ({ rows: /email_suppressions/.test(sql) ? blocked : [{ n: 0 }] }) };
    const calls = [];
    const billing = { checkCanSend: async (_a, o) => { calls.push(["check", o.units]); return { ref: "t" }; }, recordEmail: async (_a, n) => { calls.push(["record", n]); }, releaseUsage: async () => {} };
    const email = createEmailService({ pool, transport: fake, env: { EMAIL_MAX_RATE: "1000" }, billing, senders: null });
    await email.send({ accountId: "S1", to: "a@example.test", cc: ["b@example.test"], bcc: "c@example.test", subject: "Hi", text: "Hi" });
    assert.deepEqual([fake.sent[0].to, fake.sent[0].cc, fake.sent[0].bcc], ["a@example.test", ["b@example.test"], ["c@example.test"]]);
    assert.deepEqual(calls, [["check", 3], ["record", 3]]);
    await email.send({ accountId: "S1", to: "a@example.test", subject: "Hi", text: "Hi" });
    assert.equal("cc" in fake.sent[1], false);
    assert.deepEqual(calls.slice(2), [["check", 1], ["record", 1]]);
    blocked = [{ email_key: "b@example.test", reason: "hard_bounce" }];
    await assert.rejects(email.send({ accountId: "S1", to: "a@example.test", cc: "b@example.test", subject: "Hi", text: "Hi" }), (err) => /b@example\.test is on this sub-account's suppression list/.test(err.message) && err.suppressed === "hard_bounce");
    assert.equal(fake.sent.length, 2);
  });

  test("every carrier sends them; BCC addresses are never in a header the others can read", async () => {
    let body = null;
    const ses = createSesTransport({ EMAIL_FROM: "no-reply@example.test" }, { credentials: async () => ({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "test-secret" }), fetchImpl: async (_u, o) => { body = JSON.parse(o.body); return new Response(JSON.stringify({ MessageId: "m1" }), { status: 200 }); } });
    await ses.send({ to: "a@example.test", cc: ["b@example.test"], bcc: ["c@example.test"], subject: "Hi", text: "Hi" });
    assert.deepEqual(body.Destination, { ToAddresses: ["a@example.test"], CcAddresses: ["b@example.test"], BccAddresses: ["c@example.test"] });
    await ses.send({ to: "a@example.test", subject: "Hi", text: "Hi" });
    assert.deepEqual(body.Destination, { ToAddresses: ["a@example.test"] });
    await ses.send({ to: "a@example.test", cc: ["b@example.test"], bcc: ["c@example.test"], subject: "Hi", text: "Hi", attachments: [{ filename: "a.txt", contentType: "text/plain", content: Buffer.from("x") }] });
    const raw = Buffer.from(body.Content.Raw.Data, "base64").toString();
    assert.match(raw, /\r\nCc: b@example\.test\r\n/);
    assert.doesNotMatch(raw, /c@example\.test/);
    assert.doesNotMatch(buildMime({ from: "x@example.test", to: "a@example.test", subject: "s", text: "t" }), /Cc:/);

    await createSendGridTransport({ apiKey: "k", defaultFrom: "x@example.test" }, { fetchImpl: async (_u, o) => { body = JSON.parse(o.body); return new Response(null, { status: 202 }); } })
      .send({ to: "a@example.test", cc: ["b@example.test"], bcc: ["c@example.test"], subject: "Hi", text: "Hi" });
    assert.deepEqual(body.personalizations[0].cc, [{ email: "b@example.test" }]);
    assert.deepEqual(body.personalizations[0].bcc, [{ email: "c@example.test" }]);

    const gmail = buildMimeMessage({ fromEmail: "me@example.test", to: ["a@example.test"], cc: ["b@example.test"], bcc: ["c@example.test"], subject: "Hi", text: "Hi", html: "Hi" });
    assert.match(gmail, /\r\nCc: b@example\.test\r\nBcc: c@example\.test\r\n/); // Gmail takes the Bcc line out itself
  });
});

describe("why a campaign was not sent", () => {
  test("refusals are told in plain words; an unknown one is shown as it is", () => {
    assert.equal(plainReason("suppressed").code, "suppressed");
    assert.equal(plainReason("contact_not_found").code, "contact_deleted");
    assert.equal(plainReason("Email not sent: Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: a@example.test.").code, "sender_not_verified");
    assert.equal(plainReason("Invalid recipient email address: x@y").code, "bad_address");
    assert.equal(plainReason("Email not sent: could not reach Amazon SES (timeout).").code, "unreachable");
    assert.equal(plainReason("Interrupted (server restart) - not retried to avoid a duplicate message.").code, "interrupted");
    assert.deepEqual(plainReason("Email not sent: your wallet is empty."), { code: null, text: "Your wallet is empty." });
  });
});
