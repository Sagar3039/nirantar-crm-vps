import React, { useState, useEffect, useMemo } from "react";
import {
  X,
  ChevronDown,
  Search,
  GripVertical,
  Lock,
  ExternalLink,
  Phone,
  MessageSquare,
  Tag,
  FileText,
  CheckSquare,
  Calendar,
  ArrowUp,
  ArrowDown
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  FIELD_DEFINITIONS,
  ADD_FIELD_GROUPS,
  DEFAULT_CUSTOMIZE_CARD_CONFIG,
  DEFAULT_ENABLED_FIELDS,
  DEFAULT_QUICK_ACTIONS,
  migrateOldCardFields
} from "./pipelineConstants";

export default function CustomizeCardDrawer({
  open,
  onClose,
  cardConfig = DEFAULT_CUSTOMIZE_CARD_CONFIG,
  selectedFields = null,
  onApply
}) {
  // Normalize incoming props (supports both cardConfig and legacy selectedFields)
  const initialConfig = useMemo(() => {
    if (cardConfig && Array.isArray(cardConfig.enabledFields)) {
      return cardConfig;
    }
    if (selectedFields) {
      return migrateOldCardFields(selectedFields);
    }
    return DEFAULT_CUSTOMIZE_CARD_CONFIG;
  }, [cardConfig, selectedFields]);

  // Working state
  const [layout, setLayout] = useState(initialConfig.layout || "default");
  const [enabledFields, setEnabledFields] = useState(initialConfig.enabledFields || DEFAULT_ENABLED_FIELDS);
  const [quickActions, setQuickActions] = useState(initialConfig.quickActions || DEFAULT_QUICK_ACTIONS);
  const [activeTab, setActiveTab] = useState("fields"); // "fields" | "quick_actions"
  const [searchQuery, setSearchQuery] = useState("");

  // Accordion collapsed state for "Add fields"
  const [collapsed, setCollapsed] = useState({
    other: true,
    contact: true,
    associations: true,
    opportunity: true
  });

  // Drag & drop state for reordering enabled fields
  const [draggedIdx, setDraggedIdx] = useState(null);

  // Sync state whenever drawer opens or incoming config changes
  useEffect(() => {
    if (open) {
      const cfg = initialConfig;
      setLayout(cfg.layout || "default");
      setEnabledFields(cfg.enabledFields || DEFAULT_ENABLED_FIELDS);
      setQuickActions(cfg.quickActions || DEFAULT_QUICK_ACTIONS);
      setActiveTab("fields");
      setSearchQuery("");
      setCollapsed({
        other: true,
        contact: true,
        associations: true,
        opportunity: true
      });
    }
  }, [open, initialConfig]);

  if (!open) return null;

  const toggleSection = (sectionId) => {
    setCollapsed((prev) => ({ ...prev, [sectionId]: !prev[sectionId] }));
  };

  // Toggle field visibility
  const toggleField = (fieldId) => {
    if (fieldId === "opportunity_name") return; // Locked mandatory field

    setEnabledFields((prev) => {
      if (prev.includes(fieldId)) {
        return prev.filter((id) => id !== fieldId);
      } else {
        return [...prev, fieldId];
      }
    });
  };

  // Move field up/down in enabled list
  const moveField = (fromIdx, toIdx) => {
    if (toIdx < 0 || toIdx >= enabledFields.length) return;
    setEnabledFields((prev) => {
      const updated = [...prev];
      const [moved] = updated.splice(fromIdx, 1);
      updated.splice(toIdx, 0, moved);
      return updated;
    });
  };

  // HTML5 Drag & Drop reorder
  const handleDragStart = (e, index) => {
    setDraggedIdx(index);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e, index) => {
    e.preventDefault();
    if (draggedIdx === null || draggedIdx === index) return;
    moveField(draggedIdx, index);
    setDraggedIdx(index);
  };

  const handleDragEnd = () => {
    setDraggedIdx(null);
  };

  // Toggle quick action
  const toggleQuickAction = (key) => {
    setQuickActions((prev) => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  const handleApply = () => {
    const finalConfig = {
      layout,
      enabledFields,
      maxFields: 8,
      quickActions
    };
    onApply?.(finalConfig);
    toast.success("Card customization applied");
    onClose?.();
  };

  // Search filtering
  const q = searchQuery.toLowerCase().trim();

  // Filtered enabled fields
  const filteredEnabledFields = enabledFields.filter((id) => {
    const def = FIELD_DEFINITIONS[id];
    if (!def) return false;
    if (!q) return true;
    return def.label.toLowerCase().includes(q);
  });

  // Filtered add field groups
  const filteredGroups = ADD_FIELD_GROUPS.map((group) => {
    const filteredKeys = group.fieldKeys.filter((key) => {
      const def = FIELD_DEFINITIONS[key];
      if (!def) return false;
      if (!q) return true;
      return def.label.toLowerCase().includes(q) || group.title.toLowerCase().includes(q);
    });
    return {
      ...group,
      fieldKeys: filteredKeys
    };
  }).filter((group) => group.fieldKeys.length > 0);

  // Auto-expand groups when searching
  const isGroupExpanded = (groupId) => {
    if (q) return true;
    return !collapsed[groupId];
  };

  // Fields to render inside Card Preview
  // Exclude opportunity_name (in card header) and smart_tags (in badge) from key-value body
  const previewBodyFields = enabledFields.filter(
    (id) => id !== "opportunity_name" && id !== "smart_tags"
  );

  return (
    <div className="fixed inset-0 z-50 overflow-hidden select-none animate-in fade-in duration-200">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Slide-over panel */}
      <div className="fixed inset-y-0 right-0 max-w-full flex pl-10 pointer-events-none">
        <div className="w-screen max-w-md bg-white shadow-2xl flex flex-col border-l border-slate-200 pointer-events-auto">
          {/* Header */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
              Customize card
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable Content Body */}
          <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
            {/* 1. Card preview Section (Matches Screenshot 1) */}
            <div className="space-y-2">
              <h3 className="text-xs sm:text-sm font-semibold text-slate-600">
                Card preview
              </h3>

              <div className="bg-[#f8fafc] border border-slate-200/80 rounded-xl p-4">
                {/* Preview Opportunity Card */}
                <div className="bg-white rounded-xl border border-slate-200/80 p-3.5 shadow-xs space-y-2.5">
                  {/* Top Row: Name, Avatar, Checkbox */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm font-bold text-slate-900 tracking-tight truncate">
                        Opportunity name
                      </h4>
                      {enabledFields.includes("smart_tags") && (
                        <div className="mt-1">
                          <span className="inline-flex items-center text-[10px] font-semibold text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md">
                            Stale
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {enabledFields.includes("opportunity_owner") && (
                        <div
                          className="w-6 h-6 rounded-full bg-[#dbeafe] text-[#1e40af] text-[10px] font-bold flex items-center justify-center border border-blue-200"
                          title="Assigned to John Doe"
                        >
                          JD
                        </div>
                      )}
                      <div className="w-4 h-4 rounded border border-slate-300 bg-white" />
                    </div>
                  </div>

                  {/* Dynamic Key-Value Fields Body based on Layout */}
                  {previewBodyFields.length > 0 && (
                    <div
                      className={cn(
                        "space-y-1 text-xs",
                        layout === "compact" && "space-y-0.5 text-[11px]",
                        layout === "unlabeled" && "space-y-0.5 text-xs text-slate-700"
                      )}
                    >
                      {previewBodyFields.map((fieldId) => {
                        const def = FIELD_DEFINITIONS[fieldId];
                        if (!def) return null;

                        if (layout === "unlabeled") {
                          return (
                            <div key={fieldId} className="text-slate-800 font-medium truncate">
                              {def.sample}
                            </div>
                          );
                        }

                        return (
                          <div
                            key={fieldId}
                            className={cn(
                              "flex items-baseline gap-1.5 leading-snug",
                              layout === "compact" ? "text-[11px]" : "text-xs"
                            )}
                          >
                            <span className="font-semibold text-slate-600 shrink-0">
                              {def.label.replace(/\s*\(EDT\)/g, "")}:
                            </span>
                            <span className="text-slate-800 font-normal truncate">
                              {def.sample}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Card Bottom Quick Actions Bar (Matches Screenshot 1) */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <div className="flex items-center gap-2">
                      {/* Phone icon */}
                      {quickActions.call && (
                        <div className="text-slate-500 hover:text-slate-700 cursor-pointer">
                          <Phone className="w-3.5 h-3.5" />
                        </div>
                      )}

                      {/* Chat icon with badge 1 */}
                      {quickActions.chat && (
                        <div className="relative text-slate-500 hover:text-slate-700 cursor-pointer">
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                            1
                          </span>
                        </div>
                      )}

                      {/* Tag / smart tags icon with badge 2 */}
                      {quickActions.tags && (
                        <div className="relative text-slate-500 hover:text-slate-700 cursor-pointer">
                          <Tag className="w-3.5 h-3.5" />
                          <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                            2
                          </span>
                        </div>
                      )}

                      {/* Notes icon with badge 1 */}
                      {quickActions.notes && (
                        <div className="relative text-slate-500 hover:text-slate-700 cursor-pointer">
                          <FileText className="w-3.5 h-3.5" />
                          <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                            1
                          </span>
                        </div>
                      )}

                      {/* Tasks icon with badge 1 */}
                      {quickActions.tasks && (
                        <div className="relative text-slate-500 hover:text-slate-700 cursor-pointer">
                          <CheckSquare className="w-3.5 h-3.5" />
                          <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                            1
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Appointment pill */}
                    {quickActions.appointment && (
                      <div className="flex items-center gap-1 px-2 py-0.5 rounded-full border border-blue-200 bg-blue-50/70 text-[#155eef] text-[10px] font-medium shrink-0">
                        <Calendar className="w-3 h-3 text-[#155eef]" />
                        <span>Sep 5th, 3:00 pm</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 2. Card layout Selector (Matches Screenshot 1) */}
            <div className="space-y-2 pt-1">
              <h3 className="text-xs sm:text-sm font-semibold text-slate-700">
                Card layout
              </h3>
              <div className="flex items-center gap-6">
                {[
                  { id: "default", label: "Default" },
                  { id: "compact", label: "Compact" },
                  { id: "unlabeled", label: "Unlabeled" }
                ].map((opt) => (
                  <label
                    key={opt.id}
                    className="flex items-center gap-2 text-xs sm:text-sm text-slate-700 cursor-pointer select-none font-medium hover:text-slate-900"
                  >
                    <input
                      type="radio"
                      name="card-layout-group"
                      value={opt.id}
                      checked={layout === opt.id}
                      onChange={() => setLayout(opt.id)}
                      className="w-4 h-4 text-[#155eef] border-slate-300 focus:ring-[#155eef] cursor-pointer"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* 3. Navigation Tabs: Fields vs Quick actions (Matches Screenshot 1) */}
            <div className="border-b border-slate-200 pt-1">
              <div className="flex items-center gap-6">
                <button
                  type="button"
                  onClick={() => setActiveTab("fields")}
                  className={cn(
                    "pb-2.5 text-xs sm:text-sm font-semibold transition-colors relative cursor-pointer",
                    activeTab === "fields"
                      ? "text-[#155eef] border-b-2 border-[#155eef]"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  Fields ({enabledFields.length} out of 8)
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab("quick_actions")}
                  className={cn(
                    "pb-2.5 text-xs sm:text-sm font-semibold transition-colors relative cursor-pointer",
                    activeTab === "quick_actions"
                      ? "text-[#155eef] border-b-2 border-[#155eef]"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  Quick actions
                </button>
              </div>
            </div>

            {/* TAB 1: Fields Tab Content */}
            {activeTab === "fields" && (
              <div className="space-y-4 pt-1">
                {/* Search input */}
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search fields"
                    className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 outline-none focus:border-[#155eef] focus:ring-1 focus:ring-blue-100 transition-all"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Enabled Reorderable Fields List (Screenshot 1) */}
                <div className="space-y-1">
                  {filteredEnabledFields.map((fieldId, index) => {
                    const def = FIELD_DEFINITIONS[fieldId];
                    if (!def) return null;
                    const isLocked = def.locked;

                    return (
                      <div
                        key={fieldId}
                        draggable={!isLocked}
                        onDragStart={(e) => handleDragStart(e, index)}
                        onDragOver={(e) => handleDragOver(e, index)}
                        onDragEnd={handleDragEnd}
                        className={cn(
                          "group flex items-center justify-between py-2 px-1.5 rounded-md hover:bg-slate-50/80 transition-colors",
                          draggedIdx === index && "opacity-40 bg-blue-50/50"
                        )}
                      >
                        {/* Left: Drag Handle, Checkbox, Label */}
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <button
                            type="button"
                            className={cn(
                              "text-slate-300 transition-colors",
                              !isLocked && "cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-600"
                            )}
                            title={isLocked ? "Fixed position" : "Drag to reorder"}
                          >
                            <GripVertical className="w-4 h-4" />
                          </button>

                          <input
                            type="checkbox"
                            checked={true}
                            disabled={isLocked}
                            onChange={() => toggleField(fieldId)}
                            className={cn(
                              "w-4 h-4 rounded border-slate-300 text-[#155eef] focus:ring-blue-400 cursor-pointer",
                              isLocked && "cursor-not-allowed opacity-60"
                            )}
                          />

                          <span className="text-xs sm:text-sm font-medium text-slate-800 truncate">
                            {def.label}
                          </span>

                          {/* "New" badge for Smart tags (Screenshot 1) */}
                          {def.isNew && (
                            <span className="bg-blue-50 text-[#155eef] text-[10px] font-bold px-1.5 py-0.5 rounded">
                              New
                            </span>
                          )}
                        </div>

                        {/* Right: Actions (Lock / Create / Move Up-Down) */}
                        <div className="flex items-center gap-2 shrink-0">
                          {isLocked ? (
                            <Lock className="w-4 h-4 text-slate-600 mr-1" title="Mandatory field" />
                          ) : def.hasCreateLink ? (
                            <button
                              type="button"
                              onClick={() => {
                                toast.info("Create Smart Tag dialog opened");
                              }}
                              className="text-xs font-semibold text-[#155eef] hover:underline flex items-center gap-0.5 cursor-pointer"
                            >
                              <span>Create</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          ) : null}

                          {/* Up/Down buttons on hover for accessible reordering */}
                          {!isLocked && (
                            <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity">
                              <button
                                type="button"
                                disabled={index <= 1} // Can't move above locked opportunity_name
                                onClick={() => moveField(index, index - 1)}
                                className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-20 cursor-pointer"
                                title="Move up"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={index >= enabledFields.length - 1}
                                onClick={() => moveField(index, index + 1)}
                                className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-20 cursor-pointer"
                                title="Move down"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* "Add fields" Accordion Section (Screenshots 1, 2, 3) */}
                <div className="pt-2 border-t border-slate-100 space-y-3">
                  <h3 className="text-xs sm:text-sm font-bold text-slate-800">
                    Add fields
                  </h3>

                  <div className="space-y-3 divide-y divide-slate-100">
                    {filteredGroups.map((group) => {
                      const expanded = isGroupExpanded(group.id);

                      return (
                        <div key={group.id} className="pt-3 first:pt-0 space-y-2.5">
                          {/* Accordion Header */}
                          <button
                            type="button"
                            onClick={() => toggleSection(group.id)}
                            className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-800 w-full text-left cursor-pointer hover:text-[#155eef] transition-colors"
                          >
                            <ChevronDown
                              className={cn(
                                "w-4 h-4 text-slate-500 transition-transform duration-150",
                                !expanded && "-rotate-90"
                              )}
                            />
                            <span>{group.title}</span>
                          </button>

                          {/* Accordion Field Checkboxes */}
                          {expanded && (
                            <div className="space-y-2.5 pl-6">
                              {group.fieldKeys.map((key) => {
                                const def = FIELD_DEFINITIONS[key];
                                if (!def) return null;
                                const isChecked = enabledFields.includes(key);

                                return (
                                  <label
                                    key={key}
                                    className="flex items-center gap-2.5 text-xs sm:text-sm text-slate-700 cursor-pointer hover:text-slate-900 select-none"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={() => toggleField(key)}
                                      className="w-4 h-4 rounded border-slate-300 text-[#155eef] focus:ring-blue-400 cursor-pointer"
                                    />
                                    <span>{def.label}</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: Quick Actions Tab Content */}
            {activeTab === "quick_actions" && (
              <div className="space-y-4 pt-1">
                <p className="text-xs text-slate-500">
                  Choose which quick action buttons appear on opportunity cards.
                </p>

                <div className="space-y-3 divide-y divide-slate-100">
                  {[
                    {
                      key: "call",
                      title: "Call",
                      desc: "One-click calling button to contact phone",
                      icon: Phone
                    },
                    {
                      key: "chat",
                      title: "Conversations & Chat",
                      desc: "Quick access to conversations message thread",
                      icon: MessageSquare
                    },
                    {
                      key: "tags",
                      title: "Smart Tags",
                      desc: "Display smart tags counter badge on cards",
                      icon: Tag
                    },
                    {
                      key: "notes",
                      title: "Notes",
                      desc: "Quick access to notes and attachments",
                      icon: FileText
                    },
                    {
                      key: "tasks",
                      title: "Tasks",
                      desc: "Task reminders and status counter",
                      icon: CheckSquare
                    },
                    {
                      key: "appointment",
                      title: "Appointment Date Pill",
                      desc: "Display scheduled upcoming appointment badge",
                      icon: Calendar
                    }
                  ].map((item) => {
                    const Icon = item.icon;
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between pt-3 first:pt-0"
                      >
                        <div className="flex items-start gap-2.5">
                          <div className="p-1.5 rounded-lg bg-blue-50 text-[#155eef] mt-0.5">
                            <Icon className="w-4 h-4" />
                          </div>
                          <div>
                            <p className="text-xs sm:text-sm font-semibold text-slate-800">
                              {item.title}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {item.desc}
                            </p>
                          </div>
                        </div>

                        <Switch
                          checked={Boolean(quickActions[item.key])}
                          onCheckedChange={() => toggleQuickAction(item.key)}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Footer (Matches Screenshots 1, 2, 3) */}
          <div className="p-4 border-t border-slate-200 flex items-center justify-end gap-2.5 bg-white shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="text-xs sm:text-sm font-medium px-4 py-2 border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleApply}
              className="bg-[#688bf7] hover:bg-[#5479eb] text-white text-xs sm:text-sm font-medium px-5 py-2 rounded-lg shadow-xs cursor-pointer"
            >
              Apply
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
