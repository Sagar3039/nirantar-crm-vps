import { useParams, useSearchParams } from "react-router-dom";
import { useState, useEffect, useCallback } from "react";
import {
  MARKETING_TABS,
  EMAIL_SUB_PILLS,
  normalizeMarketingParams,
} from "@/components/marketing/marketingConstants";
import EmailStatisticsView from "@/components/marketing/EmailStatisticsView";
import CampaignsManagementView from "@/components/marketing/CampaignsManagementView";
import TemplatesHubView from "@/components/marketing/TemplatesHubView";
import SocialPlannerView from "@/components/marketing/SocialPlannerView";
import MarketingSnippetsView from "@/components/marketing/MarketingSnippetsView";
import CountdownTimersView from "@/components/marketing/CountdownTimersView";
import MarketingTriggerLinksView from "@/components/marketing/MarketingTriggerLinksView";
import AffiliateManagerView from "@/components/marketing/AffiliateManagerView";
import BrandBoardsView from "@/components/marketing/BrandBoardsView";
import AdManagerView from "@/components/marketing/AdManagerView";
import MarketingProspectingView from "@/components/marketing/MarketingProspectingView";
import { Page, PageHeader, PageTabs, Segmented } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

export default function AccountMarketing() {
  const { t } = useTranslation("marketing");
  const { accountId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();

  // Read raw query parameters
  const tabParam = searchParams.get("tab");
  const viewParam = searchParams.get("view");

  // Normalize parameters
  const { tab: resolvedTab, view: resolvedView } = normalizeMarketingParams(
    tabParam,
    viewParam
  );

  const [activeTab, setActiveTab] = useState(resolvedTab);
  const [activeView, setActiveView] = useState(resolvedView || "statistics");
  const [openCreateCampaignModal, setOpenCreateCampaignModal] = useState(false);

  // Sync state when URL search params change (browser Back / Forward navigation)
  useEffect(() => {
    const { tab, view } = normalizeMarketingParams(tabParam, viewParam);
    setActiveTab(tab);
    if (tab === "emails" && view) {
      setActiveView(view);
    }
  }, [tabParam, viewParam]);

  // Handle Tab Switch
  const handleTabChange = useCallback(
    (newTabId) => {
      setActiveTab(newTabId);
      if (newTabId === "emails") {
        setSearchParams({ tab: "emails", view: activeView || "statistics" });
      } else {
        setSearchParams({ tab: newTabId });
      }
    },
    [activeView, setSearchParams]
  );

  // Handle Sub-Pill Switch under Emails
  const handleEmailViewChange = useCallback(
    (newViewId) => {
      setActiveView(newViewId);
      setSearchParams({ tab: "emails", view: newViewId });
    },
    [setSearchParams]
  );

  // Handler for navigation from Statistics "+ Create campaign" CTA
  const handleNavigateToCampaigns = useCallback(
    ({ openCreateModal = false } = {}) => {
      setActiveTab("emails");
      setActiveView("campaigns");
      setOpenCreateCampaignModal(openCreateModal);
      setSearchParams({ tab: "emails", view: "campaigns" });
    },
    [setSearchParams]
  );

  const currentTab = MARKETING_TABS.find((mt) => mt.id === activeTab);

  return (
    <Page>
      <PageHeader
        title={t("hub.title")}
        description={currentTab?.description ? `${t(`hub.tabs.${currentTab.id}.description`, { defaultValue: currentTab.description })}.` : undefined}
      >
        <PageTabs
          items={MARKETING_TABS.map((mt) => ({ key: mt.id, label: t(`hub.tabs.${mt.id}.label`, { defaultValue: mt.label }) }))}
          value={activeTab}
          onChange={handleTabChange}
        />
      </PageHeader>

      {activeTab === "emails" && (
        <Segmented
          className="self-start"
          items={EMAIL_SUB_PILLS.map((pill) => ({ key: pill.id, label: t(`hub.pills.${pill.id}`, { defaultValue: pill.label }) }))}
          value={activeView}
          onChange={handleEmailViewChange}
        />
      )}

      {/* Main View Router */}
      <div className="flex min-w-0 flex-col gap-6">
        {/* TAB 1: EMAILS */}
        {activeTab === "emails" && (
          <>
            {activeView === "statistics" && (
              <EmailStatisticsView
                accountId={accountId}
                onNavigateToCampaigns={handleNavigateToCampaigns}
              />
            )}
            {activeView === "campaigns" && (
              <CampaignsManagementView
                accountId={accountId}
                initialOpenCreate={openCreateCampaignModal}
                onNavigateToTemplates={() => handleEmailViewChange("templates")}
              />
            )}
            {activeView === "templates" && (
              <TemplatesHubView accountId={accountId} />
            )}
          </>
        )}

        {/* TAB 2: SOCIAL PLANNER */}
        {activeTab === "social" && <SocialPlannerView accountId={accountId} />}

        {/* TAB 3: SNIPPETS */}
        {activeTab === "snippets" && (
          <MarketingSnippetsView accountId={accountId} />
        )}

        {/* TAB 4: COUNTDOWN TIMERS */}
        {activeTab === "countdown-timers" && (
          <CountdownTimersView accountId={accountId} />
        )}

        {/* TAB 5: TRIGGER LINKS */}
        {activeTab === "trigger-links" && (
          <MarketingTriggerLinksView accountId={accountId} />
        )}

        {/* TAB 6: AFFILIATE MANAGER */}
        {activeTab === "affiliate-manager" && (
          <AffiliateManagerView accountId={accountId} />
        )}

        {/* TAB 7: BRAND BOARDS */}
        {activeTab === "brand-boards" && (
          <BrandBoardsView accountId={accountId} />
        )}

        {/* TAB 8: AD MANAGER */}
        {activeTab === "ad-manager" && (
          <AdManagerView accountId={accountId} />
        )}

        {/* TAB 9: PROSPECTING */}
        {activeTab === "prospecting" && (
          <MarketingProspectingView accountId={accountId} />
        )}
      </div>
    </Page>
  );
}
