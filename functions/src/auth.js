const crypto = require("node:crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("./lib/admin");
const { sendEmailInternal } = require("./email");
const { escapeHtml, maskEmail, passwordSetupLink } = require("./lib/emailSafety");
const { deliverCredentialEmail, accountMailDown, holdAnswer } = require("./lib/credentialMail");
const { lowerTrim, EMAIL_PROVING_PROVIDERS, emailProven, loginWasUsed } = require("./lib/loginIdentity");
const { contactStatus } = require("./lib/contactVerification");
const { renderSpec: renderEmail } = require("./lib/emailLayout");
const { writeAudit } = require("./lib/audit");
const { getPlatformConfig, platformAccessDecision, resolveReferralCode } = require("./agency/platform");
const { buildSystemEmail } = require("./agency/systemEmails");
const {
  requireAuth,
  requireActiveUser,
  requirePlatformAdmin,
  requireSubAccountAdmin,
  loadSubAccount,
  requireString,
  ROLES,
  VALID_ROLES,
  isPlatformAdmin,
  isAgencyOwner,
  isAgencyOwnerOf,
  assignedSubaccountsOf,
  agencyDefaultKey,
  normalizePhoneNumber,
  findUserDocByPhone,
} = require("./lib/guard");

/** Generates a cryptographically strong, random temporary password. */
function generateTempPassword() {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*";
  const bytes = crypto.randomBytes(16);
  let rand = "";
  for (let i = 0; i < 16; i++) {
    rand += chars[bytes[i] % chars.length];
  }
  return `Nrt#${rand}9A`;
}

/** A suspended / removed person stays that way whatever sign-in path they come through. */
const BLOCKED_STATUSES = ["suspended", "removed", "disabled", "rejected", "deleted"];

/**
 * May an EXISTING Firebase Auth account be given access because an admin typed this e-mail (and maybe phone)?
 * Anyone can create a password account for any address through the public Auth API, so a match on the address
 * alone would hand the access to whoever pre-registered it (account pre-hijack). Returns null when the account
 * may be reused, otherwise why not:
 *   "unconfirmed"  - nobody proved they own the address (not verified, no Google/Apple sign-in with it)
 *                    and the account does not sign in with the phone number the admin entered either.
 *   "other_logins" - the account also signs in with a phone number or another provider account the admin did not
 *                    name: whoever linked it would keep a way in after the real owner confirms the address.
 * Accounts are refused rather than "cleaned" (new password + revoked tokens): ID tokens already issued keep working
 * for up to an hour in callables and Firestore rules, so cleaning would still leave the pre-registered person a window.
 */
function existingLoginProblem(authUser, { email, phone } = {}) {
  const want = lowerTrim(email);
  const providers = Array.isArray(authUser?.providerData) ? authUser.providerData : [];
  const phoneProven = Boolean(phone) && authUser?.phoneNumber === phone;
  if (!emailProven(authUser, want) && !phoneProven) return "unconfirmed";
  const foreignPhone = Boolean(authUser?.phoneNumber) && authUser.phoneNumber !== phone;
  const foreignProvider = providers.some((p) => {
    if (p.providerId === "password") return false;
    if (p.providerId === "phone") return p.phoneNumber !== phone;
    return !(EMAIL_PROVING_PROVIDERS.includes(p.providerId) && lowerTrim(p.email) === want);
  });
  return foreignPhone || foreignProvider ? "other_logins" : null;
}

function existingLoginError(problem, email) {
  if (problem === "other_logins") {
    return new HttpsError(
      "failed-precondition",
      `The existing login for ${email} also signs in with a phone number or another account that wasn't entered here, so it can't be given access automatically. Enter the phone number they sign in with, or ask a platform admin to check that login.`
    );
  }
  return new HttpsError(
    "failed-precondition",
    `${email} already has a login that hasn't been confirmed, so it can't be given access yet. Ask them to open the login page, choose "Forgot password" and set a password from the emailed link (that confirms the address), then try again.`
  );
}

/** The Auth account for uid, or null when there is none (e.g. a placeholder profile nobody can sign in to). */
async function loadAuthUser(uid) {
  try {
    return await admin.auth().getUser(uid);
  } catch (err) {
    if (err?.code === "auth/user-not-found") return null;
    throw err;
  }
}

/** Is `email` the VERIFIED address of the Auth user behind uid? (false when there is none, or on lookup errors) */
async function loginHasVerifiedEmail(uid, authUser, email) {
  let login = authUser && authUser.uid === uid ? authUser : null;
  if (!login) {
    try {
      login = await loadAuthUser(uid);
    } catch {
      return false;
    }
  }
  return Boolean(login) && login.emailVerified === true && lowerTrim(login.email) === lowerTrim(email);
}

/**
 * Throws unless the existing login behind uid may be given access (see existingLoginProblem). Only called for people
 * who are not already part of the agency: an existing member's profile was put there by an admin or an invite link.
 */
async function assertExistingLoginMayJoin(uid, authUser, { email, phone }) {
  const login = authUser && authUser.uid === uid ? authUser : await loadAuthUser(uid);
  if (!login) return; // placeholder profile: no one can sign in as it until a verified sign-in claims it
  const problem = existingLoginProblem(login, { email, phone });
  if (problem) throw existingLoginError(problem, email);
}

/**
 * Is this sign-in a member-portal login (growth/memberships.js)? Those are customers: the server may have mailed their
 * first sign-in link, so they never claim a staff profile, an invite or a sub-account by e-mail / phone.
 *   - claim portal_login (set when memberships CREATES the Auth user, never removed), on the token or the Auth record
 *   - `deep` (sign-ins without a profile): also a current member_of claim or any Member bound to the uid (members
 *     created before portal_login existed, whose membership may since have been revoked)
 * Lookup errors count as "not a portal login": the claim paths below have their own checks.
 */
async function isPortalLogin(auth, { deep = false } = {}) {
  if (auth?.token?.portal_login === true) return true;
  if (deep && Array.isArray(auth?.token?.member_of) && auth.token.member_of.length) return true;
  try {
    const claims = (await admin.auth().getUser(auth.uid))?.customClaims || {};
    if (claims.portal_login === true) return true;
    if (deep && Array.isArray(claims.member_of) && claims.member_of.length) return true;
  } catch { /* no record */ }
  if (!deep) return false;
  try {
    return !(await db.collection("Member").where("uid", "==", auth.uid).limit(1).get()).empty;
  } catch {
    return false;
  }
}

/**
 * May a sign-in take over the profile stored under docId (invite placeholders)? Only when no live Auth user owns
 * that id: a profile that belongs to a login (a phone-only account, a phone_* uid, a teammate) is never moved to
 * another uid. Fails closed on lookup errors.
 */
async function profileIsUnowned(docId) {
  try {
    await admin.auth().getUser(docId);
    return false;
  } catch (err) {
    return err?.code === "auth/user-not-found";
  }
}

/** The name on account emails of people who belong to no agency. */
const PLATFORM_NAME = "Nirantar CRM";

const identityInUseError = (what) => new HttpsError(
  "failed-precondition",
  `This ${what} already belongs to another login. Sign in the way you signed in before, or ask your administrator to add this login.`,
  { reason: "identity_in_use" },
);

/**
 * There is currently no invite system - anyone who signed in with Google
 * or an existing email/password account got a Firestore Users doc with a
 * default role and, because every other collection's rule only checked
 * "is someone logged in", instant full access to every contact, deal,
 * payment, and sub-account in the app. This file is the replacement:
 * new sign-ins start out unapproved (status: "pending") and get no data
 * access until someone with authority approves them. See firestore.rules -
 * Users is now Cloud-Functions-only for writes.
 *
 * Role model (5 tiers, USER + ROLE + SCOPE - see PROJECT permission spec):
 *   platform_admin    - agency_id: null, no scope restriction
 *   agency_owner      - agency_id: <their agency>, full control of it
 *   sub_account_admin - agency_id + assigned_subaccounts
 *   staff             - agency_id + assigned_subaccounts, permission-based
 *   viewer            - agency_id + assigned_subaccounts, read-only
 */

async function getUserDoc(uid) {
  const snap = await db.collection("Users").doc(uid).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function countActivePlatformAdmins() {
  const snap = await db
    .collection("Users")
    .where("status", "==", "active")
    .where("role", "==", ROLES.PLATFORM_ADMIN)
    .get();
  return snap.size;
}

async function countActiveAgencyOwners(agencyId) {
  const snap = await db
    .collection("Users")
    .where("status", "==", "active")
    .where("role", "==", ROLES.AGENCY_OWNER)
    .where("agency_id", "==", agencyId)
    .get();
  return snap.size;
}

/**
 * Called once, by whoever signs in first. If no active platform admin
 * exists yet, promotes the caller to platform_admin/active and creates a
 * default agency so any pre-existing sub-accounts have a home. Safe to
 * leave deployed: it's a no-op (throws) the moment a first platform admin
 * exists, so it can't be used to mint a second unauthorized superuser.
 */
const bootstrapFirstAdmin = onCall(async (request) => {
  const auth = requireAuth(request);
  const existingAdmins = await countActivePlatformAdmins();
  if (existingAdmins > 0) {
    throw new HttpsError(
      "already-exists",
      "A platform admin is already set up for this app. Ask them to approve your account from the Team page."
    );
  }

  const existing = await getUserDoc(auth.uid);
  const data = {
    email: auth.token.email || existing?.email || null,
    display_name: existing?.display_name || auth.token.name || null,
    photo_url: existing?.photo_url || auth.token.picture || null,
    status: "active",
    role: ROLES.PLATFORM_ADMIN,
    agency_id: null,
    assigned_subaccounts: existing?.assigned_subaccounts || [],
    permissions: {},
    updated_at: new Date().toISOString(),
    ...(existing ? {} : { created_at: new Date().toISOString() }),
  };
  const bootstrapRef = db.collection("System").doc("bootstrap");
  await db.runTransaction(async (transaction) => {
    const [lockSnap, adminsSnap] = await Promise.all([
      transaction.get(bootstrapRef),
      transaction.get(
        db.collection("Users")
          .where("status", "==", "active")
          .where("role", "==", ROLES.PLATFORM_ADMIN)
      ),
    ]);
    if (lockSnap.exists || !adminsSnap.empty) {
      throw new HttpsError(
        "already-exists",
        "A platform admin is already set up for this app. Ask them to approve your account from the Team page."
      );
    }
    transaction.set(bootstrapRef, {
      uid: auth.uid,
      created_at: data.created_at || data.updated_at,
    });
    transaction.set(db.collection("Users").doc(auth.uid), data, { merge: true });
  });

  // Bootstrap a default agency so legacy/first-run sub-accounts have an
  // owner. Idempotent: only runs if no agency exists yet.
  const agencySnap = await db.collection("Agency").limit(1).get();
  if (agencySnap.empty) {
    const now = new Date().toISOString();
    const agencyRef = await db.collection("Agency").add({
      name: "Primary Agency",
      owner_email: data.email,
      status: "active",
      created_at: now,
      updated_at: now,
    });
    // Backfill agency_id on any pre-existing sub-accounts so they remain
    // reachable under the new agency-scoped model.
    const legacySubAccounts = await db.collection("SubAccount").get();
    const batch = db.batch();
    let touched = 0;
    legacySubAccounts.docs.forEach((docSnap) => {
      if (!docSnap.data().agency_id) {
        batch.set(docSnap.ref, { agency_id: agencyRef.id }, { merge: true });
        touched += 1;
      }
    });
    if (touched > 0) await batch.commit();
  }

  return { status: "active", role: ROLES.PLATFORM_ADMIN, agency_id: null };
});

/**
 * Called on every sign-in. Creates the user's profile doc on first sight,
 * or refreshes safe display fields (name/photo/email) on return visits.
 * New self-service sign-ups receive an isolated active agency. Invited users
 * keep their administrator-assigned role and scope.
 */
const ensureUserProfile = onCall(async (request) => {
  const auth = requireAuth(request);
  const now = new Date().toISOString();
  let existing = await getUserDoc(auth.uid);

  // Membership-portal members (custom claims member_of / portal_login, see growth/memberships.js) are customers, not
  // staff: never create a team profile (or an agency) for them, and never let them claim one (see below).
  if (!existing && ((Array.isArray(auth.token?.member_of) && auth.token.member_of.length > 0) || auth.token?.portal_login === true)) {
    return { member: true };
  }
  // Website chat visitors sign in with a chat-only token (claim chat_session, see conversations/liveChat.js). They
  // are never team members: refuse instead of creating a profile or an agency for them.
  if (auth.token?.chat_session || String(auth.uid || "").startsWith("chat_")) {
    throw new HttpsError("permission-denied", "This sign-in is for website chat only.");
  }

  // Platform Settings: maintenance mode keeps everyone except platform admins out.
  const platformConfig = await getPlatformConfig(db);
  const enforcePlatform = (opts) => {
    const decision = platformAccessDecision(platformConfig, opts);
    if (!decision.allowed) throw new HttpsError(decision.code, decision.message);
  };
  enforcePlatform({ profile: existing });

  // If no user doc exists by auth.uid, check if they were pre-invited by email or phone.
  // CRITICAL SECURITY:
  //  - e-mail matches (invite placeholders, legacy User invites, a sub-account's owner_email) need a token whose
  //    email_verified is true - an unverified password account with Alice's address must not get her role;
  //  - a profile is only moved to this uid when no live Auth user owns its id (a teammate's / phone-only account's
  //    profile that merely carries the address or phone is never taken over);
  //  - member-portal logins (isPortalLogin) never claim anything: their first sign-in link may have been read by a
  //    tenant.
  if (!existing) {
    if (await isPortalLogin(auth, { deep: true })) return { member: true };
    const isEmailVerified = auth.token.email_verified === true;
    const userEmail = isEmailVerified && auth.token.email ? auth.token.email.toLowerCase().trim() : null;
    const userPhone = auth.token.phone_number || (auth.token.phone ? auth.token.phone.trim() : null);

    let invitedDoc = null;
    let oldDocId = null;

    if (userEmail) {
      const snap = await db.collection("Users").where("email", "==", userEmail).limit(1).get();
      if (!snap.empty) {
        if (!(await profileIsUnowned(snap.docs[0].id))) throw identityInUseError("email address");
        invitedDoc = snap.docs[0].data();
        oldDocId = snap.docs[0].id;
      }
    }
    if (!invitedDoc && userPhone) {
      const phoneMatch = await findUserDocByPhone(userPhone);
      if (phoneMatch) {
        if (!(await profileIsUnowned(phoneMatch.id))) throw identityInUseError("phone number");
        invitedDoc = phoneMatch.data;
        oldDocId = phoneMatch.id;
      }
    }

    // Check User collection fallback
    let fallbackInviteDoc = null;
    if (!invitedDoc && userEmail) {
      const uSnap = await db.collection("User").where("email", "==", userEmail).limit(1).get();
      if (!uSnap.empty) fallbackInviteDoc = uSnap.docs[0].data();
    }

    if (invitedDoc) {
      const cleanPhone = userPhone
        ? (normalizePhoneNumber(userPhone) || userPhone.replace(/\s+/g, ""))
        : (invitedDoc.phone_number ? (normalizePhoneNumber(invitedDoc.phone_number) || invitedDoc.phone_number) : (invitedDoc.phone || null));

      const data = {
        ...invitedDoc,
        email: userEmail || invitedDoc.email || null,
        display_name: auth.token.name || invitedDoc.display_name || null,
        photo_url: auth.token.picture || invitedDoc.photo_url || null,
        phone_number: cleanPhone,
        phone: cleanPhone,
        // An invite placeholder becomes active on first sign-in, but a suspended/removed person stays that way.
        status: ["suspended", "removed", "disabled", "rejected", "deleted"].includes(invitedDoc.status) ? invitedDoc.status : "active",
        role: invitedDoc.role || ROLES.STAFF,
        agency_id: invitedDoc.agency_id || null,
        assigned_subaccounts: Array.isArray(invitedDoc.assigned_subaccounts) ? invitedDoc.assigned_subaccounts : [],
        permissions: invitedDoc.permissions || {},
        onboarding_completed: true,
        updated_at: now,
      };

      await db.collection("Users").doc(auth.uid).set(data);
      if (oldDocId && oldDocId !== auth.uid) {
        await db.collection("Users").doc(oldDocId).delete().catch(() => {});
      }
      return _profileResponse(data);
    }

    if (fallbackInviteDoc) {
      const data = {
        email: userEmail,
        display_name: auth.token.name || null,
        photo_url: auth.token.picture || null,
        phone_number: userPhone || null,
        status: "active",
        role: fallbackInviteDoc.role || ROLES.STAFF,
        agency_id: fallbackInviteDoc.agency_id || null,
        assigned_subaccounts: fallbackInviteDoc.account_id ? [fallbackInviteDoc.account_id] : [],
        permissions: {},
        onboarding_completed: true,
        created_at: now,
        updated_at: now,
      };
      await db.collection("Users").doc(auth.uid).set(data);
      return _profileResponse(data);
    }

    // Check if sub-account was created with this email as owner
    if (!invitedDoc && !fallbackInviteDoc && userEmail) {
      try {
        let subDoc = null;
        // Only the owner e-mail the agency assigned counts - never the sub-account's business e-mail,
        // and never a sub-account that already has a different owner.
        const subSnap = await db.collection("SubAccount").where("owner_email", "==", userEmail).limit(5).get();
        subDoc = subSnap.docs.find((d) => !d.data().owner_uid) || null;
        if (subDoc) {
          const subData = subDoc.data() || {};
          const data = {
            email: userEmail,
            display_name: auth.token.name || userEmail.split("@")[0],
            photo_url: auth.token.picture || null,
            phone_number: userPhone || subData.phone || subData.phone_number || null,
            phone: userPhone || subData.phone || subData.phone_number || null,
            status: "active",
            role: ROLES.SUB_ACCOUNT_ADMIN,
            agency_id: subData.agency_id || null,
            assigned_subaccounts: [subDoc.id],
            subaccount_access: { [subDoc.id]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: now } },
            permissions: {},
            onboarding_completed: true,
            created_at: now,
            updated_at: now,
          };
          await db.collection("Users").doc(auth.uid).set(data);
          await db.collection("SubAccount").doc(subDoc.id).set({ owner_uid: auth.uid, owner_email: userEmail }, { merge: true });
          return _profileResponse(data);
        }
      } catch (subErr) {
        console.warn("Could not link sub-account owner in ensureUserProfile:", subErr.message);
      }
    }

    // Brand-new user who signed up from an invite link: they join the inviting agency (the link's
    // accept step then adds the sub-account and their role there). Before, sign-up first created a
    // throw-away agency for them, which they kept if accepting failed.
    const inviteToken = typeof request.data?.inviteToken === "string" ? request.data.inviteToken.trim() : "";
    if (inviteToken) {
      const invSnap = await db.collection("SubAccountInvitations").where("token", "==", inviteToken).limit(1).get();
      const inv = invSnap.empty ? null : invSnap.docs[0].data();
      const usable = inv && inv.status === "active" && inv.agency_id
        && !(inv.max_uses > 0 && inv.used_count >= inv.max_uses)
        && !(inv.expires_at && Date.now() > Date.parse(inv.expires_at))
        // A link restricted to one address only lets that (verified) address join.
        && (!inv.restrict_email || (isEmailVerified && userEmail === inv.restrict_email));
      if (usable) {
        const joinData = {
          email: auth.token.email || null,
          display_name: auth.token.name || null,
          photo_url: auth.token.picture || null,
          status: "active",
          role: ROLES.STAFF, // their role in the sub-account comes from the invite (subaccount_access)
          agency_id: inv.agency_id,
          assigned_subaccounts: [],
          permissions: {},
          onboarding_completed: true,
          created_at: now,
          updated_at: now,
        };
        // Create-only: the invite page accepts the link in parallel, and whichever lands first wins.
        // A plain set() here used to wipe the sub-account the accept call had just added.
        const userRef = db.collection("Users").doc(auth.uid);
        const stored = await db.runTransaction(async (tx) => {
          const snap = await tx.get(userRef);
          if (snap.exists) return snap.data();
          tx.set(userRef, joinData);
          return joinData;
        });
        return _profileResponse(stored);
      }
    }

    // Brand-new user: create an isolated agency and assign ownership. The
    // transaction prevents two concurrent first sign-ins from sharing state.
    // Platform Settings can close self sign-up (invited people above are still let in).
    enforcePlatform({ profile: null, creatingAgency: true });
    const displayName = auth.token.name || auth.token.email || "New Agency";
    const agencyRef = db.collection("Agency").doc();
    // Affiliate attribution: /signup?ref=<code> -> the referring agency.
    const referral = await resolveReferralCode(db, request.data?.ref, { excludeAgencyId: agencyRef.id });
    const data = {
      email: auth.token.email || null,
      display_name: auth.token.name || null,
      photo_url: auth.token.picture || null,
      status: "active",
      role: ROLES.AGENCY_OWNER,
      agency_id: agencyRef.id,
      assigned_subaccounts: [],
      permissions: {},
      onboarding_completed: false,
      created_at: now,
      updated_at: now,
    };

    await db.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(db.collection("Users").doc(auth.uid));
      if (userSnap.exists) return;
      transaction.set(agencyRef, {
        name: `${displayName}'s Agency`,
        owner_email: data.email,
        status: "active",
        ...(referral ? { referred_by_agency_id: referral.agencyId, referred_by_code: referral.code } : {}),
        created_at: now,
        updated_at: now,
      });
      transaction.set(db.collection("Users").doc(auth.uid), data);
    });
    const persisted = await getUserDoc(auth.uid);
    return _profileResponse(persisted || data);
  }

  // If user profile doc exists:
  // CRITICAL: NEVER create an Agency for staff, viewers, sub-account admins, or platform admins!
  const isStaffRole = [ROLES.STAFF, ROLES.VIEWER, ROLES.SUB_ACCOUNT_ADMIN].includes(existing.role);
  const hasAssignedSubaccounts = Array.isArray(existing.assigned_subaccounts) && existing.assigned_subaccounts.length > 0;
  // A suspended / removed person never gets a fresh agency (or "active" back) by signing in again.
  const isBlocked = BLOCKED_STATUSES.includes(existing.status);

  if (!isBlocked && !existing.agency_id && existing.role !== ROLES.PLATFORM_ADMIN && !isStaffRole && !hasAssignedSubaccounts) {
    enforcePlatform({ profile: existing, creatingAgency: true });
    const displayName = auth.token.name || existing.display_name || auth.token.email || existing.email || "New Agency";
    const referral = await resolveReferralCode(db, request.data?.ref);
    const agencyRef = await db.collection("Agency").add({
      name: `${displayName}'s Agency`,
      owner_email: auth.token.email || existing.email || null,
      status: "active",
      ...(referral ? { referred_by_agency_id: referral.agencyId, referred_by_code: referral.code } : {}),
      created_at: now,
      updated_at: now,
    });
    const updatedData = {
      ...existing,
      email: auth.token.email || existing.email || null,
      display_name: auth.token.name || existing.display_name || null,
      photo_url: auth.token.picture || existing.photo_url || null,
      status: "active",
      role: existing.role && existing.role !== ROLES.AGENCY_OWNER ? existing.role : ROLES.AGENCY_OWNER,
      agency_id: agencyRef.id,
      updated_at: now,
    };
    await db.collection("Users").doc(auth.uid).set(updatedData, { merge: true });
    return _profileResponse(updatedData);
  }

  const updatePayload = {
    updated_at: now,
  };
  const isTokenEmailVerified = auth.token.email_verified === true;
  if (auth.token.email && isTokenEmailVerified && !existing.email) updatePayload.email = auth.token.email;
  // A confirmed change of the sign-in address (authEmail change_email): the profile follows it.
  const previousEmail = existing.pending_email && isTokenEmailVerified && lowerTrim(existing.pending_email) === lowerTrim(auth.token.email)
    && lowerTrim(existing.email) !== lowerTrim(auth.token.email) ? existing.email : null;
  if (previousEmail) Object.assign(updatePayload, { email: lowerTrim(auth.token.email), pending_email: null });
  if (auth.token.name && !existing.display_name) updatePayload.display_name = auth.token.name;
  if (auth.token.picture && !existing.photo_url) updatePayload.photo_url = auth.token.picture;

  // Self-heal sub-account owner assignment: a sub-account stamped with this user's uid as owner,
  // or one whose agency-assigned owner_email is this user's VERIFIED sign-in e-mail and that has
  // no owner yet, must be in assigned_subaccounts. Same agency only (any agency for someone without one);
  // never for a member-portal login (see isPortalLogin).
  const syncEmail = isTokenEmailVerifiedForHeal(auth) ? String(auth.token.email || "").toLowerCase().trim() : "";
  const ownedSubAccountIds = new Set(Array.isArray(existing.assigned_subaccounts) ? existing.assigned_subaccounts : []);
  const sameAgencyAsUser = (d) => !existing.agency_id || existing.role === ROLES.PLATFORM_ADMIN || d.data().agency_id === existing.agency_id;
  try {
    const ownerUidSnaps = await db.collection("SubAccount").where("owner_uid", "==", auth.uid).get();
    for (const d of ownerUidSnaps.docs) if (sameAgencyAsUser(d)) ownedSubAccountIds.add(d.id);
    if (syncEmail) {
      const ownerEmailSnaps = await db.collection("SubAccount").where("owner_email", "==", syncEmail).get();
      const unowned = ownerEmailSnaps.docs.filter((d) => !d.data().owner_uid && sameAgencyAsUser(d));
      if (unowned.length && !(await isPortalLogin(auth))) {
        for (const d of unowned) {
          ownedSubAccountIds.add(d.id);
          await d.ref.set({ owner_uid: auth.uid }, { merge: true }).catch(() => {});
        }
      }
    }
  } catch (healErr) {
    console.warn("Could not query owned sub-accounts in ensureUserProfile:", healErr.message);
  }

  const syncedAssigned = Array.from(ownedSubAccountIds);
  const currentAssignedList = Array.isArray(existing.assigned_subaccounts) ? existing.assigned_subaccounts : [];
  if (syncedAssigned.length > currentAssignedList.length || !syncedAssigned.every((id) => currentAssignedList.includes(id))) {
    updatePayload.assigned_subaccounts = syncedAssigned;
    existing.assigned_subaccounts = syncedAssigned;
  }

  // NOTE: staff / viewer are never auto-assigned to arbitrary sub-accounts.
  // Access comes only from an explicit assignment by an admin, or being the owner.

  // Self-heal: an owner whose agency_id points at an Agency document that was
  // never actually created (older client-side provisioning swallowed the
  // permission error) gets the document created under that same id.
  if (existing.agency_id && existing.role === ROLES.AGENCY_OWNER) {
    try {
      const agRef = db.collection("Agency").doc(existing.agency_id);
      const agSnap = await agRef.get();
      if (!agSnap.exists) {
        await agRef.set({
          name: `${existing.display_name || auth.token.name || existing.email || "My"}'s Agency`,
          owner_email: existing.email || auth.token.email || null,
          status: "active",
          created_at: now,
          updated_at: now,
        });
      }
    } catch (healErr) {
      console.warn("Could not verify/create Agency doc:", healErr.message);
    }
  }

  if (Object.keys(updatePayload).length > 1) {
    await db.collection("Users").doc(auth.uid).set(updatePayload, { merge: true });
  }
  if (previousEmail) await require("./authEmail").sendSecurityNotice({ uid: auth.uid, to: previousEmail, event: "email_changed", newEmail: updatePayload.email });
  // Audit log: "Signed In", once per sign-in (the token's auth_time), for active team members.
  if (existing.status === "active" && auth.token?.auth_time) {
    await require("./audit/events").signedIn({ uid: auth.uid, profile: { ...existing, ...updatePayload }, authTime: auth.token.auth_time, provider: auth.token.firebase?.sign_in_provider || null, request });
  }
  return _profileResponse({ ...existing, ...updatePayload });
});

