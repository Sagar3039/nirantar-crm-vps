import { useState, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { cn } from "@/lib/utils";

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
    <div className="flex flex-col h-full bg-[#f4f6f8] w-full min-h-screen">
      {/* Top Tabs Header matching exact GHL styling */}
      <div className="bg-white border-b border-slate-200 px-8 flex items-center gap-1 select-none flex-shrink-0">
        {TABS.map(tab => (
          <button
            key={tab}
            onClick={() => handleTabChange(tab)}
            className={cn(
              "px-4 py-3 text-[14px] font-semibold transition-colors border-b-[3px] -mb-px",
              activeTab === tab
                ? "text-[#188bf6] border-[#188bf6]"
                : "text-slate-600 border-transparent hover:text-slate-900"
            )}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Main Content Area */}
      <div className={cn("flex-1 overflow-auto", activeTab === "Tasks" ? "bg-white" : "bg-[#f4f6f8]")}>
        {renderTabContent()}
      </div>
    </div>
  );
}