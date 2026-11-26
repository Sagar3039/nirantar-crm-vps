import { toast } from "sonner";
import { requestPasswordReset } from "@/lib/accountEmails";
import { userErrorMessage } from "@/lib/errorMessage";

/**
 * "Send Password Reset" on the screens where admins manage people: emails the person the reset link (what they would
 * get from "Forgot password?" themselves). Admins never see or send a code: a code only goes to the person, who can
 * also ask for one by email or text on the sign-in page.
 */
export async function sendResetLink(email) {
  const address = String(email || "").trim().toLowerCase();
  if (!address) {
    toast.error("This person has no email address to send a reset link to.");
    return false;
  }
  try {
    const { sent } = await requestPasswordReset(address);
    if (!sent) {
      toast.error("The reset email couldn't be sent right now. Try again in a few minutes.");
      return false;
    }
    toast.success(`We emailed ${address} a password reset link, if that is their sign-in email. They can also reset it with a code by email or text from "Forgot password?" on the sign-in page.`);
    return true;
  } catch (err) {
    toast.error(`Could not send the reset email: ${userErrorMessage(err, "try again in a moment")}.`);
    return false;
  }
}