/** The token's e-mail counts for owner_email matching only when Firebase says it is verified. */
function isTokenEmailVerifiedForHeal(auth) {
  return Boolean(auth.token?.email && auth.token.email_verified === true);
}

function _profileResponse(data) {
  return {
    email: data.email || null,
    display_name: data.display_name || null,
    phone_number: data.phone_number || null,
    first_name: data.first_name || null,
    last_name: data.last_name || null,
    photo_url: data.photo_url || null,
    status: data.status || "active",
    role: data.role || ROLES.AGENCY_OWNER,
    agency_id: data.agency_id || null,
    assigned_subaccounts: Array.isArray(data.assigned_subaccounts) ? data.assigned_subaccounts : [],
    subaccount_access: data.subaccount_access || {},
    permissions: data.permissions || {},
    must_change_password: Boolean(data.must_change_password),
  };
}

/** The Firebase Auth records of these uids (100 per lookup), by uid. Missing logins are left out; never throws. */
async function loginsByUid(uids) {
  const out = new Map();
  for (let i = 0; i < uids.length; i += 100) {
    try {
      const { users } = await admin.auth().getUsers(uids.slice(i, i + 100).map((uid) => ({ uid })));
      for (const u of users) out.set(u.uid, u);
    } catch (err) {
      console.warn("[listUsers] logins not read:", err?.code || err?.message);
    }
  }
  return out;
}

/**
 * Lists users the caller is allowed to manage:
 *  - platform_admin: everyone, across every agency.
 *  - agency_owner: everyone within their own agency (plus themselves).
 */
async function _listUsers(caller) {
  let query = db.collection("Users");
  if (!isPlatformAdmin(caller.profile)) {
    query = query.where("agency_id", "==", caller.profile.agency_id || "__none__");
  }
  const snap = await query.get();
  const logins = await loginsByUid(snap.docs.map((d) => d.id));
  const users = snap.docs.map((d) => {
    const data = d.data() || {};
    // Read-only for admins: can this person reset their password with a code (a proven email or phone)? Flags only,
    // nothing beyond what the profile already shows; null when the login could not be read.
    const login = logins.get(d.id);
    const status = login ? contactStatus(login, data) : null;
    return {
      id: d.id,
      ...data,
      assigned_subaccounts: Array.isArray(data.assigned_subaccounts) ? data.assigned_subaccounts : [],
      permissions: data.permissions || {},
      contact_verification: status
        ? { email: status.emailVerified, phone: status.phoneVerified, has_email: Boolean(status.email), has_phone: Boolean(status.phone) }
        : null,
    };
  });
  users.sort((a, b) => {
    const aTime = a.created_at || a.updated_at || "";
    const bTime = b.created_at || b.updated_at || "";
    return bTime.localeCompare(aTime);
  });
  return users;
}

const listUsers = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  if (!isPlatformAdmin(caller.profile) && !isAgencyOwner(caller.profile)) {
    throw new HttpsError("permission-denied", "This action requires a platform admin or agency owner.");
  }
  return { users: await _listUsers(caller) };
});

/**
 * Throws unless every id is an existing sub-account belonging to agencyId.
 * (Used whenever a caller supplies sub-account ids to grant to a user.)
 */
async function assertSubAccountsInAgency(subAccountIds, agencyId) {
  if (!Array.isArray(subAccountIds) || subAccountIds.length === 0) return;
  if (!agencyId) {
    throw new HttpsError("invalid-argument", "An agency is required before sub-accounts can be assigned.");
  }
  const unique = Array.from(new Set(subAccountIds));
  const snaps = await Promise.all(unique.map((id) => db.collection("SubAccount").doc(id).get()));
  for (let i = 0; i < snaps.length; i += 1) {
    if (!snaps[i].exists || snaps[i].data().agency_id !== agencyId) {
      throw new HttpsError("permission-denied", `Sub-account ${unique[i]} does not belong to this agency.`);
    }
  }
}

/**
 * Loads a staff member the caller (from requireSubAccountAdmin, so caller.subAccount is set) is allowed to manage
 * inside sub-account accId: assigned to the sub-account, never a platform admin, and never the owner of THIS
 * sub-account's agency (unless the caller is that agency's owner or a platform admin).
 * A member from another agency (an agency owner there included) is managed here like anyone else, but only their
 * entry for this sub-account: isCrossAgencyMember tells updateSubAccountStaff to leave their profile alone.
 */
async function loadManageableStaff(caller, accId, targetUid) {
  const target = await getUserDoc(targetUid);
  if (!target) throw new HttpsError("not-found", "Staff member not found.");
  // Platform admins are global platform superusers
  if (isPlatformAdmin(target)) {
    throw new HttpsError("permission-denied", "Platform admins cannot be changed from here.");
  }
  if (!assignedSubaccountsOf(target).includes(accId) && !target.subaccount_access?.[accId]) {
    throw new HttpsError("permission-denied", "That user is not assigned to this sub-account.");
  }
  // The owner of this sub-account's agency is managed from the agency Team page, never by a sub-account admin.
  if (isAgencyOwner(target) && !isCrossAgencyMember(caller, target) && !isPlatformAdmin(caller.profile)
    && !(isAgencyOwner(caller.profile) && caller.profile.agency_id === target.agency_id)) {
    throw new HttpsError("permission-denied", "Agency owners can only be changed from the agency Team page.");
  }
  return target;
}

/** Someone whose own agency is not this sub-account's (they joined it through an invite). */
function isCrossAgencyMember(caller, target) {
  const subAgencyId = caller.subAccount?.agency_id || null;
  return Boolean(subAgencyId && target.agency_id && target.agency_id !== subAgencyId);
}

const VALID_STATUSES = ["pending", "active", "suspended"];

/**
 * Platform admin or agency owner: approve a pending user, suspend
 * someone, change role, assign an agency, or assign/unassign
 * sub-accounts + granular permissions. Scope rules:
 *  - platform_admin can manage anyone, including granting/removing
 *    platform_admin and moving a user between agencies.
 *  - agency_owner can only manage users already in (or being newly
 *    invited into) their own agency, and cannot grant platform_admin
 *    or agency_owner-of-a-different-agency.
 */
