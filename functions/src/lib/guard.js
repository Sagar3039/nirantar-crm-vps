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

/** Signed in AND approved (status: "active"). */
async function requireActiveUser(request) {
  const auth = requireAuth(request);
  const profile = await loadCallerProfile(auth.uid);
  const status = profile?.status || "active";
  if (!profile || status !== "active") {
    throw new HttpsError(
      "permission-denied",
      "Your account has not been approved yet. Ask an admin to approve you from the Team page."
    );
  }
  return { ...auth, profile };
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

function isSubAccountAdmin(profile, accountId) {
  if (
    profile?.role === ROLES.SUB_ACCOUNT_ADMIN ||
    profile?.role === ROLES.SUB_ACCOUNT_OWNER ||
    profile?.role === "subaccount_admin" ||
    profile?.role === "sub_account_owner"
  ) {
    return true;
  }
  if (accountId && (
    profile?.subaccount_access?.[accountId]?.role === ROLES.SUB_ACCOUNT_ADMIN ||
    profile?.subaccount_access?.[accountId]?.role === "sub_account_admin" ||
    profile?.subaccount_access?.[accountId]?.role === "sub_account_owner"
  )) {
    return true;
  }
  return false;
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

  if (!callerAgencyId) {
    throw new HttpsError("permission-denied", "Your user profile is not linked to any agency.");
  }

  if (!callerAgencyId) {
    throw new HttpsError("permission-denied", "Your user profile is not linked to any agency.");
  }

  const subAccount = await loadSubAccount(accId);
  if (!subAccount) {
    throw new HttpsError("not-found", "Sub-account not found.");
  }

  const subAgencyId = subAccount.agency_id || null;

  // Sub-Account Owner (by UID or email matching sub-account's email or owner_email)
  const cleanEmail = (caller.profile?.email || caller.email || "").toLowerCase().trim();
  const subEmail = (subAccount.email || "").toLowerCase().trim();
  const subOwnerEmail = (subAccount.owner_email || "").toLowerCase().trim();
  const isSubAccountOwner =
    (subAccount.owner_uid && subAccount.owner_uid === caller.uid) ||
    (cleanEmail && (cleanEmail === subOwnerEmail || cleanEmail === subEmail));

  // The sub-account owner always has access to their own sub-account
  if (isSubAccountOwner) {
    return accId;
  }

  // STRICT AGENCY ISOLATION: a non-platform-admin can never touch a
  // sub-account that belongs to another agency (unless they are the owner).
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

  // 3. Sub-Account Owner: user whose email or uid matches the sub-account's email / owner_email / owner_uid
  const cleanEmail = (caller.profile?.email || caller.email || "").toLowerCase().trim();
  const subEmail = (subAccount?.email || "").toLowerCase().trim();
  const subOwnerEmail = (subAccount?.owner_email || "").toLowerCase().trim();
  const isSubAccountOwner =
    (subAccount?.owner_uid && subAccount.owner_uid === caller.uid) ||
    (cleanEmail && (cleanEmail === subOwnerEmail || cleanEmail === subEmail));

  if (isSubAccountOwner) {
    return { ...caller, accountId: accId, subAccount };
  }

  // 4. Sub-Account Admin (explicit role or granular access)
  if (isSubAccountAdmin(caller.profile, accId)) {
    return { ...caller, accountId: accId, subAccount };
  }

  // 5. Agency owner assigned to this sub-account
  if (isAgencyOwner(caller.profile) && assignedSubaccountsOf(caller.profile).includes(accId)) {
    return { ...caller, accountId: accId, subAccount };
  }

  throw new HttpsError("permission-denied", "This action requires a sub-account admin.");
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
  const cleanEmail = (caller.profile?.email || caller.email || "").toLowerCase().trim();
  const isSubAccountOwner = subAccount && (
    (subAccount.owner_uid && subAccount.owner_uid === caller.uid) ||
    (cleanEmail && (cleanEmail === subAccount.owner_email?.toLowerCase() || cleanEmail === subAccount.email?.toLowerCase()))
  );
  if (isSubAccountOwner) return caller;

  if (isAgencyOwner(caller.profile) && subAccount?.agency_id && caller.profile?.agency_id && subAccount.agency_id === caller.profile.agency_id) {
    return caller;
  }

  if (isSubAccountAdmin(caller.profile, accId)) return caller;

  if (caller.profile.role === ROLES.VIEWER) {
    throw new HttpsError("permission-denied", "Viewers have read-only access.");
  }

  // staff
  const perms = caller.profile.permissions?.[moduleName];
  if (action === "delete" || action === "dispatch") {
    if (perms?.[action] === true) return caller;
    throw new HttpsError("permission-denied", `You do not have permission to ${action} ${moduleName}.`);
  }
  // create / edit default to allowed for staff unless explicitly revoked
  if (perms && perms[action] === false) {
    throw new HttpsError("permission-denied", `You do not have permission to ${action} ${moduleName}.`);
  }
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

module.exports = {
  ROLES,
  VALID_ROLES,
  requireAuth,
  requireString,
  requireActiveUser,
  requireAdmin,
  requireAgencyAdmin,
  requirePlatformAdmin,
  requireAgencyOwner,
  requireAgencyAccess,
  requireAccountAccess,
  requireSubAccountAdmin,
  requirePermission,
  isPlatformAdmin,
  isAgencyOwner,
  isSubAccountAdmin,
  loadSubAccount,
  loadCallerProfile,
  agencyDefaultKey,
  isAgencyDefaultKey,
  assignedSubaccountsOf,
  normalizePhoneNumber,
  getPhoneSearchCandidates,
  findUserDocByPhone,
};
