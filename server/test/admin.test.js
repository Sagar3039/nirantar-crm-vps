/**
 * Admin modules on real PostgreSQL (src/admin): tenancy writes (invites with placeholders + first verified sign-in,
 * cross-agency invitations, invite links, roles incl. scoped_role, My Staff edits, owner / main e-mail change with
 * codes, sub-account create / pause / delete / undo with billing locks, settings rules, agencies, platform settings),
 * the audit log (outbox -> Firebase-style entries, explicit entries, list / filters / cursor, retention), the bell,
 * report roll-ups (rebuild == incremental, the summary) and custom values.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { createWorker } from "../src/events/worker.js";
import { adminEventHandlers } from "../src/admin/register.js";
import { rebuildRollups, R } from "../src/admin/reports.js";
import { pruneExpired, writeAudit } from "../src/admin/audit.js";
import { contactDoc } from "../src/lib/contactModel.js";

const require = createRequire(import.meta.url);
const rollupVendor = require("../src/admin/vendor/reportRollup.cjs");

let db;
let app;
const mails = [];
const texts = [];
let clearCount = 0;

/** "tok:<uid>" -> { uid, email: <uid>@example.test (verified) }; "t:<base64url json>" -> those claims. */
function identity(pool) {
  const read = createTenancyReader(pool, 0);
  return {
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test`, email_verified: true };
      if (t.startsWith("t:")) { const c = JSON.parse(Buffer.from(t.slice(2), "base64url").toString("utf8")); return { ...c, uid: c.uid }; }
      throw new Error("bad token");
    },
    loadAccess: (uid, accountId) => loadAccessWith(read, uid, accountId),
    clearCache: () => { clearCount++; },
  };
}
const claims = (c) => ({ authorization: `Bearer t:${Buffer.from(JSON.stringify(c)).toString("base64url")}` });
const as = (uid) => ({ authorization: `Bearer tok:${uid}` });

async function call(name, headers, body = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/callables/${name}`, headers, payload: body });
  return { status: res.statusCode, json: res.json() };
}
async function api(method, url, headers, body) {
  const res = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body } : {}) });
  return { status: res.statusCode, json: res.body ? res.json() : null };
}
const drain = async () => {
  const w = createWorker({ pool: db.pool, handlers: adminEventHandlers() });
  while ((await w.runOnce()) > 0);
};

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  const config = {
    logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null,
    files: { dir: "", secret: "" },
    adminMailer: { async send(m) { mails.push(m); return { id: "m1" }; } },
    adminSms: async (m) => { texts.push(m); return { id: "sms1" }; },
  };
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config });
});
after(async () => { await app?.close(); await db?.stop(); });

