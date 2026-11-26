const { HttpsError } = require("firebase-functions/v2/https");
const { db } = require("./admin");

/**
 * Role hierarchy (see PROJECT permission spec):
 *   platform_admin    - entire platform, every agency, crosses agency boundaries
 *   agency_owner      - full control of ONE agency and all of its sub-accounts
 *   sub_account_admin - full control of the sub-account(s) they are assigned to
 *   staff             - permission-based access to assigned sub-account(s)
 *   viewer            - read-only access to assigned sub-account(s)
 *
 * Every permission check is USER + ROLE + SCOPE:
 *   - platform_admin has no scope restriction.
 *   - agency_owner is scoped to profile.agency_id.
 *   - sub_account_admin / staff / viewer are scoped to profile.agency_id AND
 *     must additionally appear in profile.assigned_subaccounts for the
 *     specific sub-account being acted on.
 */
const ROLES = Object.freeze({
  PLATFORM_ADMIN: "platform_admin",
  AGENCY_OWNER: "agency_owner",
  SUB_ACCOUNT_ADMIN: "sub_account_admin",
  SUB_ACCOUNT_OWNER: "sub_account_owner",
  STAFF: "staff",
  VIEWER: "viewer",
});
const VALID_ROLES = Object.values(ROLES);

/** Every callable needs a signed-in user. */
function requireAuth(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  return request.auth;
}

function requireString(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpsError("invalid-argument", `${fieldName} is required.`);
  }
  return value.trim();
}

async function loadCallerProfile(uid) {
  const snap = await db.collection("Users").doc(uid).get();
  return snap.exists ? snap.data() : null;
}

/**
 * Reads made while checking one request, kept for that request only (WeakMap on the request object): a callable that
 * calls requireAccountAccess, then requireActiveUser, then loadSubAccountFor reads the caller's profile and the
 * sub-account once each instead of twice. Nothing outlives the request, so a changed role applies to the next call.
 */
const requestReads = new WeakMap();
function memoFor(request, key, load) {
  if (!request || typeof request !== "object") return load();
  let reads = requestReads.get(request);
  if (!reads) requestReads.set(request, (reads = new Map()));
  if (!reads.has(key)) {
    const pending = load();
    reads.set(key, pending);
    pending.catch(() => reads.delete(key)); // a failed read is retried by the next check, not remembered
  }
  return reads.get(key);
}
const shallow = (v) => (v && typeof v === "object" ? { ...v } : v);

/** The sub-account for this request (read once per request; see requestReads). */
async function loadSubAccountFor(request, accountId) {
  return shallow(await memoFor(request, `sub:${accountId}`, () => loadSubAccount(accountId)));
}

/** Older role names still honoured by isPlatformAdmin / isAgencyOwner / isSubAccountAdmin below. */
const LEGACY_ROLE_ALIASES = ["platformAdmin", "agency_admin", "admin", "owner", "subaccount_admin"];
const ACCEPTED_ROLES = new Set([...VALID_ROLES, ...LEGACY_ROLE_ALIASES]);

/** Website chat visitors sign in with a chat-only token (claim chat_session, uid "chat_...", see conversations/liveChat.js). */
function isChatToken(auth) {
  return Boolean(auth?.token?.chat_session) || String(auth?.uid || "").startsWith("chat_");
}

/**
 * Signed in AND approved: a team profile with status exactly "active" and a known role.
 * A profile with no status or no role was never approved by anyone (before, a missing status counted as active,
 * so any server path that merge-created a bare profile gave its owner access). Chat tokens are never team members.
 * Membership-portal claims (member_of) are not refused: staff can also be course members.
 */
async function requireActiveUser(request) {
  const auth = requireAuth(request);
  if (isChatToken(auth)) {
    throw new HttpsError("permission-denied", "This sign-in is for website chat only.");
  }
  const profile = shallow(await memoFor(request, `profile:${auth.uid}`, () => loadCallerProfile(auth.uid)));
  if (!profile || profile.status !== "active") {
    throw new HttpsError(
      "permission-denied",
      "Your account has not been approved yet. Ask an admin to approve you from the Team page."
    );
  }
  if (!hasAcceptedRole(profile)) {
    throw new HttpsError("permission-denied", "Your account has no role yet. Ask an admin to set your role from the Team page.");
  }
  return { ...auth, profile };
}

