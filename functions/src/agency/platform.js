/**
 * Platform-wide switches saved by Platform Settings (SystemSettings/platform_config):
 *   maintenanceMode (bool), maintenanceMessage (string, optional), allowSelfRegistration (bool, default true)
 *   legal { terms_url, privacy_url, refund_url }   links shown where agencies sign up for and pay the platform
 *                                                  (public getPlatformStatus); https:// or a path on this site ("/terms")
 *
 * Enforced server-side in auth.js ensureUserProfile and otp.js's sign-up path. Pure helpers are exported for tests and
 * for other modules; src/lib/platformSettingsModel.js checks the same way (tests/platform-settings.test.js).
 */
const DEFAULT_MAINTENANCE_MESSAGE = "The platform is down for scheduled maintenance. Please try again shortly.";

let cache = { at: 0, value: null };
const CACHE_MS = 30 * 1000;

const URL_MAX = 300;
/** The pages the landing site has (src/pages/landing): used until the platform admin sets other links. */
const DEFAULT_LEGAL = Object.freeze({ terms_url: "/terms", privacy_url: "/privacy", refund_url: "" });

/** An https:// link (no user:password) or a path on this site; "" for anything else. */
function cleanLegalUrl(v) {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!s || s.length > URL_MAX) return "";
  if (/^\/(?!\/)[A-Za-z0-9\-._~/%#?=&]*$/.test(s)) return s;
  if (!/^https:\/\/[^\s"'<>\\]+$/i.test(s)) return "";
  try {
    const u = new URL(s);
    return u.username || u.password ? "" : s;
  } catch {
    return "";
  }
}

/** The legal links as people may see them: each saved link, else the site's own page (refund has none). */
function normalizeLegal(raw) {
  const l = raw && typeof raw === "object" ? raw : {};
  return {
    terms_url: cleanLegalUrl(l.terms_url) || DEFAULT_LEGAL.terms_url,
    privacy_url: cleanLegalUrl(l.privacy_url) || DEFAULT_LEGAL.privacy_url,
    refund_url: cleanLegalUrl(l.refund_url) || DEFAULT_LEGAL.refund_url,
  };
}

function normalizeConfig(raw) {
  const d = raw || {};
  return {
    maintenanceMode: d.maintenanceMode === true,
    maintenanceMessage: String(d.maintenanceMessage || "").trim().slice(0, 500) || DEFAULT_MAINTENANCE_MESSAGE,
    allowSelfRegistration: d.allowSelfRegistration !== false,
    legal: normalizeLegal(d.legal),
  };
}

async function getPlatformConfig(db, { fresh = false, now = Date.now() } = {}) {
  if (!fresh && cache.value && now - cache.at < CACHE_MS) return cache.value;
  let raw = null;
  try {
    const snap = await db.collection("SystemSettings").doc("platform_config").get();
    raw = snap.exists ? snap.data() : null;
  } catch (err) {
    console.warn("getPlatformConfig failed, using defaults:", err?.message || err);
  }
  const value = normalizeConfig(raw);
  cache = { at: now, value };
  return value;
}

function _resetPlatformConfigCache() {
  cache = { at: 0, value: null };
}

/**
 * Pure. Decides whether a sign-in / sign-up may proceed.
 *   profile: the caller's Users doc (null for a brand-new person)
 *   creatingAgency: true when this call would create a NEW self-registered agency for the caller
 * Returns { allowed: true } or { allowed: false, code: "unavailable" | "permission-denied", message }.
 */
function platformAccessDecision(config, { profile = null, creatingAgency = false } = {}) {
  const cfg = normalizeConfig(config);
  const isPlatformAdmin = profile?.role === "platform_admin" || profile?.role === "platformAdmin";
  if (cfg.maintenanceMode && !isPlatformAdmin) {
    return { allowed: false, code: "unavailable", message: cfg.maintenanceMessage };
  }
  if (creatingAgency && !cfg.allowSelfRegistration && !isPlatformAdmin) {
    return {
      allowed: false,
      code: "permission-denied",
      message: "New sign-ups are closed. Ask an agency to invite you instead.",
    };
  }
  return { allowed: true };
}

/** Pure: is this a well-formed referral code? (8 chars, A-Z 2-9 without look-alikes) */
function isReferralCode(code) {
  return typeof code === "string" && /^[A-HJ-NP-Z2-9]{8}$/.test(code.trim().toUpperCase());
}

/**
 * Looks up the agency that owns a referral code. Returns { agencyId, code } or null.
 * Never throws (attribution must not block a sign-up).
 */
async function resolveReferralCode(db, rawCode, { excludeAgencyId = null } = {}) {
  if (!isReferralCode(rawCode)) return null;
  const code = rawCode.trim().toUpperCase();
  try {
    const snap = await db.collection("Agency").where("referral_code", "==", code).limit(1).get();
    if (snap.empty) return null;
    const doc = snap.docs[0];
    if (excludeAgencyId && doc.id === excludeAgencyId) return null;
    if (doc.data().status === "suspended") return null;
    return { agencyId: doc.id, code };
  } catch (err) {
    console.warn("resolveReferralCode failed:", err?.message || err);
    return null;
  }
}

module.exports = {
  DEFAULT_MAINTENANCE_MESSAGE,
  DEFAULT_LEGAL,
  URL_MAX,
  cleanLegalUrl,
  normalizeLegal,
  normalizeConfig,
  getPlatformConfig,
  platformAccessDecision,
  isReferralCode,
  resolveReferralCode,
  _resetPlatformConfigCache,
};
