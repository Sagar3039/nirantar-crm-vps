/**
 * Start-up decisions for src/lib/AuthContext.jsx, kept pure (storage is passed in) so they are testable.
 *
 * Every full page load used to run, one after another: Auth's accounts:lookup -> the `authConfig` callable ->
 * a Firestore read of Users/{uid} -> the `ensureUserProfile` callable, and only then render. From India each step
 * is roughly a second. Now:
 *   - authConfig (are SMS / email codes on? does the app need its first admin?) is only fetched by the screens that use it
 *     (sign-in, "not registered", phone verification) and cached for the tab session;
 *   - the Users read and ensureUserProfile start together;
 *   - a returning, active user whose profile ensureUserProfile already synced recently is shown the app from the
 *     stored profile straight away, while ensureUserProfile still runs in the background. Its checks are unchanged:
 *     maintenance mode / closed sign-ups still sign the person out, and anything it repairs on the profile arrives
 *     through the live Users listener.
 */

export const AUTH_CONFIG_KEY = "nirantar_auth_config";
export const AUTH_CONFIG_TTL_MS = 10 * 60 * 1000;
export const PROFILE_SYNC_KEY = "nirantar_profile_synced";
export const PROFILE_SYNC_TTL_MS = 12 * 60 * 60 * 1000;

function readJson(storage, key) {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(storage, key, value) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable: not cached */
  }
}

/** { smsEnabled, emailCodeEnabled, needsBootstrap } cached this session, or null when missing / older than the TTL. */
export function readCachedAuthConfig(storage, now = Date.now()) {
  const v = readJson(storage, AUTH_CONFIG_KEY);
  if (!v || typeof v.at !== "number" || now - v.at > AUTH_CONFIG_TTL_MS || now < v.at) return null;
  return { smsEnabled: v.smsEnabled === true, emailCodeEnabled: v.emailCodeEnabled === true, needsBootstrap: v.needsBootstrap === true };
}

export function writeCachedAuthConfig(storage, config, now = Date.now()) {
  writeJson(storage, AUTH_CONFIG_KEY, {
    smsEnabled: Boolean(config?.smsEnabled), emailCodeEnabled: Boolean(config?.emailCodeEnabled), needsBootstrap: Boolean(config?.needsBootstrap), at: now,
  });
}

/** True when ensureUserProfile succeeded for this uid within the TTL (in this browser). */
export function profileRecentlySynced(storage, uid, now = Date.now()) {
  const v = readJson(storage, PROFILE_SYNC_KEY);
  return Boolean(uid && v && v.uid === uid && typeof v.at === "number" && now >= v.at && now - v.at <= PROFILE_SYNC_TTL_MS);
}

export function markProfileSynced(storage, uid, now = Date.now()) {
  if (uid) writeJson(storage, PROFILE_SYNC_KEY, { uid, at: now });
}

export function clearProfileSynced(storage) {
  try {
    storage?.removeItem(PROFILE_SYNC_KEY);
  } catch {
    /* storage unavailable */
  }
}

const PLATFORM_ROLES = ["platform_admin", "platformAdmin"];

/**
 * May the app render from the stored Users document while ensureUserProfile runs in the background?
 * Only for a returning, active user with a complete profile that the server synced recently, and never when the
 * server still has work that changes who the person is (first sign-in, an invite or referral to apply, an owner
 * without an agency, the member portal).
 */
export function canRenderFromStoredProfile({ stored, recentlySynced, pendingInvite, pendingReferral, memberPortal }) {
  if (!recentlySynced || memberPortal || pendingInvite || pendingReferral) return false;
  if (!stored || typeof stored !== "object" || Object.keys(stored).length === 0) return false;
  if (stored.status !== "active" || !stored.role) return false;
  const assigned = Array.isArray(stored.assigned_subaccounts) && stored.assigned_subaccounts.length > 0;
  return Boolean(stored.agency_id || PLATFORM_ROLES.includes(stored.role) || assigned);
}