const setUserStatus = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const callerIsPlatformAdmin = isPlatformAdmin(caller.profile);
  const callerIsAgencyOwner = isAgencyOwner(caller.profile);
  if (!callerIsPlatformAdmin && !callerIsAgencyOwner) {
    throw new HttpsError("permission-denied", "This action requires a platform admin or agency owner.");
  }

  const uid = requireString(request.data?.uid, "uid");
  const { status, role, agency_id, assigned_subaccounts, permissions } = request.data || {};
  // scoped_role: the role is held IN the listed sub-accounts of `agency_id` (Users > Change role asks which). Roles the
  // person holds in OTHER agencies' sub-accounts are kept (one person, several roles).
  const scopedRole = request.data?.scoped_role === true;
  const SCOPED_ROLES = [ROLES.SUB_ACCOUNT_ADMIN, ROLES.STAFF, ROLES.VIEWER];
  if (scopedRole) {
    if (!SCOPED_ROLES.includes(role)) throw new HttpsError("invalid-argument", "A per-sub-account role must be Sub-Account Admin, Staff or Viewer.");
    if (!agency_id) throw new HttpsError("invalid-argument", "Choose the agency.");
    if (!Array.isArray(assigned_subaccounts) || assigned_subaccounts.length === 0) {
      throw new HttpsError("invalid-argument", "Choose at least one sub-account for this role.");
    }
  }

  if (status !== undefined && !VALID_STATUSES.includes(status)) {
    throw new HttpsError("invalid-argument", `status must be one of: ${VALID_STATUSES.join(", ")}`);
  }
  if (role !== undefined && !VALID_ROLES.includes(role)) {
    throw new HttpsError("invalid-argument", `role must be one of: ${VALID_ROLES.join(", ")}`);
  }
  if (agency_id !== undefined && agency_id !== null && typeof agency_id !== "string") {
    throw new HttpsError("invalid-argument", "agency_id must be a string or null.");
  }
  if (assigned_subaccounts !== undefined) {
    if (!Array.isArray(assigned_subaccounts) || assigned_subaccounts.some((id) => typeof id !== "string")) {
      throw new HttpsError("invalid-argument", "assigned_subaccounts must be an array of subaccount ID strings.");
    }
  }
  if (permissions !== undefined && (typeof permissions !== "object" || Array.isArray(permissions))) {
    throw new HttpsError("invalid-argument", "permissions must be an object.");
  }

  const target = await getUserDoc(uid);
  if (!target) throw new HttpsError("not-found", "User not found.");

  // ---- Scope enforcement for agency_owner callers ----
  if (!callerIsPlatformAdmin) {
    const targetCurrentAgency = target.agency_id || null;
    const targetNextAgency = agency_id !== undefined ? agency_id : targetCurrentAgency;
    // A pending user with no agency can only be claimed by an agency that invited them (they carry its agency_id).
    const isNewInvite = false;

    if (!isNewInvite && targetCurrentAgency !== caller.profile.agency_id) {
      throw new HttpsError("permission-denied", "You can only manage users in your own agency.");
    }
    if (targetNextAgency !== caller.profile.agency_id) {
      throw new HttpsError("permission-denied", "You cannot move a user out of your own agency.");
    }
    if (role !== undefined && [ROLES.PLATFORM_ADMIN, ROLES.AGENCY_OWNER].includes(role)) {
      throw new HttpsError(
        "permission-denied",
        "Agency owners cannot grant platform admin or agency owner access. Ask a platform admin."
      );
    }
    if (target.role === ROLES.PLATFORM_ADMIN) {
      throw new HttpsError("permission-denied", "Agency owners cannot modify a platform admin.");
    }
  }

  // Assigned sub-accounts must exist and belong to the agency the user will be
  // in. Without this an agency owner could grant a user access to another
  // agency's sub-accounts by passing their ids.
  if (assigned_subaccounts !== undefined && assigned_subaccounts.length > 0) {
    const nextRole = role !== undefined ? role : target.role;
    const nextAgency = role === ROLES.PLATFORM_ADMIN ? null : agency_id !== undefined ? agency_id : target.agency_id || null;
    if (nextRole !== ROLES.PLATFORM_ADMIN) {
      await assertSubAccountsInAgency(assigned_subaccounts, nextAgency);
    }
  }

  // Prevent removing the last active platform admin.
  const targetLosingPlatformAdmin =
    target.role === ROLES.PLATFORM_ADMIN &&
    target.status === "active" &&
    ((role !== undefined && role !== ROLES.PLATFORM_ADMIN) || (status !== undefined && status !== "active"));
  if (targetLosingPlatformAdmin) {
    const activeAdmins = await countActivePlatformAdmins();
    if (activeAdmins <= 1) {
      throw new HttpsError(
        "failed-precondition",
        "Can't remove the last active platform admin. Promote another user first."
      );
    }
  }

  // Prevent removing the last active agency owner of an agency (agency
  // would otherwise become unmanageable except by a platform admin).
  const targetLosingAgencyOwner =
    target.role === ROLES.AGENCY_OWNER &&
    target.status === "active" &&
    target.agency_id &&
    ((role !== undefined && role !== ROLES.AGENCY_OWNER) || (status !== undefined && status !== "active"));
  if (targetLosingAgencyOwner) {
    const activeOwners = await countActiveAgencyOwners(target.agency_id);
    if (activeOwners <= 1 && !callerIsPlatformAdmin) {
      throw new HttpsError(
        "failed-precondition",
        "Can't remove the last active owner of this agency. Promote another owner first, or ask a platform admin."
      );
    }
  }

  const { FieldValue } = require("firebase-admin/firestore");
  const clears = {};
  const patch = { updated_at: new Date().toISOString() };
  if (status !== undefined) patch.status = status;
  if (role !== undefined) patch.role = role;
  if (agency_id !== undefined) patch.agency_id = agency_id;
  if (role === ROLES.PLATFORM_ADMIN) patch.agency_id = null;
  if (assigned_subaccounts !== undefined) patch.assigned_subaccounts = assigned_subaccounts;
  if (scopedRole) {
    // This agency's sub-accounts: exactly the chosen ones, each with the role (permissions they had there are kept).
    // Other agencies' sub-accounts: untouched.
    const now = new Date().toISOString();
    const before = target.subaccount_access || {};
    const currentIds = Array.from(new Set([...(Array.isArray(target.assigned_subaccounts) ? target.assigned_subaccounts : []), ...Object.keys(before)]));
    const subs = await Promise.all(currentIds.map((id) => loadSubAccount(id).catch(() => null)));
    const elsewhere = currentIds.filter((id, i) => subs[i]?.agency_id && subs[i].agency_id !== agency_id);
    const access = Object.fromEntries(Object.entries(before).filter(([id]) => elsewhere.includes(id)));
    for (const id of assigned_subaccounts) access[id] = { ...(before[id] || {}), role, assigned_at: before[id]?.assigned_at || now };
    patch.assigned_subaccounts = Array.from(new Set([...elsewhere, ...assigned_subaccounts]));
    clears.subaccount_access = access; // update() replaces the whole map (a merge would keep the dropped entries)
  }
  if (permissions !== undefined) patch.permissions = permissions;

  // Limits left over from an earlier staff / viewer role must not follow someone who becomes an admin: the rules and
  // some server checks read a per-sub-account role, the permissions or "only assigned data" before the new role.
  if (role === ROLES.PLATFORM_ADMIN) {
    delete patch.permissions;
    for (const field of ["subaccount_access", "permissions", "restrict_assigned_data"]) {
      if (target[field] !== undefined) clears[field] = FieldValue.delete();
    }
  } else if (role === ROLES.AGENCY_OWNER) {
    // Only their own agency's sub-accounts: an entry for another agency's sub-account is a membership they keep.
    const ownAgency = patch.agency_id !== undefined ? patch.agency_id : target.agency_id || null;
    const ids = Object.keys(target.subaccount_access || {});
    const subs = ownAgency && ids.length ? await Promise.all(ids.map((id) => loadSubAccount(id))) : [];
    subs.forEach((sub, i) => {
      if (sub?.agency_id === ownAgency) clears[`subaccount_access.${ids[i]}`] = FieldValue.delete();
    });
  }

  const userRef = db.collection("Users").doc(uid);
  if (Object.keys(clears).length) {
    // update() with field paths really removes entries (a merge set deep-merges maps); one batch keeps it atomic.
    const batch = db.batch();
    batch.set(userRef, patch, { merge: true });
    batch.update(userRef, clears);
    await batch.commit();
  } else {
    await userRef.set(patch, { merge: true });
  }

  const changes = [];
  if (status !== undefined && status !== target.status) changes.push(`status ${target.status || "none"} -> ${status}`);
  if (role !== undefined && role !== target.role) changes.push(`role ${target.role || "none"} -> ${role}`);
  if (assigned_subaccounts !== undefined) changes.push("sub-account assignments");
  if (permissions !== undefined) changes.push("permissions");
  await writeAudit({
    agencyId: patch.agency_id !== undefined ? patch.agency_id || target.agency_id : target.agency_id,
    actor: caller,
    action: role !== undefined && role !== target.role ? "team.role_changed" : "team.user_updated",
    targetType: "user",
    targetId: uid,
    summary: `Updated ${target.email || target.display_name || uid}: ${changes.join(", ") || "no changes"}`,
    metadata: { status: patch.status, role: patch.role, previous_role: target.role, previous_status: target.status },
  });

  return { success: true, uid, ...patch };
});

/**
 * Lists all staff members assigned to a specific sub-account (or owners of that sub-account's agency).
 * Callable by: platform_admin, agency_owner (of this agency), or sub_account_admin (assigned to accountId).
 */
const listSubAccountStaff = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  const caller = await requireSubAccountAdmin(request, accountId);
  const subAccount = await loadSubAccount(accountId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");

  const agencyId = subAccount.agency_id || null;
  const userDocsMap = new Map();

  // 1. All users explicitly assigned to this sub-account (invited staff, admins, etc.)
  try {
    const assignedSnap = await db.collection("Users").where("assigned_subaccounts", "array-contains", accountId).get();
    for (const d of assignedSnap.docs) {
      userDocsMap.set(d.id, d.data() || {});
    }
  } catch (err) {
    console.warn("Could not query assigned_subaccounts:", err.message);
  }
  // 1b. Members disabled here: suspending removes the sub-account from assigned_subaccounts, but they must stay
  //     listed (marked Disabled) so an admin can re-activate them.
  try {
    const suspendedSnap = await db.collection("Users").where(`subaccount_access.${accountId}.status`, "==", "suspended").get();
    for (const d of suspendedSnap.docs) {
      if (!userDocsMap.has(d.id)) userDocsMap.set(d.id, d.data() || {});
    }
  } catch (err) {
    console.warn("Could not query suspended members:", err.message);
  }

  // 2. Sub-Account Owner by UID or Email
  if (subAccount.owner_uid && !userDocsMap.has(subAccount.owner_uid)) {
    try {
      const snap = await db.collection("Users").doc(subAccount.owner_uid).get();
      if (snap.exists) userDocsMap.set(snap.id, snap.data() || {});
    } catch {}
  }
  const cleanOwnerEmail = (subAccount.owner_email || subAccount.email || "").toLowerCase().trim();
  if (cleanOwnerEmail) {
    try {
      const emailSnap = await db.collection("Users").where("email", "==", cleanOwnerEmail).get();
      for (const d of emailSnap.docs) {
        if (!userDocsMap.has(d.id)) userDocsMap.set(d.id, d.data() || {});
      }
    } catch {}
  }

  // 3. Agency Owners of this sub-account's agency
  if (agencyId) {
    try {
      const agencyOwnersSnap = await db.collection("Users")
        .where("agency_id", "==", agencyId)
        .where("role", "==", ROLES.AGENCY_OWNER)
        .get();
      for (const d of agencyOwnersSnap.docs) {
        if (!userDocsMap.has(d.id)) userDocsMap.set(d.id, d.data() || {});
      }
    } catch {}
  }

  // Each person's working hours come from their booking schedule (the same doc the booking engine reads).
  let scheduleSnaps = [];
  if (userDocsMap.size && typeof db.getAll === "function") {
    try { scheduleSnaps = await db.getAll(...[...userDocsMap.keys()].map((uid) => db.collection("CalendarSchedule").doc(`${accountId}_${uid}`))); } catch { /* hours stay unknown */ }
  }
  const scheduleByUid = new Map(scheduleSnaps.filter((sn) => sn.exists).map((sn) => [sn.data().staff_id || sn.id.slice(accountId.length + 1), sn.data()]));

  const staff = [];
  for (const [docId, data] of userDocsMap.entries()) {
    const assigned = Array.isArray(data.assigned_subaccounts) ? data.assigned_subaccounts : [];
    const isOwner = Boolean(agencyId) && data.agency_id === agencyId && data.role === ROLES.AGENCY_OWNER;
    const isSubOwner = docId === subAccount.owner_uid ||
      (data.email && cleanOwnerEmail && data.email.toLowerCase() === cleanOwnerEmail);

    const subRole = data.subaccount_access?.[accountId]?.role || (isSubOwner ? ROLES.SUB_ACCOUNT_ADMIN : (isOwner ? ROLES.AGENCY_OWNER : data.role || ROLES.STAFF));
    const subPerms = data.subaccount_access?.[accountId]?.permissions || data.permissions || {};

    staff.push({
      id: docId,
      uid: docId,
      email: data.email || null,
      display_name: data.display_name || (data.first_name ? `${data.first_name} ${data.last_name || ""}`.trim() : null),
      phone_number: data.phone_number || data.phone || null,
      first_name: data.first_name || null,
      last_name: data.last_name || null,
      photo_url: data.photo_url || null,
      // The editor's other tabs need these; without them, saving an edit reset them to defaults.
      extension: data.extension || "",
      signature: data.signature || "",
      restrict_assigned_data: Boolean(data.restrict_assigned_data || data.only_assigned_data),
      call_settings: data.call_settings || null,
      availability: scheduleToAvailability(scheduleByUid.get(docId)) || data.availability || null,
      notifications: data.notifications || null,
      invite_sent_at: data.invite_sent_at || null,
      status: data.subaccount_access?.[accountId]?.status === "suspended" ? "suspended" : (data.status || "active"),
      role: subRole,
      assigned_subaccounts: assigned,
      permissions: subPerms,
      created_at: data.created_at || null,
      isAgencyOwner: isOwner,
      isSubAccountOwner: isSubOwner,
    });
  }

  return { staff };
});

/**
 * Invites / assigns a staff member to a specific sub-account.
 * Callable by: platform_admin, agency_owner, or sub_account_admin (of this accountId).
 */
/**
 * Cleans the profile fields an admin sets on the staff editor (User Info, Call & Voicemail, Availability,
 * Notifications). Unknown keys are dropped, strings are trimmed and capped, objects must be small, and the
 * avatar must be a small image data URL or an https URL (the client resizes photos to ~256px before sending).
 */
const MAX_PROFILE_OBJECT_BYTES = 20000;
const MAX_AVATAR_CHARS = 200000;
function sanitizeStaffProfile(profile) {
  const out = {};
  if (!profile || typeof profile !== "object") return out;
  for (const key of PROFILE_FIELDS) {
    const v = profile[key];
    if (v === undefined) continue;
    if (key === "avatar_url" || key === "photo_url") {
      const s = String(v || "");
      if (!s) { out[key] = ""; continue; }
      // New photos are Storage URLs (https; the local emulator serves http://127.0.0.1). Base64 is still accepted
      // from older clients until they reload.
      const isUrl = /^https:\/\//i.test(s) || (process.env.FUNCTIONS_EMULATOR === "true" && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(s));
      const ok = (/^data:image\/(png|jpe?g|webp);base64,/i.test(s) || isUrl) && s.length <= MAX_AVATAR_CHARS;
      if (!ok) throw new HttpsError("invalid-argument", "The profile photo is too large or not an image. Pick a smaller JPG or PNG.");
      out[key] = s;
    } else if (key === "restrict_assigned_data") {
      out[key] = Boolean(v);
    } else if (["call_settings", "notifications"].includes(key)) {
      if (v === null || typeof v !== "object") continue;
      if (JSON.stringify(v).length > MAX_PROFILE_OBJECT_BYTES) throw new HttpsError("invalid-argument", `The ${key.replace("_", " ")} settings are too large.`);
      out[key] = v;
    } else if (key === "signature") {
      out[key] = String(v || "").slice(0, 5000);
    } else {
      out[key] = String(v ?? "").trim().slice(0, 200);
    }
  }
  return out;
}

/**
 * The My Staff editor stores granular checkboxes per module ({ contacts: { enabled, view_contacts,
 * edit_contacts, delete_contacts, ... } }), but firestore.rules (staffModulePermission) and
 * guard.requirePermission check generic action keys (view / create / edit / delete). Without those keys
 * every edit/create was allowed and every delete was refused, whatever was ticked. This derives the generic
 * keys from the checkboxes: an action is allowed when the module is on and any of its mapped boxes is ticked
 * (a box that was never stored counts as ticked, as in the editor).
 */
const PERMISSION_ACTION_MAP = {
  contacts: { view: ["view_contacts"], create: ["edit_contacts"], edit: ["edit_contacts"], delete: ["delete_contacts"] },
  opportunities: { view: ["view_deals"], create: ["create_deals"], edit: ["edit_deals"], delete: ["delete_deals"] },
  automation: { view: ["view_workflows"], create: ["edit_workflows"], edit: ["edit_workflows"], delete: ["delete_workflows"] },
  calendars: {
    view: ["view_appointments"], create: ["book_appointments"],
    edit: ["book_appointments", "edit_availability"], delete: ["cancel_appointments"],
  },
  conversations: {
    view: ["view_conversations"], create: ["send_sms", "send_email"],
    edit: ["send_sms", "send_email"], delete: ["delete_messages"],
  },
  payments: { view: ["view_payments"], create: ["record_payments"], edit: ["record_payments"], delete: ["refund_payments"] },
};
const GENERIC_ACTIONS = ["view", "create", "edit", "delete"];
// Extra rule keys for single checkboxes the rules / functions check by name (firestore.rules: workflow publish,
// contact import; bulkMessaging: bulk actions; export is UI-side).
const EXTRA_ACTION_MAP = {
  automation: { publish: "publish_workflows" },
  contacts: { import: "import_contacts", export: "export_contacts", bulk: "bulk_actions" },
};
const MAX_PERMISSION_MODULES = 60;

