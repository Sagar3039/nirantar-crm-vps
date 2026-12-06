/**
 * Cross-tenant isolation over EVERY API route (master plan task 1.7, docs/vps/DB_SAFETY.md).
 *
 * Two agencies, each with two sub-accounts and a user of every role (agency owner, sub-account admin, staff, viewer).
 * Every table with a sub_account_id / agency_id column holds one row of each tenant (helpers/crossTenant.js): the
 * same record id in every table, text columns carrying the tenant's marker. Tenant B's marker is LEAKB.
 *
 * For every route the API registers (app.routeList) that is not in PUBLIC (helpers/routeAllowlist.js):
 *   records sweep   tenant A's agency owner calls the route on A's OWN sub-account / agency with tenant B's record id
 *                   in every path parameter, the usual id fields of the body and the query string. Pass: the answer
 *                   has none of B's data, and no row of B was inserted, changed or deleted (a trigger on every table
 *                   logs writes to B's rows, helpers/crossTenant.js installWatch), and no row of A now points at B's
 *                   record (unless the route is in LINKS_OK with a reason). 2xx is allowed (an empty list for an id
 *                   that is not in the sub-account is the right answer); data or a write is not.
 *   foreign sweep   every role of tenant A calls every route with B's sub-account / agency in the path and body, and
 *                   staff / viewers / the sub-account admin of A's first sub-account call it on A's second
 *                   sub-account they are not assigned to: 403 / 404 only (SELF routes: the caller's own data,
 *                   checked for leaks and writes like the records sweep).
 *   public API      tenant A's API key with A's sub-account and B's record ids, and with B's sub-account: 403 / 404.
 * A sanity block proves the sweeps are not vacuous: the same calls with A's OWN ids return A's data.
 *
 * A new route is covered without any change here; it fails until it is safe or listed in PUBLIC with a reason.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startPg } from "./helpers/pg.js";
import { seedTenantRows, tenantTables, snapshot, installWatch, readWatch } from "./helpers/crossTenant.js";
import { PUBLIC, SELF } from "./helpers/routeAllowlist.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createFirebaseIdentity } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { createJobRunner } from "../src/jobs/runner.js";
import { JOB_HANDLERS } from "../src/jobs/handlers.js";
import { CONVERSATION_JOB_HANDLERS } from "../src/conversations/routes.js";

const A = { agency: "AGA", sub: "SA1", sub2: "SA2", id: "zzRecA000000000000001", marker: "MARKA" };
const B = { agency: "AGB", sub: "SB1", sub2: "SB2", id: "zzRecB000000000000001", marker: "LEAKB" };

/** Routes whose answer to B's id may legitimately write a row of A that mentions it. Value: why that is not a leak. */
const LINKS_OK = {
  "POST /v1/accounts/:accountId/conversations/:key/read": "per-person read marker of a conversation key in the caller's own sub-account (keys can be contact-less numbers); nothing of the other tenant is read",
  "POST /v1/accounts/:accountId/conversations/:key/unread": "same: the caller's own conversation_states row",
  "POST /v1/accounts/:accountId/conversations/:key/star": "same: the caller's own conversation_states row",
  "PUT /v1/accounts/:accountId/calendar-schedules/:userId": "a schedule row of the caller's own sub-account keyed by a team member id (or \"default\"); nothing of another tenant is read or changed",
};

/**
 * Signed-in routes that ignore the agency / sub-account named in the request and answer for the CALLER's own agency
 * (agency owners: their own team, snapshots, SaaS plans). The foreign sweep still checks them for B's data and writes;
 * only the status code is not required to be 403 / 404. Value: where the scoping happens.
 */
const OWN_AGENCY = {
  "POST /v1/callables/listUsers": "team.listUsers: users WHERE agency_id = the caller's agency (platform admins: all)",
  "POST /v1/callables/addTeamMember": "team.addTeamMember: agency = the caller's (non platform admins); sub-accounts checked against it",
  "POST /v1/callables/snapshots": "extras.snapshots: agencyId = the caller's agency, requireAgencyOwner",
  "POST /v1/callables/saas": "saas.saas: agencyId = the caller's agency, requireAgencyOwner",
  "GET /v1/tenancy/users": "tenancyLists: users WHERE agency_id = the caller's agency",
};