function hasAcceptedRole(profile) {
  return ACCEPTED_ROLES.has(profile?.role);
}

function isPlatformAdmin(profile) {
  return profile?.role === ROLES.PLATFORM_ADMIN || profile?.role === "platformAdmin";
}

function isAgencyOwner(profile) {
  return (
    profile?.role === ROLES.AGENCY_OWNER ||
    profile?.role === "agency_admin" ||
    profile?.role === "admin" ||
    profile?.role === "owner"
  );
}

const ADMIN_ROLE_NAMES = [ROLES.SUB_ACCOUNT_ADMIN, ROLES.SUB_ACCOUNT_OWNER, "subaccount_admin", "sub_account_owner"];

/**
 * Is this profile an admin of `accountId`? The role recorded for THAT sub-account
 * (subaccount_access[accountId].role) wins over the account-wide role, so someone who is
 * an admin of sub-account A but only staff in B is not an admin of B.
 * Without an accountId only the account-wide role is checked.
 */
function isSubAccountAdmin(profile, accountId) {
  const scoped = accountId ? profile?.subaccount_access?.[accountId]?.role : null;
  if (scoped) return ADMIN_ROLE_NAMES.includes(scoped);
  return ADMIN_ROLE_NAMES.includes(profile?.role);
}

/**
 * The sub-account's owner is whoever the server stamped in owner_uid (set when an agency
 * assigns the owner). Never an e-mail match: profile e-mails and the sub-account's business
 * e-mail are editable, so matching on them let anyone claim any sub-account.
 */
function isSubAccountOwnerOf(subAccount, uid) {
  return Boolean(subAccount?.owner_uid && uid && subAccount.owner_uid === uid);
}

/** The agency owner of THIS sub-account's agency. An owner of another agency is an ordinary member here. */
function isAgencyOwnerOf(profile, subAccount) {
  return Boolean(isAgencyOwner(profile) && subAccount?.agency_id && profile?.agency_id === subAccount.agency_id);
}

/** Platform Admin only - can cross agency boundaries. */
async function requirePlatformAdmin(request) {
  const caller = await requireActiveUser(request);
  if (!isPlatformAdmin(caller.profile)) {
    throw new HttpsError("permission-denied", "This action requires a platform admin.");
  }
  return caller;
}

/** Platform Admin or Agency Owner (agency-wide admin access). */
async function requireAgencyAdmin(request) {
  const caller = await requireActiveUser(request);
  if (!isPlatformAdmin(caller.profile) && !isAgencyOwner(caller.profile)) {
    throw new HttpsError("permission-denied", "This action requires an agency admin or platform admin.");
  }
  return caller;
}

// Agency-wide admin access (Platform Admin or Agency Owner)
const requireAdmin = requireAgencyAdmin;

/**
 * Platform admin, or the agency_owner of the given agency.
 * Used for agency-level management actions (agency settings, billing,
 * inviting agency members, creating/managing sub-accounts).
 */
async function requireAgencyOwner(request, agencyId) {
  const caller = await requireActiveUser(request);
  if (isPlatformAdmin(caller.profile)) return caller;
  const agId = requireString(agencyId, "agencyId");
  if (isAgencyOwner(caller.profile) && caller.profile.agency_id === agId) {
    return caller;
  }
  throw new HttpsError("permission-denied", "This action requires the agency owner.");
}

/**
 * Broader "can see/manage this agency" check - platform_admin or the
 * agency's own agency_owner. (Kept distinct from requireAgencyOwner in
 * case we later want to also admit sub_account_admins to read-only agency
 * views; today the two are equivalent.)
 */
async function requireAgencyAccess(request, agencyId) {
  return requireAgencyOwner(request, agencyId);
}

