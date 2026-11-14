import { useNavigate } from "react-router-dom";
import { Lock, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements, usePlanCatalog } from "@/lib/EntitlementsContext";
import { ADDON_FOR, FEATURE_LABEL, MODULE_LABEL } from "@/lib/planAccess";
import { Page } from "@/components/app/kit";

/** Smallest plan that includes a feature or module, e.g. "Agency Pro". */
function minimumPlan(catalog, kind, key) {
  if (!catalog) return null;
  return catalog.plans.find((p) => (kind === "module" ? p.modules?.includes(key) : p.features?.[key]))?.name || null;
}

/**
 * Shown instead of a screen the current plan does not include (or when the
 * subscription is inactive). Agency owners get a path to billing; everyone else
 * is told to ask their agency.
 */
export default function UpgradeWall({ kind = "feature", featureKey, title, restricted = false, saasClient = false }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const ent = useEntitlements();
  const catalog = usePlanCatalog();
  const canBuy = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin || user?.role === "agency_owner") && !saasClient;

  if (restricted) {
    return (
      <WallFrame
        icon={AlertTriangle}
        tone="red"
        title="Subscription Inactive"
        body={canBuy ? "Your plan has expired or a payment failed, so this area is paused. Your data is safe. Reactivate to continue." : "This account's subscription is inactive, so this area is paused. Contact your agency to restore access."}
        actions={canBuy ? <Button onClick={() => navigate("/settings?tab=billing")}>Open Billing</Button> : null}
      />
    );
  }

  const need = minimumPlan(catalog, kind, featureKey);
  const addon = ADDON_FOR[featureKey];
  const label = title || (kind === "module" ? MODULE_LABEL[featureKey] : FEATURE_LABEL[featureKey]) || "This feature";
  return (
    <WallFrame
      icon={Lock}
      title={`${label} is not in your plan`}
      body={saasClient
        ? `${label} is not included in your ${ent.saasPlanName || "current"} plan. Ask your agency to upgrade you.`
        : <>You are on the <span className="font-medium text-ink-2">{ent.planName || "current"}</span> plan.{need ? <> {label} is included in <span className="font-medium text-ink-2">{need}</span> and above.</> : null}{addon ? <> You can also unlock it with the <span className="font-medium text-ink-2">{addon}</span> add-on.</> : null}</>}
      actions={canBuy ? (
        <>
          <Button onClick={() => navigate("/settings?tab=billing")}>Compare Plans</Button>
          {addon && <Button variant="ghost" onClick={() => navigate("/add-ons")}>View Add-ons</Button>}
        </>
      ) : null}
    />
  );
}

/** Centred, calm wall in the kit EmptyState style: neutral icon, one title, one line, one primary action. */
function WallFrame({ icon: Icon, tone, title, body, actions }) {
  return (
    <Page width="narrow" className="min-h-[60vh] justify-center">
      <div className="mx-auto flex w-full max-w-[440px] flex-col items-center text-center">
        <Icon aria-hidden="true" className={tone === "red" ? "mb-3 h-6 w-6 text-red-300" : "mb-3 h-6 w-6 text-ink-3"} />
        <h1 className="text-[15px] font-semibold leading-6 text-ink">{title}</h1>
        <p className="mt-1 max-w-[46ch] text-[13px] leading-5 text-ink-3">{body}</p>
        {actions && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
      </div>
    </Page>
  );
}