function normalizeStaffPermissions(permissions) {
  const out = {};
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) return out;
  const entries = Object.entries(permissions).slice(0, MAX_PERMISSION_MODULES);
  for (const [moduleId, raw] of entries) {
    if (!/^[a-z0-9_]{1,40}$/i.test(moduleId)) continue;
    if (typeof raw === "boolean") { out[moduleId] = { enabled: raw, ...Object.fromEntries(GENERIC_ACTIONS.map((a) => [a, raw])) }; continue; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const mod = {};
    for (const [k, v] of Object.entries(raw).slice(0, 40)) {
      if (/^[a-z0-9_]{1,40}$/i.test(k) && typeof v === "boolean") mod[k] = v;
    }
    const granularKeys = Object.keys(mod).filter((k) => k !== "enabled" && !GENERIC_ACTIONS.includes(k));
    // Legacy / already-generic shape ({ delete: true }) with no checkbox data: keep it as given.
    if (mod.enabled === undefined && granularKeys.length === 0) { out[moduleId] = mod; continue; }
    const enabled = mod.enabled !== false;
    const map = PERMISSION_ACTION_MAP[moduleId];
    for (const action of GENERIC_ACTIONS) {
      const boxes = map?.[action];
      mod[action] = enabled && (boxes ? boxes.some((b) => mod[b] !== false) : true);
    }
    for (const [action, box] of Object.entries(EXTRA_ACTION_MAP[moduleId] || {})) mod[action] = enabled && mod[box] !== false;
    out[moduleId] = mod;
  }
  return out;
}


// ---- My Staff "User Availability" <-> the booking engine's schedule (CalendarSchedule/{account}_{uid}) ----
const DAY_KEYS = [["Monday", "Mon"], ["Tuesday", "Tue"], ["Wednesday", "Wed"], ["Thursday", "Thu"], ["Friday", "Fri"], ["Saturday", "Sat"], ["Sunday", "Sun"]];
const to12h = (hhmm) => {
  const [h, m] = String(hhmm || "").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return `${String(((h + 11) % 12) + 1).padStart(2, "0")}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const to24h = (v) => {
  const x = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(v || "").trim());
  if (!x) return null;
  let h = Number(x[1]);
  if (x[3]) h = (h % 12) + (x[3].toUpperCase() === "PM" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${x[2]}`;
};

/** CalendarSchedule doc -> the editor's simple shape ({ days, start_time, end_time, timezone, split }). */
function scheduleToAvailability(sched) {
  if (!sched?.weekly_hours) return null;
  const days = [];
  let start = null;
  let end = null;
  let split = false;
  for (const [full, short] of DAY_KEYS) {
    const d = sched.weekly_hours[short];
    if (!d?.enabled || !Array.isArray(d.slots) || !d.slots.length) continue;
    days.push(full);
    if (d.slots.length > 1) split = true;
    const s = to24h(d.slots[0].start);
    const e = to24h(d.slots[d.slots.length - 1].end);
    if (start === null) { start = s; end = e; } else if (s !== start || e !== end) split = true;
  }
  const tz = (/([A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)/.exec(String(sched.timezone || "")) || [])[1] || "";
  return { days, start_time: start || "09:00", end_time: end || "17:00", timezone: tz, split };
}

/** The editor's availability -> CalendarSchedule fields (same shape Settings > Calendars > Availability writes). */
function availabilityToSchedule(av) {
  const start = to12h(av?.start_time);
  const end = to12h(av?.end_time);
  if (!start || !end || String(av.start_time) >= String(av.end_time)) throw new HttpsError("invalid-argument", "Availability: the end time must be after the start time.");
  const on = new Set(Array.isArray(av.days) ? av.days : []);
  const weekly_hours = {};
  for (const [full, short] of DAY_KEYS) weekly_hours[short] = on.has(full) ? { enabled: true, slots: [{ start, end }] } : { enabled: false, slots: [] };
  const out = { weekly_hours };
  const tz = String(av.timezone || "").trim();
  if (tz) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); out.timezone = tz; } catch { throw new HttpsError("invalid-argument", "Availability: unknown time zone."); }
  }
  return out;
}

async function saveStaffSchedule(accId, uid, availability, agencyId) {
  if (!availability || typeof availability !== "object" || availability.split) return; // split hours: edited in Calendars
  const fields = availabilityToSchedule(availability);
  await db.collection("CalendarSchedule").doc(`${accId}_${uid}`).set({
    ...fields, staff_id: uid, sub_account_id: accId, ...(agencyId ? { agency_id: agencyId } : {}),
    schedule_name: "Work Hours", updated_at: new Date().toISOString(),
  }, { merge: true });
}

const STAFF_ROLE_LABELS = { sub_account_admin: "Sub-Account Admin", sub_account_owner: "Sub-Account Owner", staff: "Staff Member", viewer: "Viewer (Read Only)" };

function staffLoginUrl() {
  return require("./lib/appUrls").appUrl("/login");
}

/** What a person told to expect Firebase's own email should look for (Firebase Console > Authentication > Templates). */
const FIREBASE_RESET_HINT_HTML = "We've sent you a separate email titled <strong>\"Reset your password\"</strong>. Open the link in it to choose your password";
const FIREBASE_RESET_HINT_TEXT = "We've sent you a separate email titled \"Reset your password\". Open the link in it to choose your password";

/**
 * The button, the small print and the {{login_details}} block of an access email.
 *   setupLink  our one-time link | "firebase": Firebase emails its own | null: an existing login, no credential
 */
function accessSteps(setupLink, email, loginUrl) {
  const signIn = `then <a href="${escapeHtml(loginUrl)}">log in</a> with ${escapeHtml(email)}.`;
  if (setupLink === "firebase") {
    return {
      detailsHtml: `<p>${FIREBASE_RESET_HINT_HTML}, ${signIn}</p>`,
      spec: { paras: [`${FIREBASE_RESET_HINT_TEXT}, then log in with ${email}.`], cta: { label: "Log in", url: loginUrl } },
    };
  }
  if (setupLink) {
    return {
      detailsHtml: `<p><a href="${escapeHtml(setupLink)}">Set your password</a> (one-time link), ${signIn}</p>`,
      spec: {
        paras: ["Set your password to get started. The button is a one-time link."],
        cta: { label: "Set your password", url: setupLink },
        after: [`Then log in with ${email}: ${loginUrl}`],
      },
    };
  }
  return {
    detailsHtml: `<p><a href="${escapeHtml(loginUrl)}">Log in</a> with ${escapeHtml(email)} to open it.</p>`,
    spec: { paras: [`Log in with ${email} and your existing password.`], cta: { label: "Log in", url: loginUrl } },
  };
}

/**
 * Emails a team member about their access.
 *   kind "new"    a one-time set-password link (never a password), delivered by credentialMail: the platform's own
 *                 email service with our email, else Firebase Auth's own "Reset your password" email followed by a
 *                 link-free notice through the sub-account's sender. Never the tenant's email account with a link.
 *   kind "added"  an existing login now has access to another sub-account: a notice only (their password is theirs),
 *                 through the sub-account's sender.
 * Returns { sent, error, delivery: "platform_email" | "firebase_auth" | "tenant" | null }. Never throws.
 */
async function sendStaffAccessEmail({ agencyId, accId, subAccount, email, fullName, role, kind }) {
  if (!email) return { sent: false, error: "No email address.", delivery: null };
  const subAccountName = (subAccount && (subAccount.name || subAccount.business_name)) || "your workspace";
  const roleDisplay = STAFF_ROLE_LABELS[role] || role;
  const loginUrl = staffLoginUrl();
  const compose = async (setupLink) => {
    const { detailsHtml, spec } = accessSteps(setupLink, email, loginUrl);
    const heading = kind === "added" ? `You now have access to ${subAccountName}` : `You've been added to ${subAccountName}`;
    const { subject, html, text } = await buildSystemEmail(db, agencyId, "invite", {
      invitee_name: fullName,
      sub_account_name: subAccountName,
      role: roleDisplay,
      link: setupLink && setupLink !== "firebase" ? setupLink : loginUrl,
      login_details: detailsHtml,
    }, renderEmail({ subject: heading, heading, greeting: `Hello ${fullName},`, intro: `Your role is ${roleDisplay}.`, ...spec }, { brand: subAccountName }),
    { credential: Boolean(setupLink && setupLink !== "firebase") });
    return { subject, html, text };
  };
  if (kind === "new") {
    const res = await deliverCredentialEmail({
      to: email, kind: "password", category: "team_invite", continueUrl: loginUrl, senderName: subAccountName,
      makeLink: () => passwordSetupLink(email, loginUrl),
      linkMessage: (link) => compose(link),
      notice: () => compose("firebase"),
      noticeSubAccountId: accId,
    });
    return { sent: res.sent, error: res.error, delivery: res.delivery };
  }
  try {
    await sendEmailInternal({ to: email, ...(await compose(null)), senderName: subAccountName, subAccountId: accId, category: "notification" });
    return { sent: true, error: null, delivery: "tenant" };
  } catch (err) {
    console.warn("Could not send staff access email:", err.message);
    return { sent: false, error: err.userMessage || err.message, delivery: null };
  }
}

/**
 * Inviting someone who already has their own place in another agency: a one-use invitation for this sub-account,
 * restricted to their address, emailed to them. They join when they accept it signed in with their own login, which
 * keeps their own agency and role (acceptSubAccountInvite). -> { success, pending: true, inviteId }
 */
async function inviteFromAnotherAgency({ caller, accId, agencyId, subAccount, email, role, permissions, targetDoc }) {
  const token = `inv_${crypto.randomBytes(24).toString("base64url")}`;
  const now = new Date();
  const inviteDoc = {
    token,
    sub_account_id: accId,
    sub_account_name: subAccount?.name || "Sub-Account",
    agency_id: subAccount?.agency_id || agencyId || null,
    role,
    permissions,
    created_by_uid: caller.uid,
    created_by_name: caller.profile?.display_name || caller.profile?.full_name || caller.email || "Admin",
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 14 * 86400000).toISOString(),
    max_uses: 1,
    used_count: 0,
    used_by: [],
    status: "active",
    restrict_email: email,
    label: `Invitation for ${email}`,
    kind: "existing_login",
  };
  const ref = await db.collection("SubAccountInvitations").add(inviteDoc);
  const roleName = STAFF_ROLE_LABELS[role] || role;
  const subName = subAccount?.name || "a sub-account";
  const link = require("./lib/appUrls").appUrl(`/join/${token}`);
  const mail = renderEmail({
    subject: `You're invited to ${subName}`,
    heading: `Join ${subName}`,
    greeting: `Hello ${targetDoc?.display_name || targetDoc?.first_name || ""},`.replace(" ,", ","),
    intro: `${inviteDoc.created_by_name} invited you to ${subName} as ${roleName}. Sign in with your existing login to accept: your own agency and access stay exactly as they are.`,
    cta: { label: "Accept the invitation", url: link },
    after: ["The invitation works once and expires in 14 days."],
    footer: "If you don't know this team, ignore this email: nothing changes unless you accept.",
  }, { brand: subName });
  let emailSent = false;
  try {
    await require("./email").sendEmailInternal({ to: email, subject: mail.subject, html: mail.html, text: mail.text, subAccountId: accId, category: "team_invite", disableTracking: true });
    emailSent = true;
  } catch (err) {
    console.warn("[inviteSubAccountStaff] invitation email not sent:", err?.userMessage || err?.message);
  }
  await writeAudit({
    agencyId: inviteDoc.agency_id, subAccountId: accId, actor: caller, action: "team.invite_link_created",
    targetType: "invite", targetId: ref.id,
    summary: `Invited ${maskEmail(email)} (already in another agency) as ${role}`,
    metadata: { role, existing_login: true, email_sent: emailSent },
  });
  return {
    success: true,
    pending: true,
    inviteId: ref.id,
    emailSent,
    inviteUrl: link,
    message: emailSent
      ? `${email} already has a login in another agency. We emailed them an invitation; they join as ${roleName} when they accept it.`
      : `${email} already has a login in another agency. The invitation email couldn't be sent, so share this link with them: ${link}`,
  };
}

