import { useEffect, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import BasicDetailsTab from "@/components/settings/BasicDetailsTab";
import TasksNotesPanel from "@/components/settings/TasksNotesPanel";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import PipelinesSettings from "@/components/settings/subaccount/PipelinesSettings";
import ComplianceSettings from "@/components/settings/subaccount/ComplianceSettings";
import MediaStorageUsage from "@/components/settings/subaccount/MediaStorageUsage";
import FeaturesLimitsTab from "@/components/settings/subaccount/FeaturesLimitsTab";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Section } from "@/components/app/kit";
import { SkeletonForm, SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import { _getDoc } from "@/lib/firestoreCrud";
import { useTranslation } from "@/i18n/react";

// Every tab is a real editor; the full list of sub-account settings lives in the sub-account's own Settings page.
const TABS = [
  { id: "basic" },
  { id: "features_limits" },
  { id: "pipelines" },
  { id: "calendar" },
  { id: "compliance" },
  { id: "storage" },
];

export default function SubAccountConfig() {
  const { t } = useTranslation("pages");
  const { accountId } = useParams();
  const navigate = useNavigate();
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("basic");

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await _getDoc("SubAccount", accountId);
        if (mounted) setAccount(res || null);
      } catch (e) {
        console.warn("SubAccountConfig: failed to load SubAccount:", e);
      }
      finally { if (mounted) setLoading(false); }
    })();
    return () => { mounted = false; };
  }, [accountId]);

  return (
    <Page>
      <PageHeader
        eyebrow={t("agency.config.eyebrow")}
        title={loading ? <SkeletonInline className="w-48" /> : account?.name || t("agency.config.fallback_title")}
        description={t("agency.config.desc")}
        actions={
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => navigate(-1)}>
              <ArrowLeft className="w-4 h-4" aria-hidden="true" /> {t("common:actions.back")}
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link to={`/account/${accountId}/settings-account?tab=business-profile`}>
                {t("agency.config.all_settings")} <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        }
      >
        <PageTabs items={TABS.map((tb) => ({ key: tb.id, label: t(`agency.config.tab_${tb.id}`) }))} value={tab} onChange={setTab} />
      </PageHeader>

      {loading && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <Section className="lg:col-span-2"><SkeletonForm fields={8} cols={2} label={t("common:status.loading")} /></Section>
          <Section className="hidden lg:block" flush><SkeletonList rows={4} /></Section>
        </div>
      )}
      {!loading && tab === "basic" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <div className="lg:col-span-2 min-w-0">
            <BasicDetailsTab accountId={accountId} showHeader={false} />
          </div>
          <div className="lg:col-span-1 min-w-0">
            <TasksNotesPanel accountId={accountId} />
          </div>
        </div>
      )}
      {!loading && tab === "features_limits" && <FeaturesLimitsTab accountId={accountId} canEdit />}
      {!loading && tab === "pipelines" && <PipelinesSettings accountId={accountId} canEdit />}
      {!loading && tab === "calendar" && <CalendarSettingsTab accountId={accountId} />}
      {!loading && tab === "compliance" && <ComplianceSettings accountId={accountId} canEdit />}
      {!loading && tab === "storage" && <MediaStorageUsage accountId={accountId} />}
    </Page>
  );
}
