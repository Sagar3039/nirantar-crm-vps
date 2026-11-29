/** Escapes text for use inside HTML (names and emails are typed by users and must not become markup). */
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "jane.doe@corp.com" -> "j*******@corp.com": enough for the invitee to recognise it, not enough to learn it. */
function maskEmail(email) {
  const [local, domain] = String(email || "").split("@");
  if (!local || !domain) return "";
  return `${local[0]}${"*".repeat(Math.min(Math.max(local.length - 1, 2), 8))}@${domain}`;
}

/**
 * A one-time Firebase link made on the server, so the email that carries it is ours:
 *   "password"      set / reset the password (which also confirms the address)
 *   "verify_email"  confirm the address
 *   "change_email"  confirm `newEmail` and move the login to it
 *   "sign_in"       sign in without a password; lands on `continueUrl`
 * Returns null when it can't be made (the caller then uses Firebase's own email). The link is never logged.
 */
async function authLink(kind, email, continueUrl, { newEmail = null } = {}) {
  const settings = continueUrl ? { url: continueUrl, ...(kind === "sign_in" ? { handleCodeInApp: true } : {}) } : undefined;
  try {
    const auth = require("../../apps/fb/unavailable.cjs") /* VPS: was ./admin */.admin.auth();
    const make = {
      password: () => auth.generatePasswordResetLink(email, settings),
      verify_email: () => auth.generateEmailVerificationLink(email, settings),
      change_email: () => auth.generateVerifyAndChangeEmailLink(email, newEmail, settings),
      sign_in: () => auth.generateSignInWithEmailLink(email, settings),
    }[kind];
    return (await make()) || null;
  } catch (err) {
    console.warn(`Could not create a ${kind} link: ${err?.code || err?.message}`);
    // The app's address is missing from Firebase's authorized domains: the link still works, it just doesn't lead back.
    if (err?.code === "auth/unauthorized-continue-uri" && continueUrl && kind !== "sign_in") return authLink(kind, email, null, { newEmail });
    return null;
  }
}

/** A one-time link where the person sets their own password, so a password itself is never emailed or texted. */
const passwordSetupLink = (email, continueUrl) => authLink("password", email, continueUrl);

module.exports = { escapeHtml, maskEmail, authLink, passwordSetupLink };
