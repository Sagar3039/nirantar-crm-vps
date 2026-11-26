/**
 * Which of a login's ways to be reached are proven, the same rule passwordReset.js uses to decide where a reset code
 * may go (and src/lib/contactVerification.js shows in the app). Pure.
 *
 *   email  the login's own address, confirmed (Firebase emailVerified, or a Google / Apple sign-in with that address)
 *   phone  the login's own phone (Firebase Auth) or the number a texted code proved for it (Users.phone_verified),
 *          never a number someone typed on a profile
 */
const { lowerTrim, emailProven } = require("./loginIdentity");

const E164 = /^\+[1-9]\d{6,14}$/;

function contactStatus(login, profile = {}) {
  const email = lowerTrim(login?.email) || null;
  const provenPhone = login?.phoneNumber || (typeof profile?.phone_verified === "string" && E164.test(profile.phone_verified) ? profile.phone_verified : null);
  const emailVerified = Boolean(email && emailProven(login, email));
  return {
    email,
    emailVerified,
    phone: provenPhone || profile?.phone_number || profile?.phone || null,
    phoneVerified: Boolean(provenPhone),
    canResetByCode: emailVerified || Boolean(provenPhone),
  };
}

module.exports = { contactStatus };
