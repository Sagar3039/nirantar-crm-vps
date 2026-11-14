import { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { PageTabs } from "@/components/app/kit";

import ContactsTab from "@/components/contacts/ContactsTab";
import SmartListsTab from "@/components/contacts/SmartListsTab";
import BulkActionsTab from "@/components/contacts/BulkActionsTab";
import CustomFieldsTab from "@/components/contacts/CustomFieldsTab";
import TasksTab from "@/components/contacts/TasksTab";
import CompaniesTab from "@/components/contacts/CompaniesTab";

const TABS = [
  "Contacts",
  "Smart Lists",
  "Bulk Actions",
  "Custom Fields",
  "Tasks",
  "Companies"
];

export default function ContactsLayout() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get("tab");

  const [activeTab, setActiveTab] = useState(() => {
    if (urlTab) {
      const match = TABS.find((t) => t.toLowerCase() === urlTab.toLowerCase().replace(/-/g, " "));
      if (match) return match;
    }
    return "Contacts";
  });

  useEffect(() => {
    if (urlTab) {
      const match = TABS.find((t) => t.toLowerCase() === urlTab.toLowerCase().replace(/-/g, " "));
      if (match && match !== activeTab) {
        setActiveTab(match);
      }
    }
  }, [urlTab, activeTab]);

  const handleTabChange = (tab) => {
    setActiveTab(tab);
    setSearchParams({ tab: tab.toLowerCase().replace(/\s+/g, "-") });
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case "Smart Lists": return <SmartListsTab />;
      case "Bulk Actions": return <BulkActionsTab />;
      case "Custom Fields": return <div className="p-6"><CustomFieldsTab /></div>;
      case "Tasks": return <TasksTab />;
      case "Companies": return <CompaniesTab />;
      default: return <ContactsTab />;
    }
  };

  return (
    <div className="flex h-full min-h-screen w-full flex-col bg-canvas">
      <div className="flex-shrink-0 border-b border-line px-5 lg:px-8">
        <PageTabs
          className="border-b-0"
          items={TABS.map((t) => ({ key: t, label: t }))}
          value={activeTab}
          onChange={handleTabChange}
        />
      </div>

      <div className="flex-1 overflow-auto">
        {renderTabContent()}
      </div>
    </div>
  );
}