async function loadSubAccount(accountId) {
  const snap = await db.collection("SubAccount").doc(accountId).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

/** Prefix of the per-agency default-credentials key (see agencyDefaultKey). */
const AGENCY_DEFAULT_PREFIX = "agency_default";

/**
 * Credentials/settings "keys" that are not real sub-accounts:
 *   "agency_default"          - PLATFORM-level default (also used by OTP login
 *                               SMS). Platform Admin only.
 *   "agency_default:<agency>" - one agency's own default. Only that agency's
 *                               owner (or a Platform Admin) can use it.
 *   "validate"                - "test these credentials before saving" calls.
 */
function agencyDefaultKey(agencyId) {
  return `${AGENCY_DEFAULT_PREFIX}:${agencyId}`;
}

function isAgencyDefaultKey(key) {
  return key === AGENCY_DEFAULT_PREFIX || (typeof key === "string" && key.startsWith(`${AGENCY_DEFAULT_PREFIX}:`));
}

function assignedSubaccountsOf(profile) {
  return Array.isArray(profile?.assigned_subaccounts) ? profile.assigned_subaccounts : [];
}

/**
 * Disabled in THIS sub-account (My Staff > Disable): no access there, whatever role or ownership they hold.
 * Agency owners of the sub-account's agency (subAgencyId) are managed from the agency Team page, not by this flag;
 * platform admins are let through before this is checked (requireAccountAccess).
 */
function isSuspendedInSubAccount(profile, accId, subAgencyId) {
  if (profile?.subaccount_access?.[accId]?.status !== "suspended") return false;
  return !(isAgencyOwner(profile) && subAgencyId && subAgencyId === (profile?.agency_id || null));
}

/**
 * All sub-account-scoped functions call this.
 * - platform_admin: access to every sub-account, any agency.
 * - agency_owner: access to every sub-account whose agency_id is THEIR agency.
 *   Sub-accounts with no agency_id are NOT accessible (they must be assigned
 *   to an agency first, see repairTenantData) - otherwise any owner could
 *   reach any orphaned sub-account.
 * - sub_account_admin / staff / viewer: only sub-accounts they are explicitly
 *   assigned to, and only if that sub-account is in their own agency.
 * Returns the (possibly normalised) accountId string. For the agency-default
 * pseudo-account an agency owner gets back their own per-agency key.
 */
async function requireAccountAccess(request, accountId) {
  // The sub-account is read alongside the caller's profile (one round trip instead of two); both stay with the request.
  if (typeof accountId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(accountId.trim()) && !isAgencyDefaultKey(accountId.trim()) && request?.auth && !isChatToken(request.auth)) {
    loadSubAccountFor(request, accountId.trim()).catch(() => null);
  }
  const caller = await requireActiveUser(request);
  const accId = requireString(accountId, "accountId");

  if (isPlatformAdmin(caller.profile)) return accId;

  const callerAgencyId = caller.profile?.agency_id || null;

  // Pseudo accounts (agency-level settings / credential validation).
  if (isAgencyDefaultKey(accId) || accId === "validate" || (callerAgencyId && accId === callerAgencyId)) {
    if (!isAgencyOwner(caller.profile) || !callerAgencyId) {
      throw new HttpsError("permission-denied", "Agency-level settings require the agency owner or a platform admin.");
    }
    if (accId === "validate") return accId;
    // Never hand an agency owner the platform-level "agency_default" record,
    // and never let one owner address another agency's record.
    if (accId !== AGENCY_DEFAULT_PREFIX && accId !== callerAgencyId && accId !== agencyDefaultKey(callerAgencyId)) {
      throw new HttpsError("permission-denied", "You do not have access to this agency.");
    }
    return agencyDefaultKey(callerAgencyId);
  }

  const subAccount = await loadSubAccountFor(request, accId);
  if (!subAccount) {
    throw new HttpsError("not-found", "Sub-account not found.");
  }

  const subAgencyId = subAccount.agency_id || null;

  if (isSuspendedInSubAccount(caller.profile, accId, subAgencyId)) {
    throw new HttpsError("permission-denied", "Your access to this sub-account has been disabled.");
  }

  // The owner the agency assigned (server-stamped owner_uid) always has access.
  if (isSubAccountOwnerOf(subAccount, caller.uid)) {
    return accId;
  }

  // Cross-agency sub-account access: explicitly granted via server-managed subaccount_access. One person can hold
  // roles in several agencies' sub-accounts (and own their own agency): a role granted IN this sub-account needs no
  // home agency, so it keeps working after the person's own agency is gone.
  if (caller.profile?.subaccount_access?.[accId]) {
    return accId;
  }

  if (!callerAgencyId) {
    throw new HttpsError("permission-denied", "Your user profile is not linked to any agency.");
  }

  // STRICT AGENCY ISOLATION: a non-platform-admin can never touch a
  // sub-account that belongs to another agency (unless they are the owner or explicitly invited).
  if (subAgencyId && subAgencyId !== callerAgencyId) {
    throw new HttpsError("permission-denied", "You do not have access to this sub-account.");
  }

  // Orphan sub-accounts (no agency_id) are not accessible by normal users
  if (!subAgencyId) {
    throw new HttpsError("permission-denied", "You do not have access to this sub-account.");
  }

  // Agency Owner: every sub-account of their own agency
  if (isAgencyOwner(caller.profile)) {
    if (subAgencyId === callerAgencyId) return accId;
    throw new HttpsError("permission-denied", "You do not have access to this sub-account.");
  }

  // Sub-Account Admin / Staff: assigned to this sub-account in their agency
  if (assignedSubaccountsOf(caller.profile).includes(accId) && subAgencyId === callerAgencyId) {
    return accId;
  }

  throw new HttpsError("permission-denied", "You do not have access to this sub-account.");
}

/**
 * requireAccountAccess for a stored profile (a job acting for someone later): no throw, no reads, only active
 * profiles. `subAccount` should carry its id (per-sub-account entries and assignments are looked up by it); `uid` is
 * the Users document id (never a uid / id field stored on it).
 */
function canReachSubAccount(profile, subAccount, uid = null) {
  if (!profile || profile.status !== "active" || !subAccount) return false;
  if (isPlatformAdmin(profile)) return true;
  const subAgencyId = subAccount.agency_id || null;
  if (!profile.agency_id || isSuspendedInSubAccount(profile, subAccount.id, subAgencyId)) return false;
  if (isSubAccountOwnerOf(subAccount, uid) || profile.subaccount_access?.[subAccount.id]) return true;
  if (!subAgencyId || subAgencyId !== profile.agency_id) return false;
  return isAgencyOwner(profile) || assignedSubaccountsOf(profile).includes(subAccount.id);
}

/**
 * Platform admin, this sub-account's agency_owner, or a sub_account_admin / sub_account_owner
 * assigned to this specific sub-account. Used for team-management actions
 * scoped to one sub-account (inviting/removing staff, assigning roles, creating invitation links).
 */
async function requireSubAccountAdmin(request, accountId) {
  const caller = await requireActiveUser(request);
  const accId = await requireAccountAccess(request, accountId);
  const subAccount = await loadSubAccount(accId);

  // 1. Platform Admin has universal admin access
  if (isPlatformAdmin(caller.profile)) {
    return { ...caller, accountId: accId, subAccount };
  }

  // 2. Agency owner of this sub-account's agency
  if (isAgencyOwner(caller.profile) && subAccount?.agency_id && caller.profile?.agency_id && subAccount.agency_id === caller.profile.agency_id) {
    return { ...caller, accountId: accId, subAccount };
  }

  // 3. The owner the agency assigned to this sub-account (server-stamped owner_uid)
  if (isSubAccountOwnerOf(subAccount, caller.uid)) {
    return { ...caller, accountId: accId, subAccount };
  }

  // 4. Sub-Account Admin of THIS sub-account (its scoped role wins over the account-wide one)
  if (isSubAccountAdmin(caller.profile, accId)) {
    return { ...caller, accountId: accId, subAccount };
  }


  throw new HttpsError("permission-denied", "This action requires a sub-account admin.");
}

/**
 * Permission key aliases (docs/audit/TEAM_PERMISSIONS_2026-11-22.md). Two editors write staff permissions:
 *  - Settings > My Staff (per sub-account, subaccount_access[acc].permissions): granular checkboxes such as
 *    contacts.delete_contacts, plus the generic keys auth.normalizeStaffPermissions derives from them;
 *  - the agency Team page (account-wide `permissions`): generic / legacy keys such as contacts.delete,
 *    contacts.export_import, calendars.book, conversations.send, calling.make_calls.
 * Every check reads its own key first, then these fallbacks (first one that is stored wins), so both editors and
 * documents saved before either existed are honoured.
 *
 * ACTION_ALIASES: generic action (requirePermission, firestore.rules) -> fallback keys. Mirrored by permAliases()
 * in firestore.rules.
 */
const ACTION_ALIASES = Object.freeze({
  contacts: { view: ["view_contacts"], create: ["edit_contacts"], edit: ["edit_contacts"], delete: ["delete_contacts"], import: ["import_contacts"] },
  opportunities: { view: ["view_deals"], create: ["create_deals", "edit"], edit: ["edit_deals"], delete: ["delete_deals"] },
  automation: { view: ["view_workflows"], create: ["edit_workflows"], edit: ["edit_workflows"], delete: ["delete_workflows"], publish: ["publish_workflows"] },
  calendars: { view: ["view_appointments"], create: ["book_appointments", "book"], edit: ["book_appointments", "book"], delete: ["cancel_appointments"] },
  conversations: { view: ["view_conversations"], delete: ["delete_messages"] },
  // Team page "Edit & Trigger Campaigns" covers creating and sending campaigns.
  marketing: { create: ["edit"], dispatch: ["edit"] },
});

/** SUB_ALIASES: granular checkbox (staffCan, src/lib/permissions.js hasSubPermission) -> legacy fallback keys. */
const SUB_ALIASES = Object.freeze({
  contacts: { view_contacts: ["view"], edit_contacts: ["edit"], delete_contacts: ["delete"], export_contacts: ["export_import", "export"], import_contacts: ["import"], bulk_actions: ["export_import", "bulk"] },
  opportunities: { view_deals: ["view"], create_deals: ["create", "edit"], edit_deals: ["edit"], delete_deals: ["delete"] },
  automation: { view_workflows: ["view"], edit_workflows: ["edit"], delete_workflows: ["delete"], publish_workflows: ["publish"] },
  calendars: { view_appointments: ["view"], book_appointments: ["book", "create"], cancel_appointments: ["delete"], edit_availability: ["edit"] },
  conversations: { view_conversations: ["view"], send_sms: ["send"], send_email: ["send"], delete_messages: ["delete"] },
  payments: { view_payments: ["view"], record_payments: ["edit"] },
});

/** Destructive checkboxes: never stored anywhere means NOT allowed (the rules always required an explicit grant). */
const EXPLICIT_GRANT_SUBS = Object.freeze(new Set(["delete_contacts", "delete_deals", "delete_workflows", "delete_messages", "cancel_appointments"]));

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** The module's permission map for this sub-account: the per-sub-account one when it has the module, else account-wide. */
function moduleMapFor(profile, accountId, moduleId) {
  const scoped = profile?.subaccount_access?.[accountId]?.permissions;
  if (isPlainObject(scoped) && Object.prototype.hasOwnProperty.call(scoped, moduleId)) return scoped[moduleId];
  return profile?.permissions?.[moduleId];
}

/** Module switched off: stored as false or { enabled: false }. */
const isModuleOff = (mod) => mod === false || (isPlainObject(mod) && mod.enabled === false);

/** First of `keys` stored as a boolean in the module map, else undefined. */
function firstSet(mod, keys) {
  if (!isPlainObject(mod)) return undefined;
  for (const k of keys) if (typeof mod[k] === "boolean") return mod[k];
  return undefined;
}

/**
 * The staff value of one granular checkbox (true / false), after the module switch and legacy aliases.
 * conversations.make_calls also reads the Team page's calling.make_calls.
 */
function staffSubValue(profile, accountId, moduleId, subPermissionId) {
  const mod = moduleMapFor(profile, accountId, moduleId);
  if (isModuleOff(mod)) return false;
  if (!subPermissionId) return true;
  let v = firstSet(mod, [subPermissionId, ...(SUB_ALIASES[moduleId]?.[subPermissionId] || [])]);
  if (v === undefined && moduleId === "conversations" && subPermissionId === "make_calls") {
    v = firstSet(moduleMapFor(profile, accountId, "calling"), ["make_calls"]);
  }
  if (v === undefined) return !EXPLICIT_GRANT_SUBS.has(subPermissionId);
  return v;
}

/** Is this checkbox stored as ticked (never stored = no)? Like staffBoxAllows(..., explicit = true) in firestore.rules. */
function staffBoxGranted(profile, accountId, moduleId, subPermissionId) {
  const mod = moduleMapFor(profile, accountId, moduleId);
  if (isModuleOff(mod)) return false;
  return firstSet(mod, [subPermissionId, ...(SUB_ALIASES[moduleId]?.[subPermissionId] || [])]) === true;
}

/**
 * Checks a granular staff permission for a given module/action, e.g.
 * requirePermission(request, accountId, 'contacts', 'delete').
 * platform_admin, agency_owner, and sub_account_admin/owner pass with full access.
 * viewer never passes for a write action.
 */
async function requirePermission(request, accountId, moduleName, action) {
  const accId = await requireAccountAccess(request, accountId);
  const caller = await requireActiveUser(request);
  caller.accountId = accId;

  if (isPlatformAdmin(caller.profile)) return caller;

  const subAccount = await loadSubAccount(accId);
  if (isSubAccountOwnerOf(subAccount, caller.uid)) return caller;

  if (isAgencyOwner(caller.profile) && subAccount?.agency_id && caller.profile?.agency_id && subAccount.agency_id === caller.profile.agency_id) {
    return caller;
  }

  if (isSubAccountAdmin(caller.profile, accId)) return caller;

  const scopedRole = caller.profile?.subaccount_access?.[accId]?.role || caller.profile.role;
  if (scopedRole === ROLES.VIEWER) {
    throw new HttpsError("permission-denied", "Viewers have read-only access.");
  }

  // staff: the module map this sub-account stores (My Staff), else the account-wide one (Team page)
  if (caller.profile?.subaccount_access?.[accId]?.status === "suspended") {
    throw new HttpsError("permission-denied", "Your access to this sub-account has been disabled.");
  }
  const mod = moduleMapFor(caller.profile, accId, moduleName);
  const denied = () => new HttpsError("permission-denied", `You do not have permission to ${action} ${moduleName}.`);
  if (isModuleOff(mod)) throw denied();
  const value = firstSet(mod, [action, ...(ACTION_ALIASES[moduleName]?.[action] || [])]);
  // delete / dispatch need an explicit grant; create / edit / view default to allowed unless revoked
  if (action === "delete" || action === "dispatch") {
    if (value === true) return caller;
    throw denied();
  }
  if (value === false) throw denied();
  return caller;
}

/**
 * Normalizes a phone number to standard E.164 format (+<country><digits>).
 * Strips all spaces, parentheses, dashes, etc.
 * E.g., '+91 9876543210' -> '+919876543210'
 *       '+1 (555) 234-5678' -> '+15552345678'
 *       '9876543210' -> '+919876543210'
 */
function normalizePhoneNumber(rawPhone, defaultCountryCode = "91") {
  if (!rawPhone || typeof rawPhone !== "string") {
    return null;
  }
  const clean = rawPhone.trim();
  const hasPlus = clean.startsWith("+");
  const digits = clean.replace(/\D/g, "");

  if (digits.length < 7 || digits.length > 15) {
    return null;
  }

  if (hasPlus) {
    return `+${digits}`;
  }

  const countryDigits = String(defaultCountryCode || "91").replace(/\D/g, "");
  if (countryDigits && digits.length > 10 && digits.startsWith(countryDigits)) {
    return `+${digits}`;
  }

  return `+${countryDigits}${digits}`;
}

/**
 * Generates all possible string variations of how a phone number could be stored
 * in Firestore (e.g. clean E.164, with space after dial code, national 10 digits).
 */
function getPhoneSearchCandidates(rawPhone, defaultCountry = "91") {
  if (!rawPhone || typeof rawPhone !== "string") return [];
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits || digits.length < 7) return [];

  const candidates = new Set();
  candidates.add(trimmed);

  const norm = normalizePhoneNumber(trimmed, defaultCountry);
  if (norm) {
    candidates.add(norm);
    const normDigits = norm.slice(1);
    for (const len of [1, 2, 3]) {
      if (normDigits.length > len) {
        // e.g. "+91 9876543210" or "+1 5552345678"
        candidates.add(`+${normDigits.slice(0, len)} ${normDigits.slice(len)}`);
        candidates.add(`+${normDigits.slice(0, len)}-${normDigits.slice(len)}`);
      }
    }
  }

  candidates.add(digits);
  if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    candidates.add(last10);
    candidates.add(`+91${last10}`);
    candidates.add(`+91 ${last10}`);
    candidates.add(`+1${last10}`);
    candidates.add(`+1 ${last10}`);
    candidates.add(`0${last10}`);
  }

  return Array.from(candidates).filter(Boolean);
}

