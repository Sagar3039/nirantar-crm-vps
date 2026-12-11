import React, { createContext, useState, useContext, useEffect, useCallback, useMemo, useRef } from 'react';
import { auth } from '@/lib/firebase';
import { onAuthStateChanged, signOut, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword, createUserWithEmailAndPassword, updateProfile, signInWithCustomToken } from 'firebase/auth';
import { vpsCallable, errorCode } from "@/lib/vpsCallable";
import { readOwnProfile, watchOwnProfile, patchOwnProfile } from "@/lib/tenancyApi";
import { setTenantContext } from '@/lib/tenantScope';
import { needsPhoneVerification as needsPhoneVerificationRule } from '@/lib/phoneVerification';
import { sendOtp as sendOtpApi, verifyOtp as verifyOtpApi, linkPhoneNumber as linkPhoneNumberApi, sendEmailCode, verifyEmailCode } from '@/lib/otpService';
import { queryClientInstance } from '@/lib/query-client';
import { clearRecordingCache } from '@/lib/recordingService';
import {
  PROFILE_SYNC_KEY, readCachedAuthConfig, writeCachedAuthConfig, profileRecentlySynced, markProfileSynced,
  clearProfileSynced, canRenderFromStoredProfile,
} from '@/lib/authBoot';
import { forgetPushOnSignOut } from '@/lib/push/signOut';
import { forgetSignedIn, rememberSignedIn } from '@/lib/signedInHint';

const safeSession = () => { try { return window.sessionStorage; } catch { return null; } };
const safeLocal = () => { try { return window.localStorage; } catch { return null; } };

/** Set by the invite page before sign-up so the first profile joins the inviting agency instead of creating one. */
export const PENDING_INVITE_KEY = 'nirantar_pending_invite';
const pendingInviteToken = () => { try { return sessionStorage.getItem(PENDING_INVITE_KEY) || undefined; } catch { return undefined; } };

/** Affiliate code from /signup?ref=CODE (saved by Login.jsx); sent with the first profile so the new agency is attributed. */
export const REFERRAL_KEY = 'nirantar_ref';
const pendingReferral = () => { try { return localStorage.getItem(REFERRAL_KEY) || undefined; } catch { return undefined; } };
const clearReferral = () => { try { localStorage.removeItem(REFERRAL_KEY); } catch { /* storage unavailable */ } };
const profileRequest = () => ({ inviteToken: pendingInviteToken(), ref: pendingReferral() });

/** Member portal (/portal/...): members are customers. Never create a staff profile for them. */
const onMemberPortal = () => typeof window !== 'undefined' && window.location.pathname.startsWith('/portal/');

/**
 * ensureUserProfile refuses with `unavailable` during maintenance mode and `permission-denied` when self sign-up
 * is closed (functions/src/agency/platform.js). Those must sign the person out, not be papered over by a stored profile.
 */
const platformBlockMessage = (err) => {
  const code = errorCode(err);
  if (code !== 'unavailable' && code !== 'permission-denied') return null;
  // The VPS not answering at all is not a refusal.
  if (code === 'unavailable' && !err?.status) return null;
  return err?.message || (code === 'unavailable' ? 'The platform is under maintenance. Please try again later.' : 'Sign-ups are closed.');
};

/** Everything the previous user left in this browser tab. */
const USER_SCOPED_KEYS = {
  local: ['nirantar_platform_active_agency', 'nirantar_last_active_account', 'nirantar_agency_company_profile', 'nirantar_last_caller_number', PROFILE_SYNC_KEY],
  session: ['billing_preview_plan', PENDING_INVITE_KEY],
};
function clearUserScopedStorage() {
  try {
    USER_SCOPED_KEYS.local.forEach((k) => localStorage.removeItem(k));
    Object.keys(localStorage).filter((k) => k.startsWith('nirantar_company_')).forEach((k) => localStorage.removeItem(k));
    USER_SCOPED_KEYS.session.forEach((k) => sessionStorage.removeItem(k));
    Object.keys(sessionStorage).filter((k) => /google|gcal|calendar/i.test(k)).forEach((k) => sessionStorage.removeItem(k));
  } catch { /* storage unavailable */ }
  try { queryClientInstance.clear(); } catch { /* no cache */ }
}

