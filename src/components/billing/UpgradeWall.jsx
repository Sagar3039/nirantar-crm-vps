import { useNavigate, useParams } from "react-router-dom";
import { Lock, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements, usePlanCatalog } from "@/lib/EntitlementsContext";
import { ADDON_FOR, FEATURE_BLURB, FEATURE_LABEL, MODULE_BLURB, MODULE_LABEL } from "@/lib/planAccess";
import { Page } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";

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
        title="Subscription Inactive"
        label="This area"
        body={canBuy
          ? "Your plan has expired or a payment failed, so this area is paused. Your data is safe. Reactivate to continue."
          : "This account's subscription is inactive, so this area is paused. Your data is safe. Your agency can reactivate it, and we'll let them know you're waiting."}
        actions={canBuy
          ? <Button onClick={() => navigate("/settings?tab=billing")}>Open Billing</Button>
          : <RequestAccessButton accountId={accountId} kind="plan" requestKey="billing:reactivate" label="Reactivate subscription">Tell my agency</RequestAccessButton>}
      />
    );
  }

  const need = minimumPlan(catalog, kind, featureKey);
  const addon = ADDON_FOR[featureKey];
  const label = title || (kind === "module" ? MODULE_LABEL[featureKey] : FEATURE_LABEL[featureKey]) || "This feature";
  const blurb = kind === "module" ? MODULE_BLURB[featureKey] : FEATURE_BLURB[featureKey];
  const ask = (
    <RequestAccessButton
      accountId={accountId}
      kind="plan"
      requestKey={kind === "module" ? `module:${featureKey}` : `feature:${featureKey}`}
      label={label}
    >
      Ask to upgrade
    </RequestAccessButton>
  );

  let heading;
  let body;
  let actions;
  if (canBuy) {
    heading = `${label} is not in your plan`;
    body = (
      <>
        You are on the <Em>{ent.planName || "current"}</Em> plan.
        {need ? <> {label} is included in <Em>{need}</Em> and above.</> : null}
        {addon ? <> You can also unlock it with the <Em>{addon}</Em> add-on.</> : null}
      </>
    );
    actions = (
      <>
        <Button onClick={() => navigate("/settings?tab=billing")}>Compare Plans</Button>
        {addon && <Button variant="ghost" onClick={() => navigate("/add-ons")}>View Add-ons</Button>}
      </>
    );
  } else if (saasClient && isBuyer) {
    // The agency looking into one of its SaaS clients: the client's plan is the agency's to change.
    heading = `${label} is not in this client's plan`;
    body = (
      <>
        This account is on the <Em>{ent.saasPlanName || "SaaS"}</Em> plan you sell, which doesn&rsquo;t include {label}.
        {" "}Add it to that plan, or move the client to another plan, in Reselling.
      </>
    );
    actions = <Button onClick={() => navigate("/reselling")}>Open Reselling</Button>;
  } else if (saasClient) {
    heading = `${label} is not in your plan`;
    body = (
      <>
        You are on the <Em>{ent.saasPlanName || "current"}</Em> plan, which doesn&rsquo;t include {label}.
        {" "}Your agency manages your plan. Ask them to add it and they&rsquo;ll get a notification.
      </>
    );
    actions = ask;
  } else if (accountId) {
    heading = `${label} is not in this account's plan`;
    body = <>Your agency manages this account&rsquo;s plan. Ask them to add {label} and they&rsquo;ll get a notification.</>;
    actions = ask;
  } else {
    heading = `${label} is not in your agency's plan`;
    body = <>Your agency owner manages the plan. Ask them to add {label} and they&rsquo;ll get a notification.</>;
    actions = ask;
  }

  return <WallFrame icon={Lock} title={heading} label={label} body={body} blurb={blurb} actions={actions} />;
}

/** Centred, calm wall in the kit EmptyState style: neutral icon, one title, one line, one primary action. */
function WallFrame({ icon: Icon, tone, title, label, body, blurb, actions }) {
  return (
    <Page width="narrow" className="min-h-[60vh] justify-center">
      <div className="mx-auto flex w-full max-w-[440px] flex-col items-center text-center" role="region" aria-label={`${label} is locked`}>
        <Icon aria-hidden="true" className={tone === "red" ? "mb-3 h-6 w-6 text-red-300" : "mb-3 h-6 w-6 text-ink-3"} />
        <h1 className="text-[15px] font-semibold leading-6 text-ink">{title}</h1>
        <p className="mt-1 max-w-[46ch] text-[13px] leading-5 text-ink-3">{body}</p>
        {blurb && (
          <p className="mt-3 max-w-[46ch] rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] leading-5 text-ink-3">
            <Em>What you get with {label}:</Em> {blurb}
          </p>
        )}
        {actions && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
      </div>
    </Page>
  );
}