describe("team invites and the first sign-in", () => {
  test("a new address gets a placeholder; only a VERIFIED sign-in with it claims it", async () => {
    const r = await call("inviteSubAccountStaff", as("agencyOwner"), { accountId: "S1", email: "New.Person@Example.test", firstName: "New", role: "staff", permissions: { contacts: { enabled: true, delete_contacts: true } } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.isNew, true);
    assert.equal(r.json.emailSent, true);
    const pid = r.json.member.uid;
    assert.match(pid, /^pending_/);
    assert.equal(mails.at(-1).to, "new.person@example.test");
    const ph = await tenancy.getUserDoc(db.pool, pid);
    assert.equal(ph.subaccount_access.S1.role, "staff");
    assert.equal(ph.subaccount_access.S1.permissions.contacts.delete, true, "generic keys derived from the boxes");

    // Unverified password account with that address: nothing is claimed, and no profile appears.
    const unverified = await api("GET", "/v1/me", claims({ uid: "realNew", email: "new.person@example.test", email_verified: false }));
    assert.equal(unverified.json.profile, null);
    assert.ok(await tenancy.getUserDoc(db.pool, pid), "placeholder still there");

    // Verified: GET /v1/me links it.
    const me = await api("GET", "/v1/me", claims({ uid: "realNew", email: "new.person@example.test", email_verified: true, name: "New Person" }));
    assert.equal(me.json.profile.id, "realNew");
    assert.equal(me.json.profile.role, "staff");
    assert.deepEqual(me.json.profile.assigned_subaccounts, ["S1"]);
    assert.equal(await tenancy.getUserDoc(db.pool, pid), null, "placeholder moved");
    assert.ok(me.json.subAccounts.some((s) => s.id === "S1"));
    const { rows } = await db.pool.query("SELECT action FROM audit_entries WHERE document_id = $1", [pid]);
    assert.deepEqual(rows.map((x) => x.action), ["team.invite"]);
  });

  test("someone from another agency gets a one-use invitation restricted to their address", async () => {
    await db.pool.query("UPDATE users SET email = 'otherowner@example.test' WHERE id = 'otherOwner'");
    const r = await call("inviteSubAccountStaff", as("agencyOwner"), { accountId: "S1", email: "otherOwner@example.test", role: "viewer" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.pending, true);
    const token = /\/join\/(inv_[A-Za-z0-9_-]+)/.exec(r.json.inviteUrl)[1];
    const preview = await call("getSubAccountInvite", {}, { token });
    assert.equal(preview.json.valid, true);
    assert.equal(preview.json.email_restricted, true);
    assert.notEqual(preview.json.restrict_email_hint, "otheroowner@example.test");
    // Someone else holding the link is refused.
    const wrong = await call("acceptSubAccountInvite", as("outsider"), { token });
    assert.equal(wrong.status, 403);
    const ok = await call("acceptSubAccountInvite", claims({ uid: "otherOwner", email: "otherowner@example.test", email_verified: true }), { token });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const u = await tenancy.getUserDoc(db.pool, "otherOwner");
    assert.equal(u.role, "agency_owner", "keeps their own role");
    assert.equal(u.agency_id, "A2", "keeps their own agency");
    assert.equal(u.subaccount_access.S1.role, "viewer");
    const again = await call("acceptSubAccountInvite", claims({ uid: "otherOwner", email: "otherowner@example.test", email_verified: true }), { token });
    assert.equal(again.status, 400, "one use");
  });

  test("invite links: create, list, revoke; staff and viewers cannot manage the team", async () => {
    const denied = await call("createSubAccountInvite", as("staff"), { accountId: "S1", role: "staff" });
    assert.equal(denied.status, 403);
    const made = await call("createSubAccountInvite", as("subAdmin"), { accountId: "S1", role: "sub_account_admin", maxUses: 3 });
    assert.equal(made.status, 200);
    const list = await call("listSubAccountInvites", as("subAdmin"), { accountId: "S1" });
    assert.ok(list.json.invites.some((i) => i.id === made.json.inviteId));
    const rev = await call("revokeSubAccountInvite", as("subAdmin"), { accountId: "S1", inviteId: made.json.inviteId });
    assert.equal(rev.status, 200);
    const preview = await call("getSubAccountInvite", {}, { token: made.json.token });
    assert.deepEqual(preview.json, { valid: false, reason: "revoked" });
  });

  test("brand-new self sign-up creates an agency; closed sign-ups refuse it; maintenance keeps people out", async () => {
    const r = await call("ensureUserProfile", claims({ uid: "selfSignup", email: "self@example.test", email_verified: true, name: "Self" }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.role, "agency_owner");
    assert.ok(await tenancy.getAgencyDoc(db.pool, r.json.agency_id));
    await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: false, allowSelfRegistration: false });
    const closed = await call("ensureUserProfile", claims({ uid: "selfSignup2", email: "self2@example.test", email_verified: true }));
    assert.equal(closed.status, 403);
    await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: true, allowSelfRegistration: true });
    const maint = await call("ensureUserProfile", as("staff"));
    assert.equal(maint.status, 503);
    assert.equal((await call("ensureUserProfile", as("platform"))).status, 200, "platform admins get in");
    await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: false, allowSelfRegistration: true });
  });
});

