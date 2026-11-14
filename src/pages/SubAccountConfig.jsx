import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import BasicDetailsTab from "@/components/settings/BasicDetailsTab";
import TasksNotesPanel from "@/components/settings/TasksNotesPanel";
import { ArrowLeft, Loader2, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page, PageHeader, PageTabs, Section, EmptyState } from "@/components/app/kit";
import { _getDoc } from "@/lib/firestoreCrud";

const TABS = [
  { id: "basic", label: "Basic Details" },
  { id: "features", label: "Features and Limits" },
  { id: "reselling", label: "Reselling" },
  { id: "marketplace", label: "Marketplace" },
  { id: "advanced", label: "Advanced Settings" },
  { id: "calendar", label: "Calendar Settings" }
];

function PlaceholderTab({ label }) {
  return (
    <Section>
      <EmptyState
        icon={Settings2}
        title={`${label} are not configurable yet`}
        body="These options will appear here once they are available for this sub-account."
      />
    </Section>
  );
}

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
          <Button type="button" variant="outline" size="sm" onClick={() => navigate(-1)}>
            <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back
          </Button>
        }
      >
        <PageTabs items={TABS.map((t) => ({ key: t.id, label: t.label }))} value={tab} onChange={setTab} />
      </PageHeader>

      {tab === "basic" ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <div className="lg:col-span-2 min-w-0">
            <BasicDetailsTab accountId={accountId} showHeader={false} />
          </div>
          <div className="lg:col-span-1 min-w-0">
            <TasksNotesPanel accountId={accountId} />
          </div>
        </div>
      ) : (
        <PlaceholderTab label={TABS.find((t) => t.id === tab)?.label} />
      )}
    </Page>
  );
}
