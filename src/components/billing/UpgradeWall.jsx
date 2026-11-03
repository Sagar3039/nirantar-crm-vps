import { useNavigate } from "react-router-dom";
import { Lock, Sparkles, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements, usePlanCatalog } from "@/lib/EntitlementsContext";
import { ADDON_FOR, FEATURE_LABEL, MODULE_LABEL } from "@/lib/planAccess";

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
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md text-center bg-white border border-red-200 rounded-2xl p-8">
          <div className="w-12 h-12 mx-auto rounded-full bg-red-50 flex items-center justify-center mb-3"><AlertTriangle className="w-6 h-6 text-red-500" /></div>
          <h1 className="text-lg font-bold text-slate-900">Subscription inactive</h1>
          <p className="text-sm text-slate-600 mt-2">
            {canBuy ? "Your plan has expired or a payment failed, so this area is paused. Your data is safe. Reactivate to continue." : "This account's subscription is inactive, so this area is paused. Please contact your agency."}
          </p>
          {canBuy && <Button className="mt-5 bg-[#154D36] hover:bg-[#0f3a29]" onClick={() => navigate("/settings?tab=billing")}>Go to billing</Button>}
        </div>
      </div>
    );
  }

  const need = minimumPlan(catalog, kind, featureKey);
  const addon = ADDON_FOR[featureKey];
  const label = title || (kind === "module" ? MODULE_LABEL[featureKey] : FEATURE_LABEL[featureKey]) || "This feature";
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-6">
      <div className="max-w-md text-center bg-white border border-slate-200 rounded-2xl p-8">
        <div className="w-12 h-12 mx-auto rounded-full bg-emerald-50 flex items-center justify-center mb-3"><Lock className="w-6 h-6 text-[#154D36]" /></div>
        <h1 className="text-lg font-bold text-slate-900">{label} is not in your plan</h1>
        <p className="text-sm text-slate-600 mt-2">
          {saasClient
            ? `${label} is not included in your ${ent.saasPlanName || "current"} plan. Ask your agency to upgrade you.`
            : <>You are on the <b>{ent.planName || "current"}</b> plan.{need ? <> {label} is included in <b>{need}</b> and above.</> : null}{addon ? <> You can also unlock it with the <b>{addon}</b> add-on.</> : null}</>}
        </p>
        {canBuy && (
          <div className="mt-5 flex justify-center gap-2">
            <Button className="bg-[#154D36] hover:bg-[#0f3a29]" onClick={() => navigate("/settings?tab=billing")}><Sparkles className="w-4 h-4" /> View plans</Button>
            {addon && <Button variant="outline" onClick={() => navigate("/add-ons")}>Add-ons</Button>}
          </div>
        )}
      </div>
    </div>
  );
}