const inviteSubAccountStaff = onCall(async (request) => {
  const { accountId, email, phoneNumber, firstName, lastName, role = ROLES.STAFF, permissions = {}, profile } = request.data || {};
  const accId = requireString(accountId, "accountId");
  const caller = await requireSubAccountAdmin(request, accId);
  const subAccount = await loadSubAccount(accId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");

  const ALLOWED_STAFF_ROLES = [ROLES.SUB_ACCOUNT_ADMIN, ROLES.STAFF, ROLES.VIEWER];
  if (!ALLOWED_STAFF_ROLES.includes(role)) {
    throw new HttpsError("invalid-argument", "Sub-account admins can only grant Sub-Account Admin, Staff, or Viewer roles.");
  }

  const cleanEmail = email ? String(email).trim().toLowerCase() : null;
  const rawPhone = phoneNumber ? String(phoneNumber).trim() : null;
  const cleanPhone = rawPhone ? normalizePhoneNumber(rawPhone) : null;
  if (!cleanEmail) throw new HttpsError("invalid-argument", "An email address is required to add a team member.");
  const cleanProfile = sanitizeStaffProfile(profile);
  const cleanPerms = normalizeStaffPermissions(permissions);

  const now = new Date().toISOString();
  const agencyId = subAccount.agency_id || caller.profile.agency_id;

  let targetDoc = null;
  let targetUid = null;

  // 1. Existing Users doc by email, then by phone.
  const snap = await db.collection("Users").where("email", "==", cleanEmail).limit(1).get();
  if (!snap.empty) {
    targetDoc = snap.docs[0].data();
    targetUid = snap.docs[0].id;
  }
  if (!targetUid && cleanPhone) {
    const phoneMatch = await findUserDocByPhone(cleanPhone);
    // Only reuse a phone match that has no email of its own: a match with a different email is a different
    // person (findUserDocByPhone also matches on the last 10 digits), and adding them would hand THEM the access.
    const matchEmail = String(phoneMatch?.data?.email || "").trim().toLowerCase();
    if (phoneMatch && (!matchEmail || matchEmail === cleanEmail)) {
      targetDoc = phoneMatch.data;
      targetUid = phoneMatch.id;
    }
  }

  // 2. Existing Firebase Auth account without a Users doc.
  let authUser = null;
  if (!targetUid) {
    try { authUser = await admin.auth().getUserByEmail(cleanEmail); } catch { /* not found */ }
    if (!authUser && cleanPhone) {
      try { authUser = await admin.auth().getUserByPhoneNumber(cleanPhone); } catch { /* not found */ }
      // Same rule as above: a phone-only match that belongs to someone with another email is not this person.
      if (authUser?.email && authUser.email.toLowerCase() !== cleanEmail) authUser = null;
    }
    if (authUser) {
      targetUid = authUser.uid;
      const userSnap = await db.collection("Users").doc(targetUid).get();
      if (userSnap.exists) targetDoc = userSnap.data();
    }
  }

  const fullName = firstName || lastName ? `${firstName || ""} ${lastName || ""}`.trim() : cleanEmail.split("@")[0];

  // 3. Existing person: give them access to THIS sub-account (role + permissions are per sub-account).
  if (targetUid && targetDoc) {
    if (targetDoc.role === ROLES.PLATFORM_ADMIN) {
      throw new HttpsError("failed-precondition", "That person is a platform admin and already has access to every sub-account.");
    }
    if (targetDoc.role === ROLES.AGENCY_OWNER && targetDoc.agency_id === agencyId) {
      throw new HttpsError("failed-precondition", "That person owns this agency and already has access to every sub-account.");
    }
    // Someone with their own place in ANOTHER agency (its owner, admin or staff) can hold a role here too: they get an
    // invitation for this sub-account and join when they accept it with their own login. Their own agency, role and
    // permissions there never change (acceptSubAccountInvite records the role here in subaccount_access).
    if (targetDoc.agency_id && targetDoc.agency_id !== agencyId && !isPlatformAdmin(caller.profile)) {
      if (Array.isArray(targetDoc.assigned_subaccounts) && targetDoc.assigned_subaccounts.includes(accId)) {
        throw new HttpsError("already-exists", "That person is already on this sub-account's team.");
      }
      return inviteFromAnotherAgency({ caller, accId, agencyId, subAccount: await loadSubAccount(accId), email: cleanEmail, role, permissions: cleanPerms, targetDoc });
    }
    if (["suspended", "removed", "disabled"].includes(targetDoc.status)) {
      throw new HttpsError("failed-precondition", "That user is suspended. Ask the agency owner to reactivate them under Settings > Team.");
    }
    // Someone not yet in this agency is only pulled in when their login provably belongs to the person named here.
    if (!(agencyId && targetDoc.agency_id === agencyId)) {
      await assertExistingLoginMayJoin(targetUid, authUser, { email: cleanEmail, phone: cleanPhone });
    }
    const currentAssigned = Array.isArray(targetDoc.assigned_subaccounts) ? targetDoc.assigned_subaccounts : [];
    if (currentAssigned.includes(accId)) {
      const who = targetDoc.display_name || targetDoc.email || cleanEmail;
      throw new HttpsError("already-exists", `${who} is already on this sub-account's team. Open them from the list to change their role or permissions.`);
    }
    const nextAssigned = Array.from(new Set([...currentAssigned, accId]));
    const patch = {
      agency_id: agencyId,
      assigned_subaccounts: nextAssigned,
      subaccount_access: {
        ...(targetDoc.subaccount_access || {}),
        [accId]: { role, permissions: cleanPerms, assigned_at: now },
      },
      updated_at: now,
    };
    // The typed e-mail only goes onto a profile without one when it is that login's own VERIFIED address: a profile
    // matched by phone must not get an address someone else controls (it could then be claimed / reset through it).
    if (!targetDoc.email && await loginHasVerifiedEmail(targetUid, authUser, cleanEmail)) patch.email = cleanEmail;
    if (cleanPhone && !targetDoc.phone_number) { patch.phone_number = cleanPhone; patch.phone = cleanPhone; }
    if (firstName && !targetDoc.first_name) patch.first_name = firstName.trim();
    if (lastName && !targetDoc.last_name) patch.last_name = lastName.trim();
    if ((firstName || lastName) && !targetDoc.display_name) patch.display_name = fullName;
    // Personal settings belong to the person: only fill in what they haven't set themselves.
    for (const [k, v] of Object.entries(cleanProfile)) {
      if (targetDoc[k] === undefined || targetDoc[k] === null || targetDoc[k] === "") patch[k] = v;
    }

    await db.collection("Users").doc(targetUid).set(patch, { merge: true });
    await saveStaffSchedule(accId, targetUid, profile?.availability, agencyId);
    const knownEmail = targetDoc.email || patch.email || null;
    const notice = knownEmail
      ? await sendStaffAccessEmail({ agencyId, accId, subAccount, email: knownEmail, fullName: targetDoc.display_name || fullName, role, kind: "added" })
      : { sent: false, error: "This person has no confirmed email address, so no email was sent.", delivery: null };
    await writeAudit({
      agencyId, subAccountId: accId, actor: caller, action: "team.staff_assigned", targetType: "user", targetId: targetUid,
      summary: `Added ${knownEmail || cleanPhone || targetUid} to the sub-account as ${role}`, metadata: { role, email_sent: notice.sent },
    });
    return {
      success: true,
      isNew: false,
      emailSent: notice.sent,
      emailError: notice.error,
      delivery: notice.delivery,
      member: {
        id: targetUid, uid: targetUid, email: knownEmail,
        phone_number: targetDoc.phone_number || cleanPhone, display_name: patch.display_name || targetDoc.display_name,
        role, status: targetDoc.status || "active", assigned_subaccounts: nextAssigned, permissions: cleanPerms,
      },
    };
  }

  // 4. New person (or an Auth account with no profile yet). New accounts get a random password nobody ever sees;
  //    the person sets their own through the one-time link in the email.
  //    An existing Auth account found by e-mail / phone is only reused when it provably belongs to this person:
  //    otherwise whoever pre-registered the address through the public Auth API would get this role. A reused login
  //    is told it was added - it never gets a set-password link (that would reset someone's own password).
  const reusedLogin = Boolean(targetUid);
  if (reusedLogin) {
    await assertExistingLoginMayJoin(targetUid, authUser, { email: cleanEmail, phone: cleanPhone });
  }
  if (!targetUid) {
    await require("./billing/hooks").checkLimit(agencyId, "users"); // plan seat limit (new people only)
    const createPayload = { email: cleanEmail, displayName: fullName, password: generateTempPassword() };
    if (cleanPhone) createPayload.phoneNumber = cleanPhone;
    try {
      authUser = await admin.auth().createUser(createPayload);
    } catch (authErr) {
      if (!cleanPhone) throw new HttpsError("invalid-argument", `Could not create the account: ${authErr.message}`);
      console.warn("Could not create auth user with email + phone, retrying with email only:", authErr.message);
      try {
        authUser = await admin.auth().createUser({ email: cleanEmail, displayName: fullName, password: createPayload.password });
      } catch (err2) {
        throw new HttpsError("invalid-argument", `Could not create the account: ${err2.message}`);
      }
    }
    targetUid = authUser.uid;
  }

  // A reused login keeps its own address on the profile (a phone-only login found by phone gets no typed address).
  const profileEmail = reusedLogin ? (lowerTrim(authUser?.email) === cleanEmail ? cleanEmail : null) : cleanEmail;
  const newUserData = {
    ...cleanProfile,
    email: profileEmail,
    phone_number: cleanPhone,
    phone: cleanPhone,
    first_name: firstName ? firstName.trim() : null,
    last_name: lastName ? lastName.trim() : null,
    display_name: fullName,
    full_name: fullName,
    status: "active",
    role,
    agency_id: agencyId,
    assigned_subaccounts: [accId],
    subaccount_access: { [accId]: { role, permissions: cleanPerms, assigned_at: now } },
    permissions: cleanPerms,
    onboarding_completed: true,
    // New logins: cleared once the welcome email (with its set-password link) has actually gone out.
    must_change_password: !reusedLogin,
    invite_sent_at: null,
    created_at: now,
    updated_at: now,
  };
  await db.collection("Users").doc(targetUid).set(newUserData, { merge: true });
  await saveStaffSchedule(accId, targetUid, profile?.availability, agencyId);

  let welcome;
  if (reusedLogin) {
    welcome = profileEmail
      ? await sendStaffAccessEmail({ agencyId, accId, subAccount, email: profileEmail, fullName, role, kind: "added" })
      : { sent: false, error: "This login has no email address, so no email was sent." };
  } else {
    welcome = await sendStaffAccessEmail({ agencyId, accId, subAccount, email: cleanEmail, fullName, role, kind: "new" });
    if (welcome.sent) {
      await db.collection("Users").doc(targetUid).set({ must_change_password: false, invite_sent_at: new Date().toISOString(), invite_delivery: welcome.delivery }, { merge: true });
    }
  }

  await writeAudit({
    agencyId, subAccountId: accId, actor: caller, action: reusedLogin ? "team.staff_assigned" : "team.invite", targetType: "user", targetId: targetUid,
    summary: `${reusedLogin ? "Added" : "Invited"} ${profileEmail || cleanPhone || targetUid} as ${role}`, metadata: { role, email_sent: welcome.sent },
  });

  return {
    success: true,
    isNew: !reusedLogin,
    emailSent: welcome.sent,
    emailError: welcome.error,
    // "platform_email": our email with the link | "firebase_auth": Firebase's "Reset your password" email (+ a
    // link-free notice from the sub-account) | "tenant": a notice only (existing login) | null: nothing sent
    delivery: welcome.delivery || null,
    member: { id: targetUid, uid: targetUid, ...newUserData },
  };
});

const RESET_LIMITS = { cooldownMs: 30 * 1000, max: 5, windowMs: 15 * 60 * 1000, ipMax: 20 };

/**
 * "Forgot password" with the agency's own branded email (Settings > System Emails > Password Reset), instead of
 * Firebase's generic one. Public and enumeration-safe: limited per address and per network, and the answer is the same
 * whether or not the address has an account. { sent: false } only while account emails can't be sent at all.
 */
const requestPasswordReset = onCall(async (request) => {
  const startedAt = Date.now();
  const email = lowerTrim(request.data?.email);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  const { enforceSendLimits, enforceDailyLimit, hashKey } = require("./lib/rateLimit");
  const { clientIp } = require("./observability");
  await enforceSendLimits({ bucket: "pw_reset", key: hashKey(email), ip: clientIp(request.rawRequest), ipBucket: "pw_reset_ip", what: "reset link", ...RESET_LIMITS });
  await enforceDailyLimit("pw_reset_day", hashKey(email), 15, { message: "Too many reset links for this email address today. Try again tomorrow." });

  // No login for the address: say nothing different.
  let login = null;
  try {
    login = await admin.auth().getUserByEmail(email);
  } catch (err) {
    if (err?.code !== "auth/user-not-found" && err?.code !== "auth/invalid-email") {
      throw new HttpsError("unavailable", "We couldn't reach the sign-in service. Try again in a few minutes.");
    }
  }
  let sent = !accountMailDown("link");
  if (login?.uid && !login.disabled) sent = (await sendPasswordReset(login, email)).sent;
  await holdAnswer(startedAt);
  // Same shape whether or not the address has a login (no delivery channel in the answer: that would tell).
  return { ok: true, sent };
});

/** Emails the reset link for `login`, whose address is `email`. Never throws. */
async function sendPasswordReset(login, email) {
  // Branding comes from the profile OF THE LOGIN the link resets - never from whichever profile happens to carry the
  // address (anyone able to put an address on a profile in their agency would otherwise pick the template).
  const { profile, agencyId, agencyName } = await brandOfLogin(login.uid);
  const name = profile.display_name || profile.first_name || email.split("@")[0];
  const loginUrl = staffLoginUrl();
  // A reset link is a credential (lib/credentialMail): the platform's own email service with the agency's branded
  // template, else Firebase Auth's own "Reset your password" email. Never the agency's own email account.
  const res = await deliverCredentialEmail({
    to: email, kind: "password", continueUrl: loginUrl, senderName: agencyName,
    makeLink: () => passwordSetupLink(email, loginUrl),
    linkMessage: async (link) => {
      const { subject, html, text } = await buildSystemEmail(db, agencyId, "password_reset", { invitee_name: name, agency_name: agencyName, link }, renderEmail({
        subject: `Reset your ${agencyName} password`,
        heading: "Reset your password",
        greeting: `Hi ${name},`,
        intro: "Use the button below to choose a new password. The link works once and expires in an hour.",
        cta: { label: "Reset password", url: link },
        footer: "If you did not ask for this, ignore this email. Your password stays the same.",
      }, { brand: agencyName }), { credential: true });
      return { subject, html, text };
    },
  });
  if (!res.sent) console.warn("[requestPasswordReset] reset email not sent:", res.error);
  else console.info(`[requestPasswordReset] reset email delivered via ${res.delivery}`);
  return res;
}

/** The profile of a login and the agency name its account emails carry. */
async function brandOfLogin(uid) {
  const profile = (await getUserDoc(uid).catch(() => null)) || {};
  const agencyId = profile.agency_id || null;
  const ag = agencyId ? await db.collection("Agency").doc(agencyId).get().catch(() => null) : null;
  return { profile, agencyId, agencyName: (ag?.exists && ag.data().name) || PLATFORM_NAME };
}

/**
 * Re-sends the welcome email with a fresh one-time set-password link (GHL "Resend invite").
 * Sub-account admins only, for members of this sub-account; rate limited per member. Only for a login that was never
 * used (never signed in, no sign-in method besides the password this app set) and whose own address is the
 * profile's: anyone else resets their password themselves ("Forgot password"), never on an admin's say-so.
 */
const resendStaffInvite = onCall(async (request) => {
  const { accountId, uid } = request.data || {};
  const accId = requireString(accountId, "accountId");
  const targetUid = requireString(uid, "uid");
  const caller = await requireSubAccountAdmin(request, accId);
  const targetDoc = await loadManageableStaff(caller, accId, targetUid);
  const email = String(targetDoc.email || "").trim().toLowerCase();
  if (!email) throw new HttpsError("failed-precondition", "This team member has no email address. Add one under User Info first.");
  const last = Date.parse(targetDoc.invite_sent_at || "") || 0;
  if (Date.now() - last < 60 * 1000) throw new HttpsError("resource-exhausted", "An invite was just sent. Wait a minute before sending another.");
  const login = await loadAuthUser(targetUid);
  if (!login || login.disabled) throw new HttpsError("failed-precondition", "This team member has no active login to send an invite for.");
  if (lowerTrim(login.email) !== email) {
    throw new HttpsError("failed-precondition", "This team member's login uses a different email address than their profile, so no set-password link can be sent.");
  }
  if (loginWasUsed(login)) {
    throw new HttpsError("failed-precondition", `${email} has already signed in, so no new set-password link is sent. They can use "Forgot password" on the login page.`, { reason: "login_in_use" });
  }

  const subAccount = await loadSubAccount(accId);
  const role = targetDoc.subaccount_access?.[accId]?.role || targetDoc.role || ROLES.STAFF;
  const res = await sendStaffAccessEmail({
    agencyId: subAccount?.agency_id || targetDoc.agency_id, accId, subAccount, email,
    fullName: targetDoc.display_name || email.split("@")[0], role, kind: "new",
  });
  if (!res.sent) throw new HttpsError("failed-precondition", `Couldn't send the invite email. ${String(res.error || "Try again in a few minutes").replace(/\.+$/, "")}.`);
  await db.collection("Users").doc(targetUid).set({ invite_sent_at: new Date().toISOString(), must_change_password: false, invite_delivery: res.delivery }, { merge: true });
  await writeAudit({
    agencyId: subAccount?.agency_id || targetDoc.agency_id, subAccountId: accId, actor: caller, action: "team.invite_resent",
    targetType: "user", targetId: targetUid, summary: `Resent the invite to ${email}`, metadata: { delivery: res.delivery },
  });
  return { success: true, email, delivery: res.delivery };
});

/**
 * Assigns the sub-account's contact email as its owner (GoHighLevel-style:
 * one Email field on the create form, and that person signs in as the
 * sub-account admin of exactly this location).
 *
 * Callable by: platform_admin, agency_owner (of this agency), or
 * sub_account_admin (assigned to accountId). Idempotent - safe to call on
 * every create AND every edit.
 *
 * - Existing platform_admin / same-agency agency_owner: already have access,
 *   only stamps owner_uid/owner_email on the SubAccount.
 * - Existing member of the SAME agency: promoted to sub_account_admin and
 *   assigned to this sub-account.
 * - Member of ANOTHER agency: refused (one person belongs to one agency -
 *   use a different email).
 * - Brand-new email: creates a real Firebase Auth user WITH a password plus
 *   a sub_account_admin Users doc, and emails the credentials so the owner
 *   can actually sign in.
 */
/**
 * Internal logic for GoHighLevel-style owner auto-assign and account provisioning.
 * Shared by the assignSubAccountOwner callable and the SubAccount Firestore trigger.
 */
/** Someone from another agency was made the owner (admin) of a sub-account: they hear it. Never throws. */
async function tellNewCrossAgencyOwner(targetDoc, email, subAccount) {
  try {
    const subName = subAccount?.name || "a sub-account";
    const mail = renderEmail({
      subject: `You're now the admin of ${subName}`,
      heading: `You're the admin of ${subName}`,
      intro: `This address is now the main email of ${subName}, so you are its admin. Your own agency and access stay as they are; switch to ${subName} from the account switcher.`,
      footer: "If you did not expect this, tell the agency that manages that sub-account.",
    }, { brand: subName });
    await require("./email").sendEmailInternal({ to: email, subject: mail.subject, html: mail.html, text: mail.text, platformSender: true, category: "security_notice", disableTracking: true });
  } catch (err) {
    console.warn("[provisionSubAccountOwner] cross-agency owner not told:", err?.userMessage || err?.message);
  }
}

async function provisionSubAccountOwnerInternal(accountId, email, details = {}) {
  const accId = requireString(accountId, "accountId");
  const rawEmail = requireString(email, "email").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    throw new HttpsError("invalid-argument", "That email address doesn't look valid.");
  }

  const subAccount = await loadSubAccount(accId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  const agencyId = subAccount.agency_id || details.agencyId || details.callerProfile?.agency_id || null;
  if (!agencyId && !isPlatformAdmin(details.callerProfile)) {
    throw new HttpsError("failed-precondition", "This sub-account is not linked to an agency yet.");
  }

  const now = new Date().toISOString();
  const firstName = details.firstName;
  const lastName = details.lastName;
  const rawPhone = details.phoneNumber || details.phone || subAccount.phone;
  const cleanPhone = rawPhone ? normalizePhoneNumber(rawPhone) : null;
  const isValidE164 = Boolean(cleanPhone && /^\+[1-9]\d{7,14}$/.test(cleanPhone));

  const cleanFirst = typeof firstName === "string" && firstName.trim()
    ? firstName.trim()
    : (subAccount.first_name || "").trim() || null;
  const cleanLast = typeof lastName === "string" && lastName.trim()
    ? lastName.trim()
    : (subAccount.last_name || "").trim() || null;
  const fullName = cleanFirst || cleanLast
    ? `${cleanFirst || ""} ${cleanLast || ""}`.trim()
    : rawEmail.split("@")[0];

  // 1. Existing Users doc by email?
  let targetDoc = null;
  let targetUid = null;
  const snap = await db.collection("Users").where("email", "==", rawEmail).limit(1).get();
  if (!snap.empty) {
    targetDoc = snap.docs[0].data();
    targetUid = snap.docs[0].id;
  }

  // 2. Existing Firebase Auth user by email (may have no Users doc yet)?
  let authUser = null;
  if (!targetUid) {
    try {
      authUser = await admin.auth().getUserByEmail(rawEmail);
    } catch {}
    if (authUser) {
      targetUid = authUser.uid;
      const userSnap = await db.collection("Users").doc(targetUid).get();
      if (userSnap.exists) targetDoc = userSnap.data();
    }
  } else if (!targetDoc) {
    const userSnap = await db.collection("Users").doc(targetUid).get();
    if (userSnap.exists) targetDoc = userSnap.data();
  }

  const stampOwner = async (uid) => {
    await db.collection("SubAccount").doc(accId).set(
      { owner_uid: uid, owner_email: rawEmail, updated_at: now },
      { merge: true }
    );
  };

  // 3a. Existing user: owners/admins of this scope need no change beyond the stamp.
  if (targetUid && targetDoc) {
    if (targetDoc.role === ROLES.PLATFORM_ADMIN) {
      const currentAssigned = Array.isArray(targetDoc.assigned_subaccounts) ? targetDoc.assigned_subaccounts : [];
      await db.collection("Users").doc(targetUid).set({
        assigned_subaccounts: Array.from(new Set([...currentAssigned, accId])),
        updated_at: now,
      }, { merge: true });
      await stampOwner(targetUid);
      return { success: true, isNew: false, alreadyHasAccess: true, uid: targetUid };
    }
    if (targetDoc.role === ROLES.AGENCY_OWNER) {
      // Another agency's owner can also own this sub-account (one person, several roles): admin of THIS sub-account
      // only (subaccount_access), their own agency and role untouched. They are told by email.
      if (agencyId && targetDoc.agency_id !== agencyId) await tellNewCrossAgencyOwner(targetDoc, rawEmail, subAccount);
      const currentAssigned = Array.isArray(targetDoc.assigned_subaccounts) ? targetDoc.assigned_subaccounts : [];
      const currentAccess = targetDoc.subaccount_access || {};
      await db.collection("Users").doc(targetUid).set({
        assigned_subaccounts: Array.from(new Set([...currentAssigned, accId])),
        subaccount_access: {
          ...currentAccess,
          [accId]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: now },
        },
        updated_at: now,
      }, { merge: true });
      await stampOwner(targetUid);
      return { success: true, isNew: false, alreadyHasAccess: true, uid: targetUid };
    }
    // Someone with a place in another agency becomes admin of THIS sub-account only (one person, several roles):
    // their own agency stays theirs.
    const crossAgency = Boolean(targetDoc.agency_id && agencyId && targetDoc.agency_id !== agencyId);
    if (crossAgency) await tellNewCrossAgencyOwner(targetDoc, rawEmail, subAccount);
    // Someone not yet in this agency only becomes owner when their login provably belongs to this address.
    if (!(agencyId && targetDoc.agency_id === agencyId)) {
      await assertExistingLoginMayJoin(targetUid, authUser, { email: rawEmail, phone: isValidE164 ? cleanPhone : null });
    }
    const currentAssigned = Array.isArray(targetDoc.assigned_subaccounts) ? targetDoc.assigned_subaccounts : [];
    const currentAccess = targetDoc.subaccount_access || {};
    // They become admin of THIS sub-account only: their account-wide role and status are untouched
    // (before, a staff member became admin everywhere and a suspended user was silently reactivated).
    const patch = {
      agency_id: crossAgency ? targetDoc.agency_id : agencyId || targetDoc.agency_id || null,
      ...(targetDoc.role ? {} : { role: ROLES.SUB_ACCOUNT_ADMIN }),
      assigned_subaccounts: Array.from(new Set([...currentAssigned, accId])),
      subaccount_access: {
        ...currentAccess,
        [accId]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: now },
      },
      onboarding_completed: true,
      updated_at: now,
    };
    // Same rule as invites: only the login's own verified address goes onto a profile without one.
    if (!targetDoc.email && await loginHasVerifiedEmail(targetUid, authUser, rawEmail)) patch.email = rawEmail;
    if (cleanFirst && !targetDoc.first_name) patch.first_name = cleanFirst;
    if (cleanLast && !targetDoc.last_name) patch.last_name = cleanLast;
    if ((cleanFirst || cleanLast) && !targetDoc.display_name) patch.display_name = fullName;
    if (cleanPhone && !targetDoc.phone_number) {
      patch.phone_number = cleanPhone;
      patch.phone = cleanPhone;
    }
    await db.collection("Users").doc(targetUid).set(patch, { merge: true });
    await stampOwner(targetUid);
    return { success: true, isNew: false, uid: targetUid };
  }

  // 3b. Auth user exists but never got a Users doc: create the owner profile under their uid - only when that login
  //     provably belongs to this address (a pre-registered, unconfirmed account is refused), and tell the address.
  //     Also used when the address got registered between the lookup and createUser (3c).
  const adoptExistingLogin = async () => {
    await assertExistingLoginMayJoin(targetUid, authUser, { email: rawEmail, phone: isValidE164 ? cleanPhone : null });
    if ((await db.collection("Users").doc(targetUid).get()).exists) {
      throw new HttpsError("aborted", "The owner's login was set up by someone else at the same moment. Try again.");
    }
    const ownerData = {
      email: rawEmail,
      first_name: cleanFirst,
      last_name: cleanLast,
      display_name: authUser?.displayName || fullName,
      phone_number: cleanPhone || null,
      phone: cleanPhone || null,
      photo_url: authUser?.photoURL || null,
      status: "active",
      role: ROLES.SUB_ACCOUNT_ADMIN,
      agency_id: agencyId,
      assigned_subaccounts: [accId],
      permissions: {},
      onboarding_completed: true,
      created_at: now,
      updated_at: now,
    };
    ownerData.subaccount_access = { [accId]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: now } };
    await db.collection("Users").doc(targetUid).set(ownerData, { merge: true });
    await stampOwner(targetUid);
    // The address's real owner always hears about it (no set-password link: the login already exists).
    const notice = await sendStaffAccessEmail({
      agencyId, accId, subAccount, email: rawEmail, fullName: ownerData.display_name || fullName, role: ROLES.SUB_ACCOUNT_OWNER, kind: "added",
    });
    return { success: true, isNew: false, uid: targetUid, emailSent: notice.sent, emailError: notice.error, delivery: notice.delivery };
  };
  if (targetUid && !targetDoc) return adoptExistingLogin();

  // 3c. Brand-new email: real Auth user WITH a password, so the owner can sign in.
  const tempPassword = generateTempPassword();
  try {
    const createParams = { email: rawEmail, displayName: fullName, password: tempPassword };
    if (isValidE164) createParams.phoneNumber = cleanPhone;
    try {
      authUser = await admin.auth().createUser(createParams);
    } catch (createWithPhoneErr) {
      if (isValidE164) {
        authUser = await admin.auth().createUser({ email: rawEmail, displayName: fullName, password: tempPassword });
      } else {
        throw createWithPhoneErr;
      }
    }
    targetUid = authUser.uid;
  } catch (err2) {
    if (err2.code === "auth/email-already-in-use" || (err2.message && err2.message.includes("already in use"))) {
      try {
        authUser = await admin.auth().getUserByEmail(rawEmail);
        targetUid = authUser.uid;
      } catch (getErr) {
        throw new HttpsError("invalid-argument", `Could not create the owner login: ${err2.message}`);
      }
      // Someone registered the address in the meantime: same rule as an existing login (no pre-hijack), and it is
      // THEIR login - told it was made owner, never sent a set-password link or a temporary password.
      return adoptExistingLogin();
    } else {
      throw new HttpsError("invalid-argument", `Could not create the owner login: ${err2.message}`);
    }
  }

  const newOwnerData = {
    email: rawEmail,
    first_name: cleanFirst,
    last_name: cleanLast,
    display_name: fullName,
    phone_number: cleanPhone || null,
    phone: cleanPhone || null,
    status: "active",
    role: ROLES.SUB_ACCOUNT_ADMIN,
    agency_id: agencyId,
    assigned_subaccounts: [accId],
    subaccount_access: { [accId]: { role: ROLES.SUB_ACCOUNT_ADMIN, assigned_at: now } },
    permissions: {},
    onboarding_completed: true,
    must_change_password: true,
    created_at: now,
    updated_at: now,
  };
  await db.collection("Users").doc(targetUid).set(newOwnerData, { merge: true });
  await stampOwner(targetUid);

  const subAccountName = subAccount.name || "your workspace";
  const loginUrl = staffLoginUrl();
  // setupLink: our one-time link (platform sender) | "firebase": Firebase emails its own "Reset your password" link.
  // A temporary password is never emailed.
  const ownerMail = async (setupLink) => {
    const viaFirebase = setupLink === "firebase";
    const { spec } = accessSteps(setupLink, rawEmail, loginUrl);
    const passwordHtml = viaFirebase ? FIREBASE_RESET_HINT_HTML : `<a href="${escapeHtml(setupLink)}">Set your password</a> (one-time link)`;
    const { subject, html, text } = await buildSystemEmail(db, agencyId, "invite", {
      invitee_name: fullName,
      sub_account_name: subAccountName,
      role: "Sub-Account Owner",
      link: viaFirebase ? loginUrl : setupLink,
      login_details: `<p><strong>Email:</strong> ${escapeHtml(rawEmail)}<br/><strong>Password:</strong> ${passwordHtml}<br/><a href="${escapeHtml(loginUrl)}">Log in</a></p>`,
    }, renderEmail({
      subject: `Your ${subAccountName} owner login details`,
      heading: `Welcome to ${subAccountName}`,
      greeting: `Hello ${fullName},`,
      intro: "Your workspace is ready and you are its owner.",
      rows: [["Workspace", subAccountName], ["Sign-in email", rawEmail], ["Login page", loginUrl]],
      ...spec,
      footer: "You can change your password any time in Settings.",
    }, { brand: subAccountName }), { credential: !viaFirebase });
    return { subject, html, text };
  };
  // The set-password link is a credential (lib/credentialMail): the platform's email service, else Firebase Auth's own
  // email followed by the branded notice above (no link) through the sub-account's sender.
  const delivered = await deliverCredentialEmail({
    to: rawEmail, kind: "password", category: "owner_invite", continueUrl: loginUrl, senderName: subAccountName,
    makeLink: () => passwordSetupLink(rawEmail, loginUrl),
    linkMessage: (link) => ownerMail(link),
    notice: () => ownerMail("firebase"),
    noticeSubAccountId: accId,
  });
  const emailSent = delivered.sent;
  const emailError = delivered.error;
  if (emailSent) await db.collection("Users").doc(targetUid).set({ must_change_password: false, invite_delivery: delivered.delivery }, { merge: true });
  else console.warn("Could not dispatch owner invite email:", emailError);

  let smsSent = false;
  let smsError = null;
  if (cleanPhone) {
    try {
      const { deliverSms } = require("./twilioMessaging");
      // Never a credential by SMS: it goes through the sub-account's own Twilio account (readable by whoever runs it).
      const smsBody = `Hello ${fullName}! Your ${subAccountName} workspace is ready. Check ${rawEmail} for your sign-in details: ${loginUrl}`;
      await deliverSms(accId, {
        to: cleanPhone,
        message: smsBody,
      });
      smsSent = true;
    } catch (err) {
      console.warn("Could not dispatch owner invite SMS:", err.message);
      smsError = err.message;
    }
  }

  return {
    success: true,
    isNew: true,
    emailSent,
    emailError,
    smsSent,
    smsError,
    delivery: delivered.delivery, // "platform_email" | "firebase_auth" | null (see sendStaffAccessEmail)
    // Only handed back when no e-mail reached the owner, so the agency can pass it on itself.
    tempPassword: emailSent ? undefined : tempPassword,
    uid: targetUid,
  };
}