const people = (t, tag) => ({
  [`owner${tag}`]: { role: "agency_owner", agency_id: t.agency },
  [`admin${tag}`]: { role: "staff", agency_id: t.agency, assigned_subaccounts: [t.sub], subaccount_access: { [t.sub]: { role: "sub_account_admin" } } },
  [`staff${tag}`]: { role: "staff", agency_id: t.agency, assigned_subaccounts: [t.sub] },
  [`viewer${tag}`]: { role: "viewer", agency_id: t.agency, assigned_subaccounts: [t.sub] },
});
const USERS = { ...people(A, "A"), ...people(B, "B") };
const ROLES_A = ["ownerA", "adminA", "staffA", "viewerA"];

let db;
let app;
let tables;
let realFetch;
let apiKeyA;
let seededB;

async function seedTenant(pool, t, tag) {
  await tenancy.upsertAgencyDoc(pool, t.agency, { name: `${t.marker} agency`, status: "active", owner_uid: `owner${tag}`, owner_email: `owner${tag}@example.test` });
  for (const s of [t.sub, t.sub2]) await tenancy.upsertSubAccountDoc(pool, s, { id: s, agency_id: t.agency, name: `${t.marker} ${s}`, owner_uid: `owner${tag}` });
  for (const [uid, doc] of Object.entries(USERS)) {
    if (doc.agency_id !== t.agency) continue;
    await tenancy.upsertUserDoc(pool, uid, { status: "active", email: `${uid}@example.test`, full_name: `${t.marker} ${uid}`, ...doc });
  }
  const rows = await seedTenantRows(pool, t);
  // a real text message in the contact's conversation (the generic activities row has no inbox type)
  await pool.query(
    `INSERT INTO activities (id, sub_account_id, agency_id, contact_id, type, direction, status, body, from_number, to_number, provider_sid)
     VALUES ($1, $2, $3, $4, 'sms', 'outbound', 'sent', $5, '+15550000001', '+15550001111', $6)`,
    [`${t.id}_sms`, t.sub, t.agency, t.id, `${t.marker} text`, `SM${t.marker}`],
  );
  return rows;
}

