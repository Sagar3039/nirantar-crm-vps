/** The permission rules of the Firebase version (guard.js + firestore.rules), case by case. Pure: no database. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorize, checkStaffBox, seesOnlyAssigned, isAdminOf } from "../src/auth/permissions.js";
import { USERS, SUBS } from "./helpers/fixtures.js";

const ctx = (uid, accountId = "S1", extra = {}) => ({ uid, token: { uid }, profile: USERS[uid] || null, accountId, subAccount: SUBS[accountId] || null, locks: {}, maintenance: false, ...extra });
const can = (uid, action, accountId = "S1", extra = {}, need = {}) => authorize(ctx(uid, accountId, extra), { module: "contacts", action, ...need }).ok;

test("reading a sub-account's contacts: anyone with access to the sub-account", () => {
  for (const uid of ["platform", "agencyOwner", "owner1", "subAdmin", "staff", "viewer", "scopedViewer", "invited", "staffModuleOff"]) assert.equal(can(uid, "view"), true, uid);
  for (const uid of ["outsider", "otherOwner", "unassigned", "pending", "noRole", "suspended", "nobody"]) assert.equal(can(uid, "view"), false, uid);
});

test("website chat tokens are never team members", () => {
  assert.equal(authorize({ ...ctx("staff"), token: { uid: "chat_x", chat_session: true } }, { action: "view" }).ok, false);
});

test("orphan sub-accounts (no agency) are reachable by platform admins only", () => {
  assert.equal(can("platform", "view", "ORPHAN"), true);
  assert.equal(can("agencyOwner", "view", "ORPHAN"), false);
});

test("unknown sub-account -> 404", () => {
  const r = authorize(ctx("agencyOwner", "NOPE"), { action: "view" });
  assert.equal(r.status, 404);
});

test("create / edit: allowed unless revoked; viewers never", () => {
  for (const uid of ["platform", "agencyOwner", "owner1", "subAdmin", "staff", "invited"]) {
    assert.equal(can(uid, "create"), true, uid);
    assert.equal(can(uid, "edit"), true, uid);
  }
  for (const uid of ["viewer", "scopedViewer", "staffNoEdit", "staffModuleOff"]) {
    assert.equal(can(uid, "edit"), false, uid);
  }
});

test("delete needs an explicit grant for staff (My Staff key or the Team page legacy key)", () => {
  assert.equal(can("staff", "delete"), false);
  assert.equal(can("staffDelete", "delete"), true);
  assert.equal(can("staffLegacyDelete", "delete"), true);
  for (const uid of ["platform", "agencyOwner", "owner1", "subAdmin"]) assert.equal(can(uid, "delete"), true, uid);
  assert.equal(can("viewer", "delete"), false);
});

test("CSV import also needs 'Import contacts' (unset = allowed)", () => {
  assert.equal(can("staff", "create", "S1", {}, { extra: ["import"] }), true);
  assert.equal(can("staffNoImport", "create", "S1", {}, { extra: ["import"] }), false);
  assert.equal(can("staffNoImport", "create"), true);
});

test("bulk actions checkbox", () => {
  assert.equal(checkStaffBox(ctx("staff"), "contacts", "bulk_actions", "run bulk actions").ok, true);
  assert.equal(checkStaffBox(ctx("staffNoBulk"), "contacts", "bulk_actions", "run bulk actions").ok, false);
  assert.equal(checkStaffBox(ctx("subAdmin"), "contacts", "bulk_actions", "run bulk actions").ok, true);
  assert.equal(checkStaffBox(ctx("viewer"), "contacts", "bulk_actions", "run bulk actions").ok, false);
});

test("billing locks: __all locks everyone but platform admins, the plain lock spares the agency owner", () => {
  assert.equal(can("staff", "view", "S1", { locks: { users: true } }), false);
  assert.equal(can("agencyOwner", "view", "S1", { locks: { users: true } }), true);
  assert.equal(can("agencyOwner", "view", "S1", { locks: { all: true } }), false);
  assert.equal(can("platform", "edit", "S1", { locks: { all: true } }), true);
});

test("maintenance mode blocks writes, not reads, except for platform admins", () => {
  assert.equal(can("agencyOwner", "view", "S1", { maintenance: true }), true);
  assert.equal(can("agencyOwner", "edit", "S1", { maintenance: true }), false);
  assert.equal(can("platform", "edit", "S1", { maintenance: true }), true);
});

test("only assigned data applies to restricted non-admins", () => {
  assert.equal(seesOnlyAssigned(ctx("restricted")), true);
  assert.equal(seesOnlyAssigned(ctx("staff")), false);
  assert.equal(seesOnlyAssigned({ ...ctx("agencyOwner"), profile: { ...USERS.agencyOwner, restrict_assigned_data: true } }), false);
});

test("admin of a sub-account: scoped role wins; owner_uid is the server-stamped one", () => {
  assert.equal(isAdminOf(USERS.subAdmin, "subAdmin", "S1", SUBS.S1), true);
  assert.equal(isAdminOf(USERS.subAdmin, "subAdmin", "S2", SUBS.S2), false);
  assert.equal(isAdminOf(USERS.owner1, "owner1", "S1", SUBS.S1), true);
  assert.equal(isAdminOf(USERS.staff, "staff", "S1", SUBS.S1), false);
});
