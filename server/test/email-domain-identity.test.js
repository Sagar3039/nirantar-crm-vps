/**
 * Email Services > Your own domain on the VPS (src/email/identities.js):
 *   - the identity client falls back to the platform's keyless role (never the send-only keys);
 *   - a domain already verified in the platform's own SES account: no CreateEmailIdentity, "Check Again" keeps an
 *     admin-mapped row verified without the _nirantar TXT, a platform admin's claim needs no TXT;
 *   - a role without ses:CreateEmailIdentity: a clear message for a NEW domain;
 *   - SES_SENDER_ALLOWED_DOMAINS (the send-only IAM user's From list): a verified domain missing from it says "Ask the
 *     platform admin to allow sending from <domain>", is not used as From, and the platform admins are told once.
 * SES and DNS are fakes: nothing leaves the machine.
 */
process.env.SES_SENDER_ALLOWED_DOMAINS = "frannest.com, mapped.test";
process.env.WORKFLOW_EMAIL_FROM = "no-reply@platform-from.test"; // Platform Settings > Email reads the From domain from here

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createEmailService } from "../src/email/service.js";
import { createFakeTransport } from "../src/email/transport.js";
import { CREATE_PERMISSION_MESSAGE, READ_PERMISSION_MESSAGE, IdentityError, allowedSendingDomains, createSesIdentityClient, identityCredentials } from "../src/email/identities.js";

const ses = { identities: {}, creates: [] };
const sesIdentityClient = {
  region: "ap-southeast-2",
  async createIdentity(d) {
    ses.creates.push(d);
    ses.identities[d] ||= { verified: false, dkim_status: "PENDING", dkim_tokens: ["n1", "n2", "n3"] };
    return ses.identities[d];
  },
  async getIdentity(d) {
    if (ses.readFails) throw new IdentityError("failed-precondition", READ_PERMISSION_MESSAGE);
    return ses.identities[d] || null;
  },
};
const verifiedInSes = (d) => { ses.identities[d] = { verified: true, dkim_status: "SUCCESS", dkim_tokens: ["v1", "v2", "v3"] }; };
const txt = {};
const dnsTxtResolver = async (name) => (txt[name] ? [[txt[name]]] : []);

let db;
let app;
const transport = createFakeTransport();
const config = { logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: "66".repeat(32), publicBaseUrl: "https://crm.test", sesIdentityClient, dnsTxtResolver, emailTransport: transport };

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const call = (method, url, uid = "agencyOwner", body) => app.inject({ method, url, headers: auth(uid), ...(body !== undefined ? { payload: body } : {}) });
const ok = async (url, body, uid = "agencyOwner") => {
  const r = await call("POST", url, uid, body);
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
};
const rowOf = (d) => db.pool.query("SELECT * FROM email_domains WHERE domain = $1", [d]).then((r) => r.rows[0]);
const ownTxt = (view) => view.records.find((r) => r.name.startsWith("_nirantar."));

describe("credentials and the AWS client", () => {
  test("identity key or role first, else the platform's keyless role; the send-only keys are never used", () => {
    // send-only keys alone (the VPS today): a READ-ONLY client, so the platform's own domain status can be read
    const sender = identityCredentials({ AWS_ACCESS_KEY_ID: "AKIAsend", AWS_SECRET_ACCESS_KEY: "x" });
    assert.deepEqual([sender.source, sender.readOnly], ["platform_sender", true]);
    assert.equal(identityCredentials({ AWS_ACCESS_KEY_ID: "AKIAsend", AWS_SECRET_ACCESS_KEY: "x", AWS_ROLE_ARN: "arn:aws:iam::1:role/r", AWS_WEB_IDENTITY_TOKEN_FILE: "/t" }).source, "platform_role");
    assert.equal(identityCredentials({ SES_IDENTITY_ACCESS_KEY_ID: "AKIAid", SES_IDENTITY_SECRET_ACCESS_KEY: "y", AWS_ROLE_ARN: "arn:aws:iam::1:role/r", AWS_WEB_IDENTITY_TOKEN_FILE: "/t" }).source, "identity");
    assert.equal(createSesIdentityClient({ AWS_ROLE_ARN: "arn:aws:iam::1:role/r", AWS_WEB_IDENTITY_TOKEN_FILE: "/t" }).source, "platform_role");
    assert.equal(createSesIdentityClient({}), null);
    assert.deepEqual([...allowedSendingDomains({ SES_SENDER_ALLOWED_DOMAINS: " A.com,b.com ," })], ["a.com", "b.com"]);
    assert.equal(allowedSendingDomains({}), null, "unset: not checked");
  });

  test("a role without ses:CreateEmailIdentity: a new domain gets the plain 'not switched on' message", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ message: "User is not authorized to perform ses:CreateEmailIdentity" }), { status: 403 });
    const client = createSesIdentityClient({}, { fetchImpl, credentials: async () => ({ accessKeyId: "AKIAtest", secretAccessKey: "s" }) });
    await assert.rejects(client.createIdentity("brand-new.test"), (e) => e.code === "failed-precondition" && e.message === CREATE_PERMISSION_MESSAGE);
  });
});

