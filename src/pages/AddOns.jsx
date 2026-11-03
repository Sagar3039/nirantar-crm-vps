import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { AddonsList } from "@/components/billing/AgencyBilling";
import { PageHeader, Loading, ErrorBox, useAsync } from "@/components/billing/shared";
import { Button } from "@/components/ui/button";

/** Agency Add-Ons: monthly extras billed with the subscription (prorated when enabled mid-cycle). */
export default function AddOns() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const target = useMemo(() => agencyTarget(user), [user?.agencyId]);  
  const { data, loading, error, reload } = useAsync(async () => {
    const [overview, cat] = await Promise.all([bill(target, "overview"), fetchCatalog()]);
    return { overview, cat };
  }, [target.agencyId]);

  return (
    <div className="p-6">
      <PageHeader title="Add-Ons" desc="Extend your agency with optional features. Add-ons are billed with your subscription and prorated for the current period." actions={
        <Button variant="outline" size="sm" onClick={() => navigate("/settings?tab=billing")}>Manage billing →</Button>
      } />
      {!target.agencyId ? <ErrorBox message="Select an agency first." /> : loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <AddonsList target={target} account={data.overview.account} catalog={data.cat} reload={reload} />
      )}
    </div>
  );
}
