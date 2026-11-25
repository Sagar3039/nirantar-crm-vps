/** What a Firebase Auth user record says about who holds the login. Pure. */

const lowerTrim = (v) => String(v || "").trim().toLowerCase();

/**
 * Sign-in providers that verified the e-mail address they report. Not microsoft.com: an Entra ID tenant admin can
 * put any address on an account, so a Microsoft sign-in proves nothing about the mailbox.
 */
const EMAIL_PROVING_PROVIDERS = ["google.com", "apple.com"];

const providersOf = (login) => (Array.isArray(login?.providerData) ? login.providerData : []);

/** Did the holder of this login prove they own `email` (its own address)? */
function emailProven(login, email) {
  const want = lowerTrim(email);
  return Boolean(want) && lowerTrim(login?.email) === want && (
    login.emailVerified === true
    || providersOf(login).some((p) => EMAIL_PROVING_PROVIDERS.includes(p.providerId) && lowerTrim(p.email) === want)
  );
}

/**
 * Has this Auth user ever been used? Signed in at least once, or signs in with anything besides the password this
 * app set when it created the account (Google, Apple, phone, ...). Such a login is the person's own: they are told
 * about new access, and never sent a set-password / reset link on someone else's say-so.
 */
function loginWasUsed(login) {
  if (!login) return false;
  if (login.metadata?.lastSignInTime) return true;
  return providersOf(login).some((p) => p?.providerId && p.providerId !== "password");
}

/** Two-step verification (authenticator app) is on for this login. */
const hasSecondFactor = (login) => (login?.multiFactor?.enrolledFactors || []).length > 0;

module.exports = { lowerTrim, EMAIL_PROVING_PROVIDERS, emailProven, loginWasUsed, hasSecondFactor };
