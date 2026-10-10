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

export default function AccountMarketing() {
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

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground">Marketing Hub</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Omnichannel outreach, campaigns, email analytics, social planner, and conversion assets
          </p>
        </div>
      </div>

      {/* 9 GoHighLevel Navigation Tabs */}
      <div className="border-b border-border">
        <div className="flex overflow-x-auto scrollbar-none gap-1 -mb-px">
          {MARKETING_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleTabChange(tab.id)}
                className={`flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                  isActive
                    ? "border-primary text-primary font-semibold"
                    : "border-transparent text-muted-foreground hover:text-foreground hover:border-border"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sub-Pills Bar (Rendered when Emails tab is active) */}
      {activeTab === "emails" && (
        <div className="flex items-center gap-1.5 p-1 bg-muted/80 rounded-xl border border-border w-fit">
          {EMAIL_SUB_PILLS.map((pill) => {
            const PillIcon = pill.icon;
            const isPillActive = activeView === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => handleEmailViewChange(pill.id)}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  isPillActive
                    ? "bg-card text-foreground shadow-xs border border-border/50 font-semibold"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                <PillIcon className="w-3.5 h-3.5" />
                <span>{pill.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Main View Router */}
      <div className="pt-1">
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
    </div>
  );
}