/**
 * GoHighLevel-style owner auto-assign callable:
 * - Agency owner creates/edits a sub-account and provides an owner email.
 * - If that email is already a platform_admin or agency_owner of this agency,
 *   only stamps owner_uid/owner_email on the SubAccount.
 * - If already a user in this agency: promotes/ensures role is
 *   sub_account_admin, assigns the sub-account, stamps owner_uid/owner_email.
 * - Member of ANOTHER agency: refused (one person belongs to one agency -
 *   use a different email).
 * - Brand-new email: creates a real Firebase Auth user WITH a password plus
 *   a sub_account_admin Users doc, and emails the credentials so the owner
 *   can actually sign in.
 */
const assignSubAccountOwner = onCall(async (request) => {
  const { accountId, email, firstName, lastName, phoneNumber, phone } = request.data || {};
  const accId = requireString(accountId, "accountId");
  const caller = await requireSubAccountAdmin(request, accId);
  // Who owns a sub-account is the agency's decision, and the owner is the CURRENT main email: this only (re)creates that
  // owner's login. A different owner comes through subAccountContact (a code to the current email or phone).
  if (!isPlatformAdmin(caller.profile) && !isAgencyOwnerOf(caller.profile, caller.subAccount)) {
    throw new HttpsError("permission-denied", "Only the agency can set up the sub-account's owner. To change the main email, use Change in Business Profile.");
  }
  const currentMain = String(caller.subAccount?.email || caller.subAccount?.owner_email || "").trim().toLowerCase();
  if (currentMain && String(email || "").trim().toLowerCase() !== currentMain) {
    throw new HttpsError("failed-precondition", "The owner is the sub-account's main email. Change the main email first (a code goes to the current one).");
  }

  const result = await provisionSubAccountOwnerInternal(accId, email, {
    firstName,
    lastName,
    phoneNumber: phoneNumber || phone,
    callerProfile: caller.profile,
  });
  await writeAudit({
    agencyId: caller.subAccount?.agency_id || caller.profile?.agency_id, subAccountId: accId, actor: caller,
    action: "team.owner_assigned", targetType: "user", targetId: result?.uid || null,
    summary: `Assigned ${String(email || "").toLowerCase()} as sub-account owner`,
    metadata: { is_new: Boolean(result?.isNew) },
  });
  return result;
});

/**
 * Updates a staff member's role or permissions within this sub-account.
 */
const PROFILE_FIELDS = [
  "first_name", "last_name", "display_name", "full_name", "phone", "phone_number", "extension",
  // "availability" is not stored on the user: it is the person's booking schedule (saveStaffSchedule).
  "avatar_url", "photo_url", "restrict_assigned_data", "call_settings",
  "notifications", "signature",
];

/** Human-readable list of checkboxes that changed between two permission objects (for the audit log). */
function describePermissionChanges(before = {}, after = {}) {
  const out = [];
  for (const moduleId of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const b = before?.[moduleId] || {};
    const a = after?.[moduleId] || {};
    const on = [];
    const off = [];
    for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
      if (GENERIC_ACTIONS.includes(key) || Object.keys(EXTRA_ACTION_MAP[moduleId] || {}).includes(key)) continue;
      const was = b[key] !== false;
      const now = a[key] !== false;
      if (was !== now) (now ? on : off).push(key === "enabled" ? "module" : key);
    }
    if (on.length || off.length) out.push(`${moduleId}${on.length ? ` +${on.join(",")}` : ""}${off.length ? ` -${off.join(",")}` : ""}`);
  }
  return out;
}

const updateSubAccountStaff = onCall(async (request) => {
  const { accountId, uid, role, permissions, status, profile } = request.data || {};
  const accId = requireString(accountId, "accountId");
  const targetUid = requireString(uid, "uid");
  const caller = await requireSubAccountAdmin(request, accId);
  const targetDoc = await loadManageableStaff(caller, accId, targetUid);

  if (role !== undefined && ![ROLES.SUB_ACCOUNT_ADMIN, ROLES.STAFF, ROLES.VIEWER].includes(role)) {
    throw new HttpsError("invalid-argument", "Role must be Sub-Account Admin, Staff, or Viewer.");
  }
  if (status !== undefined && !["active", "suspended"].includes(status)) {
    throw new HttpsError("invalid-argument", "status must be 'active' or 'suspended'.");
  }
  if (targetUid === caller.uid && ((status !== undefined && status !== "active") || (role !== undefined && !isPlatformAdmin(caller.profile) && !isAgencyOwner(caller.profile) && role !== ROLES.SUB_ACCOUNT_ADMIN))) {
    throw new HttpsError("failed-precondition", "You can't disable yourself or remove your own admin role. Ask another admin.");
  }
  if (permissions !== undefined && (typeof permissions !== "object" || permissions === null || Array.isArray(permissions))) {
    throw new HttpsError("invalid-argument", "permissions must be an object.");
  }

  // Everything here is scoped to THIS sub-account (GHL: per-location role). Before, an admin of
  // sub-account A could change someone's role/status/permissions in every other sub-account too.
  const patch = { updated_at: new Date().toISOString() };
  const currentSubAccess = targetDoc.subaccount_access || {};
  const currentAccAccess = currentSubAccess[accId] || {};
  patch.subaccount_access = {
    ...currentSubAccess,
    [accId]: {
      ...currentAccAccess,
      ...(role !== undefined ? { role } : {}),
      ...(permissions !== undefined ? { permissions: normalizeStaffPermissions(permissions) } : {}),
      ...(status !== undefined ? { status } : {}),
      updated_at: new Date().toISOString(),
    }
  };
  // Suspending someone in this sub-account removes their access here only; reactivating restores it.
  if (status !== undefined) {
    const assigned = assignedSubaccountsOf(targetDoc);
    patch.assigned_subaccounts = status === "suspended" ? assigned.filter((id) => id !== accId) : Array.from(new Set([...assigned, accId]));
  }
  // Name, phone, "only assigned data" etc. are account-wide: for someone from another agency they would change how
  // that person works in their own agency too, so only their entry for this sub-account is written here.
  const profileLocked = isCrossAgencyMember(caller, targetDoc) && !isPlatformAdmin(caller.profile);
  if (profile && typeof profile === "object" && !profileLocked) {
    Object.assign(patch, sanitizeStaffProfile(profile));
    const rawP = patch.phone_number || patch.phone;
    if (rawP) {
      const cleanP = normalizePhoneNumber(rawP);
      if (cleanP) {
        patch.phone_number = cleanP;
        patch.phone = cleanP;
      }
    }
  }

  if (profile?.availability) await saveStaffSchedule(accId, targetUid, profile.availability, caller.subAccount?.agency_id || targetDoc.agency_id);
  // subaccount_access[accId] is written whole through a field path: set(..., { merge: true }) deep-merges maps, so
  // a module or checkbox dropped from the new permissions would otherwise keep its old (possibly granting) value.
  const { subaccount_access: nextSubAccess, ...flatPatch } = patch;
  const userRef = db.collection("Users").doc(targetUid);
  const batch = db.batch();
  batch.set(userRef, flatPatch, { merge: true });
  batch.update(userRef, { [`subaccount_access.${accId}`]: nextSubAccess[accId] });
  await batch.commit();
  const prevRole = currentAccAccess.role || targetDoc.role;
  const permChanges = permissions !== undefined
    ? describePermissionChanges(currentAccAccess.permissions || targetDoc.permissions || {}, patch.subaccount_access[accId].permissions)
    : [];
  await writeAudit({
    agencyId: caller.subAccount?.agency_id || targetDoc.agency_id, subAccountId: accId, actor: caller,
    action: role !== undefined && role !== prevRole ? "team.role_changed" : "team.staff_updated",
    targetType: "user", targetId: targetUid,
    summary: `Updated ${targetDoc.email || targetDoc.display_name || targetUid}${role !== undefined ? ` (role ${prevRole || "none"} -> ${role})` : ""}${status !== undefined ? ` (status ${status})` : ""}${permChanges.length ? ` (permissions: ${permChanges.join("; ").slice(0, 300)})` : ""}`,
    metadata: { role, previous_role: prevRole, status, permission_changes: permChanges },
  });
  return { success: true, uid: targetUid, ...patch };
});