describe("roles and My Staff", () => {
  test("setUserStatus: agency owner limits, scoped_role keeps other agencies' roles, last platform admin protected", async () => {
    const up = await call("setUserStatus", as("agencyOwner"), { uid: "staff", role: "platform_admin" });
    assert.equal(up.status, 403);
    const other = await call("setUserStatus", as("agencyOwner"), { uid: "outsider", status: "suspended" });
    assert.equal(other.status, 403);
    const foreignSub = await call("setUserStatus", as("agencyOwner"), { uid: "unassigned", assigned_subaccounts: ["S2"] });
    assert.equal(foreignSub.status, 403);
    const scoped = await call("setUserStatus", as("platform"), { uid: "invited", role: "sub_account_admin", agency_id: "A2", assigned_subaccounts: ["S2"], scoped_role: true });
    assert.equal(scoped.status, 200, JSON.stringify(scoped.json));
    const u = await tenancy.getUserDoc(db.pool, "invited");
    assert.equal(u.subaccount_access.S1.role, "staff", "A1's sub-account role kept");
    assert.equal(u.subaccount_access.S2.role, "sub_account_admin");
    const last = await call("setUserStatus", as("platform"), { uid: "platform", role: "staff", agency_id: "A1" });
    assert.equal(last.status, 400);
    assert.match(last.json.error.message, /last active platform admin/);
    assert.ok(clearCount > 0, "the tenancy cache is cleared on writes");
  });

  test("updateSubAccountStaff suspends here only; removeSubAccountStaff drops the entry; agency owner is off limits", async () => {
    const r = await call("updateSubAccountStaff", as("subAdmin"), { accountId: "S1", uid: "staff", status: "suspended", permissions: { contacts: { enabled: true, edit_contacts: false } } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    let u = await tenancy.getUserDoc(db.pool, "staff");
    assert.equal(u.subaccount_access.S1.status, "suspended");
    assert.ok(!u.assigned_subaccounts.includes("S1"));
    const list = await call("listSubAccountStaff", as("subAdmin"), { accountId: "S1" });
    assert.equal(list.json.staff.find((s) => s.uid === "staff").status, "suspended", "still listed");
    assert.equal((await call("updateSubAccountStaff", as("subAdmin"), { accountId: "S1", uid: "agencyOwner", role: "viewer" })).status, 403);
    assert.equal((await call("updateSubAccountStaff", as("subAdmin"), { accountId: "S1", uid: "subAdmin", status: "suspended" })).status, 400, "not yourself");
    await call("updateSubAccountStaff", as("subAdmin"), { accountId: "S1", uid: "staff", status: "active" });
    const rm = await call("removeSubAccountStaff", as("agencyOwner"), { accountId: "S1", uid: "staffNoBulk" });
    assert.equal(rm.status, 200);
    u = await tenancy.getUserDoc(db.pool, "staffNoBulk");
    assert.ok(!u.assigned_subaccounts.includes("S1"));
    const summaries = (await db.pool.query("SELECT summary FROM audit_entries WHERE document_id = 'staff' AND action = 'team.staff_updated'")).rows.map((r) => r.summary);
    assert.ok(summaries.some((x) => /contacts -edit_contacts/.test(x)), summaries.join(" | "));
  });

  test("own profile: harmless fields only", async () => {
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { ui_theme: "dark", signature: "Hi" })).status, 200);
    assert.equal((await tenancy.getUserDoc(db.pool, "viewer")).ui_theme, "dark");
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { role: "platform_admin" })).status, 403);
  });

  test("own profile: interface language is one of the registry codes", async () => {
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { preferred_language: "es" })).status, 200);
    assert.equal((await tenancy.getUserDoc(db.pool, "viewer")).preferred_language, "es");
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { preferred_language: "pt-BR" })).status, 200);
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { preferred_language: "klingon" })).status, 400);
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { preferred_language: { evil: 1 } })).status, 400);
    assert.equal((await tenancy.getUserDoc(db.pool, "viewer")).preferred_language, "pt-BR");
    assert.equal((await api("PATCH", "/v1/me/profile", as("viewer"), { preferred_language: null })).status, 200);
  });
});

