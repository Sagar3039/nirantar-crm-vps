import { Link } from "react-router-dom";
import { Lock, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/app/kit";
import RequestAccessButton from "./RequestAccessButton";
import { roleLockHelp } from "@/lib/accessRequests";
import { Trans, useTranslation } from "@/i18n/react";

/**
 * Full-page wall for a screen the person's ROLE does not include (plan locks use billing/UpgradeWall, which offers
 * "Compare plans" or "Ask to upgrade"). Says what is locked, why, who can unlock it, and lets them ask in one click -
 * the menu item stays visible (with a lock), so people know the feature exists and how to get it.
 *
 * props:
 *   label       - what is locked ("Payments")
 *   requestKey  - machine key sent with the request ("payments", "settings:billing")
 *   accountId   - sub-account id (null at agency level)
 *   reason      - optional sentence replacing the default "Your role doesn't include ..." line
 *   help        - optional sentence replacing the default "who can unlock it" line
 *   backTo      - link for the secondary button (default: the account dashboard / agency dashboard)
 *   embedded    - render without the Page wrapper (inside a settings tab that already has one)
 *   canRequest  - false hides the request button (e.g. nobody above this person)
 *   kind        - "role" (default) or "plan" (billing locks: the request goes to whoever pays, not the account admins)
 */
export default function AccessWall({
  label: labelProp,
  requestKey,
  accountId = null,
  reason,
  help,
  backTo,
  embedded = false,
  canRequest = true,
  icon: Icon = ShieldAlert,
  kind = "role",
}) {
  const { t } = useTranslation("access");
  const label = labelProp || t("wall.this_page");
  const back = backTo || (accountId ? `/account/${accountId}/dashboard` : "/dashboard");
  const body = (
    <div className="mx-auto flex w-full max-w-[460px] flex-col items-center text-center" role="region" aria-label={t("wall.region", { label })}>
      <div className="relative mb-4 grid h-12 w-12 place-items-center rounded-xl border border-line bg-surface-2">
        <Icon aria-hidden="true" className="h-5 w-5 text-ink-3" />
        <span className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full border border-line bg-surface-3">
          <Lock aria-hidden="true" className="h-2.5 w-2.5 text-ink-3" />
        </span>
      </div>
      <h1 className="text-[15px] font-semibold leading-6 text-ink">{t("wall.title", { label })}</h1>
      <p className="mt-1 max-w-[46ch] text-[13px] leading-5 text-ink-3">
        {reason || <Trans t={t} i18nKey="wall.reason" values={{ label }} components={{ b: <span className="font-medium text-ink-2" /> }} />}
      </p>
      <p className="mt-1 max-w-[46ch] text-[13px] leading-5 text-ink-3">{help || roleLockHelp(!accountId)}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {canRequest && requestKey && (
          <RequestAccessButton accountId={accountId} kind={kind} requestKey={requestKey} label={label} />
        )}
        <Button asChild variant="ghost">
          <Link to={back}>{t("wall.go_back")}</Link>
        </Button>
      </div>
    </div>
  );
  if (embedded) return <div className="flex min-h-[50vh] items-center justify-center py-10">{body}</div>;
  return (
    <Page width="narrow" className="min-h-[60vh] justify-center">
      {body}
    </Page>
  );
}
