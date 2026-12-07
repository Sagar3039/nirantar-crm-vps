import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { AddonsList } from "@/components/billing/AgencyBilling";
import { Loading, ErrorBox, useAsync } from "@/components/billing/shared";
import { Page, PageHeader } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n/react";

/** Agency Add-Ons: monthly extras billed with the subscription (prorated when enabled mid-cycle). */
export default function AddOns() {
  const { t } = useTranslation("pages");
  const { user } = useAuth();
  const navigate = useNavigate();
  const target = useMemo(() => agencyTarget(user), [user?.agencyId]);  
  const { data, loading, error, reload } = useAsync(async () => {
    const [overview, cat] = await Promise.all([bill(target, "overview"), fetchCatalog()]);
    return { overview, cat };
  }, [target.agencyId]);

  return (
    <Page>
      <PageHeader
        title={t("agency.addons.title")}
        description={t("agency.addons.desc")}
        actions={
          <Button variant="outline" size="sm" onClick={() => navigate("/settings?tab=billing")}>{t("agency.addons.manage")}</Button>
        }
      />
      {!target.agencyId ? <ErrorBox message={t("agency.addons.pick_agency")} /> : loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <AddonsList target={target} account={data.overview.account} catalog={data.cat} reload={reload} />
      )}
    </Page>
  );
}
