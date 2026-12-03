/**
 * Who may do what with a sub-account's contacts and companies. A pure port of functions/src/lib/guard.js
 * (requireActiveUser, requireAccountAccess, requirePermission, staffCan) and of the Contact / Company blocks of
 * firestore.rules (canReadTenantDoc, canWriteTenantDoc, TenantLock, maintenance mode). Keep the two in step: the tests in
 * test/permissions.test.js spell out each case of the Firebase version.
 *
 * Inputs are plain objects shaped like the Firestore documents, read from PostgreSQL (migrations/003_tenancy.sql) by
 * src/auth/firebase.js:
 *   profile    Users/{uid}       role, status, agency_id, assigned_subaccounts, subaccount_access, permissions, restrict_assigned_data
 *   subAccount SubAccount/{id}   id, agency_id, owner_uid
 *   locks      { users, all }    TenantLock/{id} and TenantLock/{id}__all exist
 *   maintenance                  SystemSettings/platform_config.maintenanceMode
 * Every function returns { ok: true } or { ok: false, status, code, message }.
 */

export const ROLES = Object.freeze({
  PLATFORM_ADMIN: "platform_admin",
  AGENCY_OWNER: "agency_owner",
  SUB_ACCOUNT_ADMIN: "sub_account_admin",
  SUB_ACCOUNT_OWNER: "sub_account_owner",
  STAFF: "staff",
  VIEWER: "viewer",
});
const LEGACY_ROLE_ALIASES = ["platformAdmin", "agency_admin", "admin", "owner", "subaccount_admin"];
const ACCEPTED_ROLES = new Set([...Object.values(ROLES), ...LEGACY_ROLE_ALIASES]);
const ADMIN_ROLE_NAMES = [ROLES.SUB_ACCOUNT_ADMIN, ROLES.SUB_ACCOUNT_OWNER, "subaccount_admin", "sub_account_owner"];

/** guard.ACTION_ALIASES (contacts and opportunities; companies use the contacts permissions, like firestore.rules). */
const ACTION_ALIASES = {
  contacts: { view: ["view_contacts"], create: ["edit_contacts"], edit: ["edit_contacts"], delete: ["delete_contacts"], import: ["import_contacts"] },
  opportunities: { view: ["view_deals"], create: ["create_deals", "edit"], edit: ["edit_deals"], delete: ["delete_deals"] },
  calendars: { view: ["view_appointments"], create: ["book_appointments", "book"], edit: ["book_appointments", "book"], delete: ["cancel_appointments"] },
};
/** guard.SUB_ALIASES for the contacts checkboxes. */
const SUB_ALIASES = {
  contacts: { view_contacts: ["view"], edit_contacts: ["edit"], delete_contacts: ["delete"], export_contacts: ["export_import", "export"], import_contacts: ["import"], bulk_actions: ["export_import", "bulk"] },
  opportunities: { view_deals: ["view"], create_deals: ["create", "edit"], edit_deals: ["edit"], delete_deals: ["delete"] },
  calendars: { view_appointments: ["view"], book_appointments: ["book", "create"], cancel_appointments: ["delete"], edit_availability: ["edit"] },
};
const EXPLICIT_GRANT_SUBS = new Set(["delete_contacts", "delete_deals", "delete_workflows", "delete_messages", "cancel_appointments"]);

const ok = { ok: true };
const deny = (message, status = 403, code = "permission-denied") => ({ ok: false, status, code, message });
const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export const isPlatformAdmin = (p) => p?.role === ROLES.PLATFORM_ADMIN || p?.role === "platformAdmin";
export const isAgencyOwner = (p) => ["agency_owner", "agency_admin", "admin", "owner"].includes(p?.role);
const assignedSubaccountsOf = (p) => (Array.isArray(p?.assigned_subaccounts) ? p.assigned_subaccounts : []);
const isSubAccountOwnerOf = (sub, uid) => Boolean(sub?.owner_uid && uid && sub.owner_uid === uid);
const isAgencyOwnerOf = (p, sub) => Boolean(isAgencyOwner(p) && sub?.agency_id && p?.agency_id === sub.agency_id);

export function isSubAccountAdmin(profile, accountId) {
  const scoped = accountId ? profile?.subaccount_access?.[accountId]?.role : null;
  if (scoped) return ADMIN_ROLE_NAMES.includes(scoped);
  return ADMIN_ROLE_NAMES.includes(profile?.role);
}

export function isSuspendedInSubAccount(profile, accId, subAgencyId) {
  if (profile?.subaccount_access?.[accId]?.status !== "suspended") return false;
  return !(isAgencyOwner(profile) && subAgencyId && subAgencyId === (profile?.agency_id || null));
}

