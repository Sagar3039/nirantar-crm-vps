/**
 * Route authorization inventory. Enumerates EVERY route the API registers (app.routeList, filled by an onRoute hook in
 * buildApp) and asserts:
 *   1. every route answers 401 without credentials, unless it is in PUBLIC below (each entry names its own check);
 *   2. every signed-in /v1 route refuses a signed-in stranger (an active user of another agency) asking for this
 *      agency's sub-account / agency: 401 / 403 / 404, never 2xx, never 400 before the permission check, never 500;
 *      routes scoped to the caller themselves (SELF) are the only exception;
 *   3. the allowlists name only routes that exist (no stale entries).
 * A new route therefore fails this test until it either requires sign-in + a permission check or is added to PUBLIC
 * with a reviewed reason.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { PUBLIC, SELF } from "./helpers/routeAllowlist.js";

const PARAMS = { accountId: "S1", agencyId: "A1", key: "A1", id: "x1", "*": "accounts/S1/private/x.txt" };
const fill = (url) => url.replace(/:(\w+)/g, (_, k) => PARAMS[k] ?? "x1").replace(/\*$/, PARAMS["*"]);

let db;
let app;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [] } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

// Callables take the sub-account / agency in the body (the Firebase callable data): name this agency's.
// Action dispatchers check the action name first (not a permission question): give each a real one.
const ACTION = { subAccountContact: "options", customSchema: "save_value", accountDeletion: "workspace_status", exportAccountData: "status", snapshots: "list", mediaLibrary: "status" };
const OP = { socialPlanner: "status" };
const bodyFor = (url) => {
  if (!url.startsWith("/v1/callables/")) return "{}";
  const name = url.slice("/v1/callables/".length);
  return JSON.stringify({ accountId: "S1", agencyId: "A1", subAccountId: "S1", token: "x1", uid: "x1", inviteId: "x1", action: ACTION[name] || "get", op: OP[name] || "get" });
};
const hit = (method, url, headers = {}) => app.inject({ method, url, headers: { ...headers, ...(["POST", "PATCH", "PUT"].includes(method) ? { "content-type": "application/json" } : {}) }, ...(["POST", "PATCH", "PUT"].includes(method) ? { payload: bodyFor(url) } : {}) });
const key = (r) => `${r.method} ${r.url}`;

test("the route list is complete and the allowlists are not stale", () => {
  const all = new Set(app.routeList.map(key));
  assert.ok(all.size > 250, `only ${all.size} routes registered`);
  for (const k of [...Object.keys(PUBLIC), ...Object.keys(SELF)]) assert.ok(all.has(k), `allowlist names a route that does not exist: ${k}`);
});

test("every non-public route answers 401 without credentials", async () => {
  const bad = [];
  for (const r of app.routeList) {
    if (PUBLIC[key(r)] || r.method === "OPTIONS") continue;
    const res = await hit(r.method, fill(r.url));
    if (res.statusCode !== 401) bad.push(`${key(r)} -> ${res.statusCode}`);
  }
  assert.deepEqual(bad, [], `routes reachable without sign-in:\n${bad.join("\n")}`);
});

test("every signed-in /v1 route refuses a stranger from another agency (permission check before input checks)", async () => {
  const bad = [];
  for (const r of app.routeList) {
    const k = key(r);
    if (PUBLIC[k] || SELF[k] || r.method === "OPTIONS" || !r.url.startsWith("/v1/")) continue;
    const res = await hit(r.method, fill(r.url), { authorization: "Bearer tok:outsider" });
    if (![401, 403, 404].includes(res.statusCode)) bad.push(`${k} -> ${res.statusCode} ${res.body.slice(0, 120)}`);
  }
  assert.deepEqual(bad, [], `routes without a permission check for a stranger:\n${bad.join("\n")}`);
});

test("public routes never fail with a server error on an empty request (503 = not configured here)", async () => {
  const bad = [];
  for (const k of Object.keys(PUBLIC)) {
    const [method, url] = k.split(" ");
    const res = await hit(method, fill(url));
    if (res.statusCode >= 500 && res.statusCode !== 503) bad.push(`${k} -> ${res.statusCode} ${res.body.slice(0, 120)}`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});
