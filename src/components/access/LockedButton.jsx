import { forwardRef } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import RequestAccessButton from "./RequestAccessButton";
import { roleLockHelp } from "@/lib/accessRequests";
import { useTranslation } from "@/i18n/react";

/**
 * Stand-in for an action button the person may not use (instead of hiding it). Looks like the real button with a
 * small lock; clicking explains why and offers "Request access" (or "Ask to upgrade" for plan locks).
 *
 * props:
 *   children    - the button's normal label ("Export")
 *   icon        - the button's normal icon component (optional)
 *   label       - what is locked, for the explanation and the request ("Export contacts")
 *   requestKey  - machine key ("contacts:export_contacts")
 *   accountId   - sub-account id (null at agency level)
 *   kind        - "role" (default) | "plan"
 *   reason      - optional explanation replacing the default
 *   help        - optional "who can unlock it" line replacing the default (e.g. for admin-only actions)
 *   requestText - optional text of the request button (default "Request access" / "Ask to upgrade")
 *   variant / size / className - passed to the button
 */
const LockedButton = forwardRef(function LockedButton(
  { children, icon: Icon, label, requestKey, accountId = null, kind = "role", reason, help: helpText, requestText, variant = "outline", size = "default", className, iconOnly = false },
  ref
) {
  const { t } = useTranslation("access");
  const text = reason || (kind === "plan"
    ? t("locked.not_in_plan", { label })
    : t("locked.not_in_role", { label }));
  const help = helpText || (kind === "plan" ? t("locked.plan_help") : roleLockHelp(!accountId));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant={variant}
          size={size}
          aria-label={iconOnly ? t("locked.icon_label", { label }) : undefined}
          title={t("locked.title", { label })}
          className={cn("opacity-60 hover:opacity-80", className)}
        >
          {Icon && !iconOnly && <Icon aria-hidden="true" />}
          {iconOnly ? <Lock aria-hidden="true" /> : <>{children}<Lock aria-hidden="true" className="!size-3 text-ink-4" /></>}
          {!iconOnly && <span className="sr-only">{t("locked.sr")}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 border-line-2 bg-surface-1 p-3 text-ink">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <Lock aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> {t("locked.heading", { label })}
        </p>
        <p className="mt-1 text-[12.5px] leading-5 text-ink-3">{text} {help}</p>
        {requestKey && (
          <RequestAccessButton
            accountId={accountId}
            kind={kind}
            requestKey={requestKey}
            label={label}
            size="sm"
            className="mt-3 w-full"
          >
            {requestText}
          </RequestAccessButton>
        )}
      </PopoverContent>
    </Popover>
  );
});

export default LockedButton;
