/**
 * Account emails (reset password, confirm address, change address, security notices). Our server makes the link and
 * sends our own email; the browser never sees it. Firebase Auth's own email is only used from here when our server
 * cannot be reached at all.
 *
 * Every function resolves to { sent }: false means nothing went out, so the page must not say it did.
 */
import { sendEmailVerification, sendPasswordResetEmail } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { callVps } from "@/lib/vpsCallable";

/** No answer from our server (offline, not deployed, crashed), as opposed to a refusal (limits, invalid address). */
const UNREACHABLE = ["internal", "unavailable", "deadline-exceeded"];
/** Only a server that did not answer at all (no HTTP status) falls back to Firebase Auth's own e-mail. */
const serverUnreachable = (err) => UNREACHABLE.includes(String(err?.code || "").replace(/^functions\//, "")) && !err?.status;

const call = async (name, data) => (await callVps(name, data)) || {};

/**
 * Firebase's own email (used only when our server cannot be reached) links to Firebase's page. With a continue URL
 * that page shows "Continue" back to this app; without one it is a dead end ("You can now sign in"). The return page is
 * `continueUrl`, else this app's /login.
 */
function firebaseLinkSettings(continueUrl) {
  const origin = typeof window !== "undefined" ? window.location?.origin : null;
  const url = continueUrl || (origin ? `${origin}/login` : null);
  return url ? { url } : null;
}
/** A return address Firebase refuses (a custom domain not in its authorized domains) never stops the email. */
const BAD_CONTINUE = ["auth/unauthorized-continue-uri", "auth/invalid-continue-uri", "auth/missing-continue-uri"];
async function withReturnLink(send, settings) {
  if (!settings) return send();
  try {
    return await send(settings);
  } catch (err) {
    if (!BAD_CONTINUE.includes(err?.code)) throw err;
    return send();
  }
}

/** The answer is the same whether or not the address has an account. */
export async function requestPasswordReset(email) {
  try {
    return { sent: (await call("requestPasswordReset", { email })).sent === true };
  } catch (err) {
    if (!serverUnreachable(err)) throw err;
  }
  try {
    await withReturnLink((s) => (s ? sendPasswordResetEmail(auth, email, s) : sendPasswordResetEmail(auth, email)), firebaseLinkSettings());
  } catch (err) {
    if (err?.code !== "auth/user-not-found") throw err;
  }
  return { sent: true };
}

/** Confirm-your-address email for the signed-in person. `continueUrl`: the page of this app the link returns to. */
export async function sendVerificationEmail(continueUrl) {
  if (!auth.currentUser) return { sent: false };
  try {
    const data = await call("authEmail", { action: "verify_email", continueUrl });
    return { sent: data.sent === true, alreadyVerified: data.already_verified === true };
  } catch (err) {
    if (!serverUnreachable(err)) throw err;
  }
  const me = auth.currentUser;
  await withReturnLink((s) => (s ? sendEmailVerification(me, s) : sendEmailVerification(me)), firebaseLinkSettings(continueUrl));
  return { sent: true };
}

/**
 * Confirm my own address with an emailed 6-digit code: step "send" -> { sent, already_verified? }, step "check" with
 * the code -> { verified }. Refused with details.reason "use_link" while codes can't be emailed (AWS test mode).
 */
export async function confirmEmailWithCode(step, code) {
  return call("authEmail", { action: "verify_email_code", step, ...(code ? { code } : {}) });
}

/** Link to the new address; the sign-in email changes when it is opened. */
export async function requestEmailChange(newEmail) {
  return { sent: (await call("authEmail", { action: "change_email", newEmail })).sent === true };
}

/** Tells the person's own address about a change Firebase Auth just made. Never blocks or fails the change. */
export function noticeSecurityChange(event) {
  call("authEmail", { action: "security_notice", event }).catch((err) => console.warn("Security notice not sent:", err?.code));
}
