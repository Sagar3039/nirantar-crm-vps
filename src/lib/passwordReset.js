/**
 * Resetting a password with a one-time code by email or text message (callable passwordReset, functions/src/passwordReset.js).
 *
 *   startPasswordReset({ identifier, channel, countryCode }) | ({ self: true, channel })  -> { sentTo, resendInSeconds }
 *   verifyPasswordReset({ ...same, code })                                                 -> { resetToken }
 *   completePasswordReset({ resetToken, newPassword })  -> { signedIn, reason }  (signs this browser in when it may)
 *   passwordResetOptions()                               -> { email, sms }  where MY codes can go (masked; signed in)
 *
 * Public answers never say whether an account exists. Errors are sentences to show, keeping `code` and `reason`.
 */
import { signInWithCustomToken } from "firebase/auth";
import { auth, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { userErrorMessage } from "@/lib/errorMessage";

export const MIN_PASSWORD_LENGTH = 8;

const OFFLINE = "We could not reach the server. Check your connection and try again.";

async function call(action, data) {
  try {
    return (await httpsCallable(functions, "passwordReset")({ action, ...data })).data || {};
  } catch (err) {
    throw Object.assign(new Error(userErrorMessage(err, OFFLINE)), { code: err?.code, reason: err?.details?.reason });
  }
}

/** "pat@corp.com" -> email; anything else is a phone number. */
export const looksLikeEmail = (value) => String(value || "").includes("@");

export const startPasswordReset = (data) => call("start", data);
export const verifyPasswordReset = (data) => call("verify", data);
export const passwordResetOptions = () => call("options", {});

/** Sets the new password. Other devices are signed out; this browser is signed in again unless two-step verification is on. */
export async function completePasswordReset({ resetToken, newPassword }) {
  const res = await call("complete", { resetToken, newPassword });
  let signedIn = false;
  if (res.customToken) {
    try {
      await signInWithCustomToken(auth, res.customToken);
      signedIn = true;
    } catch (err) {
      console.warn("Signing in after the reset failed:", err?.code);
    }
  }
  return { signedIn, reason: res.reason || null };
}
