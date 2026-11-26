/**
 * Which of my ways to be reached are proven: the rule functions/src/lib/contactVerification.js applies on the server
 * (and passwordReset.js uses to decide where a reset code may go). Pure, so tests can compare the two.
 *
 *   email  the login's own address, confirmed (Firebase emailVerified, or a Google / Apple sign-in with that address)
 *   phone  the login's own phone (Firebase Auth) or the number a texted code proved for it (Users.phone_verified),
 *          never a number someone typed on a profile
 */
const E164 = /^\+[1-9]\d{6,14}$/;
const EMAIL_PROVING_PROVIDERS = ['google.com', 'apple.com'];
const lowerTrim = (v) => String(v || '').trim().toLowerCase();

export function contactStatus(login, profile = {}) {
  const email = lowerTrim(login?.email) || null;
  const providers = Array.isArray(login?.providerData) ? login.providerData : [];
  const emailVerified = Boolean(email) && (
    login.emailVerified === true
    || providers.some((p) => EMAIL_PROVING_PROVIDERS.includes(p?.providerId) && lowerTrim(p?.email) === email)
  );
  const provenPhone = login?.phoneNumber || (typeof profile?.phone_verified === 'string' && E164.test(profile.phone_verified) ? profile.phone_verified : null);
  return {
    email,
    emailVerified,
    phone: provenPhone || profile?.phone_number || profile?.phone || null,
    phoneVerified: Boolean(provenPhone),
    canResetByCode: emailVerified || Boolean(provenPhone),
  };
}