describe("sub-accounts, agencies and platform settings", () => {
  test("create (plan limit, default pipelines), pause (lock + workflows to draft), delete with undo", async () => {
    const r = await call("createSubAccount", as("platform"), { agencyId: "A1", account: { name: "Fresh Sub", lifecycle_status: "paused", plan_kind: "saas" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const id = r.json.id;
    const s = await tenancy.getSubAccountDoc(db.pool, id);
    assert.equal(s.lifecycle_status, undefined, "protected fields dropped");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM pipelines WHERE sub_account_id = $1", [id])).rows[0].n, 3);
    await db.pool.query("INSERT INTO automations (id, sub_account_id, name, status, doc) VALUES ('wf1', $1, 'Live', 'active', '{}')", [id]);
    const p = await call("subAccountLifecycle", as("agencyOwner"), { accountId: id, action: "pause" });
    assert.equal(p.json.workflows_drafted, 1);
    assert.deepEqual(await tenancy.getLocks(db.pool, id), { users: true, all: false });
    assert.equal((await db.pool.query("SELECT status FROM automations WHERE id = 'wf1'")).rows[0].status, "draft");
    assert.equal((await call("subAccountLifecycle", as("subAdmin"), { accountId: id, action: "resume" })).status, 403, "agency owners only");
    await call("subAccountLifecycle", as("agencyOwner"), { accountId: id, action: "resume" });
    assert.deepEqual(await tenancy.getLocks(db.pool, id), { users: false, all: false });
    const d = await call("subAccountLifecycle", as("agencyOwner"), { accountId: id, action: "delete" });
    assert.ok(d.json.purge_at);
    assert.equal((await tenancy.getSubAccountDoc(db.pool, id)).lifecycle_status, "pending_deletion");
    const u = await call("subAccountLifecycle", as("agencyOwner"), { accountId: id, action: "undo_delete" });
    assert.equal(u.status, 200);
    assert.equal((await tenancy.getSubAccountDoc(db.pool, id)).lifecycle_status, "active");
    const ev = (await db.pool.query("SELECT type FROM billing_events WHERE data->>'sub_account' = $1 ORDER BY id", [id])).rows.map((x) => x.type);
    assert.deepEqual(ev, ["sub_account.created", "sub_account.paused", "sub_account.resumed", "sub_account.deletion_scheduled", "sub_account.deletion_undone"]);
  });

  test("settings: staff may edit the business profile but not the main email; viewers nothing", async () => {
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("staffDelete"), { name: "Sub One Renamed", city: "Mumbai" })).status, 200);
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "S1")).city, "Mumbai");
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("staffDelete"), { email: "x@example.test" })).status, 403);
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("staffDelete"), { external_tracking: "<script>" })).status, 403, "admin-only field");
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("viewer"), { name: "Nope" })).status, 403);
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("subAdmin"), { external_tracking: "" })).status, 200);
  });

  test("agency settings and platform settings", async () => {
    assert.equal((await api("PATCH", "/v1/agencies/A1/settings", as("agencyOwner"), { announcements: [{ text: "hi" }] })).status, 200);
    assert.equal((await api("PATCH", "/v1/agencies/A1/settings", as("agencyOwner"), { referral_code: "AAAAAAAA" })).status, 403);
    assert.equal((await api("PATCH", "/v1/agencies/A2/settings", as("agencyOwner"), { name: "x" })).status, 403);
    assert.equal((await api("PUT", "/v1/platform/settings", as("agencyOwner"), { maintenanceMode: true })).status, 403);
    const s = await api("PUT", "/v1/platform/settings", as("platform"), { maintenanceMessage: "Back soon", twilioAuthToken: "legacy" });
    assert.equal(s.status, 200);
    assert.equal(s.json.settings.twilioAuthToken, undefined);
    const st = await call("getPlatformStatus", {});
    assert.equal(st.json.maintenanceMode, false);
    const ag = await call("updateAgency", as("agencyOwner"), { agencyId: "A1", status: "suspended" });
    assert.equal(ag.status, 403, "suspension is a platform decision");
  });

  test("main e-mail change: code to the current address, new owner is a placeholder, old owner stays as staff", async () => {
    await db.pool.query("UPDATE sub_accounts SET email = 'owner1@example.test', owner_email = 'owner1@example.test', phone = '+919800000001' WHERE id = 'S1'");
    const opt = await call("subAccountContact", as("agencyOwner"), { action: "options", accountId: "S1" });
    assert.deepEqual(opt.json.channels, { email: true, sms: true });
    const st = await call("subAccountContact", as("agencyOwner"), { action: "start", accountId: "S1", channel: "email" });
    assert.equal(st.status, 200, JSON.stringify(st.json));
    const code = /(\d{6})/.exec(mails.at(-1).text)[1];
    assert.equal((await call("subAccountContact", as("agencyOwner"), { action: "verify", accountId: "S1", channel: "email", code: code === "000000" ? "111111" : "000000" })).status, 400);
    const v = await call("subAccountContact", as("agencyOwner"), { action: "verify", accountId: "S1", channel: "email", code });
    assert.equal(v.status, 200);
    const done = await call("subAccountContact", as("agencyOwner"), { action: "complete", accountId: "S1", changeToken: v.json.changeToken, email: "brand.new.owner@example.test" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.owner.isNew, true);
    const sub = await tenancy.getSubAccountDoc(db.pool, "S1");
    assert.equal(sub.owner_email, "brand.new.owner@example.test");
    assert.match(sub.owner_uid, /^pending_/);
    const old = await tenancy.getUserDoc(db.pool, "owner1");
    assert.equal(old.subaccount_access.S1.role, "staff");
    const reuse = await call("subAccountContact", as("agencyOwner"), { action: "complete", accountId: "S1", changeToken: v.json.changeToken, email: "again@example.test" });
    assert.equal(reuse.status, 400, "the token is one use");
    // SMS code goes through the conversations SMS service.
    const sms = await call("subAccountContact", as("agencyOwner"), { action: "start", accountId: "S1", channel: "sms" });
    assert.equal(sms.status, 200, JSON.stringify(sms.json));
    assert.equal(texts.at(-1).to, "+919800000001");
    // The new owner signs in with the verified address: the placeholder becomes theirs, owner_uid follows.
    const me = await api("GET", "/v1/me", claims({ uid: "newOwnerUid", email: "brand.new.owner@example.test", email_verified: true }));
    assert.equal(me.json.profile.subaccount_access.S1.role, "sub_account_admin");
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "S1")).owner_uid, "newOwnerUid");
    await db.pool.query("UPDATE sub_accounts SET owner_uid = 'owner1' WHERE id = 'S1'");
  });
});

