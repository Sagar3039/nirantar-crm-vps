import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { agencyTarget, bill, catalog as fetchCatalog } from "@/lib/billingApi";
import { AddonsList } from "@/components/billing/AgencyBilling";
import { normalizeProvider, providerFrom } from "@/lib/billingProviderModel";
import { ErrorBox, useAsync } from "@/components/billing/shared";
import { Page, PageHeader } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonCards } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

/** Agency Add-Ons: monthly extras billed with the subscription (prorated when enabled mid-cycle). */
export default function AddOns() {
  const { t } = useTranslation("pages");
  const { user } = useAuth();
  const navigate = useNavigate();
  const target = useMemo(() => agencyTarget(user), [user?.agencyId]);  
  const { data, loading, error, reload } = useAsync(async () => {
    // summary says how payments work here (card, or invoices paid by bank transfer)
    const [overview, cat, summary] = await Promise.all([bill(target, "overview"), fetchCatalog(), bill(target, "summary").catch(() => null)]);
    return { overview, cat, provider: normalizeProvider(providerFrom(summary, overview), cat) };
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
      {!target.agencyId ? <ErrorBox message={t("agency.addons.pick_agency")} /> : loading && !data ? <SkeletonCards count={6} lines={3} grid="grid gap-3 md:grid-cols-2 xl:grid-cols-3" className="[&>.panel]:min-h-[148px]" /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <AddonsList target={target} account={data.overview.account} catalog={data.cat} reload={reload} provider={data.provider} invoices={data.overview.invoices || []} />
      )}
    </Page>
  );
}