describe("a domain already verified in the platform's SES account", () => {
  test("an admin-mapped row (no TXT): Check Again keeps it Verified, Get DNS Records skips CreateEmailIdentity", async () => {
    verifiedInSes("mapped.test");
    // what the lead inserted by hand: verified, no _nirantar TXT in DNS
    await db.pool.query(
      "INSERT INTO email_domains (domain, owner_key, sub_account_id, agency_id, token, verified, ses_verified, ownership_ok, dkim_status, verified_at) VALUES ('mapped.test', 'S1', 'S1', 'A1', 'manual', true, true, false, 'SUCCESS', now())",
    );
    const again = await ok("/v1/callables/getEmailIdentityStatus", { subAccountId: "S1", domainOrEmail: "mapped.test" });
    assert.equal(again.verified, true, "Check Again does not drop it for the missing TXT");
    assert.equal(again.ownership.verified, true);
    assert.equal(ownTxt(again), undefined, "no TXT record asked for");
    assert.equal(again.sending.allowed, true);

    const got = await ok("/v1/callables/createEmailIdentity", { subAccountId: "S1", domainOrEmail: "hello@mapped.test" });
    assert.equal(got.verified, true);
    assert.deepEqual(ses.creates, [], "no CreateEmailIdentity for a domain SES already has");
    assert.equal((await rowOf("mapped.test")).verified, true);

    // and the From is used
    const svc = createEmailService({ pool: db.pool, transport, billing: null });
    await ok("/v1/callables/saveEmailSettings", { subAccountId: "S1", mode: "platform", from_email: "hello@mapped.test", sender_name: "Mapped" });
    await svc.send({ accountId: "S1", to: "x@example.org", subject: "a", text: "b" });
    assert.equal(transport.sent.at(-1).from, "hello@mapped.test");
  });

  test("a platform admin claims an SES-verified domain without the TXT; a workspace admin still needs the TXT", async () => {
    verifiedInSes("admin-claim.test");
    const byAdmin = await ok("/v1/callables/createEmailIdentity", { subAccountId: "S2", domainOrEmail: "admin-claim.test" }, "platform");
    assert.equal(byAdmin.verified, true);
    assert.equal(ownTxt(byAdmin), undefined);
    assert.equal((await rowOf("admin-claim.test")).ownership_waived, true);

    verifiedInSes("owner-claim.test");
    const byOwner = await ok("/v1/callables/createEmailIdentity", { subAccountId: "S1", domainOrEmail: "owner-claim.test" });
    assert.equal(byOwner.verified, false, "anyone else proves the domain is theirs with the TXT");
    assert.ok(ownTxt(byOwner));
    txt["_nirantar.owner-claim.test"] = ownTxt(byOwner).value;
    assert.equal((await ok("/v1/callables/getEmailIdentityStatus", { subAccountId: "S1", domainOrEmail: "owner-claim.test" })).verified, true);
    assert.deepEqual(ses.creates, [], "neither called CreateEmailIdentity");
  });
});

