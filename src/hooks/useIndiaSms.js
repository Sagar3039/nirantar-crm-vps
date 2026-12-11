import { subAccountLocation } from "@/lib/contactLocation";
import { useSmsProvider } from "@/lib/smsProviderApi";

/**
 * India-only texting settings (MSG91 and DLT templates): shown to a sub-account in India, or to one that already
 * uses MSG91. Everyone else never sees them. `account` is the sub-account document (null while it loads).
 */
export default function useIndiaSms(accountId, account) {
  const india = subAccountLocation(account).countryCode === "IN";
  const { isMsg91, msg91 } = useSmsProvider(account && !india ? accountId : null);
  return india || isMsg91 || Boolean(msg91?.configured);
}