/** guard.isAdminOf: full access inside this sub-account. `uid` is the verified token uid, never a profile field. */
export function isAdminOf(profile, uid, accountId, subAccount) {
  if (!profile) return false;
  if (isPlatformAdmin(profile)) return true;
  if (isSuspendedInSubAccount(profile, accountId, subAccount?.agency_id || null)) return false;
  return isSubAccountOwnerOf(subAccount, uid) || isAgencyOwnerOf(profile, subAccount) || isSubAccountAdmin(profile, accountId);
}

/** guard.requireActiveUser: an approved team member (chat-only tokens never). */
export function checkActiveUser(token, profile) {
  if (!token?.uid) return deny("You must be signed in.", 401, "unauthenticated");
  if (token.chat_session || String(token.uid).startsWith("chat_")) return deny("This sign-in is for website chat only.");
  if (profile && ["suspended", "disabled", "removed"].includes(profile.status)) return deny("This account is disabled. Ask your administrator to re-enable it.");
  if (!profile || profile.status !== "active") return deny("Your account has not been approved yet. Ask an admin to approve you from the Team page.");
  if (!ACCEPTED_ROLES.has(profile.role)) return deny("Your account has no role yet. Ask an admin to set your role from the Team page.");
  return ok;
}

/** guard.requireAccountAccess for a real sub-account (the agency-default pseudo accounts never hold contacts). */
export function checkAccountAccess({ uid, profile, accountId, subAccount }) {
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) return deny("accountId is required.", 400, "invalid-argument");
  if (isPlatformAdmin(profile)) return subAccount ? ok : deny("Sub-account not found.", 404, "not-found");
  const callerAgencyId = profile?.agency_id || null;
  if (!callerAgencyId) return deny("Your user profile is not linked to any agency.");
  if (!subAccount) return deny("Sub-account not found.", 404, "not-found");
  const subAgencyId = subAccount.agency_id || null;
  if (isSuspendedInSubAccount(profile, accountId, subAgencyId)) return deny("Your access to this sub-account has been disabled.");
  if (isSubAccountOwnerOf(subAccount, uid)) return ok;
  if (profile?.subaccount_access?.[accountId]) return ok; // cross-agency invitation (server-managed)
  if (!subAgencyId || subAgencyId !== callerAgencyId) return deny("You do not have access to this sub-account.");
  if (isAgencyOwner(profile)) return ok;
  if (assignedSubaccountsOf(profile).includes(accountId)) return ok;
  return deny("You do not have access to this sub-account.");
}

function moduleMapFor(profile, accountId, moduleId) {
  const scoped = profile?.subaccount_access?.[accountId]?.permissions;
  if (isPlainObject(scoped) && Object.prototype.hasOwnProperty.call(scoped, moduleId)) return scoped[moduleId];
  return profile?.permissions?.[moduleId];
}
const isModuleOff = (mod) => mod === false || (isPlainObject(mod) && mod.enabled === false);
function firstSet(mod, keys) {
  if (!isPlainObject(mod)) return undefined;
  for (const k of keys) if (typeof mod[k] === "boolean") return mod[k];
  return undefined;
}

/**
 * guard.requirePermission(module, action): view | create | edit | delete | import.
 * Admins pass; viewers never write; staff: module on, and the key (or its alias) not false - delete needs an explicit true.
 */
export function checkPermission({ uid, profile, accountId, subAccount }, moduleName, action) {
  if (isPlatformAdmin(profile)) return ok;
  if (isSubAccountOwnerOf(subAccount, uid)) return ok;
  if (isAgencyOwnerOf(profile, subAccount)) return ok;
  if (isSubAccountAdmin(profile, accountId)) return ok;
  const scopedRole = profile?.subaccount_access?.[accountId]?.role || profile?.role;
  if (scopedRole === ROLES.VIEWER) return action === "view" ? ok : deny("Viewers have read-only access.");
  if (profile?.subaccount_access?.[accountId]?.status === "suspended") return deny("Your access to this sub-account has been disabled.");
  const mod = moduleMapFor(profile, accountId, moduleName);
  const denied = deny(`You do not have permission to ${action} ${moduleName}.`);
  if (isModuleOff(mod)) return denied;
  const value = firstSet(mod, [action, ...(ACTION_ALIASES[moduleName]?.[action] || [])]);
  if (action === "delete" || action === "dispatch") return value === true ? ok : denied;
  return value === false ? denied : ok;
}