/**
 * Assigns an existing member of the caller's agency to this sub-account.
 */
const assignSubAccountStaff = onCall(async (request) => {
  const { accountId, uid } = request.data || {};
  const accId = requireString(accountId, "accountId");
  const targetUid = requireString(uid, "uid");
  const caller = await requireSubAccountAdmin(request, accId);
  const sub = await loadSubAccount(accId);
  const target = await getUserDoc(targetUid);
  if (!target) throw new HttpsError("not-found", "User not found.");
  if (target.role === ROLES.PLATFORM_ADMIN || target.role === ROLES.AGENCY_OWNER) {
    throw new HttpsError("failed-precondition", "Agency owners already have access to every sub-account.");
  }
  if (!isPlatformAdmin(caller.profile) && (!sub?.agency_id || target.agency_id !== sub.agency_id)) {
    throw new HttpsError("permission-denied", "That user is not part of this agency.");
  }
  const next = Array.from(new Set([...assignedSubaccountsOf(target), accId]));
  await db.collection("Users").doc(targetUid).set(
    { assigned_subaccounts: next, updated_at: new Date().toISOString() },
    { merge: true }
  );
  await writeAudit({
    agencyId: sub?.agency_id || target.agency_id, subAccountId: accId, actor: caller, action: "team.staff_assigned",
    targetType: "user", targetId: targetUid, summary: `Gave ${target.email || targetUid} access to the sub-account`,
  });
  return { success: true, uid: targetUid, assigned_subaccounts: next };
});

/**
 * Removes a staff member from this sub-account.
 */
const removeSubAccountStaff = onCall(async (request) => {
  const { accountId, uid } = request.data || {};
  const accId = requireString(accountId, "accountId");
  const targetUid = requireString(uid, "uid");
  const caller = await requireSubAccountAdmin(request, accId);
  if (targetUid === caller.uid) {
    throw new HttpsError("failed-precondition", "You cannot remove yourself from the sub-account.");
  }
  const targetDoc = await loadManageableStaff(caller, accId, targetUid);

  const currentAssigned = Array.isArray(targetDoc.assigned_subaccounts) ? targetDoc.assigned_subaccounts : [];
  const nextAssigned = currentAssigned.filter((id) => id !== accId);

  // update() with a field path really removes the entry. (set({ subaccount_access: {...} }, { merge: true }) deep-merges
  // maps, so the removed person's subaccount_access[accId] - which alone grants access - used to survive the removal.)
  const { FieldValue } = require("firebase-admin/firestore");
  await db.collection("Users").doc(targetUid).update({
    assigned_subaccounts: nextAssigned,
    [`subaccount_access.${accId}`]: FieldValue.delete(),
    updated_at: new Date().toISOString(),
  });

  await writeAudit({
    agencyId: caller.subAccount?.agency_id || targetDoc.agency_id, subAccountId: accId, actor: caller, action: "team.staff_removed",
    targetType: "user", targetId: targetUid, summary: `Removed ${targetDoc.email || targetDoc.display_name || targetUid} from the sub-account`,
  });
  return { success: true, uid: targetUid, removedFrom: accId, remaining: nextAssigned };
});

/**
 * Creates and onboards a new team member with immediate credentials,
 * assigns their role and sub-accounts, and sends a joining email with login creds.
 * Callable by: platform_admin or agency_owner.
 */
const addTeamMember = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  const callerProfile = caller.profile;
  const now = new Date().toISOString();
  const isCallerPlatformAdmin = isPlatformAdmin(callerProfile);
  const isCallerAgencyOwner = isAgencyOwner(callerProfile);

  if (!isCallerPlatformAdmin && !isCallerAgencyOwner) {
    throw new HttpsError(
      "permission-denied",
      "Only Platform Admins and Agency Owners can add new team members."
    );
  }

  const {
    email,
    firstName,
    lastName,
    phoneNumber,
    role = ROLES.STAFF,
    agencyId,
    assignedSubaccounts = [],
    permissions = {},
    password,
  } = request.data || {};

  const cleanEmail = requireString(email, "email").toLowerCase();
  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!EMAIL_REGEX.test(cleanEmail)) {
    throw new HttpsError("invalid-argument", "A valid email address is required.");
  }

  if (!VALID_ROLES.includes(role)) {
    throw new HttpsError("invalid-argument", `Invalid role: ${role}`);
  }

  // Only a platform admin creates platform admins. An agency owner may add another owner (GHL
  // "Agency Admin") to THEIR OWN agency - the agency id is forced below.
  if (role === ROLES.PLATFORM_ADMIN && !isCallerPlatformAdmin) {
    throw new HttpsError("permission-denied", "Only Platform Admins can assign the Platform Admin role.");
  }

  // Determine target agency
  let targetAgencyId = null;
  if (role !== ROLES.PLATFORM_ADMIN) {
    targetAgencyId = isCallerPlatformAdmin
      ? (agencyId || callerProfile.agency_id || null)
      : callerProfile.agency_id; // an agency owner can only ever add people to their own agency
    if (!targetAgencyId) {
      throw new HttpsError("invalid-argument", "An agency must be specified for this team member.");
    }
  }

  const rawPhone = phoneNumber ? String(phoneNumber).trim() : null;
  const cleanPhone = rawPhone ? normalizePhoneNumber(rawPhone) : null;
  // Firebase Auth E.164 requires + followed by 8-15 digits
  const isValidE164 = Boolean(cleanPhone && /^\+[1-9]\d{7,14}$/.test(cleanPhone));

  const fullName = [firstName, lastName].filter(Boolean).join(" ").trim() || cleanEmail.split("@")[0];

  // Generate a secure temporary password if not provided
  let finalPassword = password?.trim();
  let passwordWasGenerated = false;
  if (!finalPassword) {
    finalPassword = generateTempPassword();
    passwordWasGenerated = true;
  } else if (finalPassword.length < 6) {
    throw new HttpsError("invalid-argument", "Password must be at least 6 characters.");
  }

  let authUser = null;
  let isExisting = false;

  try {
    authUser = await admin.auth().getUserByEmail(cleanEmail);
    isExisting = true;
  } catch {}

  if (isExisting && authUser && !isCallerPlatformAdmin) {
    // An agency owner may only touch accounts that already belong to THEIR
    // agency. Otherwise entering someone else's email would reset that
    // person's password (account takeover).
    const existingProfile = await getUserDoc(authUser.uid);
    const sameAgency = existingProfile && existingProfile.agency_id === targetAgencyId;
    const privileged =
      existingProfile &&
      (existingProfile.role === ROLES.PLATFORM_ADMIN || existingProfile.role === ROLES.AGENCY_OWNER);
    if (!sameAgency || privileged) {
      throw new HttpsError(
        "already-exists",
        "This email already belongs to another account. Ask the person to sign up themselves, or use a different email."
      );
    }
  }

  if (isExisting && authUser) {
    // Existing login: their password is THEIRS. Before, re-adding an existing teammate silently
    // reset their password and showed the new one to the admin (who could then log in as them).
    finalPassword = null;
    passwordWasGenerated = false;
  } else {
    if (role !== ROLES.PLATFORM_ADMIN && role !== ROLES.AGENCY_OWNER && targetAgencyId) {
      await require("./billing/hooks").checkLimit(targetAgencyId, "users"); // plan seat limit
    }
    // Create new Firebase Auth user
    const createPayload = {
      email: cleanEmail,
      password: finalPassword,
      displayName: fullName,
    };
    if (isValidE164) {
      createPayload.phoneNumber = cleanPhone;
    }

    try {
      authUser = await admin.auth().createUser(createPayload);
    } catch (authCreateErr) {
      // If creation failed and phoneNumber was included, retry without phone
      if (createPayload.phoneNumber) {
        console.warn("Retrying createUser without phoneNumber due to:", authCreateErr.message);
        delete createPayload.phoneNumber;
        try {
          authUser = await admin.auth().createUser(createPayload);
        } catch (retryErr) {
          throw new HttpsError("invalid-argument", `Could not create authentication user: ${retryErr.message}`);
        }
      } else {
        throw new HttpsError("invalid-argument", `Could not create authentication user: ${authCreateErr.message}`);
      }
    }
  }

  // Only the sub-accounts explicitly chosen - and only ones in the target
  // agency. Nothing is auto-assigned (agency owners already see everything).
  const subAccountsList = Array.isArray(assignedSubaccounts) ? Array.from(new Set(assignedSubaccounts)) : [];
  if (role !== ROLES.PLATFORM_ADMIN && role !== ROLES.AGENCY_OWNER) {
    await assertSubAccountsInAgency(subAccountsList, targetAgencyId);
  }

  const userData = {
    email: cleanEmail,
    phone_number: cleanPhone || null,
    phone: cleanPhone || null,
    first_name: firstName?.trim() || null,
    last_name: lastName?.trim() || null,
    display_name: fullName,
    status: "active",
    role,
    agency_id: targetAgencyId,
    assigned_subaccounts: subAccountsList,
    permissions: permissions || {},
    onboarding_completed: true,
    ...(passwordWasGenerated ? { must_change_password: true } : {}),
    updated_at: now,
    ...(isExisting ? {} : { created_at: now }),
  };

  await db.collection("Users").doc(authUser.uid).set(userData, { merge: true });

  // Get agency name if available
  let agencyName = "Nirantar CRM Agency";
  if (targetAgencyId) {
    try {
      const agSnap = await db.collection("Agency").doc(targetAgencyId).get();
      if (agSnap.exists) {
        agencyName = agSnap.data().name || agencyName;
      }
    } catch {}
  }

  // Attempt to send the joining email
  let emailSent = false;
  let emailError = null;

  const roleLabels = {
    platform_admin: "Platform Administrator",
    agency_owner: "Agency Owner",
    sub_account_admin: "Sub-Account Admin",
    staff: "Staff Member",
    viewer: "Viewer (Read Only)",
  };
  const roleDisplay = roleLabels[role] || role;

  const loginUrl = staffLoginUrl();

  // New people get a one-time set-password link - never a password (a generated one, or one the admin typed);
  // existing people keep signing in with their own password.
  //   setupLink: our one-time link (platform sender) | "firebase": Firebase emails its own "Reset your password"
  //   link (lib/credentialMail) | null: an existing login, no credential.
  const teamMail = async (setupLink) => {
    const ownLink = Boolean(setupLink && setupLink !== "firebase");
    const { spec } = accessSteps(setupLink, cleanEmail, loginUrl);
    const passwordHtml = !setupLink
      ? "Use your existing password"
      : ownLink ? `<a href="${escapeHtml(setupLink)}">Set your password</a>` : FIREBASE_RESET_HINT_HTML;
    const { subject, html, text } = await buildSystemEmail(db, targetAgencyId, "invite", {
      invitee_name: fullName,
      sub_account_name: agencyName,
      role: roleDisplay,
      link: ownLink ? setupLink : loginUrl,
      login_details: `<p><strong>Email:</strong> ${escapeHtml(cleanEmail)}<br/><strong>Password:</strong> ${passwordHtml}<br/><a href="${escapeHtml(loginUrl)}">Log in</a></p>`,
    }, renderEmail({
      subject: `Welcome to ${agencyName}`,
      heading: `Welcome to ${agencyName}`,
      greeting: `Hello ${fullName},`,
      intro: `You have been added to ${agencyName} as a ${roleDisplay}. Your account is active and ready to use.`,
      rows: [["Sign-in email", cleanEmail], ["Role", roleDisplay], ["Login page", loginUrl]],
      ...spec,
      footer: `This invitation was sent by ${callerProfile.display_name || callerProfile.email || agencyName}.`,
    }, { brand: agencyName }), { credential: ownLink });
    return { subject, html, text };
  };

  let delivery = null;
  if (isExisting) {
    // An existing login: a notice only (their password is theirs), through the usual sender.
    try {
      await sendEmailInternal({ to: cleanEmail, ...(await teamMail(null)), senderName: agencyName, subAccountId: subAccountsList[0] || null, category: "notification" });
      emailSent = true;
      delivery = "tenant";
    } catch (err) {
      console.warn("Could not dispatch joining email:", err.message);
      emailError = err.userMessage || err.message;
    }
  } else {
    // The set-password link is a credential (lib/credentialMail): the platform's email service, else Firebase Auth's own
    // email followed by the branded notice (no link) through the agency's / first sub-account's sender.
    const delivered = await deliverCredentialEmail({
      to: cleanEmail, kind: "password", category: "team_invite", continueUrl: loginUrl, senderName: agencyName,
      makeLink: () => passwordSetupLink(cleanEmail, loginUrl),
      linkMessage: (link) => teamMail(link),
      notice: () => teamMail("firebase"),
      noticeSubAccountId: subAccountsList[0] || (targetAgencyId ? agencyDefaultKey(targetAgencyId) : null),
    });
    emailSent = delivered.sent;
    emailError = delivered.error;
    delivery = delivered.delivery;
    if (emailSent) await db.collection("Users").doc(authUser.uid).set({ must_change_password: false, invite_delivery: delivery }, { merge: true });
    else console.warn("Could not dispatch joining email:", emailError);
  }

  await writeAudit({
    agencyId: targetAgencyId, actor: caller, action: isExisting ? "team.member_updated" : "team.member_added",
    targetType: "user", targetId: authUser.uid, summary: `${isExisting ? "Updated" : "Added"} team member ${cleanEmail} as ${role}`,
    metadata: { role, sub_accounts: subAccountsList.length, email_sent: emailSent },
  });

  return {
    success: true,
    isNew: !isExisting,
    member: {
      id: authUser.uid,
      uid: authUser.uid,
      ...userData,
    },
    // Only returned when nothing reached the person, so the admin can pass it on.
    tempPassword: emailSent || !finalPassword ? undefined : finalPassword,
    emailSent,
    emailError,
    delivery, // "platform_email" | "firebase_auth" | "tenant" (existing login, notice only) | null
  };
});

/**
 * Platform admin only. One-off / repeatable clean-up for data created before
 * strict agency isolation:
 *   { dryRun: true }                       -> report only
 *   { agencyId }                           -> stamp every sub-account that has
 *                                             no agency_id with that agency
 *   { agencyId, adoptDefaults: true }      -> also move the legacy platform-level
 *                                             "agency_default" Twilio/Email records
 *                                             into that agency's own default
 * Always strips assigned_subaccounts entries that point at another agency.
 */
