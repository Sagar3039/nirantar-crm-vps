import React, { useState, useEffect, useMemo } from "react";
import {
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
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { PageTabs, Segmented, SearchInput, EmptyState, StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { addDoc, collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { promptText } from "@/components/app/confirm";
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
  onApply,
  accountId = null,
  agencyId = null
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

  // Saves a tag to this sub-account's tag list (the Tag collection the workflow builder also reads).
  async function handleCreateTag() {
    if (!accountId) {
      toast.error("Open a sub-account to create tags.");
      return;
    }
    const name = await promptText({
      title: "Create Tag",
      label: "Tag Name",
      description: "The tag is added to this sub-account's tag list so you can apply it to contacts and opportunities.",
      placeholder: "e.g. hot-lead",
      confirmText: "Create Tag"
    });
    const clean = String(name || "").trim();
    if (!clean) return;
    try {
      const existing = await getDocs(query(collection(db, "Tag"), where("sub_account_id", "==", accountId), where("name", "==", clean)));
      if (!existing.empty) {
        toast.info(`The tag "${clean}" already exists.`);
        return;
      }
      await addDoc(collection(db, "Tag"), { name: clean, sub_account_id: accountId, agency_id: agencyId || null, created_at: new Date().toISOString() });
      toast.success(`Tag "${clean}" created`);
    } catch (err) {
      console.error("Create tag failed:", err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to create tags." : "Could not create the tag. Try again.");
    }
  }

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

  const quickActionItems = [
    { key: "call", title: "Call", desc: "One-click call to the contact's phone", icon: Phone },
    { key: "chat", title: "Conversations", desc: "Open the contact's message thread", icon: MessageSquare },
    { key: "tags", title: "Smart Tags", desc: "Show the smart tag count on cards", icon: Tag },
    { key: "notes", title: "Notes", desc: "Open notes and attachments", icon: FileText },
    { key: "tasks", title: "Tasks", desc: "Show task reminders and their count", icon: CheckSquare },
    { key: "appointment", title: "Appointment Date", desc: "Show the next scheduled appointment", icon: Calendar }
  ];

  const checkboxClass = "h-4 w-4 shrink-0 cursor-pointer rounded border-line-2 accent-[#2563eb] disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose?.()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <div className="border-b border-line px-5 py-4 pr-12">
          <SheetTitle className="text-[15px] font-semibold text-ink">Customize Card</SheetTitle>
          <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Choose the fields and quick actions shown on opportunity cards.
          </SheetDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
          {/* Card preview */}
          <section className="space-y-2" aria-labelledby="card-preview-title">
            <h3 id="card-preview-title" className="text-[12.5px] font-medium text-ink-2">Preview</h3>
            <div className="rounded-xl border border-line bg-canvas p-4" aria-hidden="true">
              <div className="space-y-2.5 rounded-xl border border-line bg-surface-1 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-ink">Opportunity name</p>
                    {enabledFields.includes("smart_tags") && (
                      <span className="mt-1 inline-flex items-center rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">
                        Stale
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {enabledFields.includes("opportunity_owner") && (
                      <span className="grid h-6 w-6 place-items-center rounded-full border border-line-2 bg-surface-3 text-[10px] font-semibold text-ink-2">
                        JD
                      </span>
                    )}
                    <span className="h-4 w-4 rounded border border-line-2 bg-surface-1" />
                  </div>
                </div>

                {previewBodyFields.length > 0 && (
                  <div className={cn("space-y-1 text-[12px]", layout !== "default" && "space-y-0.5", layout === "compact" && "text-[11px]")}>
                    {previewBodyFields.map((fieldId) => {
                      const def = FIELD_DEFINITIONS[fieldId];
                      if (!def) return null;
                      if (layout === "unlabeled") {
                        return (
                          <p key={fieldId} className="truncate font-medium text-ink-2">{def.sample}</p>
                        );
                      }
                      return (
                        <p key={fieldId} className="flex items-baseline gap-1.5 leading-snug">
                          <span className="shrink-0 text-ink-3">{def.label.replace(/\s*\(EDT\)/g, "")}:</span>
                          <span className="truncate text-ink-2">{def.sample}</span>
                        </p>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                  <div className="flex items-center gap-3 text-ink-3">
                    {quickActions.call && <Phone className="h-3.5 w-3.5" />}
                    {[
                      { on: quickActions.chat, Icon: MessageSquare, n: 1 },
                      { on: quickActions.tags, Icon: Tag, n: 2 },
                      { on: quickActions.notes, Icon: FileText, n: 1 },
                      { on: quickActions.tasks, Icon: CheckSquare, n: 1 }
                    ]
                      .filter((a) => a.on)
                      .map(({ Icon, n }, i) => (
                        <span key={i} className="relative">
                          <Icon className="h-3.5 w-3.5" />
                          <span className="absolute -right-2 -top-1.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-primary text-[9px] font-semibold text-white tabular-nums">
                            {n}
                          </span>
                        </span>
                      ))}
                  </div>
                  {quickActions.appointment && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-blue-300">
                      <Calendar className="h-3 w-3" />
                      Sep 5th, 3:00 pm
                    </span>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Layout */}
          <section className="flex items-center justify-between gap-3">
            <h3 id="card-layout-title" className="text-[12.5px] font-medium text-ink-2">Layout</h3>
            <Segmented
              aria-label="Card layout"
              value={layout}
              onChange={setLayout}
              items={[
                { key: "default", label: "Default" },
                { key: "compact", label: "Compact" },
                { key: "unlabeled", label: "Unlabeled" }
              ]}
            />
          </section>

          <div>
            <PageTabs
              size="sm"
              value={activeTab}
              onChange={setActiveTab}
              items={[
                { key: "fields", label: "Fields", count: `${enabledFields.length}/8` },
                { key: "quick_actions", label: "Quick Actions" }
              ]}
            />

            {activeTab === "fields" && (
              <div className="space-y-5 pt-4">
                <SearchInput
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder="Search fields…"
                  size="md"
                />

                {/* Enabled, reorderable fields */}
                <div className="space-y-1.5">
                  <h3 className="text-[12.5px] font-medium text-ink-2">Shown on Card</h3>
                  {filteredEnabledFields.length === 0 ? (
                    <EmptyState compact title="No shown fields match" body="Try a different search term." />
                  ) : (
                    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
                      {filteredEnabledFields.map((fieldId, index) => {
                        const def = FIELD_DEFINITIONS[fieldId];
                        if (!def) return null;
                        const isLocked = def.locked;
                        const inputId = `card-field-${fieldId}`;

                        return (
                          <li
                            key={fieldId}
                            draggable={!isLocked}
                            onDragStart={(e) => handleDragStart(e, index)}
                            onDragOver={(e) => handleDragOver(e, index)}
                            onDragEnd={handleDragEnd}
                            className={cn(
                              "group flex h-10 items-center gap-2.5 px-2.5 transition-colors hover:bg-surface-2",
                              draggedIdx === index && "bg-surface-3 opacity-50"
                            )}
                          >
                            <GripVertical
                              aria-hidden="true"
                              className={cn("h-4 w-4 shrink-0 text-ink-4", !isLocked && "cursor-grab active:cursor-grabbing")}
                            />
                            <input
                              id={inputId}
                              type="checkbox"
                              checked={true}
                              disabled={isLocked}
                              onChange={() => toggleField(fieldId)}
                              className={checkboxClass}
                            />
                            <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer truncate text-[13px] text-ink">
                              {def.label}
                            </label>
                            {def.isNew && <StatusPill tone="blue" dot={false}>New</StatusPill>}

                            <div className="flex shrink-0 items-center gap-1">
                              {isLocked ? (
                                <Lock aria-label="Required field" className="h-3.5 w-3.5 text-ink-4" />
                              ) : def.hasCreateLink ? (
                                <button
                                  type="button"
                                  onClick={handleCreateTag}
                                  className="inline-flex items-center gap-1 rounded px-1 text-[12px] font-medium text-blue-300 transition-colors hover:text-blue-400"
                                >
                                  Create Tag
                                  <ExternalLink aria-hidden="true" className="h-3 w-3" />
                                </button>
                              ) : null}

                              {!isLocked && (
                                <div className="flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                                  <button
                                    type="button"
                                    aria-label={`Move ${def.label} up`}
                                    title="Move up"
                                    disabled={index <= 1} // Can't move above locked opportunity_name
                                    onClick={() => moveField(index, index - 1)}
                                    className="grid h-6 w-6 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30"
                                  >
                                    <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Move ${def.label} down`}
                                    title="Move down"
                                    disabled={index >= enabledFields.length - 1}
                                    onClick={() => moveField(index, index + 1)}
                                    className="grid h-6 w-6 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30"
                                  >
                                    <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Add fields */}
                <div className="space-y-1.5">
                  <h3 className="text-[12.5px] font-medium text-ink-2">Add Fields</h3>
                  {filteredGroups.length === 0 ? (
                    <EmptyState compact icon={Search} title="No fields found" body="Try a different search term." />
                  ) : (
                    <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
                      {filteredGroups.map((group) => {
                        const expanded = isGroupExpanded(group.id);
                        const panelId = `card-group-${group.id}`;
                        return (
                          <div key={group.id}>
                            <button
                              type="button"
                              aria-expanded={expanded}
                              aria-controls={panelId}
                              onClick={() => toggleSection(group.id)}
                              className="flex h-10 w-full items-center gap-2 px-3 text-left text-[13px] font-medium text-ink transition-colors hover:bg-surface-2"
                            >
                              <ChevronDown
                                aria-hidden="true"
                                className={cn("h-4 w-4 text-ink-4 transition-transform duration-150", !expanded && "-rotate-90")}
                              />
                              <span className="flex-1">{group.title}</span>
                              <span className="text-[12px] tabular-nums text-ink-4">{group.fieldKeys.length}</span>
                            </button>
                            {expanded && (
                              <ul id={panelId} className="pb-1.5">
                                {group.fieldKeys.map((key) => {
                                  const def = FIELD_DEFINITIONS[key];
                                  if (!def) return null;
                                  return (
                                    <li key={key}>
                                      <label className="flex h-9 cursor-pointer items-center gap-2.5 pl-9 pr-3 text-[13px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink">
                                        <input
                                          type="checkbox"
                                          checked={enabledFields.includes(key)}
                                          onChange={() => toggleField(key)}
                                          className={checkboxClass}
                                        />
                                        <span className="truncate">{def.label}</span>
                                      </label>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === "quick_actions" && (
              <div className="space-y-3 pt-4">
                <p className="text-[12.5px] text-ink-3">Choose which quick action buttons appear on opportunity cards.</p>
                <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
                  {quickActionItems.map((item) => {
                    const Icon = item.icon;
                    const switchId = `card-qa-${item.key}`;
                    return (
                      <li key={item.key} className="flex min-h-[52px] items-center gap-3 px-3 py-2">
                        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
                        <div className="min-w-0 flex-1">
                          <label htmlFor={switchId} className="block cursor-pointer text-[13px] font-medium text-ink">
                            {item.title}
                          </label>
                          <p className="truncate text-[12px] text-ink-3">{item.desc}</p>
                        </div>
                        <Switch
                          id={switchId}
                          checked={Boolean(quickActions[item.key])}
                          onCheckedChange={() => toggleQuickAction(item.key)}
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={handleApply}>
            Apply Changes
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
