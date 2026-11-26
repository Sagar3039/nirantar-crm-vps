/**
 * Must this person verify a phone number before using the app?
 *
 * Owner decision (2026-11-26): sign-up with an email address needs no phone. Not every new client has a phone number
 * that can receive texts, and the email address already identifies and reaches them (it is confirmed by the
 * verification email). So a phone is only asked of an agency owner whose login has neither an email address nor a
 * phone number. Invited team members, sub-account users and platform admins are never forced through SMS.
 *
 * A phone can still be added later (profile settings) and used to sign in with a texted code.
 */
export function needsPhoneVerification({ isAgencyOwner = false, phone = null, email = null } = {}) {
  if (!isAgencyOwner) return false;
  if (String(phone ?? '').trim()) return false;
  return !String(email ?? '').trim();
}