/** Users/{uid} on the VPS (GET /v1/me, PATCH /v1/me/profile); tenancy has no Firestore side any more. */
async function readProfileDoc(_uid) {
  return readOwnProfile();
}
async function writeProfileDoc(_uid, patch) {
  return patchOwnProfile(patch);
}

const AuthContext = createContext();

/**
 * User approval and role/permission gating.
 *
 * Role hierarchy (USER + ROLE + SCOPE):
 *   platform_admin    - entire platform, every agency
 *   agency_owner      - full control of their own agency (agency_id) and
 *                        every sub-account in it
 *   sub_account_admin - full control of sub-accounts in assigned_subaccounts
 *   staff             - permission-based access to assigned_subaccounts
 *   viewer            - read-only access to assigned_subaccounts
 */
export const ROLES = {
  PLATFORM_ADMIN: 'platform_admin',
  AGENCY_OWNER: 'agency_owner',
  SUB_ACCOUNT_ADMIN: 'sub_account_admin',
  STAFF: 'staff',
  VIEWER: 'viewer',
};

const ROLE_LABELS = {
  [ROLES.PLATFORM_ADMIN]: 'Platform Admin',
  [ROLES.AGENCY_OWNER]: 'Agency Owner',
  [ROLES.SUB_ACCOUNT_ADMIN]: 'Sub-Account Admin',
  sub_account_owner: 'Sub-Account Owner',
  [ROLES.STAFF]: 'Staff',
  [ROLES.VIEWER]: 'Viewer',
};

function buildUserObject(uid, firebaseUser, data = {}, currentActiveAgency = null) {
  // Least privilege: a profile without a role is a viewer, never an owner.
  const rawRole = data.role || ROLES.VIEWER;
  const isPlatformAdmin = rawRole === ROLES.PLATFORM_ADMIN || rawRole === 'platformAdmin';
  const isAgencyOwner = rawRole === ROLES.AGENCY_OWNER || rawRole === 'agency_admin' || rawRole === 'admin' || rawRole === 'owner';
  const isSubAccountAdmin = rawRole === ROLES.SUB_ACCOUNT_ADMIN || rawRole === 'subaccount_admin' || rawRole === 'sub_account_owner';
  const isStaff = rawRole === ROLES.STAFF;
  const isViewer = rawRole === ROLES.VIEWER;
  const role = isPlatformAdmin ? ROLES.PLATFORM_ADMIN : isAgencyOwner ? ROLES.AGENCY_OWNER : isSubAccountAdmin ? ROLES.SUB_ACCOUNT_ADMIN : rawRole;

  const agencyId = isPlatformAdmin
    ? (currentActiveAgency || data.agency_id || null)
    : (data.agency_id ?? null);
  const assigned = Array.isArray(data.assigned_subaccounts) ? data.assigned_subaccounts : [];
  const permissions = data.permissions || {};

  // "Agency-wide" access = can see/manage every sub-account of their
  // agency (or, for platform_admin, every agency).
  const hasAgencyAccess = isPlatformAdmin || (isAgencyOwner && Boolean(agencyId));

  const phone = firebaseUser.phoneNumber || data.phone_number || null;
  const fullName = firebaseUser.displayName || data.display_name || firebaseUser.email || phone || 'User';
  // Email sign-up needs no phone; only an agency owner with neither an email nor a phone is asked for one
  // (src/lib/phoneVerification.js). Invited team members and platform admins are never forced through SMS.
  const needsPhoneVerification = needsPhoneVerificationRule({ isAgencyOwner, phone, email: firebaseUser.email || data.email });

  return {
    uid,
    email: firebaseUser.email || data.email || null,
    phoneNumber: phone,
    needsPhoneVerification,
    onboarding_completed: Boolean(data.onboarding_completed),
    displayName: firebaseUser.displayName || data.display_name || fullName,
    photoURL: firebaseUser.photoURL || data.photo_url || null,
    status: data.status,
    role,
    roleLabel: ROLE_LABELS[role] || role,
    agency_id: agencyId,
    agencyId,
    activeAgencyId: isPlatformAdmin ? currentActiveAgency : null,
    assigned_subaccounts: assigned,
    subaccount_access: data.subaccount_access || {},
    // "Only assigned data" (My Staff): limits which opportunities this user can read (see pipelineOps.isRestrictedUser).
    restrict_assigned_data: data.restrict_assigned_data === true,
    permissions,
    isPlatformAdmin,
    isAgencyOwner,
    isSubAccountAdmin,
    isSubAccountOwner: isSubAccountAdmin,
    isStaff,
    isViewer,
    must_change_password: Boolean(data.must_change_password),
    mustChangePassword: Boolean(data.must_change_password),
    // Back-compat aliases used throughout the existing codebase.
    isAdmin: isPlatformAdmin,
    agency_access: hasAgencyAccess,
    hasAgencyAccess,
    full_name: fullName,
    // Light / dark mode picked on any device (src/components/theme/ThemeHost.jsx).
    ui_theme: data.ui_theme || null,
    // Interface language picked on any device (src/components/i18n/LanguageHost.jsx).
    preferred_language: typeof data.preferred_language === 'string' ? data.preferred_language : null,
    // The CRM's AI spell check in message boxes (src/components/ai/AiSpellcheck.jsx); false = the browser's own.
    ai_spellcheck: data.ai_spellcheck !== false,
  };
}

