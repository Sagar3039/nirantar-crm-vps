/**
 * Who can turn on two-step verification (Firebase Auth TOTP multi-factor) and what to tell everyone else.
 *
 * Firebase only adds a second factor on top of an email + password sign-in. Accounts that sign in with Google
 * (or another identity provider), a one-time code by SMS (a custom token here) or an email link are refused with
 * auth/unsupported-first-factor, which used to reach the screen as a raw Firebase error.
 *
 * Pure: importable from Node tests.
 */

const PROVIDER_NAMES = {
  "google.com": "Google",
  "microsoft.com": "Microsoft",
  "apple.com": "Apple",
  "github.com": "GitHub",
  "facebook.com": "Facebook",
  "twitter.com": "X (Twitter)",
  "yahoo.com": "Yahoo",
};

const OWN_2SV = new Set(["google.com", "microsoft.com", "apple.com", "github.com"]);

/** Provider ids from a Firebase user (`providerData[].providerId`). */
export function providerIdsOf(user) {
  return (Array.isArray(user?.providerData) ? user.providerData : []).map((p) => p?.providerId).filter(Boolean);
}

/**
 * { eligible, reason, message }
 *   providerIds    - the account's linked sign-in methods ("password", "google.com", "phone", ...)
 *   signInProvider - how this session signed in (ID token claim firebase.sign_in_provider; optional)
 */
export function twoFactorEligibility({ providerIds = [], signInProvider = "" } = {}) {
  const ids = Array.isArray(providerIds) ? providerIds : [];
  const hasPassword = ids.includes("password");
  const session = String(signInProvider || "");

  if (hasPassword && (!session || session === "password")) return { eligible: true, reason: "password", message: "" };

  if (hasPassword) {
    const how = session === "custom" || session === "phone" ? "a one-time code" : PROVIDER_NAMES[session] ? PROVIDER_NAMES[session] : "another method";
    return {
      eligible: false,
      reason: "session_not_password",
      message: `Two-step verification works with your email and password. You signed in with ${how} this time: sign out and sign back in with your email and password, then set it up here.`,
    };
  }

  const idp = ids.find((id) => PROVIDER_NAMES[id]);
  if (idp) {
    const name = PROVIDER_NAMES[idp];
    return {
      eligible: false,
      reason: "identity_provider",
      message: OWN_2SV.has(idp)
        ? `Two-step verification here needs a password sign-in. Your account signs in with ${name}, which has its own 2-step verification: turn it on in your ${name} account to protect this sign-in too.`
        : `Two-step verification here needs a password sign-in. Your account signs in with ${name}, so protect that account with its own 2-step verification.`,
    };
  }

  if (ids.includes("phone") || session === "custom" || session === "phone" || ids.length === 0) {
    return {
      eligible: false,
      reason: "one_time_code",
      message: "Two-step verification here needs a password sign-in. Your account signs in with a one-time code sent to your phone, so every sign-in already needs that phone.",
    };
  }

  return {
    eligible: false,
    reason: "unsupported",
    message: "Two-step verification here needs a password sign-in, and your account signs in another way.",
  };
}

/** Plain message for a Firebase multi-factor error. Never the raw Firebase text or code. */
export function mfaErrorMessage(err) {
  switch (err?.code) {
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
      return "Authenticator apps are not turned on for this workspace yet. Ask your platform administrator to enable them.";
    case "auth/requires-recent-login":
      return "For your security, sign out and sign back in, then set up two-step verification again.";
    case "auth/unverified-email":
      return "Verify your email address first, then set up two-step verification.";
    case "auth/invalid-verification-code":
    case "auth/invalid-verification-id":
      return "That code is not right. Check the 6-digit code in your authenticator app and try again.";
    case "auth/code-expired":
      return "That code has expired. Enter the newest code from your authenticator app.";
    case "auth/unsupported-first-factor":
      return "Two-step verification needs a password sign-in. Sign in with your email and password, then try again.";
    case "auth/maximum-second-factor-count-exceeded":
      return "This account already has the most second factors allowed. Remove one before adding another.";
    case "auth/second-factor-already-in-use":
      return "This authenticator is already set up on your account.";
    case "auth/network-request-failed":
      return "Could not reach the server. Check your connection and try again.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes and try again.";
    default:
      return "Could not complete the two-step verification setup. Try again.";
  }
}