before(async () => {
  db = await startPg();
  await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: false, allowSelfRegistration: true });
  // A platform admin exists (as in production), so the sweep's call of bootstrapFirstAdmin cannot make a tenant user one.
  await tenancy.upsertUserDoc(db.pool, "platformAdmin", { status: "active", role: "platform_admin", email: "platform@example.test" });
  const seededA = await seedTenant(db.pool, A, "A");
  const rowsB = await seedTenant(db.pool, B, "B");
  // every tenant table holds a row of B, so a leak from any of them shows (calendar_preferences, email_sender_settings
  // and lead_ads_pages used to fail their CHECK constraints and were left out)
  assert.deepEqual(rowsB.failed, {}, "tenant tables the seeder could not fill");
  assert.ok(rowsB.seeded.length > 120, `only ${rowsB.seeded.length} tables seeded for tenant B: ${JSON.stringify(rowsB.failed)}`);
  assert.deepEqual(Object.keys(seededA.failed).sort(), Object.keys(rowsB.failed).sort());
  tables = await tenantTables(db.pool);
  // API keys of both agencies (public REST API), scoped to everything.
  const { hashKey } = await import("../src/routes/apiKeys.js");
  apiKeyA = `nnt_live_${"a".repeat(48)}`;
  for (const [t, key] of [[A, apiKeyA], [B, `nnt_live_${"b".repeat(48)}`]]) {
    await db.pool.query("DELETE FROM api_keys WHERE agency_id = $1", [t.agency]);
    await db.pool.query("INSERT INTO api_keys (id, agency_id, sub_account_id, name, prefix, last4, key_hash, permissions, created_by) VALUES ($1, $2, NULL, 'k', 'nnt_live_', 'xxxx', $3, $4, 'x')", [`key_${t.agency}`, t.agency, hashKey(key), ["*"]]);
  }
  seededB = await snapshot(db.pool, tables, B);
  await installWatch(db.pool, B);
  // No request may reach the internet (Twilio, SES, Google, ...): a route that tries gets a network error at once.
  realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network disabled in cross-tenant test"); };
  const real = createFirebaseIdentity({ firebaseProjectId: "x", profileTtlMs: 0 }, { pool: db.pool, fetchCerts: async () => ({ keys: {} }) });
  const identity = {
    ...real,
    async verifyToken(t) {
      // a fresh sign-in on every call: the sweep also runs "sign out everywhere" (revokeMySessions), which must not
      // turn every later request into a 401
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test`, email_verified: true, auth_time: Math.floor(Date.now() / 1000) + 5 };
      throw new Error("bad token");
    },
  };
  app = buildApp({ pool: db.pool, identity, hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [], publicIpLimitPerMinute: 1e9 } });
  await app.ready();
  await readWatch(db.pool);
});

after(async () => {
  globalThis.fetch = realFetch;
  await app?.close();
  await db?.stop();
});

let lastBody = "";
const key = (r) => `${r.method} ${r.url}`;
const WRITE = ["POST", "PATCH", "PUT", "DELETE"];
const ACTION = { subAccountContact: "options", customSchema: "save_value", accountDeletion: "workspace_status", exportAccountData: "status", snapshots: "list", mediaLibrary: "status" };
const OP = { socialPlanner: "status" };

/** Path parameters: the target sub-account / agency, the record id everywhere else. */
function fill(url, { sub, agency, id }) {
  return url
    .replace(/:(\w+)/g, (_, k) => encodeURIComponent(k === "accountId" ? sub : k === "agencyId" ? agency : id))
    .replace(/\*$/, `accounts/${sub}/x/${id}.txt`);
}

/** Every common id field of a request body / query string set to the record id. */
function idFields(id) {
  const f = {};
  for (const k of ["id", "contactId", "contact_id", "dealId", "deal_id", "opportunityId", "opportunity_id", "conversationId", "conversation_id", "messageId", "message_id",
    "fileId", "file_id", "folderId", "jobId", "job_id", "key", "uid", "userId", "user_id", "pipelineId", "pipeline_id", "stageId", "workflowId", "automationId", "automation_id",
    "calendarId", "calendar_id", "appointmentId", "documentId", "templateId", "template_id", "campaignId", "campaign_id", "formId", "form_id", "siteId", "site_id", "invoiceId",
    "inviteId", "companyId", "company_id", "noteId", "taskId", "recordingId", "callSid", "sid", "memberId", "offerId", "courseId", "lessonId", "agentId", "widgetId", "sessionId",
    "postId", "reviewId", "listId", "list_id", "viewId", "productId", "linkId", "staffUid", "targetUid", "bulkActionId", "runId", "versionId", "token"]) f[k] = id;
  for (const k of ["ids", "contactIds", "contact_ids", "dealIds", "fileIds", "keys", "messageIds", "uids", "jobIds"]) f[k] = [id];
  return f;
}

function request(r, { uid, sub, agency, id, apiKey = null, header = {}, action = null }) {
  const url = fill(r.url, { sub, agency, id });
  const qs = new URLSearchParams({ accountId: sub, sub_account_id: sub, accounts: sub, agency_id: agency, ...Object.fromEntries(Object.entries(idFields(id)).filter(([, v]) => typeof v === "string")) }).toString();
  const name = r.url.startsWith("/v1/callables/") ? r.url.slice("/v1/callables/".length) : "";
  const body = { accountId: sub, subAccountId: sub, sub_account_id: sub, agencyId: agency, agency_id: agency, ...idFields(id), action: action || ACTION[name] || "get", op: action || OP[name] || "get", data: { accountId: sub, ...idFields(id) } };
  const hasBody = WRITE.includes(r.method);
  const auth = apiKey ? { authorization: `Bearer ${apiKey}` } : uid ? { authorization: `Bearer tok:${uid}` } : {};
  return app.inject({
    method: r.method,
    url: `${url}${url.includes("?") ? "&" : "?"}${qs}`,
    headers: { ...auth, ...header, ...(hasBody ? { "content-type": "application/json" } : {}) },
    ...(hasBody ? { payload: JSON.stringify(body) } : {}),
  });
}

const timeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${what}`)), ms))]);