/**
 * Searches the Firestore Users collection for a user matching a phone number,
 * handling variations like with or without spaces, under 'phone_number' or 'phone'.
 */
async function findUserDocByPhone(rawPhone, defaultCountry = "91") {
  const candidates = getPhoneSearchCandidates(rawPhone, defaultCountry);
  if (candidates.length === 0) return null;

  // Query in chunks of 30 (Firestore limit for 'in' operator)
  const chunks = [];
  for (let i = 0; i < candidates.length; i += 30) {
    chunks.push(candidates.slice(i, i + 30));
  }

  for (const chunk of chunks) {
    const snapNum = await db.collection("Users").where("phone_number", "in", chunk).limit(1).get();
    if (!snapNum.empty) {
      return { id: snapNum.docs[0].id, ref: snapNum.docs[0].ref, data: snapNum.docs[0].data() };
    }
    const snapPhone = await db.collection("Users").where("phone", "in", chunk).limit(1).get();
    if (!snapPhone.empty) {
      return { id: snapPhone.docs[0].id, ref: snapPhone.docs[0].ref, data: snapPhone.docs[0].data() };
    }
  }

  // Fallback scan: check recent staff/users by comparing normalized digits
  const targetDigits = rawPhone.replace(/\D/g, "");
  if (targetDigits.length >= 7) {
    const last10 = targetDigits.slice(-10);
    const snap = await db.collection("Users").limit(300).get();
    for (const d of snap.docs) {
      const data = d.data() || {};
      const docPhone = String(data.phone_number || data.phone || "").replace(/\D/g, "");
      if (docPhone && (docPhone === targetDigits || (last10.length === 10 && docPhone.slice(-10) === last10))) {
        return { id: d.id, ref: d.ref, data };
      }
    }
  }

  return null;
}

