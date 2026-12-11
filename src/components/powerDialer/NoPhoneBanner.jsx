import { AlertCircle, Phone } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import { textingSetup } from "@/lib/conversationChannels";
import { useTranslation } from "@/i18n/react";

/** This sub-account has no number to call from. false while that is still being found out. */
export const usePhoneOff = (accountId) => textingSetup(useTwilioNumbers(accountId)).phoneOff;

/** Said before anyone builds a list or presses Start, instead of at the first call. */
export default function NoPhoneBanner({ accountId }) {
  const { t } = useTranslation("conversations");
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3">
      <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-300" />
      <p className="min-w-0 flex-1 basis-56 text-[13px] text-ink-2">{t("powerDialer.no_phone.body")}</p>
      <Button asChild size="sm">
        <Link to={`/account/${accountId}/settings-account?tab=phone`}><Phone aria-hidden="true" /> {t("powerDialer.no_phone.connect")}</Link>
      </Button>
    </div>
  );
}