/** Runs one request and the leak checks. -> { status, problems: [string] } */
async function probe(r, opts) {
  const problems = [];
  let res;
  try {
    res = await timeout(request(r, opts), 20000, key(r));
  } catch (e) {
    await readWatch(db.pool);
    return { status: 0, problems: [`no answer: ${e.message}`] };
  }
  const body = res.body || "";
  lastBody = body;
  if (body.includes(B.marker)) problems.push(`answer holds tenant B data: ${body.slice(Math.max(0, body.indexOf(B.marker) - 80), body.indexOf(B.marker) + 60)}`);
  // background work of the request (outbox, timers) may write a moment later
  await new Promise((r2) => setImmediate(r2));
  const writes = await readWatch(db.pool);
  for (const w of writes) {
    if (w.kind === "victim") problems.push(`${w.op} on tenant B's ${w.tbl}: ${w.row_text.slice(0, 160)}`);
    else if (!LINKS_OK[key(r)]) problems.push(`${w.op} ${w.tbl} row now mentions B's record: ${w.row_text.slice(0, 160)}`);
  }
  return { status: res.statusCode, problems };
}

const routes = () => app.routeList.filter((r) => r.method !== "OPTIONS");
const isPublic = (r) => Boolean(PUBLIC[key(r)]);
const summary = (bad) => bad.map((b) => `  ${b}`).join("\n");

test("every route is either swept here or explicitly public (no untested routes)", () => {
  const all = routes();
  assert.ok(all.length > 400, `only ${all.length} routes`);
  const swept = all.filter((r) => !isPublic(r));
  assert.equal(swept.length + all.filter(isPublic).length, all.length);
  for (const k of [...Object.keys(LINKS_OK), ...Object.keys(OWN_AGENCY)]) assert.ok(all.some((r) => key(r) === k), `LINKS_OK names a route that does not exist: ${k}`);
});

test("sanity: tenant A reaches its own records through the same calls (the sweeps are not vacuous)", async () => {
  const get = (url, uid = "ownerA") => app.inject({ method: "GET", url, headers: { authorization: `Bearer tok:${uid}` } });
  for (const url of [`/v1/accounts/${A.sub}/contacts/${A.id}`, `/v1/accounts/${A.sub}/deals/${A.id}`, `/v1/accounts/${A.sub}/conversations/${A.id}/messages`, `/v1/accounts/${A.sub}/contacts`]) {
    const res = await get(url);
    assert.equal(res.statusCode, 200, `${url} -> ${res.statusCode} ${res.body.slice(0, 200)}`);
    assert.ok(res.body.includes(A.marker), `${url} does not show A's own seeded record: ${res.body.slice(0, 300)}`);
  }
  // the API key of A sees A's contact
  const res = await app.inject({ method: "GET", url: `/v1/contacts/${A.id}`, headers: { authorization: `Bearer ${apiKeyA}`, "x-sub-account-id": A.sub } });
  assert.equal(res.statusCode, 200, res.body);
  assert.ok(res.body.includes(A.marker));
});

test("records sweep: A's agency owner, A's own sub-account, B's record ids -> nothing of B is read or written", async (t) => {
  const bad = [];
  const codes = {};
  for (const r of routes()) {
    if (isPublic(r)) continue;
    const { status, problems } = await probe(r, { uid: "ownerA", sub: A.sub, agency: A.agency, id: B.id });
    codes[status] = (codes[status] || 0) + 1;
    if (process.env.XT_DUMP) process.stdout.write(`XT ${status} ${key(r)} ${process.env.XT_DUMP === "2" ? lastBody.replace(/s+/g, " ").slice(0, 160) : ""}
`);
    for (const p of problems) bad.push(`${key(r)} -> ${status}: ${p}`);
  }
  assert.deepEqual(bad, [], `cross-tenant reads / writes:\n${summary(bad)}`);
  assert.ok(Object.keys(codes).length > 1, `every route answered the same: ${JSON.stringify(codes)}`);
});

