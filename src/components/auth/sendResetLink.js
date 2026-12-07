import { toast } from "sonner";
import { requestPasswordReset } from "@/lib/accountEmails";
import { userErrorMessage } from "@/lib/errorMessage";
import { t } from "@/i18n";

/**
 * "Send Password Reset" on the screens where admins manage people: emails the person the reset link (what they would
 * get from "Forgot password?" themselves). Admins never see or send a code: a code only goes to the person, who can
 * also ask for one by email or text on the sign-in page.
 */
export async function sendResetLink(email) {
  const address = String(email || "").trim().toLowerCase();
  if (!address) {
    toast.error(t("auth:reset_link.no_email"));
    return false;
  }
  try {
    const { sent } = await requestPasswordReset(address);
    if (!sent) {
      toast.error(t("auth:reset_link.send_failed"));
      return false;
    }
    toast.success(t("auth:reset_link.sent", { address }));
    return true;
  } catch (err) {
    toast.error(t("auth:reset_link.failed", { reason: userErrorMessage(err, t("auth:reset_link.try_again")) }));
    return false;
  }
}
