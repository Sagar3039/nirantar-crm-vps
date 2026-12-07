import { useNavigate, useParams } from "react-router-dom";
import { Lock, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements, usePlanCatalog } from "@/lib/EntitlementsContext";
import { ADDON_FOR, FEATURE_BLURB, FEATURE_LABEL, MODULE_BLURB, MODULE_LABEL } from "@/lib/planAccess";
import { Page } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Trans, useTranslation } from "@/i18n/react";

/** Smallest plan that includes a feature or module, e.g. "Agency Pro". */
function minimumPlan(catalog, kind, key) {
  if (!catalog) return null;
  return catalog.plans.find((p) => (kind === "module" ? p.modules?.includes(key) : p.features?.[key]))?.name || null;
}

const Em = ({ children }) => <span className="font-medium text-ink-2">{children}</span>;

/**
 * Shown instead of a screen the current plan does not include (or when the subscription is inactive). Every
 * audience gets a next step instead of a dead end:
 *   - agency owners / platform admins (who pay): which plan includes it, Compare Plans, the add-on if there is one
 *   - agency owners inside a SaaS client's account: the client's plan is theirs to change, in Reselling
 *   - SaaS clients and sub-account users: their agency manages the plan, and "Ask to upgrade" notifies the agency
 *     owner (src/lib/accessRequests.js, kind "plan")
 */
export default function UpgradeWall({ kind = "feature", featureKey, title, restricted = false, saasClient = false }) {
  const { t } = useTranslation("billing");
  const em = { em: <Em /> };
  const navigate = useNavigate();
  const { accountId = null } = useParams();
  const { user } = useAuth();
  const ent = useEntitlements();
  const catalog = usePlanCatalog();
  const isBuyer = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin || user?.role === "agency_owner");
  const canBuy = isBuyer && !saasClient;

  if (restricted) {
    return (
      <WallFrame
        icon={AlertTriangle}
        tone="red"
        title={t("wall.inactive.title")}
        label={t("wall.inactive.label")}
        body={canBuy ? t("wall.inactive.body_buyer") : t("wall.inactive.body_user")}
        actions={canBuy
          ? <Button onClick={() => navigate("/settings?tab=billing")}>{t("lock.open_billing")}</Button>
          : <RequestAccessButton accountId={accountId} kind="plan" requestKey="billing:reactivate" label={t("wall.inactive.request_label")}>{t("lock.ask.tell_agency")}</RequestAccessButton>}
      />
    );
  }

  const need = minimumPlan(catalog, kind, featureKey);
  const addon = ADDON_FOR[featureKey];
  const label = title || (kind === "module" ? MODULE_LABEL[featureKey] : FEATURE_LABEL[featureKey]) || t("wall.this_feature");
  const blurb = kind === "module" ? MODULE_BLURB[featureKey] : FEATURE_BLURB[featureKey];
  const ask = (
    <RequestAccessButton
      accountId={accountId}
      kind="plan"
      requestKey={kind === "module" ? `module:${featureKey}` : `feature:${featureKey}`}
      label={label}
    >
      {t("wall.ask_to_upgrade")}
    </RequestAccessButton>
  );

  let heading;
  let body;
  let actions;
  if (canBuy) {
    heading = t("wall.not_in_your_plan", { label });
    body = (
      <>
        <Trans t={t} i18nKey="wall.buyer.on_plan" values={{ plan: ent.planName || t("wall.current") }} components={em} />
        {need ? <>{" "}<Trans t={t} i18nKey="wall.buyer.included_in" values={{ label, plan: need }} components={em} /></> : null}
        {addon ? <>{" "}<Trans t={t} i18nKey="wall.buyer.addon" values={{ addon }} components={em} /></> : null}
      </>
    );
    actions = (
      <>
        <Button onClick={() => navigate("/settings?tab=billing")}>{t("wall.compare_plans")}</Button>
        {addon && <Button variant="ghost" onClick={() => navigate("/add-ons")}>{t("wall.view_addons")}</Button>}
      </>
    );
  } else if (saasClient && isBuyer) {
    // The agency looking into one of its SaaS clients: the client's plan is the agency's to change.
    heading = t("wall.not_in_client_plan", { label });
    body = <Trans t={t} i18nKey="wall.agency_view.body" values={{ plan: ent.saasPlanName || "SaaS", label }} components={em} />;
    actions = <Button onClick={() => navigate("/reselling")}>{t("wall.open_reselling")}</Button>;
  } else if (saasClient) {
    heading = t("wall.not_in_your_plan", { label });
    body = <Trans t={t} i18nKey="wall.saas_client.body" values={{ plan: ent.saasPlanName || t("wall.current"), label }} components={em} />;
    actions = ask;
  } else if (accountId) {
    heading = t("wall.not_in_account_plan", { label });
    body = t("wall.sub_account.body", { label });
    actions = ask;
  } else {
    heading = t("wall.not_in_agency_plan", { label });
    body = t("wall.agency_user.body", { label });
    actions = ask;
  }

  return <WallFrame icon={Lock} title={heading} label={label} body={body} blurb={blurb} actions={actions} />;
}

/** Centred, calm wall in the kit EmptyState style: neutral icon, one title, one line, one primary action. */
function WallFrame({ icon: Icon, tone, title, label, body, blurb, actions }) {
  const { t } = useTranslation("billing");
  return (
    <Page width="narrow" className="min-h-[60vh] justify-center">
      <div className="mx-auto flex w-full max-w-[440px] flex-col items-center text-center" role="region" aria-label={t("wall.locked_region", { label })}>
        <Icon aria-hidden="true" className={tone === "red" ? "mb-3 h-6 w-6 text-red-300" : "mb-3 h-6 w-6 text-ink-3"} />
        <h1 className="text-[15px] font-semibold leading-6 text-ink">{title}</h1>
        <p className="mt-1 max-w-[46ch] text-[13px] leading-5 text-ink-3">{body}</p>
        {blurb && (
          <p className="mt-3 max-w-[46ch] rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] leading-5 text-ink-3">
            <Em>{t("wall.what_you_get", { label })}</Em> {blurb}
          </p>
        )}
        {actions && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
      </div>
    </Page>
  );
}