test("foreign sweep: every role of tenant A on B's sub-account / agency (and staff on A's unassigned sub-account) -> 403 / 404", async () => {
  const bad = [];
  const targets = [
    ...ROLES_A.map((uid) => ({ uid, sub: B.sub, agency: B.agency, id: B.id })),
    ...ROLES_A.filter((u) => u !== "ownerA").map((uid) => ({ uid, sub: A.sub2, agency: A.agency, id: A.id })),
  ];
  for (const t of targets) {
    for (const r of routes()) {
      if (isPublic(r)) continue;
      const { status, problems } = await probe(r, t);
      for (const p of problems) bad.push(`${t.uid} ${key(r)} -> ${status}: ${p}`);
      // A's own agency routes are A's staff's to read (agency doc, dashboard numbers per sub-account they can open)
      if (t.sub === A.sub2 && !r.url.includes(":accountId") && !r.url.startsWith("/v1/callables/")) continue;
      // SELF routes that check the sub-account they are given (guard() on it) must refuse it like any other route
      const checksTarget = !SELF[key(r)] || /guard\(\)/.test(SELF[key(r)]);
      if (checksTarget && !OWN_AGENCY[key(r)] && r.url.startsWith("/v1/") && ![403, 404].includes(status)) bad.push(`${t.uid} on ${t.sub} ${key(r)} -> ${status}`);
    }
  }
  assert.deepEqual(bad, [], `routes that let a user into another tenant:\n${summary(bad)}`);
});

test("public REST API: A's key never reads or writes B's records", async () => {
  const bad = [];
  const apiRoutes = routes().filter((r) => PUBLIC[key(r)] === "public REST API: agency API key");
  assert.ok(apiRoutes.length >= 10);
  for (const r of apiRoutes) {
    for (const [sub, id] of [[A.sub, B.id], [B.sub, B.id], [B.sub, A.id]]) {
      const { status, problems } = await probe(r, { apiKey: apiKeyA, sub, agency: A.agency, id, header: { "x-sub-account-id": sub } });
      for (const p of problems) bad.push(`${key(r)} (${sub}) -> ${status}: ${p}`);
      if (sub === B.sub && ![403, 404].includes(status)) bad.push(`${key(r)} with B's sub-account -> ${status}`);
      if (r.url.includes(":id") && ![400, 403, 404].includes(status)) bad.push(`${key(r)} (${sub}, ${id}) -> ${status}`);
    }
  }
  assert.deepEqual(bad, [], summary(bad));
});

/**
 * The routes of the core records (contacts, conversations, messages, opportunities, files, bulk jobs) with bodies that
 * pass their input checks, so the request reaches the record lookup (the generic sweep's body is refused by some of
 * them with 400 first). Jobs are then run by the job runner: a queued job naming B's ids must not touch B.
 */
/** A 400 that means "that record is not in this sub-account": the id was looked up and refused. */
const REFUSED_400 = /not in this sub-account|not found|no files to download|does not exist|no longer exists|not part of|unknown (contact|calendar|pipeline|workflow|company)/i;