/**
 * Full access inside one sub-account, in requirePermission's order: platform admin, the sub-account's stamped owner,
 * the agency owner of the sub-account's agency, an admin of this sub-account (its scoped role wins). Nobody disabled
 * here is an admin here. Membership is not checked (requireAccountAccess does that). Without `subAccount` owners and
 * agency owners are not recognised; `profile.uid` must be the server-supplied uid.
 */
function isAdminOf(profile, accountId, subAccount) {
  if (!profile) return false;
  if (isPlatformAdmin(profile)) return true;
  if (isSuspendedInSubAccount(profile, accountId, subAccount?.agency_id || null)) return false;
  return isSubAccountOwnerOf(subAccount, profile.uid) || isAgencyOwnerOf(profile, subAccount) || isSubAccountAdmin(profile, accountId);
}

/**
 * Granular staff check for one sub-account, using the same data the My Staff editor writes
 * (subaccount_access[accId].permissions, falling back to the account-wide permissions):
 *  - platform admins, the sub-account's owner, the agency owner of ITS agency and its admins: always allowed
 *  - anyone disabled in this sub-account: never
 *  - viewers: never (read-only)
 *  - staff (an agency owner of another agency included): the module must be on and the checkbox not unticked
 *    (an unset checkbox counts as ticked, exactly like the editor shows it)
 * Pass `subAccount`: without it neither its owner nor its agency's owner is recognised.
 * `profile.uid` must be the caller's uid set by the server ({ ...profile, uid: caller.uid }); a uid / id field stored
 * on the Users document itself is never trusted.
 */