/** guard.staffCan: one My Staff checkbox (e.g. contacts.bulk_actions). Unset counts as ticked unless destructive. */
export function checkStaffBox({ uid, profile, accountId, subAccount }, moduleId, box, what) {
  if (isAdminOf(profile, uid, accountId, subAccount)) return ok;
  const scoped = profile?.subaccount_access?.[accountId];
  const denied = deny(`You don't have permission to ${what} in this sub-account. Ask an admin to change your role.`);
  if (scoped?.status === "suspended") return denied;
  if ((scoped?.role || profile?.role) === ROLES.VIEWER) return denied;
  const mod = moduleMapFor(profile, accountId, moduleId);
  if (isModuleOff(mod)) return denied;
  const v = firstSet(mod, [box, ...(SUB_ALIASES[moduleId]?.[box] || [])]);
  if (v === undefined) return EXPLICIT_GRANT_SUBS.has(box) ? denied : ok;
  return v ? ok : denied;
}

/**
 * firestore.rules canReadTenantDoc / canWriteTenantDoc extras: TenantLock (billing) and maintenance mode.
 *   TenantLock/{id}__all  everyone but platform admins is locked out (reads too)
 *   TenantLock/{id}       the sub-account's users are locked out; the agency owner of its agency still gets in
 *   maintenance           browser writes blocked for everyone except platform admins
 */
export function checkLocks({ profile, subAccount, locks = {}, maintenance = false }, { write = false } = {}) {
  if (isPlatformAdmin(profile)) return ok;
  if (locks.all) return deny("This account is locked. Contact your agency.", 423, "locked");
  if (locks.users && !isAgencyOwnerOf(profile, subAccount)) return deny("This sub-account is locked. Contact your agency.", 423, "locked");
  if (write && maintenance) return deny("The platform is in maintenance mode; changes are paused for a few minutes.", 503, "maintenance");
  return ok;
}

/**
 * firestore.rules `match /SubAccount/{id}` read, plus everyone guard.requireAccountAccess lets in (cross-agency
 * invitations via subaccount_access): who may see a sub-account's document (switcher, settings header). The rule:
 * platform admin; agency owner of its agency; an active user it is assigned to, who owns it (owner_uid), or whose
 * VERIFIED token email is its owner_email. Locks do not hide the document (the app shows the lock screen instead).
 */
export function canReadSubAccount({ uid, token, profile, subAccount }) {
  if (!subAccount || !profile || profile.status !== "active") return false;
  if (token?.chat_session || String(uid || "").startsWith("chat_")) return false;
  if (isPlatformAdmin(profile)) return true;
  if (isAgencyOwnerOf(profile, subAccount)) return true;
  if (assignedSubaccountsOf(profile).includes(subAccount.id)) return true;
  if (isSubAccountOwnerOf(subAccount, uid)) return true;
  const email = token?.email_verified === true && typeof token.email === "string" ? token.email.trim().toLowerCase() : null;
  if (email && String(subAccount.owner_email || "").toLowerCase() === email) return true; // stored lower-cased
  return checkActiveUser(token, profile).ok && checkAccountAccess({ uid, profile, accountId: subAccount.id, subAccount }).ok;
}

/** firestore.rules `match /Agency/{id}` read: platform admin, or an active user of that agency. */
export function canReadAgency({ uid, token, profile }, agencyId) {
  if (!agencyId || !profile || profile.status !== "active") return false;
  if (token?.chat_session || String(uid || "").startsWith("chat_")) return false;
  return isPlatformAdmin(profile) || profile.agency_id === agencyId;
}

/** "Only assigned data" (Users.restrict_assigned_data) for this caller in this sub-account: true = filter by assigned_to. */
export function seesOnlyAssigned({ uid, profile, accountId, subAccount }) {
  return profile?.restrict_assigned_data === true && !isAdminOf(profile, uid, accountId, subAccount);
}

/**
 * Everything a contacts / companies request needs, in the order the Firebase version checks it.
 * need: { module: "contacts", action: "view" | "create" | "edit" | "delete", extra?: ["import"], boxes?: [[moduleId, box, what]] }
 */
export function authorize(ctx, need) {
  const steps = [
    () => checkActiveUser(ctx.token, ctx.profile),
    () => checkAccountAccess(ctx),
    () => checkLocks(ctx, { write: need.action !== "view" }),
    // Reads need only access to the sub-account (firestore.rules canReadTenantDoc; contactsQuery uses requireAccountAccess).
    ...(need.action === "view" ? [] : [() => checkPermission(ctx, need.module || "contacts", need.action)]),
    ...(need.extra || []).map((action) => () => checkPermission(ctx, need.module || "contacts", action)),
    ...(need.boxes || []).map(([m, b, w]) => () => checkStaffBox(ctx, m, b, w)),
  ];
  for (const step of steps) {
    const r = step();
    if (!r.ok) return r;
  }
  return ok;
}