describe("sending from a domain the send-only IAM user does not list", () => {
  test("'Ask the platform admin to allow sending from <domain>', the platform From is used, admins are told once", async () => {
    const c = await ok("/v1/callables/createEmailIdentity", { subAccountId: "S2", domainOrEmail: "new-shop.test" }, "otherOwner");
    assert.equal(c.verified, false);
    assert.deepEqual(ses.creates, ["new-shop.test"]);
    assert.equal(c.sending.note, null, "not verified yet: nothing to say");
    ses.identities["new-shop.test"].verified = true;
    txt["_nirantar.new-shop.test"] = ownTxt(c).value;
    const v = await ok("/v1/callables/getEmailIdentityStatus", { subAccountId: "S2", domainOrEmail: "new-shop.test" }, "otherOwner");
    assert.equal(v.verified, true);
    assert.equal(v.sending.allowed, false);
    assert.match(v.sending.note, /^Ask the platform admin to allow sending from new-shop\.test\./);
    await ok("/v1/callables/getEmailIdentityStatus", { subAccountId: "S2", domainOrEmail: "new-shop.test" }, "otherOwner");
    const notes = (await db.pool.query("SELECT user_id, title FROM staff_notifications WHERE type = 'email_domain_sending' AND title LIKE '%new-shop.test'")).rows;
    assert.deepEqual(notes.map((n) => [n.user_id, n.title]), [["platform", "Allow sending from new-shop.test"]], "one notification per admin, not one per check");

    const st = await ok("/v1/callables/getEmailStatus", { subAccountId: "S2" }, "otherOwner");
    assert.match(st.domain.sending.note, /allow sending from new-shop\.test/);
    await ok("/v1/callables/saveEmailSettings", { subAccountId: "S2", mode: "platform", from_email: "hi@new-shop.test" }, "otherOwner");
    const svc = createEmailService({ pool: db.pool, transport, billing: null });
    await svc.send({ accountId: "S2", to: "x@example.org", subject: "a", text: "b" });
    assert.notEqual(transport.sent.at(-1).from, "hi@new-shop.test", "SES would refuse it: the platform sender carries it");
  });
});

describe("Platform Settings > Email > Sending domain", () => {
  const platformEmail = (body) => ok("/v1/callables/platformEmail", body, "platform");
  test("'check' reads the From domain's real SES status (not 'Not added'); verify_domain reads it, creating nothing", async () => {
    verifiedInSes("platform-from.test");
    const c = await platformEmail({ action: "check" });
    assert.equal(c.valid, true);
    assert.equal(c.identity.name, "platform-from.test");
    assert.equal(c.identity.verified, true);
    assert.equal(c.identity.type, "DOMAIN");
    assert.equal(c.identity.records.filter((r) => r.type === "CNAME").length, 3);
    const before = ses.creates.length;
    const v = await platformEmail({ action: "verify_domain", domain: "platform-from.test" });
    assert.equal(v.verified, true);
    assert.equal(ses.creates.length, before, "SES already has it: no CreateEmailIdentity");
    assert.equal((await call("POST", "/v1/callables/platformEmail", "agencyOwner", { action: "check" })).statusCode, 403);
  });
});

describe("the server's AWS user cannot read identities yet (no ses:GetEmailIdentity)", () => {
  test("a send-only client never creates or deletes; a 403 on read says which permission is missing", async () => {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return new Response(JSON.stringify({ message: "not authorized to perform ses:GetEmailIdentity" }), { status: 403 }); };
    const client = createSesIdentityClient({ AWS_ACCESS_KEY_ID: "AKIAsend", AWS_SECRET_ACCESS_KEY: "x" }, { fetchImpl });
    assert.equal(client.readOnly, true);
    await assert.rejects(client.createIdentity("x.test"), (e) => e.message === CREATE_PERMISSION_MESSAGE);
    await assert.rejects(client.deleteIdentity("x.test"), (e) => e.message === CREATE_PERMISSION_MESSAGE);
    assert.equal(calls, 0, "no create / delete request went to AWS");
    await assert.rejects(client.getIdentity("x.test"), (e) => e.message === READ_PERMISSION_MESSAGE);
  });

  test("Platform Settings > Email says why it can't tell (not 'Not added'); Check Again keeps a verified domain verified", async () => {
    ses.readFails = true;
    try {
      const c = await ok("/v1/callables/platformEmail", { action: "check" }, "platform");
      assert.equal(c.valid, true);
      assert.equal(c.identity, null);
      assert.equal(c.identity_error, READ_PERMISSION_MESSAGE);
      // the sub-account page: a failed lookup never drops a verified domain
      const again = await ok("/v1/callables/getEmailIdentityStatus", { subAccountId: "S1", domainOrEmail: "mapped.test" });
      assert.equal(again.verified, true);
      assert.equal(again.error, READ_PERMISSION_MESSAGE);
      assert.equal((await rowOf("mapped.test")).verified, true);
    } finally {
      ses.readFails = false;
    }
  });
});