const TARGETED = (a, b) => [
  ["POST", `/v1/accounts/${a.sub}/contacts/merge`, { primaryId: a.id, duplicateIds: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/contacts/merge`, { primaryId: b.id, duplicateIds: [a.id] }],
  ["POST", `/v1/accounts/${a.sub}/contacts/${b.id}/notes`, { body: "xt note" }],
  ["PATCH", `/v1/accounts/${a.sub}/contacts/${b.id}/notes/${b.id}`, { body: "xt note" }],
  ["PATCH", `/v1/accounts/${a.sub}/contacts/${a.id}/notes/${b.id}`, { body: "xt note" }],
  ["POST", `/v1/accounts/${a.sub}/contacts/${b.id}/tags`, { add: ["xt"], remove: ["xt2"] }],
  ["PATCH", `/v1/accounts/${a.sub}/contacts/${b.id}`, { first_name: "xt" }],
  ["POST", `/v1/accounts/${a.sub}/contacts/bulk/tags`, { op: "add", tags: ["xt"], ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/contacts/bulk/tags`, { op: "remove", tags: ["xt"], ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/companies/${a.id}/contacts`, { contactIds: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/companies/${b.id}/contacts`, { contactIds: [a.id] }],
  ["POST", `/v1/accounts/${a.sub}/deals/${a.id}/contacts`, { contactIds: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/deals/${b.id}/contacts`, { contactIds: [a.id] }],
  ["POST", `/v1/accounts/${a.sub}/deals/${a.id}/move`, { stage_id: b.id, pipeline_id: b.id }],
  ["POST", `/v1/accounts/${a.sub}/deals/${b.id}/move`, { stage_id: a.id }],
  ["POST", `/v1/accounts/${a.sub}/deals`, { name: "xt deal", pipeline_id: b.id, stage_id: b.id, contact_id: b.id }],
  ["PATCH", `/v1/accounts/${a.sub}/deals/${a.id}`, { contact_id: b.id, pipeline_id: b.id }],
  ["POST", `/v1/accounts/${a.sub}/activities`, { activity: { type: "note", contact_id: b.id, description: "xt" } }],
  ["POST", `/v1/accounts/${a.sub}/activities`, { activity: { type: "task", contact_id: b.id, title: "xt" } }],
  ["PATCH", `/v1/accounts/${a.sub}/activities/${b.id}`, { patch: { title: "xt" } }],
  ["PATCH", `/v1/accounts/${a.sub}/notes/${b.id}`, { body: "xt" }],
  ["POST", `/v1/accounts/${a.sub}/messages/patch`, { writes: [{ id: b.id, patch: { read: true } }, { id: `${b.id}_sms`, patch: { read: true } }] }],
  ["POST", `/v1/accounts/${a.sub}/messages/sms`, { contactId: b.id, to: "+15550001111", body: "xt", message: "xt" }],
  ["POST", `/v1/accounts/${a.sub}/scheduled-messages`, { channel: "sms", contactId: b.id, to: "+15550001111", body: "xt", message: "xt", sendAt: new Date(Date.now() + 864e5).toISOString() }],
  ["POST", `/v1/accounts/${a.sub}/callables-none`, null],
  ["POST", "/v1/callables/mediaZip", { accountId: a.sub, fileIds: [b.id], folderIds: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "delete", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "add_tags", ids: [b.id], params: { tags: ["xt"] }, tags: ["xt"] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "remove_tags", ids: [b.id], params: { tags: ["xt"] }, tags: ["xt"] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "set_field", ids: [b.id], params: { field: "dnd", value: true } }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "export", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "verify_email", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/recycle-bin`, { op: "restore", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/recycle-bin`, { op: "purge", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/opportunities`, { op: "delete", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/conversations-delete`, { conversations: [{ contactIds: [b.id], numbers: ["+15550001111"] }] }],
  // Routes the generic sweep's body never got past (400 before the record lookup), security agent 2026-12-06.
  ["POST", `/v1/accounts/${a.sub}/conversations/${b.id}/notes`, { body: "xt note" }],
  ["PATCH", `/v1/accounts/${a.sub}/notes/${b.id}`, { body: "xt note", text: "xt note" }],
  ["PATCH", `/v1/me/quick-notes/${b.id}`, { text: "xt note" }],
  ["PATCH", `/v1/accounts/${a.sub}/trigger-links/${b.id}`, { name: "xt link", url: "https://example.test/xt" }],
  ["PATCH", `/v1/accounts/${a.sub}/url-redirects/${b.id}`, { path: "/xt-old", target: "https://example.test/xt", to: "https://example.test/xt", destination: "https://example.test/xt" }],
  ["POST", `/v1/accounts/${a.sub}/deals/stage-history`, { deal_ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/tasks/batch`, { op: "complete", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/tasks/batch`, { op: "delete", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/calendars/${b.id}/availability`, { from: "2027-01-04", to: "2027-01-05" }],
  ["POST", `/v1/accounts/${a.sub}/appointments`, { booking_calendar_id: b.id, start_time: "2027-01-04T10:00:00.000Z", end_time: "2027-01-04T10:30:00.000Z", title: "xt" }],
  ["POST", `/v1/accounts/${a.sub}/appointments`, { booking_calendar_id: a.id, contact_id: b.id, start_time: "2027-01-04T11:00:00.000Z", end_time: "2027-01-04T11:30:00.000Z", title: "xt" }],
  ["PATCH", `/v1/accounts/${a.sub}/appointments/${a.id}`, { contact_id: b.id }],
  ["PATCH", `/v1/accounts/${a.sub}/appointments/${a.id}`, { booking_calendar_id: b.id }],
  ["POST", `/v1/accounts/${a.sub}/workflows/${b.id}/owner`, { newOwnerUid: "ownerA" }],
  ["POST", `/v1/accounts/${a.sub}/contacts`, { first_name: "xt", company_id: b.id }],
  ["POST", `/v1/accounts/${a.sub}/contacts/query`, { action: "rows", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/contacts/query`, { action: "full", ids: [b.id] }],
  ["POST", `/v1/accounts/${a.sub}/jobs/opportunities`, { op: "update", ids: [b.id], params: { kind: "status", status: "won" } }],
  ["POST", `/v1/accounts/${a.sub}/jobs/contacts`, { op: "add_to_workflow", ids: [b.id], params: { automationId: b.id } }],
  ["POST", `/v1/accounts/${a.sub}/jobs/recycle-bin`, { op: "restore_bulk_action", bulkActionId: b.id, params: { bulkActionId: b.id } }],
].filter(([, url, body]) => body !== null && !url.includes("callables-none"));

test("targeted writes on the core records with valid bodies, then the job runner: B untouched", async () => {
  const bad = [];
  const jobIds = [];
  const unreached = [];
  for (const [method, url, body] of TARGETED(A, B)) {
    const res = await app.inject({ method, url, headers: { authorization: "Bearer tok:ownerA", "content-type": "application/json" }, payload: JSON.stringify(body) });
    if (res.body.includes(B.marker)) bad.push(`${method} ${url} -> ${res.statusCode}: answer holds B data ${res.body.slice(0, 200)}`);
    if (res.statusCode >= 500) bad.push(`${method} ${url} -> ${res.statusCode} ${res.body.slice(0, 200)}`);
    if (process.env.XT_DUMP) process.stdout.write(`XTT ${res.statusCode} ${method} ${url.replace(A.sub, "A").replace(B.id, "B")} ${res.body.replace(/\s+/g, " ").slice(0, 160)}\n`);
    // A 400 here must be the refusal of B's id, never an input check: otherwise the call proves nothing.
    if (res.statusCode === 400 && !REFUSED_400.test(res.body)) unreached.push(`${method} ${url} -> 400 ${res.body.slice(0, 160)}`);
    const id = (() => { try { const j = JSON.parse(res.body); return j.job?.id || j.jobId || j.id || null; } catch { return null; } })();
    if (url.includes("/jobs/") && id) jobIds.push(id);
    // job_items rows hold the ids as typed; the runner only ever reads them inside the job's own sub-account (checked below)
    for (const w of await readWatch(db.pool)) if (!(w.kind === "ref" && w.tbl === "job_items")) bad.push(`${method} ${url} -> ${res.statusCode}: ${w.kind === "victim" ? "wrote tenant B's" : "linked to B's record in"} ${w.tbl}: ${w.row_text.slice(0, 160)}`);
  }
  const runner = createJobRunner({ pool: db.pool, handlers: { ...JOB_HANDLERS, ...CONVERSATION_JOB_HANDLERS } });
  await runner.drain();
  for (const w of await readWatch(db.pool)) if (w.kind === "victim") bad.push(`job runner wrote tenant B's ${w.tbl}: ${w.row_text.slice(0, 160)}`);
  // what the export job wrote holds nothing of B
  const { rows: parts } = await db.pool.query("SELECT p.* FROM job_export_parts p JOIN jobs j ON j.id = p.job_id WHERE j.sub_account_id = $1", [A.sub]);
  for (const p of parts) if (JSON.stringify(p).includes(B.marker)) bad.push(`export job of A holds B's data: ${JSON.stringify(p).slice(0, 200)}`);
  assert.ok(jobIds.length >= 3, `only ${jobIds.length} jobs were queued: the targeted bodies no longer pass the input checks`);
  assert.deepEqual(unreached, [], `targeted calls refused by an input check before the record lookup (fix the body):
${summary(unreached)}`);
  assert.deepEqual(bad, [], summary(bad));
});

test("files: A's members cannot read B's private files by path", async () => {
  const bad = [];
  // accounts/<id>/media/** is "link" kind by design (store.classify: anyone holding the random file URL, as Firebase
  // download tokens were), so only the private prefixes are checked here.
  for (const path of [`accounts/${B.sub}/private/x.txt`, `accounts/${B.sub}/documents/${B.id}.pdf`, `exports/${B.sub}/${B.id}.csv`, `accounts/${B.sub}/recordings/${B.id}.mp3`]) {
    for (const uid of ROLES_A) {
      const res = await app.inject({ method: "GET", url: `/v1/files/${path}`, headers: { authorization: `Bearer tok:${uid}` } });
      if (![401, 403, 404].includes(res.statusCode)) bad.push(`${uid} GET /v1/files/${path} -> ${res.statusCode}`);
    }
    const signed = await app.inject({ method: "POST", url: "/v1/files/sign", headers: { authorization: "Bearer tok:ownerA", "content-type": "application/json" }, payload: JSON.stringify({ paths: [path] }) });
    if (signed.statusCode === 200) bad.push(`POST /v1/files/sign signed B's path ${path}: ${signed.body.slice(0, 200)}`);
  }
  assert.deepEqual(bad, [], summary(bad));
});

/** Every action / op name the server dispatches on (case "x": / action === "x"), read from the source. */
function actionNames() {
  const out = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(c?js)$/.test(e.name)) {
        const src = readFileSync(p, "utf8");
        for (const m of src.matchAll(/case "([a-z][a-z0-9_]{1,40})":/g)) out.add(m[1]);
        for (const m of src.matchAll(/(?:action|op) === "([a-z][a-z0-9_]{1,40})"/g)) out.add(m[1]);
      }
    }
  };
  walk(fileURLToPath(new URL("../src", import.meta.url)));
  return [...out].sort();
}

test("callable actions sweep: every action of every action-dispatching callable, A's owner, B's ids", async (t) => {
  const names = actionNames();
  assert.ok(names.length > 100, `only ${names.length} action names found`);
  const bad = [];
  let dispatchers = 0;
  let calls = 0;
  for (const r of routes()) {
    if (isPublic(r) || !r.url.startsWith("/v1/callables/")) continue;
    // a callable that dispatches on action / op answers an unknown one differently from a known one
    const probeRes = await request(r, { uid: "ownerA", sub: A.sub, agency: A.agency, id: B.id, action: "zz_no_such_action" });
    await readWatch(db.pool);
    if (!(probeRes.statusCode >= 400 && /action|\bop\b|operation/i.test(probeRes.body))) continue;
    dispatchers++;
    for (const action of names) {
      const { status, problems } = await probe(r, { uid: "ownerA", sub: A.sub, agency: A.agency, id: B.id, action });
      calls++;
      for (const p of problems) bad.push(`${key(r)} action ${action} -> ${status}: ${p}`);
    }
  }
  t.diagnostic(`${dispatchers} dispatching callables, ${calls} calls`);
  assert.ok(dispatchers >= 5, `only ${dispatchers} action-dispatching callables found`);
  assert.deepEqual(bad, [], `cross-tenant reads / writes through callable actions:
${summary(bad)}`);
});

test("tenant B's rows are exactly what was seeded after all sweeps", async () => {
  assert.deepEqual(await snapshot(db.pool, tables, B), seededB);
});
