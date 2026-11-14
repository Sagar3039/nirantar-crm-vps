const { admin } = require("./admin");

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
 * A one-time Firebase link where the person sets their own password, so the password itself never has to be emailed
 * or texted. Returns null if the link could not be made (callers then fall back to the old temporary password).
 */
async function passwordSetupLink(email, continueUrl) {
  try {
    const auth = admin.auth();
    if (typeof auth.generatePasswordResetLink !== "function") return null;
    return (await auth.generatePasswordResetLink(email, continueUrl ? { url: continueUrl } : undefined)) || null;
  } catch (err) {
    console.warn("Could not create a password setup link:", err.message);
    return null;
  }
}

module.exports = { escapeHtml, maskEmail, passwordSetupLink };