function staffCan(profile, accountId, moduleId, subPermissionId, subAccount = null) {
  if (!profile) return false;
  if (isAdminOf(profile, accountId, subAccount)) return true;
  const scoped = profile.subaccount_access?.[accountId];
  if (scoped?.status === "suspended") return false;
  const role = scoped?.role || profile.role;
  if (role === ROLES.VIEWER) return false;
  return staffSubValue(profile, accountId, moduleId, subPermissionId);
}

/** Throws permission-denied unless staffCan(...) allows it. `what` completes "You don't have permission to ...". */
function assertStaffCan(profile, accountId, moduleId, subPermissionId, what, subAccount = null) {
  if (!staffCan(profile, accountId, moduleId, subPermissionId, subAccount)) {
    throw new HttpsError("permission-denied", `You don't have permission to ${what} in this sub-account. Ask an admin to change your role.`);
  }
}

/** Conversations checkbox each outbound channel needs ("Send SMS messages" covers WhatsApp). */
const SEND_PERMISSION = { sms: "send_sms", whatsapp: "send_sms", email: "send_email" };
const MESSAGING_DISABLED = "Outbound messaging is disabled for your user account. Contact your administrator.";

/**
 * May this person send `channel` messages from this sub-account? Admins here first, so a stale account-wide
 * "send: false" left over from an earlier staff role never blocks them; then that legacy switch; then the My Staff
 * checkbox for the channel (staffCan: viewers and people disabled here never).
 */