describe("audit log", () => {
  test("contact Activity timeline shows 'Contact created' and tag changes from the audit log (QA bug B8)", async () => {
    await drain();
    const c = (await api("POST", "/v1/accounts/S1/contacts", as("subAdmin"), { first_name: "Timeline", last_name: "Person" })).json.contact;
    await api("PATCH", `/v1/accounts/S1/contacts/${c.id}`, as("subAdmin"), { tags: ["VIP", "Lead"] });
    await drain();
    await api("PATCH", `/v1/accounts/S1/contacts/${c.id}`, as("subAdmin"), { tags: ["Lead"] });
    await drain();
    await api("POST", `/v1/accounts/S1/contacts/${c.id}/notes`, as("subAdmin"), { body: "A note" });
    const r = await api("GET", `/v1/accounts/S1/contacts/${c.id}/activities`, as("subAdmin"));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const titles = r.json.activities.map((a) => a.title || a.body);
    assert.ok(titles.includes("Contact created"), titles.join(" | "));
    assert.ok(titles.includes("Tag added: VIP, Lead"), titles.join(" | "));
    assert.ok(titles.includes("Tag removed: VIP"), titles.join(" | "));
    assert.ok(r.json.activities.some((a) => a.type === "note"), "notes still listed");
    const created = r.json.activities.find((a) => a.title === "Contact created");
    assert.equal(created.type, "contact");
    assert.match(created.id, /^audit_/);
    const times = r.json.activities.map((a) => a.created_date);
    assert.deepEqual([...times].sort().reverse(), times, "newest first");
    // ?limit= still caps the answer
    const one = await api("GET", `/v1/accounts/S1/contacts/${c.id}/activities?limit=1`, as("subAdmin"));
    assert.equal(one.json.activities.length, 1);
    // another sub-account's audit rows never show
    assert.equal((await api("GET", `/v1/accounts/S2/contacts/${c.id}/activities`, as("otherOwner"))).status, 404);
  });

  test("contact writes become Firebase-style entries (tag added + updated), listed with filters and a cursor", async () => {
    await drain();
    const c = (await api("POST", "/v1/accounts/S1/contacts", as("subAdmin"), { first_name: "Audit", last_name: "Me" })).json.contact;
    await api("PATCH", `/v1/accounts/S1/contacts/${c.id}`, as("subAdmin"), { email: "audit@example.test", tags: ["VIP"] });
    await drain();
    const { rows } = await db.pool.query("SELECT action, actor_key, document_name, module FROM audit_entries WHERE document_id = $1 ORDER BY action", [c.id]);
    const actions = rows.map((r) => r.action);
    assert.ok(actions.includes("contact.created"), actions.join());
    assert.ok(actions.includes("contact.tag_added"), actions.join());
    assert.ok(rows.every((r) => r.actor_key === "user:subAdmin" && r.module === "contacts"));
    assert.equal(rows[0].document_name, "Audit Me");
    // Redelivery writes nothing twice.
    await db.pool.query("UPDATE outbox SET processed_at = NULL WHERE entity_id = $1", [c.id]);
    await db.pool.query("DELETE FROM outbox_deliveries WHERE event_id IN (SELECT id FROM outbox WHERE entity_id = $1)", [c.id]);
    await drain();
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM audit_entries WHERE document_id = $1", [c.id])).rows[0].n, rows.length);

    for (let i = 0; i < 30; i++) await writeAudit(db.pool, { agencyId: "A1", subAccountId: "S1", actor: { type: "system" }, action: "bulk_action.finished", summary: `Batch ${i}` }, { now: Date.now() - i * 1000 });
    const page1 = await call("auditLogs", as("subAdmin"), { op: "list", accountId: "S1", pageSize: 20 });
    assert.equal(page1.status, 200, JSON.stringify(page1.json));
    assert.equal(page1.json.items.length, 20);
    const page2 = await call("auditLogs", as("subAdmin"), { op: "list", accountId: "S1", pageSize: 20, cursor: page1.json.nextCursor });
    assert.ok(page2.json.items.length > 0);
    assert.equal(new Set([...page1.json.items, ...page2.json.items].map((e) => e.id)).size, page1.json.items.length + page2.json.items.length, "no repeats");
    const filtered = await call("auditLogs", as("subAdmin"), { op: "list", accountId: "S1", filters: { module: "contacts", actors: ["user:subAdmin"], documentId: c.id } });
    assert.equal(filtered.json.items.length, rows.length);
    const search = await call("auditLogs", as("agencyOwner"), { op: "list", scope: "agency", filters: { search: "batch 7" } });
    assert.equal(search.json.items.length, 1);
    assert.equal((await call("auditLogs", as("staff"), { op: "list", accountId: "S1" })).status, 403, "staff never");
    assert.equal((await call("auditLogs", as("agencyOwner"), { op: "list", scope: "agency", agencyId: "platform" })).status, 403);
    const actors = await call("auditLogs", as("subAdmin"), { op: "actors", accountId: "S1" });
    assert.ok(actors.json.actors.some((a) => a.key === "user:subAdmin"));
    const exp = await call("auditLogs", as("subAdmin"), { op: "export", accountId: "S1" });
    assert.equal(exp.json.export.status, "failed", "no files store in this test: the export says so");
  });

  test("workflows, campaigns, forms, documents, custom fields and tags are audited like Firebase (992_audit_sources.sql)", async () => {
    const { withTx } = await import("../src/db/tx.js");
    const me = { type: "user", id: "subAdmin", name: "Sub Admin", source: "web" };
    await drain();
    await withTx(db.pool, me, async (q) => {
      await q.query("INSERT INTO automations (id, sub_account_id, name, status, doc) VALUES ('wfA', 'S1', 'Welcome', 'draft', '{\"steps\":[]}')");
      await q.query("INSERT INTO campaigns (id, sub_account_id, name, status, subject) VALUES ('cmA', 'S1', 'Diwali', 'draft', 'Hi')");
      await q.query("INSERT INTO forms (id, sub_account_id, name, status) VALUES ('fmA', 'S1', 'Contact us', 'draft')");
      await q.query("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ('cfA', 'S1', 'Contact', 'Budget', 'number', '{\"field_name\":\"Budget\"}')");
      await q.query("INSERT INTO app_documents (id, sub_account_id, doc) VALUES ('dcA', 'S1', '{\"title\":\"NDA\",\"status\":\"draft\",\"sub_account_id\":\"S1\"}')");
    });
    await withTx(db.pool, me, async (q) => {
      await q.query("UPDATE automations SET status = 'active', doc = doc || '{\"status\":\"active\"}' WHERE id = 'wfA'");
      await q.query("UPDATE campaigns SET status = 'scheduled', scheduled_at = now() + interval '1 day' WHERE id = 'cmA'");
      await q.query("UPDATE forms SET status = 'published' WHERE id = 'fmA'");
      await q.query("UPDATE app_documents SET doc = doc || '{\"status\":\"sent\"}' WHERE id = 'dcA'");
      await q.query("DELETE FROM custom_field_defs WHERE id = 'cfA'");
    });
    // Bookkeeping only (counters a run / a send keeps): no outbox row at all.
    const before = (await db.pool.query("SELECT max(id)::int AS m FROM outbox")).rows[0].m;
    await db.pool.query("UPDATE automations SET run_count = run_count + 1, enrolled_total = enrolled_total + 1, last_run_at = now() WHERE id = 'wfA'");
    await db.pool.query("UPDATE campaigns SET sent_count = sent_count + 5, open_count = 2 WHERE id = 'cmA'");
    await db.pool.query("UPDATE forms SET submission_count = submission_count + 1, last_submission_at = now() WHERE id = 'fmA'");
    assert.equal((await db.pool.query("SELECT max(id)::int AS m FROM outbox")).rows[0].m, before);
    assert.equal((await api("POST", "/v1/accounts/S1/tag-list", as("subAdmin"), { name: "Hot Lead", color: "#ff0000" })).status, 200);
    assert.equal((await api("DELETE", "/v1/accounts/S1/tag-list/Hot%20Lead", as("subAdmin"))).status, 200);
    await drain();
    const { rows } = await db.pool.query("SELECT action, module, target_type, document_id, document_name, actor_key FROM audit_entries WHERE document_id IN ('wfA', 'cmA', 'fmA', 'cfA', 'dcA') OR target_type = 'Tag' ORDER BY created_at, action");
    const got = rows.map((r) => `${r.module}:${r.action}:${r.document_name}`);
    for (const want of ["workflows:workflow.created:Welcome", "workflows:workflow.published:Welcome", "campaigns:campaign.created:Diwali", "campaigns:campaign.scheduled:Diwali",
      "forms:form.created:Contact us", "forms:form.published:Contact us",       "documents:document.created:NDA", "documents:document.sent:NDA", "tags:tag.created:Hot Lead", "tags:tag.deleted:Hot Lead"]) assert.ok(got.includes(want), `${want} missing in ${got.join(" | ")}`);
    // CustomField documents name themselves in field_name, which the vendored builder does not read (same on Firebase).
    assert.deepEqual(rows.filter((r) => r.document_id === "cfA").map((r) => `${r.module}:${r.action}`), ["custom_fields:custom_field.created", "custom_fields:custom_field.deleted"]);
    assert.equal(rows.filter((r) => r.action === "tag.created" && r.document_name === "Hot Lead").length, 1, "one entry per tag-list write (no explicit duplicate)");
    assert.ok(rows.filter((r) => ["wfA", "cmA", "fmA", "cfA", "dcA"].includes(r.document_id)).every((r) => r.actor_key === "user:subAdmin"), JSON.stringify(rows));
  });

  test("retention removes entries past expires_at", async () => {
    await writeAudit(db.pool, { agencyId: "A1", action: "agency.updated", summary: "old" }, { id: "old_one", now: Date.now() - 400 * 86400000 });
    assert.ok((await pruneExpired(db.pool)) >= 1);
    assert.equal((await db.pool.query("SELECT 1 FROM audit_entries WHERE id = 'old_one'")).rowCount, 0);
  });
});