const repairTenantData = onCall(async (request) => {
  const caller = await requireActiveUser(request);
  if (!isPlatformAdmin(caller.profile)) {
    throw new HttpsError("permission-denied", "Platform admin only.");
  }
  const { agencyId, dryRun = false, adoptDefaults = false } = request.data || {};
  if (agencyId) {
    const ag = await db.collection("Agency").doc(agencyId).get();
    if (!ag.exists) throw new HttpsError("not-found", "Agency not found.");
  }

  const subSnap = await db.collection("SubAccount").get();
  const agencyOf = {};
  const orphans = [];
  subSnap.docs.forEach((d) => {
    agencyOf[d.id] = d.data().agency_id || null;
    if (!d.data().agency_id) orphans.push(d.id);
  });

  const report = { orphanSubAccounts: orphans, stamped: 0, usersCleaned: 0, defaultsMoved: 0, dryRun: Boolean(dryRun) };

  if (agencyId && !dryRun) {
    for (const id of orphans) {
      await db.collection("SubAccount").doc(id).set({ agency_id: agencyId }, { merge: true });
      agencyOf[id] = agencyId;
      report.stamped += 1;
    }
  }

  const usersSnap = await db.collection("Users").get();
  for (const doc of usersSnap.docs) {
    const u = doc.data() || {};
    if (u.role === ROLES.PLATFORM_ADMIN) continue;
    const assigned = Array.isArray(u.assigned_subaccounts) ? u.assigned_subaccounts : [];
    const kept = assigned.filter((id) => agencyOf[id] && agencyOf[id] === u.agency_id);
    if (kept.length !== assigned.length) {
      report.usersCleaned += 1;
      if (!dryRun) await doc.ref.set({ assigned_subaccounts: kept }, { merge: true });
    }
  }

  if (agencyId && adoptDefaults && !dryRun) {
    for (const coll of ["TwilioCredentials", "EmailSettings"]) {
      const snap = await db.collection(coll).where("sub_account_id", "==", "agency_default").get();
      for (const d of snap.docs) {
        await d.ref.set({ sub_account_id: agencyDefaultKey(agencyId), agency_id: agencyId }, { merge: true });
        report.defaultsMoved += 1;
      }
    }
  }
  return report;
});

/**
 * Creates a secure, preconfigured invitation link for a sub-account.
 * Caller must be platform_admin, agency_owner, or sub_account_admin for accountId.
 */
const createSubAccountInvite = onCall(async (request) => {
  const {
    accountId,
    role = ROLES.STAFF,
    permissions = {},
    expiresInDays = 7,
    maxUses = 1,
    restrictEmail = null,
    label = ""
  } = request.data || {};

  const accId = requireString(accountId, "accountId");
  const caller = await requireSubAccountAdmin(request, accId);
  const subAccount = await loadSubAccount(accId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");

  const ALLOWED_STAFF_ROLES = [ROLES.SUB_ACCOUNT_ADMIN, ROLES.STAFF, ROLES.VIEWER];
  if (!ALLOWED_STAFF_ROLES.includes(role)) {
    throw new HttpsError("invalid-argument", "Can only invite with Sub-Account Admin, Staff, or Viewer roles.");
  }

  const token = `inv_${crypto.randomBytes(24).toString("base64url")}`;
  const now = new Date();
  const expiresAt = expiresInDays && Number(expiresInDays) > 0
    ? new Date(now.getTime() + Number(expiresInDays) * 86400000).toISOString()
    : null;

  const inviteDoc = {
    token,
    sub_account_id: accId,
    sub_account_name: subAccount.name || "Sub-Account",
    agency_id: subAccount.agency_id || caller.profile.agency_id || null,
    role,
    permissions: normalizeStaffPermissions(permissions),
    created_by_uid: caller.uid,
    created_by_name: caller.profile.display_name || caller.profile.full_name || caller.email || "Admin",
    created_at: now.toISOString(),
    expires_at: expiresAt,
    max_uses: Number(maxUses) >= 0 ? Number(maxUses) : 1,
    used_count: 0,
    used_by: [],
    status: "active",
    restrict_email: restrictEmail ? String(restrictEmail).trim().toLowerCase() : null,
    label: label ? String(label).trim() : `${role === ROLES.SUB_ACCOUNT_ADMIN ? "Admin" : "Staff"} Invite`
  };

  const ref = await db.collection("SubAccountInvitations").add(inviteDoc);
  await writeAudit({
    agencyId: inviteDoc.agency_id, subAccountId: accId, actor: caller, action: "team.invite_link_created",
    targetType: "invite", targetId: ref.id,
    summary: `Created a ${role} invite link (${inviteDoc.max_uses || "unlimited"} use${inviteDoc.max_uses === 1 ? "" : "s"})`,
    metadata: { role, max_uses: inviteDoc.max_uses, expires_at: expiresAt, email_restricted: Boolean(inviteDoc.restrict_email) },
  });

  return {
    success: true,
    inviteId: ref.id,
    token,
    inviteDoc: { id: ref.id, ...inviteDoc }
  };
});

/**
 * Public preview of an invitation token (safe sanitized metadata).
 */
const getSubAccountInvite = onCall(async (request) => {
  const token = requireString(request.data?.token, "token");
  const snap = await db.collection("SubAccountInvitations").where("token", "==", token).limit(1).get();
  if (snap.empty) {
    return { valid: false, reason: "not-found" };
  }

  const doc = snap.docs[0];
  const data = doc.data() || {};

  if (data.status === "revoked") {
    return { valid: false, reason: "revoked" };
  }
  if (data.status === "exhausted" || (data.max_uses > 0 && data.used_count >= data.max_uses)) {
    return { valid: false, reason: "exhausted" };
  }
  if (data.expires_at && new Date() > new Date(data.expires_at)) {
    return { valid: false, reason: "expired" };
  }

  return {
    valid: true,
    inviteId: doc.id,
    sub_account_id: data.sub_account_id,
    sub_account_name: data.sub_account_name,
    role: data.role,
    role_label: data.role === ROLES.SUB_ACCOUNT_ADMIN ? "Sub-Account Admin" : data.role === ROLES.VIEWER ? "Viewer" : "Staff",
    created_by_name: data.created_by_name,
    expires_at: data.expires_at,
    // The restricted address itself is never shown to someone who only holds the link; a masked hint is enough.
    email_restricted: Boolean(data.restrict_email),
    restrict_email_hint: data.restrict_email ? maskEmail(data.restrict_email) : null,
    max_uses: data.max_uses,
    used_count: data.used_count,
    label: data.label
  };
});

/**
 * Accepts an invitation and joins the sub-account.
 * Callable by any authenticated user.
 */
const acceptSubAccountInvite = onCall(async (request) => {
  const caller = await requireAuth(request);
  const token = requireString(request.data?.token, "token");
  const uid = caller.uid;

  const result = await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(db.collection("SubAccountInvitations").where("token", "==", token).limit(1));
    if (snap.empty) {
      throw new HttpsError("not-found", "Invitation link not found or invalid.");
    }

    const inviteDocRef = snap.docs[0].ref;
    const inviteData = snap.docs[0].data() || {};

    if (inviteData.status === "revoked") {
      throw new HttpsError("failed-precondition", "This invitation link has been revoked by an administrator.");
    }
    if (inviteData.status === "exhausted" || (inviteData.max_uses > 0 && inviteData.used_count >= inviteData.max_uses)) {
      throw new HttpsError("failed-precondition", "This invitation link has reached its maximum number of uses.");
    }
    if (inviteData.expires_at && new Date() > new Date(inviteData.expires_at)) {
      throw new HttpsError("failed-precondition", "This invitation link has expired.");
    }

    const userDocRef = db.collection("Users").doc(uid);
    const userSnap = await transaction.get(userDocRef);
    const now = new Date().toISOString();
    let userData = {};
    if (userSnap.exists) {
      userData = userSnap.data() || {};
    } else {
      userData = {
        email: caller.token?.email || "",
        display_name: caller.token?.name || caller.token?.email?.split("@")[0] || "Team Member",
        created_at: now,
      };
    }

    // An invite link must never undo an admin's decision: a suspended user stays suspended (this used to flip them
    // straight back to "active").
    if (userSnap.exists && ["suspended", "removed", "disabled", "rejected", "deleted"].includes(userData.status)) {
      throw new HttpsError("permission-denied", "Your account is suspended. Contact your administrator.");
    }

    // Who is this person relative to the inviting agency?
    //  - brand new, or a placeholder agency the sign-up created (agency_owner who never finished
    //    onboarding or has no sub-accounts): they ARE the invitee, so the invite sets their agency, role and permissions.
    //  - already part of the inviting agency (or platform admin): only gets this sub-account added.
    //  - an established member of ANOTHER agency: joins this sub-account via assigned_subaccounts & subaccount_access,
    //    without losing their own agency or having their top-level role overwritten.
    const inviteAgencyId = inviteData.agency_id || null;
    const callerIsPlatformAdmin = userData.role === ROLES.PLATFORM_ADMIN;
    // "Placeholder" = the throw-away agency our sign-up created a moment ago for someone who actually
    // came to join via this link: no sub-accounts, no other users and never started a trial/plan.
    // A real agency owner (even one with no sub-accounts yet) is never demoted by accepting a link.
    let isPlaceholderOwner = false;
    let placeholderAgencyId = null;
    const hasOwnSubAccounts = Array.isArray(userData.assigned_subaccounts) && userData.assigned_subaccounts.length > 0;
    if (userData.role === ROLES.AGENCY_OWNER && userData.agency_id && userData.agency_id !== inviteData.agency_id && !hasOwnSubAccounts) {
      const [subSnap, teamSnap, billSnap] = await Promise.all([
        transaction.get(db.collection("SubAccount").where("agency_id", "==", userData.agency_id).limit(1)),
        transaction.get(db.collection("Users").where("agency_id", "==", userData.agency_id).limit(2)),
        transaction.get(db.collection("BillingAccount").doc(`agency_${userData.agency_id}`)),
      ]);
      const onlyMe = teamSnap.docs.every((d) => d.id === uid);
      const neverPaid = !billSnap.exists || ["incomplete", "none"].includes(billSnap.data().status);
      if (subSnap.empty && onlyMe && neverPaid) {
        isPlaceholderOwner = true;
        placeholderAgencyId = userData.agency_id;
      }
    }
    const callerIsSameAgency = Boolean(userData.agency_id && inviteAgencyId && userData.agency_id === inviteAgencyId);
    const adoptsInvite = !callerIsPlatformAdmin && !callerIsSameAgency && (!userSnap.exists || isPlaceholderOwner || !userData.role);
    if (inviteAgencyId && (adoptsInvite || (userData.agency_id && userData.agency_id !== inviteAgencyId))) {
      await require("./billing/hooks").checkLimit(inviteAgencyId, "users"); // plan seat limit - links used to bypass it
    }

    if (inviteData.restrict_email) {
      // The address must be the one on the sign-in token AND the person must have proven they own it. Otherwise
      // anyone holding the link could sign up with the restricted address, which they do not own, and get in.
      const tokenEmail = String(caller.token?.email || "").toLowerCase().trim();
      if (!tokenEmail || tokenEmail !== inviteData.restrict_email) {
        // Do not echo the restricted address back: the link holder is exactly who it is hidden from.
        throw new HttpsError("permission-denied", `This invitation is restricted to a specific email address (${maskEmail(inviteData.restrict_email)}). You are logged in as ${tokenEmail || "another account"}.`);
      }
      const provider = caller.token?.firebase?.sign_in_provider;
      const verified = caller.token?.email_verified === true || provider === "google.com" || provider === "apple.com";
      if (!verified) {
        throw new HttpsError("failed-precondition", "Verify your email address first: open the verification link we sent you, then accept the invitation again.", { reason: "email-not-verified" });
      }
    }

    const accId = inviteData.sub_account_id;
    const currentAssigned = Array.isArray(userData.assigned_subaccounts) ? userData.assigned_subaccounts : [];
    const nextAssigned = Array.from(new Set([...currentAssigned, accId]));

    const currentSubAccess = userData.subaccount_access || {};
    const nextSubAccess = {
      ...currentSubAccess,
      [accId]: {
        role: inviteData.role,
        permissions: inviteData.permissions || {},
        joined_at: now,
        via_invite: token
      }
    };

    const userPatch = {
      email: userData.email || caller.token?.email || null,
      display_name: userData.display_name || caller.token?.name || null,
      assigned_subaccounts: nextAssigned,
      subaccount_access: nextSubAccess,
      status: "active",
      updated_at: now
    };

    // Role and permissions are account-wide on the profile, so they are only taken from the link by the invitee
    // themselves (see adoptsInvite above). An existing member keeps their own role and permissions and just gains
    // this sub-account (their role *here* is recorded in subaccount_access). Before, a viewer of sub-account A who
    // used an admin link for sub-account B became admin of A as well.
    if (adoptsInvite) {
      if (inviteAgencyId) userPatch.agency_id = inviteAgencyId;
      userPatch.role = inviteData.role;
      userPatch.permissions = inviteData.permissions || {};
      userPatch.onboarding_completed = true;
    } else if (!callerIsPlatformAdmin && !userData.agency_id && inviteAgencyId) {
      userPatch.agency_id = inviteAgencyId;
    }

    // mergeFields replaces each listed field whole: this sub-account's access entry and the permissions map are
    // written as given, so boxes left over from an earlier membership don't carry over. Other sub-accounts' entries stay.
    const writtenPatch = { ...userPatch, subaccount_access: { [accId]: nextSubAccess[accId] } };
    const mergeFields = Object.keys(userPatch).filter((k) => k !== "subaccount_access");
    mergeFields.push(`subaccount_access.${accId}`); // sub-account ids are plain document ids (no dots)
    transaction.set(userDocRef, writtenPatch, { mergeFields });
    // The throw-away agency from sign-up goes away instead of lingering as an empty tenant.
    if (adoptsInvite && placeholderAgencyId) {
      transaction.delete(db.collection("Agency").doc(placeholderAgencyId));
      transaction.delete(db.collection("BillingAccount").doc(`agency_${placeholderAgencyId}`));
    }

    const newUsedCount = (inviteData.used_count || 0) + 1;
    const nextUsedBy = Array.isArray(inviteData.used_by) ? [...inviteData.used_by] : [];
    nextUsedBy.push({
      uid,
      email: userData.email || caller.token?.email || "Unknown",
      used_at: now
    });

    const isExhausted = inviteData.max_uses > 0 && newUsedCount >= inviteData.max_uses;
    transaction.update(inviteDocRef, {
      used_count: newUsedCount,
      used_by: nextUsedBy,
      status: isExhausted ? "exhausted" : "active",
      updated_at: now
    });

    return {
      subAccountId: accId,
      subAccountName: inviteData.sub_account_name,
      role: inviteData.role,
      agencyId: inviteAgencyId,
      inviteId: inviteDocRef.id
    };
  });

  try {
    await db.collection("Activity").add({
      sub_account_id: result.subAccountId,
      type: "team",
      action: "invite_accepted",
      user_id: uid,
      email: caller.token?.email || "",
      role: result.role,
      created_date: new Date().toISOString()
    });
  } catch (e) {
    console.warn("Could not write Activity record:", e);
  }

  await writeAudit({
    agencyId: result.agencyId, subAccountId: result.subAccountId, actor: caller, action: "team.invite_accepted",
    targetType: "invite", targetId: result.inviteId, summary: `${caller.token?.email || uid} joined as ${result.role} via invite link`,
    metadata: { role: result.role },
  });
  const { agencyId: _agencyId, inviteId: _inviteId, ...publicResult } = result;
  return { success: true, ...publicResult };
});

/**
 * Lists all invitation links for a sub-account.
 */
const listSubAccountInvites = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  await requireSubAccountAdmin(request, accountId);

  const snap = await db.collection("SubAccountInvitations")
    .where("sub_account_id", "==", accountId)
    .get();

  const invites = snap.docs.map((d) => ({
    id: d.id,
    ...d.data()
  })).sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

  return { invites };
});

/**
 * Revokes an invitation link immediately.
 */
const revokeSubAccountInvite = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  const inviteId = requireString(request.data?.inviteId, "inviteId");
  const revoker = await requireSubAccountAdmin(request, accountId);

  const docRef = db.collection("SubAccountInvitations").doc(inviteId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", "Invitation not found.");
  }
  const data = snap.data();
  if (data.sub_account_id !== accountId) {
    throw new HttpsError("permission-denied", "Invitation does not belong to this sub-account.");
  }

  await docRef.update({
    status: "revoked",
    revoked_at: new Date().toISOString()
  });

  await writeAudit({
    agencyId: data.agency_id || revoker.subAccount?.agency_id, subAccountId: accountId, actor: revoker,
    action: "team.invite_revoked", targetType: "invite", targetId: inviteId, summary: `Revoked invite link "${data.label || inviteId}"`,
  });
  return { success: true, inviteId };
});

module.exports = {
  getUserDoc,
  brandOfLogin,
  existingLoginProblem,
  EMAIL_PROVING_PROVIDERS,
  countActivePlatformAdmins,
  bootstrapFirstAdmin,
  ensureUserProfile,
  listUsers,
  setUserStatus,
  listSubAccountStaff,
  inviteSubAccountStaff,
  resendStaffInvite,
  sanitizeStaffProfile,
  scheduleToAvailability,
  availabilityToSchedule,
  requestPasswordReset,
  normalizeStaffPermissions,
  describePermissionChanges, // access/requestAccess.js audits granted access requests the same way
  PERMISSION_ACTION_MAP, // ...and reads which checkbox drives which rule key
  EXTRA_ACTION_MAP,
  assignSubAccountOwner,
  provisionSubAccountOwnerInternal,
  updateSubAccountStaff,
  assignSubAccountStaff,
  removeSubAccountStaff,
  addTeamMember,
  repairTenantData,
  createSubAccountInvite,
  getSubAccountInvite,
  acceptSubAccountInvite,
  listSubAccountInvites,
  revokeSubAccountInvite,
};