/**
 * Can this user create/edit/delete records in `moduleName` (e.g.
 * 'contacts', 'conversations', 'opportunities') for a sub-account they
 * have access to? platform_admin / agency_owner / sub_account_admin
 * always can; viewer never can; staff follows the granular permission
 * checkboxes saved on the Roles & Permissions tab, unless overridden.
 * Re-exported from lib/permissions so this is the same check used by
 * sidebar nav gating - callers here and there never disagree.
 */
export { canPerform } from "./permissions";

/**
 * Does the user have access to this specific sub-account?
 *   platform admin -> any; agency owner -> only sub-accounts of THEIR agency;
 *   everyone else  -> only sub-accounts explicitly assigned to them.
 * subAccountAgencyId is the sub-account's own agency_id (load the SubAccount
 * doc first). Without it an owner is NOT granted access (fail closed).
 */
export function hasSubAccountAccess(user, accountId, subAccountAgencyId = null, subAccount = null) {
  if (!user || !accountId) return false;
  if (user.isPlatformAdmin) return true;
  if (user.isAgencyOwner && Boolean(subAccountAgencyId) && subAccountAgencyId === user.agency_id) {
    return true;
  }
  // The owner is who the server stamped (owner_uid) - never an e-mail match, e-mails are editable.
  if (subAccount && subAccount.owner_uid && subAccount.owner_uid === user.uid) return true;
  // One person can hold roles in several agencies' sub-accounts: the role granted IN this sub-account is access.
  if (user.subaccount_access?.[accountId]?.role && user.subaccount_access[accountId].status !== 'suspended') return true;
  return (user.assigned_subaccounts || []).includes(accountId);
}

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);

  const [isLoadingPublicSettings, setIsLoadingPublicSettings] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [appPublicSettings, setAppPublicSettings] = useState(null);
  // Why the last profile load signed the user out (maintenance mode / sign-ups closed), shown on /login.
  const blockedMessageRef = useRef(null);

  // Kept in sync during render (not in an effect) so child pages that fetch on
  // mount already see the current user.
  setTenantContext(user);

  // Public facts from the server: are SMS / email codes set up? does the app still need its first admin?
  // null until loaded. If it cannot be loaded we assume codes are off so nobody gets stuck on a code
  // that can never arrive. Only the screens that use it ask for it (requestAuthConfig: sign-in, "not registered",
  // and phone verification below), so it no longer sits on every page load; a loaded answer is cached for the tab.
  const [authConfig, setAuthConfig] = useState(() => readCachedAuthConfig(safeSession()));
  const [authConfigWanted, setAuthConfigWanted] = useState(false);
  const requestAuthConfig = useCallback(() => setAuthConfigWanted(true), []);
  const needsAuthConfig = authConfigWanted || Boolean(user?.needsPhoneVerification);
  useEffect(() => {
    if (authConfig || !needsAuthConfig) return undefined;
    let cancelled = false;
    vpsCallable('authConfig')({})
      .then((r) => {
        if (cancelled) return;
        const cfg = { smsEnabled: Boolean(r.data?.sms_enabled), emailCodeEnabled: Boolean(r.data?.email_code_enabled), needsBootstrap: Boolean(r.data?.needs_bootstrap) };
        writeCachedAuthConfig(safeSession(), cfg);
        setAuthConfig(cfg);
      })
      .catch(() => { if (!cancelled) setAuthConfig({ smsEnabled: false, emailCodeEnabled: false, needsBootstrap: false }); });
    return () => { cancelled = true; };
  }, [authConfig, needsAuthConfig]);

  const [activeAgencyId, setActiveAgencyIdState] = useState(() => {
    return localStorage.getItem('nirantar_platform_active_agency') || null;
  });

  const setActiveAgencyId = useCallback((agencyId) => {
    // Only Platform Admin is permitted to switch active agency scope!
    const val = agencyId && agencyId !== 'all' ? agencyId : null;
    setActiveAgencyIdState(val);
    if (val) {
      localStorage.setItem('nirantar_platform_active_agency', val);
    } else {
      localStorage.removeItem('nirantar_platform_active_agency');
    }
    setUser((prev) => {
      if (!prev) return prev;
      if (!prev.isPlatformAdmin) return prev; // Do not alter non-platform-admin agency!
      return {
        ...prev,
        activeAgencyId: val,
        agency_id: val || prev.agency_id,
        agencyId: val || prev.agencyId,
      };
    });
  }, []);

  const refreshUserProfile = useCallback(async () => {
    if (!auth.currentUser) return null;
    try {
      let data = null;
      try {
        const res = await vpsCallable('ensureUserProfile')(profileRequest());
        data = res.data;
        if (data?.member) return null; // a member-portal customer, not a team member
        clearReferral();
        markProfileSynced(safeLocal(), auth.currentUser?.uid);
      } catch (fnErr) {
        const blocked = platformBlockMessage(fnErr);
        if (blocked) {
          clearProfileSynced(safeLocal());
          blockedMessageRef.current = blocked;
          await signOut(auth).catch(() => {});
          return null;
        }
        // Never fabricate roles/agencies in the browser: just read what the
        // server has stored (rules only allow reading our own document).
        console.warn('ensureUserProfile failed, reading profile as stored:', fnErr);
        const stored = await readProfileDoc(auth.currentUser.uid);
        if (stored) data = stored;
      }

      if (!data) return null;

      const currentActiveAgency = localStorage.getItem('nirantar_platform_active_agency') || null;
      const updatedUser = buildUserObject(auth.currentUser.uid, auth.currentUser, data, currentActiveAgency);
      setUser(updatedUser);
      if (data.status === 'active') {
        setIsAuthenticated(true);
        setAuthError(null);
      } else {
        setIsAuthenticated(false);
        setAuthError({ type: 'user_not_registered', status: data.status });
      }
      return updatedUser;
    } catch (err) {
      console.error('Error refreshing user profile:', err);
      return null;
    }
  }, []);

  // The public website's navbar shows who is signed in (src/lib/signedInHint.js).
  const signedInName = isAuthenticated ? user?.displayName || user?.email || user?.phoneNumber || '' : '';
  useEffect(() => {
    if (isLoadingAuth) return;
    if (signedInName) rememberSignedIn(signedInName);
    else forgetSignedIn();
  }, [isLoadingAuth, signedInName]);

  useEffect(() => {
    let unsubsDoc = null;
    let authSeq = 0;

    const unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      const mySeq = ++authSeq;
      const stale = () => mySeq !== authSeq;
      if (unsubsDoc) {
        unsubsDoc();
        unsubsDoc = null;
      }

      setIsLoadingAuth(true);
      setAuthError(null);

      if (!firebaseUser) {
        setUser(null);
        setIsAuthenticated(false);
        // Signed out because the platform refused the profile (maintenance / sign-ups closed): say why on /login.
        if (blockedMessageRef.current) {
          setAuthError({ type: 'platform_blocked', message: blockedMessageRef.current });
          blockedMessageRef.current = null;
        }
        setIsLoadingAuth(false);
        return;
      }

      // Listen for realtime permission/subaccount assignment updates (and anything ensureUserProfile repairs).
      const attachProfileListener = () => {
        try {
          const onProfile = (liveData) => {
            if (liveData) {
              const liveUser = buildUserObject(
                firebaseUser.uid,
                firebaseUser,
                liveData,
                localStorage.getItem('nirantar_platform_active_agency') || null
              );

              setUser((prev) => (prev ? { ...prev, ...liveUser } : liveUser));

              if (liveData.status !== 'active') {
                setIsAuthenticated(false);
                setAuthError({ type: 'user_not_registered', status: liveData.status });
              } else {
                setIsAuthenticated(true);
                setAuthError(null);
              }
            }
          };
          const onListenError = (err) => console.warn('User doc realtime listener error:', err);
          unsubsDoc = watchOwnProfile(onProfile, onListenError);
        } catch (snapErr) {
          console.warn('Could not attach user snapshot listener:', snapErr);
        }
      };

      /** ensureUserProfile refused the session (maintenance mode / sign-ups closed): sign out and say why on /login. */
      const endBlockedSession = async (blocked) => {
        clearProfileSynced(safeLocal());
        blockedMessageRef.current = blocked;
        setUser(null);
        setIsAuthenticated(false);
        await signOut(auth).catch(() => {});
      };

      try {
        const memberPortal = onMemberPortal();
        // ensureUserProfile syncs roles/agencies. It starts together with the read of the stored profile instead
        // of after it. On the member portal the read decides whether it may run at all, so there it waits.
        const syncProfile = () => vpsCallable('ensureUserProfile')(profileRequest())
          .then((res) => ({ res, err: null }), (err) => ({ res: null, err }));
        let profileSync = memberPortal ? null : syncProfile();

        let data = {};
        try {
          const stored = await readProfileDoc(firebaseUser.uid);
          if (stored) {
            data = stored;
          }
        } catch (snapErr) {
          console.warn('Direct Firestore read error:', snapErr.message);
        }

        // A member signing in to the member portal (no team profile): keep the plain Firebase user and never
        // call ensureUserProfile, which would create a staff profile and an agency for them.
        if (memberPortal && Object.keys(data).length === 0) {
          if (stale()) return;
          setUser(null);
          setIsAuthenticated(false);
          setIsLoadingAuth(false);
          return;
        }
        if (!profileSync) profileSync = syncProfile();

        // A returning, active user the server synced recently: show the app from the stored profile now and let
        // ensureUserProfile finish in the background. Its refusals still end the session (see authBoot.js).
        const renderNow = canRenderFromStoredProfile({
          stored: data,
          recentlySynced: profileRecentlySynced(safeLocal(), firebaseUser.uid),
          pendingInvite: pendingInviteToken(),
          pendingReferral: pendingReferral(),
          memberPortal,
        });
        if (renderNow) {
          if (stale()) return;
          setUser(buildUserObject(firebaseUser.uid, firebaseUser, data, localStorage.getItem('nirantar_platform_active_agency') || null));
          setIsAuthenticated(true);
          attachProfileListener();
          setIsLoadingAuth(false);
          profileSync.then(async ({ res, err }) => {
            if (stale()) return;
            if (err) {
              const blocked = platformBlockMessage(err);
              if (blocked) {
                await endBlockedSession(blocked);
                return;
              }
              console.warn('ensureUserProfile callable failed (using the stored profile):', err);
              return;
            }
            if (res?.data?.member) {
              // The server recognised a member-portal customer (member_of claim): no team access.
              clearProfileSynced(safeLocal());
              setUser(null);
              setIsAuthenticated(false);
              return;
            }
            if (res?.data) {
              clearReferral();
              markProfileSynced(safeLocal(), firebaseUser.uid);
            }
          });
          return;
        }

        const { res, err: fnErr } = await profileSync;
        if (fnErr) {
          if (stale()) return;
          const blocked = platformBlockMessage(fnErr);
          if (blocked) {
            await endBlockedSession(blocked);
            return;
          }
          // Do NOT self-assign a role or create an Agency from the browser.
          // Roles/agencies are only ever granted by the ensureUserProfile
          // Cloud Function; surface the failure instead.
          console.warn('ensureUserProfile callable failed:', fnErr);
          if (!data || Object.keys(data).length === 0) {
            setAuthError({ type: 'profile_error', message: fnErr?.message || 'Could not load your account. Please try again.' });
            setUser(null);
            setIsAuthenticated(false);
            setIsLoadingAuth(false);
            return;
          }
        } else {
          if (res?.data?.member) {
            // The server recognised a member-portal customer (member_of claim): no team access.
            if (stale()) return;
            setUser(null);
            setIsAuthenticated(false);
            setIsLoadingAuth(false);
            return;
          }
          if (res?.data) {
            data = { ...data, ...res.data };
            clearReferral();
            markProfileSynced(safeLocal(), firebaseUser.uid);
          }
        }

        if (stale()) return; // signed out (or someone else signed in) while we were loading
        const currentActiveAgency = localStorage.getItem('nirantar_platform_active_agency') || null;
        const userData = buildUserObject(firebaseUser.uid, firebaseUser, data, currentActiveAgency);
        setUser(userData);

        if (data.status !== 'active') {
          setIsAuthenticated(false);
          setAuthError({ type: 'user_not_registered', status: data.status });
        } else {
          setIsAuthenticated(true);
        }

        attachProfileListener();
      } catch (error) {
        if (stale()) return;
        console.error('Error checking account approval status:', error);
        setAuthError({ type: 'unknown', message: error.message });
        setIsAuthenticated(false);
        setUser(null);
      }

      if (!stale()) setIsLoadingAuth(false);
    });

    return () => {
      unsubscribeAuth();
      if (unsubsDoc) unsubsDoc();
    };
  }, []);

  const loginWithGoogle = async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error('Google Sign-In Error:', error);
      throw error;
    }
  };

  const loginWithEmail = async (email, password) => {
    try {
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error) {
      console.error('Email Sign-In Error:', error);
      throw error;
    }
  };

  const signupWithEmail = async (email, password, displayName = '') => {
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      if (displayName && userCredential.user) {
        await updateProfile(userCredential.user, { displayName });
        // The profile was created the moment the login was, from a token that had no name yet (the team list and the
        // public booking page would show the email address): a fresh token carries the name and the server fills it in.
        await userCredential.user.getIdToken(true);
        vpsCallable('ensureUserProfile')(profileRequest()).catch((err) => console.warn('Could not save the name on the profile:', err));
      }
      return userCredential.user;
    } catch (error) {
      console.error('Email Sign-Up Error:', error);
      throw error;
    }
  };

  const loginWithCustomToken = async (customToken) => {
    try {
      const userCredential = await signInWithCustomToken(auth, customToken);
      return userCredential.user;
    } catch (error) {
      console.error('Custom Token Sign-In Error:', error);
      throw error;
    }
  };

  const sendOtp = async (phoneNumber, countryCode = '91', options = {}) => {
    return await sendOtpApi(phoneNumber, countryCode, options);
  };

  const loginWithOtp = async (phoneNumber, code, countryCode = '91', extra = {}) => {
    const result = await verifyOtpApi(phoneNumber, code, countryCode, extra);
    if (!result?.customToken) {
      throw new Error('Verification failed. No authentication token received.');
    }
    const userCredential = await signInWithCustomToken(auth, result.customToken);

    // Explicitly guarantee user fields are merged into Firestore Users doc
    const uid = userCredential.user.uid;
    const now = new Date().toISOString();
    // phone / e-mail are identity fields the server sets from the verified sign-in.
    const profilePatch = { updated_at: now };
    if (extra.firstName) profilePatch.first_name = extra.firstName.trim();
    if (extra.lastName) profilePatch.last_name = extra.lastName.trim();
    const resolvedName = extra.displayName || (extra.firstName || extra.lastName ? `${extra.firstName || ''} ${extra.lastName || ''}`.trim() : null);
    if (resolvedName) profilePatch.display_name = resolvedName;

    try {
      await writeProfileDoc(uid, profilePatch);
    } catch (docErr) {
      console.warn('Could not write profile patch to Firestore:', docErr.message);
    }

    return { user: userCredential.user, isNewUser: result.isNewUser };
  };

  /** Sign in with a code from sendEmailCode. The person's profile is not touched: a code never creates or renames it. */
  const loginWithEmailCode = async (email, code) => {
    const result = await verifyEmailCode(email, code);
    if (!result?.customToken) throw new Error('Verification failed. No authentication token received.');
    return signInWithCustomToken(auth, result.customToken);
  };

  const logout = async (shouldRedirect = true) => {
    try {
      // Push notifications for this person stop on this browser (still signed in, so the server can be told).
      await forgetPushOnSignOut();
      setUser(null);
      setIsAuthenticated(false);
      setAuthError(null);
      clearUserScopedStorage();
      try { clearRecordingCache(); } catch { /* cached call audio is best-effort */ }
      setActiveAgencyIdState(null);
      await signOut(auth);
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      if (shouldRedirect) {
        window.location.href = '/login';
      }
    }
  };

  const navigateToLogin = () => {
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
  };

  const checkAppState = async () => {
    setIsLoadingPublicSettings(false);
  };

  /**
   * Claims the platform_admin role for whoever calls this first. Only
   * succeeds if no active platform admin exists yet in the whole app -
   * safe to expose on the "not approved" screen, since it becomes a
   * no-op the moment a first platform admin is set up. Also bootstraps a
   * default Agency so any pre-existing sub-accounts stay reachable.
   */
  const claimFirstAdmin = useCallback(async () => {
    try {
      const { data } = await vpsCallable('bootstrapFirstAdmin')({});
      // There is an admin now: the cached "needs bootstrap" answer is out of date.
      setAuthConfig((prev) => {
        const next = { smsEnabled: Boolean(prev?.smsEnabled), emailCodeEnabled: Boolean(prev?.emailCodeEnabled), needsBootstrap: false };
        writeCachedAuthConfig(safeSession(), next);
        return next;
      });
      await refreshUserProfile();
      return data;
    } catch (fnErr) {
      // Never grant admin from the browser; the server decides.
      throw fnErr;
    }
  }, [refreshUserProfile]);

  const linkUserPhoneNumber = async (phoneNumber, code, countryCode = '91') => {
    const result = await linkPhoneNumberApi(phoneNumber, code, countryCode); // the server stores the verified number
    if (auth.currentUser) {
      await refreshUserProfile();
    }
    return result;
  };

  const clearMustChangePassword = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      await writeProfileDoc(auth.currentUser.uid, {
        must_change_password: false,
        updated_at: new Date().toISOString(),
      });
      await refreshUserProfile();
    } catch (err) {
      console.warn('Could not clear must_change_password flag:', err);
    }
  }, [refreshUserProfile]);

  const getSubAccountRoleAndPermissions = useCallback((targetAccountId) => {
    if (!user) return { role: ROLES.VIEWER, permissions: {}, isSubAccountAdmin: false, isStaff: false, isViewer: true };
    if (user.isPlatformAdmin) return { role: ROLES.PLATFORM_ADMIN, permissions: {}, isSubAccountAdmin: true, isStaff: false, isViewer: false };
    if (user.isAgencyOwner) {
      // In a sub-account, an agency owner is a normal user (staff) - unless they hold a role there (for example staff
      // or viewer in another agency's sub-account): then exactly that role.
      const specific = user.subaccount_access?.[targetAccountId];
      if (specific?.role === ROLES.VIEWER || specific?.role === 'viewer') {
        return { role: ROLES.VIEWER, roleLabel: ROLE_LABELS[ROLES.VIEWER] || 'Viewer', permissions: specific.permissions || {}, isSubAccountAdmin: false, isStaff: false, isViewer: true };
      }
      const isSubAdmin = specific?.role === ROLES.SUB_ACCOUNT_ADMIN || specific?.role === 'sub_account_admin';
      if (isSubAdmin) {
        return {
          role: ROLES.SUB_ACCOUNT_ADMIN,
          roleLabel: ROLE_LABELS[ROLES.SUB_ACCOUNT_ADMIN] || 'Sub-Account Admin',
          permissions: specific.permissions || {},
          isSubAccountAdmin: true,
          isStaff: false,
          isViewer: false
        };
      }
      return {
        role: ROLES.STAFF,
        roleLabel: ROLE_LABELS[ROLES.STAFF] || 'Staff',
        permissions: specific?.permissions || user.permissions || {},
        isSubAccountAdmin: false,
        isStaff: true,
        isViewer: false
      };
    }

    const specific = user.subaccount_access?.[targetAccountId];
    if (specific?.role) {
      const isAdm = specific.role === ROLES.SUB_ACCOUNT_ADMIN || specific.role === 'sub_account_admin';
      const isStf = specific.role === ROLES.STAFF || specific.role === 'staff';
      const isVw = specific.role === ROLES.VIEWER || specific.role === 'viewer';
      return {
        role: specific.role,
        roleLabel: ROLE_LABELS[specific.role] || specific.role,
        permissions: specific.permissions || user.permissions || {},
        isSubAccountAdmin: isAdm,
        isStaff: isStf,
        isViewer: isVw,
      };
    }

    return {
      role: user.role,
      roleLabel: user.roleLabel,
      permissions: user.permissions || {},
      isSubAccountAdmin: user.isSubAccountAdmin,
      isStaff: user.isStaff,
      isViewer: user.isViewer,
    };
  }, [user]);

  // Phone verification is only demanded when we can actually text a code.
  const effectiveUser = useMemo(
    () => (user && user.needsPhoneVerification && authConfig?.smsEnabled !== true ? { ...user, needsPhoneVerification: false } : user),
    [user, authConfig],
  );

  return (
    <AuthContext.Provider value={{
      user: effectiveUser,
      authConfig,
      requestAuthConfig,
      isAuthenticated,
      isLoadingAuth,
      isLoadingPublicSettings,
      authError,
      appPublicSettings,
      logout,
      navigateToLogin,
      checkAppState,
      loginWithGoogle,
      loginWithEmail,
      signupWithEmail,
      loginWithCustomToken,
      loginWithOtp,
      loginWithEmailCode,
      sendEmailCode,
      sendOtp,
      linkUserPhoneNumber,
      claimFirstAdmin,
      refreshUserProfile,
      activeAgencyId,
      setActiveAgencyId,
      clearMustChangePassword,
      getSubAccountRoleAndPermissions,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