describe("bell", () => {
  test("own notifications only: list, unread, read, read-all, delete", async () => {
    for (const [id, user] of [["n1", "staff"], ["n2", "staff"], ["n3", "viewer"]]) {
      await db.pool.query("INSERT INTO staff_notifications (id, user_id, type, title) VALUES ($1, $2, 'workflow', 'Hello')", [id, user]);
    }
    const list = await api("GET", "/v1/notifications?mode=unread", as("staff"));
    assert.deepEqual(list.json.notifications.map((n) => n.id).sort(), ["n1", "n2"]);
    const read = await api("POST", "/v1/notifications/read", as("staff"), { ids: ["n1", "n3"] });
    assert.deepEqual(read.json.failed, [{ id: "n3", code: "permission-denied" }]);
    assert.equal((await api("GET", "/v1/notifications/unread", as("staff"))).json.count, 1);
    assert.equal((await api("POST", "/v1/notifications/read-all", as("staff"))).json.count, 1);
    await api("POST", "/v1/notifications/delete", as("staff"), { ids: ["n1", "n3"] });
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM staff_notifications WHERE id IN ('n1','n3')")).rows[0].n, 1, "n3 is someone else's");
  });
});

describe("reports", () => {
  test("roll-ups: rebuild equals the vendored aggregate; outbox deltas keep it equal; the summary counts them", async () => {
    await db.pool.query("INSERT INTO sub_accounts (id, agency_id, name) VALUES ('RPT', 'A1', 'Reports')");
    for (let i = 0; i < 25; i++) {
      await db.pool.query(
        "INSERT INTO contacts (id, sub_account_id, agency_id, first_name, status, source, created_at, extra) VALUES ($1, 'RPT', 'A1', $2, $3, $4, $5, $6)",
        [`rc${i}`, `C${i}`, ["lead", "customer", "Prospect", null][i % 4], ["Facebook", "Google", null][i % 3], new Date(Date.UTC(2026, 9, 1 + (i % 20), i % 24, (i * 7) % 60)), JSON.stringify(i % 5 === 0 ? { first_touch: { source: "ads" } } : {})],
      );
    }
    await db.pool.query("INSERT INTO activities (id, sub_account_id, contact_id, type, direction, status, created_at, data) VALUES ('ra1', 'RPT', 'rc1', 'call', 'inbound', 'completed', '2026-10-03T10:00:00Z', '{\"duration_seconds\": 42}'), ('ra2', 'RPT', 'rc2', 'sms', 'outbound', 'failed', '2026-10-04T10:00:00Z', '{}')");
    await drain();
    const counts = await rebuildRollups(db.pool, "RPT");
    assert.equal(counts.contacts, 25);
    const contacts = (await db.pool.query("SELECT * FROM contacts WHERE sub_account_id = 'RPT' AND deleted_at IS NULL")).rows.map(contactDoc);
    const want = rollupVendor.aggregate({ contacts, activities: [], appointments: [] });
    const sum = (docs) => rollupVendor.addDocs(rollupVendor.emptySums(), docs, "Asia/Kolkata");
    const stored = async () => (await db.pool.query("SELECT * FROM report_rollups WHERE sub_account_id = 'RPT' AND grain = 'day'")).rows.map((r) => ({ ...r.data, grain: r.grain, key: r.key }));
    assert.deepEqual(sum(await stored()).contacts, sum([...want.values()].filter((d) => d.grain === "day")).contacts);
    assert.equal(sum(await stored()).calls.n, 1);
    assert.equal(sum(await stored()).calls.seconds, 42);
    // A new contact and a deleted one, through the API + the outbox handler.
    await api("POST", "/v1/accounts/S1/contacts", as("subAdmin"), { first_name: "Elsewhere" });
    await db.pool.query("INSERT INTO contacts (id, sub_account_id, agency_id, first_name, status, created_at) VALUES ('rcNew', 'RPT', 'A1', 'N', 'customer', '2026-10-05T12:00:00Z')");
    await db.pool.query("UPDATE contacts SET deleted_at = now() WHERE id = 'rc3'");
    await drain();
    const incremental = sum(await stored());
    await rebuildRollups(db.pool, "RPT");
    assert.deepEqual(incremental, sum(await stored()), "incremental == rebuild");
    assert.equal(incremental.contacts.n, 25);
    const rep = await call("reportSummary", as("platform"), { scope: "account", accountId: "RPT", range: { from: null, to: null }, tz: "Asia/Kolkata" });
    assert.equal(rep.status, 200, JSON.stringify(rep.json));
    assert.equal(rep.json.loadError, "");
    const dash = await api("GET", "/v1/accounts/RPT/dashboard", as("platform"));
    assert.equal(dash.json.contacts.total, 25);
    assert.equal(R.ROLLUP_VERSION, 2);
  });

  test("agency dashboard: PostgreSQL sub-accounts the caller may open, summed; the rest listed as skipped", async () => {
    await db.pool.query("UPDATE backend_config SET pg_accounts = '{RPT,S1,S2,NOPE}' WHERE id = 'default'");
    try {
      await db.pool.query("INSERT INTO deals (id, sub_account_id, agency_id, title, value, status) VALUES ('agd1', 'RPT', 'A1', 'Won', 100, 'won'), ('agd2', 'RPT', 'A1', 'Open', 50, 'open'), ('agd3', 'RPT', 'A1', 'Lost', 20, 'lost')");
      const one = async (id) => (await api("GET", `/v1/accounts/${id}/dashboard`, as("agencyOwner"))).json;
      const [rpt, s1] = [await one("RPT"), await one("S1")];
      const r = await api("GET", "/v1/agencies/A1/dashboard?accounts=RPT,S1,S2,NOPE,FS1,RPT", as("agencyOwner"));
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(r.json.accounts.map((a) => a.id), ["RPT", "S1"]);
      assert.deepEqual(r.json.skipped, [{ id: "S2", reason: "access" }, { id: "NOPE", reason: "not-found" }, { id: "FS1", reason: "firestore" }]);
      const t = r.json.totals;
      assert.equal(t.contacts.total, rpt.contacts.total + s1.contacts.total);
      assert.equal(t.contacts.new30, rpt.contacts.new30 + s1.contacts.new30);
      assert.equal(t.contacts.byStatus.customer, rpt.contacts.byStatus.customer + s1.contacts.byStatus.customer);
      assert.deepEqual(t.deals.won, { count: 1, value: 100 });
      assert.deepEqual(t.deals.open, { count: 1, value: 50 });
      assert.equal(t.tasks.pending, rpt.tasks.pending + s1.tasks.pending);
      // staff of A1 assigned to S1 only: RPT does not count
      const staff = await api("GET", "/v1/agencies/A1/dashboard?accounts=RPT,S1", as("staff"));
      assert.deepEqual(staff.json.accounts.map((a) => a.id), ["S1"]);
      assert.deepEqual(staff.json.skipped, [{ id: "RPT", reason: "access" }]);
      // another agency's people get nothing; platform admins any agency
      assert.equal((await api("GET", "/v1/agencies/A1/dashboard?accounts=RPT", as("otherOwner"))).status, 403);
      const pa = await api("GET", "/v1/agencies/A2/dashboard?accounts=S2,RPT", as("platform"));
      assert.deepEqual(pa.json.accounts.map((a) => a.id), ["S2", "RPT"]);
      // '*' = every sub-account on PostgreSQL
      await db.pool.query("UPDATE backend_config SET pg_accounts = '{*}' WHERE id = 'default'");
      const all = await api("GET", "/v1/agencies/A1/dashboard?accounts=RPT,FS1", as("agencyOwner"));
      assert.deepEqual(all.json.skipped, [{ id: "FS1", reason: "not-found" }]);
    } finally {
      await db.pool.query("UPDATE backend_config SET pg_accounts = '{}' WHERE id = 'default'");
      await db.pool.query("DELETE FROM deals WHERE id IN ('agd1', 'agd2', 'agd3')");
    }
  });
});

