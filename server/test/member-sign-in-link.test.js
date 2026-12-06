/**
 * The member portal's "email me a sign-in link" on the VPS (POST /membersPublic/:a/sign-in-link,
 * src/memberships/routes.js): our server mints the Firebase sign-in link (Admin SDK generateSignInWithEmailLink) and
 * emails it with OUR sender, instead of Firebase Auth emailing its own. Only an active member gets an email; every
 * other address gets the same answer. The link only brings the member back to this sub-account's portal.
 * Firebase Admin and the mail sender are fakes: nothing leaves the machine.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { createFakeAuthAdmin } from "../src/auth/firebaseAdmin.js";

const sites = { origin: "https://app.test", shellFile: "", shellUrl: "", domainTargets: [], appHosts: ["app.test"], trackPerIpPerMinute: 60 };
const sent = [];
const email = { idempotent: false, async send(m) { sent.push(m); return { id: `e${sent.length}` }; } };
const authAdmin = createFakeAuthAdmin();
let db;
let app;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "s", corsOrigins: [], sites, membershipEmail: email, authAdmin } });
  await app.ready();
  await db.pool.query("INSERT INTO members (id, sub_account_id, email, name, status) VALUES ('m1', 'S1', 'ana@example.org', 'Ana', 'active'), ('m2', 'S1', 'gone@example.org', 'Gone', 'revoked')");
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const ask = (body, ip = "10.2.2.2") => app.inject({ method: "POST", url: "/membersPublic/S1/sign-in-link", headers: { "x-forwarded-for": ip }, payload: body });
const linkCalls = () => authAdmin.calls.filter((c) => c.name === "signInLink");

test("an active member gets our email with a Firebase sign-in link back to the page they asked from", async () => {
  const r = await ask({ email: " Ana@Example.org ", url: "https://app.test/portal/S1?course=c1" });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { ok: true, sent: true });
  assert.deepEqual(linkCalls().at(-1).args, ["ana@example.org", "https://app.test/portal/S1?course=c1"]);
  const m = sent.at(-1);
  assert.equal(m.to, "ana@example.org");
  assert.equal(m.accountId, "S1");
  assert.match(m.subject, /^Sign in to /);
  assert.ok(m.html.includes("https://auth.test/signin?email=ana%40example.org"), "the minted link is in the email");
  assert.ok(m.text.includes("https://auth.test/signin?email=ana%40example.org"));
});

test("anyone else (not a member, revoked) gets the same answer and no email", async () => {
  const before = sent.length;
  for (const address of ["stranger@example.org", "gone@example.org"]) {
    const r = await ask({ email: address });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json(), { ok: true, sent: true });
  }
  assert.equal(sent.length, before, "no email");
  assert.equal(linkCalls().some((c) => c.args[0] !== "ana@example.org"), false, "no link minted for them");
});

test("the link never points outside this portal; bad input is refused", async () => {
  await ask({ email: "ana@example.org", url: "https://evil.test/portal/S1" });
  assert.equal(linkCalls().at(-1).args[1], "https://app.test/portal/S1");
  await ask({ email: "ana@example.org", url: "https://app.test/portal/S2" });
  assert.equal(linkCalls().at(-1).args[1], "https://app.test/portal/S1");
  assert.equal((await ask({ email: "not-an-email" })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/membersPublic/NOPE/sign-in-link", payload: { email: "a@b.co" } })).statusCode, 404);
});

test("too many links for one address in an hour: 429", async () => {
  let last;
  for (let i = 0; i < 8; i++) last = await ask({ email: "flood@example.org" }, `10.3.3.${i}`);
  assert.equal(last.statusCode, 429);
});