function canSendMessages(profile, accountId, channel, subAccount) {
  if (!profile) return false;
  if (isAdminOf(profile, accountId, subAccount)) return true;
  if (profile.permissions?.conversations?.send === false) return false;
  return staffCan(profile, accountId, "conversations", SEND_PERMISSION[channel] || "send_sms", subAccount);
}

/** Throws permission-denied unless canSendMessages(...) allows it. */
function assertCanSendMessages(profile, accountId, channel, subAccount) {
  if (isAdminOf(profile, accountId, subAccount)) return;
  if (profile?.permissions?.conversations?.send === false) throw new HttpsError("permission-denied", MESSAGING_DISABLED);
  assertStaffCan(profile, accountId, "conversations", SEND_PERMISSION[channel] || "send_sms", channel === "email" ? "send emails" : "send messages", subAccount);
}

/** Payments actions -> the My Staff checkbox each needs (Payments module). Unknown actions need "record". */
const PAYMENTS_ACTION_PERMISSION = {
  status: "view_payments", list: "view_payments", pdf: "view_payments",
  save: "record_payments", delete: "record_payments", invoice_action: "record_payments", estimate_action: "record_payments",
  manual_payment: "record_payments", payment_link_for_contact: "record_payments",
  cancel_subscription: "record_payments", resume_subscription: "record_payments",
  refund: "refund_payments",
};
function assertPaymentsAction(profile, accountId, action, subAccount = null) {
  const sub = PAYMENTS_ACTION_PERMISSION[action] || "record_payments";
  const what = sub === "view_payments" ? "view payments" : sub === "refund_payments" ? "issue refunds" : "create or change invoices and payments";
  assertStaffCan(profile, accountId, "payments", sub, what, subAccount);
}

module.exports = {
  ROLES,
  VALID_ROLES,
  requireAuth,
  requireString,
  requireActiveUser,
  isChatToken,
  requireAdmin,
  requireAgencyAdmin,
  requirePlatformAdmin,
  requireAgencyOwner,
  requireAgencyAccess,
  requireAccountAccess,
  canReachSubAccount,
  requireSubAccountAdmin,
  isSubAccountOwnerOf,
  requirePermission,
  isPlatformAdmin,
  isAgencyOwner,
  isAgencyOwnerOf,
  isSubAccountAdmin,
  isAdminOf,
  hasAcceptedRole,
  isSuspendedInSubAccount,
  staffCan,
  staffSubValue,
  staffBoxGranted,
  ACTION_ALIASES,
  SUB_ALIASES,
  EXPLICIT_GRANT_SUBS,
  assertStaffCan,
  canSendMessages,
  assertCanSendMessages,
  assertPaymentsAction,
  loadSubAccount,
  loadSubAccountFor,
  loadCallerProfile,
  agencyDefaultKey,
  isAgencyDefaultKey,
  assignedSubaccountsOf,
  normalizePhoneNumber,
  getPhoneSearchCandidates,
  findUserDocByPhone,
};