describe("custom values and the tag list", () => {
  test("create, duplicate names refused, update, delete; viewers read only", async () => {
    const a = await api("POST", "/v1/accounts/S1/custom-values", as("subAdmin"), { name: "Office Address", value: "Pune" });
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.equal(a.json.record.key, "office_address");
    assert.equal((await api("POST", "/v1/accounts/S1/custom-values", as("subAdmin"), { name: "office address", value: "x" })).status, 409);
    assert.equal((await api("POST", "/v1/accounts/S1/custom-values", as("viewer"), { name: "Other" })).status, 403);
    assert.equal((await api("PATCH", `/v1/accounts/S1/custom-values/${a.json.record.id}`, as("subAdmin"), { value: "Mumbai" })).json.record.value, "Mumbai");
    assert.equal((await api("GET", "/v1/accounts/S1/custom-values", as("viewer"))).json.values.length, 1);
    assert.equal((await api("DELETE", `/v1/accounts/S1/custom-values/${a.json.record.id}`, as("subAdmin"))).status, 200);
    const t = await api("POST", "/v1/accounts/S1/tag-list", as("subAdmin"), { name: "  Hot   Lead ", color: "#ff0000" });
    assert.deepEqual(t.json.tag, { name: "Hot Lead", color: "#ff0000" });
    assert.equal((await api("DELETE", "/v1/accounts/S1/tag-list/hot%20lead", as("subAdmin"))).json.removed, 1);
  });
});
