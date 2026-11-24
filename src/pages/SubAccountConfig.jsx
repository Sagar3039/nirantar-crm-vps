import { useEffect, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import BasicDetailsTab from "@/components/settings/BasicDetailsTab";
import TasksNotesPanel from "@/components/settings/TasksNotesPanel";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import PipelinesSettings from "@/components/settings/subaccount/PipelinesSettings";
import ComplianceSettings from "@/components/settings/subaccount/ComplianceSettings";
import MediaStorageUsage from "@/components/settings/subaccount/MediaStorageUsage";
import FeaturesLimitsTab from "@/components/settings/subaccount/FeaturesLimitsTab";
import { ArrowLeft, Loader2, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs } from "@/components/app/kit";
import { _getDoc } from "@/lib/firestoreCrud";

// Every tab is a real editor; the full list of sub-account settings lives in the sub-account's own Settings page.
const TABS = [
  { id: "basic", label: "Basic Details" },
  { id: "features_limits", label: "Features and Limits" },
  { id: "pipelines", label: "Pipelines" },
  { id: "calendar", label: "Calendar Settings" },
  { id: "compliance", label: "Compliance" },
  { id: "storage", label: "Storage" },
];

export default function SubAccountConfig() {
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

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="w-5 h-5 animate-spin text-ink-4" aria-hidden="true" />
        <span className="sr-only">Loading…</span>
      </div>
    );
  }

  return (
    <Page>
      <PageHeader
        eyebrow="Sub-account"
        title={account?.name || "Sub-account"}
        description="Configure details, limits and defaults for this sub-account."
        actions={
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => navigate(-1)}>
              <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link to={`/account/${accountId}/settings-account?tab=business-profile`}>
                All Settings <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        }
      >
        <PageTabs items={TABS.map((t) => ({ key: t.id, label: t.label }))} value={tab} onChange={setTab} />
      </PageHeader>

      {tab === "basic" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <div className="lg:col-span-2 min-w-0">
            <BasicDetailsTab accountId={accountId} showHeader={false} />
          </div>
          <div className="lg:col-span-1 min-w-0">
            <TasksNotesPanel accountId={accountId} />
          </div>
        </div>
      )}
      {tab === "features_limits" && <FeaturesLimitsTab accountId={accountId} canEdit />}
      {tab === "pipelines" && <PipelinesSettings accountId={accountId} canEdit />}
      {tab === "calendar" && <CalendarSettingsTab accountId={accountId} />}
      {tab === "compliance" && <ComplianceSettings accountId={accountId} canEdit />}
      {tab === "storage" && <MediaStorageUsage accountId={accountId} />}
    </Page>
  );
}
