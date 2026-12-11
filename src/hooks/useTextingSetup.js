import { useMemo } from "react";
import { textingSetup } from "@/lib/conversationChannels";
import { useSmsProvider } from "@/lib/smsProviderApi";

/**
 * Can this sub-account send texts yet? `numbersState` is what useTwilioNumbers returned.
 * -> { smsOff, phoneOff } (src/lib/conversationChannels.js textingSetup): both false until it is known.
 */
export default function useTextingSetup(accountId, numbersState) {
  const { loading: providerLoading, isMsg91 } = useSmsProvider(accountId);
  const { loading, error, numbers, allNumbers } = numbersState || {};
  return useMemo(
    () => (accountId ? textingSetup({ loading, error, numbers, allNumbers, msg91: isMsg91, providerLoading }) : { phoneOff: false, smsOff: false }),
    [accountId, loading, error, numbers, allNumbers, isMsg91, providerLoading],
  );
}
