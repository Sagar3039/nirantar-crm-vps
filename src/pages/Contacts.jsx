import { useState } from "react";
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
  const [activeTab, setActiveTab] = useState("Contacts");

  const renderTabContent = () => {
    switch (activeTab) {

      case "Smart Lists": return <SmartListsTab />;
      case "Bulk Actions": return <BulkActionsTab />;
      case "Custom Fields": return <CustomFieldsTab />;
      case "Tasks": return <TasksTab />;
      case "Companies": return <CompaniesTab />;
      default: return <ContactsTab />;
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#f6f8fa] w-full max-w-[1600px] mx-auto pt-2">
      {/* Top Tabs */}
      <div className="px-6 flex items-center gap-1">
        {TABS.map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={cn(
              "px-4 py-2.5 text-[15px] font-semibold transition-colors border-b-[3px]",
              activeTab === tab
                ? "text-[#188bf6] border-[#188bf6]"
                : "text-slate-600 border-transparent hover:text-slate-900"
            )}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Container with top border to match exact styling */}
      <div className="border-t border-slate-200 bg-white min-h-[calc(100vh-140px)] shadow-sm">
        {renderTabContent()}
      </div>
    </div>
  );
}