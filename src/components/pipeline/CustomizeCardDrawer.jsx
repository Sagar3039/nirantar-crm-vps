import React, { useState, useEffect, useMemo } from "react";
import {
  ChevronDown,
  Search,
  GripVertical,
  Lock,
  ExternalLink,
  Phone,
  MessageSquare,
  Mail,
  Tag,
  StickyNote,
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
import { forgetAccountTags, loadAccountTags } from "@/hooks/useAccountTags";
import { cleanTagName, existingTag } from "@/lib/tagNames";
import { vpsRequest } from "@/lib/vpsRecords";
import { promptText } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";
import {
  FIELD_DEFINITIONS,
  DEFAULT_CUSTOMIZE_CARD_CONFIG,
  migrateOldCardFields
} from "./pipelineConstants";
import {
  CARD_FIELD_GROUPS,
  LOCKED_FIELD,
  MAX_CARD_FIELDS,
  cardFieldLabel,
  isCardField,
  moveFieldNear,
  sanitizeCardConfig,
  toggleCardField
} from "./card/cardConfig";


export default function CustomizeCardDrawer({
  open,
  onClose,
  cardConfig = DEFAULT_CUSTOMIZE_CARD_CONFIG,
  selectedFields = null,
  onApply,
  accountId = null,
  agencyId = null
}) {
  const { t } = useTranslation("pipeline");
  const FULL_MESSAGE = t("card.customize.full", { n: MAX_CARD_FIELDS });
  // Normalize incoming props (supports both cardConfig and legacy selectedFields): supported fields only, max 8.
  const initialConfig = useMemo(
    () => sanitizeCardConfig(cardConfig && Array.isArray(cardConfig.enabledFields) ? cardConfig : selectedFields ? migrateOldCardFields(selectedFields) : null),
    [cardConfig, selectedFields]
  );

  // Working state
  const [layout, setLayout] = useState(initialConfig.layout);
  const [enabledFields, setEnabledFields] = useState(initialConfig.enabledFields);
  const [quickActions, setQuickActions] = useState(initialConfig.quickActions);
  const [activeTab, setActiveTab] = useState("fields"); // "fields" | "quick_actions"
  const [searchQuery, setSearchQuery] = useState("");

  // Accordion collapsed state for "Add fields"
  const [collapsed, setCollapsed] = useState({
    core: true,
    other: true,
    contact: true,
    associations: true,
    opportunity: true
  });

  // Drag & drop state for reordering enabled fields (by field id, so it also works while a search filters the list)
  const [draggedId, setDraggedId] = useState(null);

  // Sync state whenever drawer opens or incoming config changes
  useEffect(() => {
    if (open) {
      const cfg = initialConfig;
      setLayout(cfg.layout);
      setEnabledFields(cfg.enabledFields);
      setQuickActions(cfg.quickActions);
      setActiveTab("fields");
      setSearchQuery("");
      setCollapsed({
        core: true,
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
      toast.error(t("card.customize.no_account"));
      return;
    }
    const name = await promptText({
      title: t("card.customize.tag_title"),
      label: t("card.customize.tag_label"),
      description: t("card.customize.tag_body"),
      placeholder: t("card.customize.tag_ph"),
      confirmText: t("card.customize.tag_title")
    });
    const clean = cleanTagName(name);
    if (!clean) return;
    try {
      // Already there in any case or spacing ("Lead" for "lead "): the saved tag list and the Tag collection.
      const known = existingTag(await loadAccountTags(accountId, { fresh: true }), clean);
      if (known) {
        toast.info(t("card.customize.tag_exists", { name: known }));
        return;
      }
      // VPS: the sub-account tag list (account_tags) through POST .../tag-list
      await vpsRequest("POST", `/v1/accounts/${encodeURIComponent(accountId)}/tag-list`, { body: { name: clean } });
      forgetAccountTags(accountId);
      toast.success(t("card.customize.tag_created", { name: clean }));
    } catch (err) {
      console.error("Create tag failed:", err);
      toast.error(err?.code === "permission-denied" ? t("card.customize.tag_no_permission") : t("card.customize.tag_failed"));
    }
  }

  const toggleSection = (sectionId) => {
    setCollapsed((prev) => ({ ...prev, [sectionId]: !prev[sectionId] }));
  };

  const isFull = enabledFields.length >= MAX_CARD_FIELDS;

  // Toggle field visibility (the opportunity name is locked; at most 8 fields)
  const toggleField = (fieldId) => {
    if (fieldId === LOCKED_FIELD) return;
    if (!enabledFields.includes(fieldId) && isFull) {
      toast.info(FULL_MESSAGE);
      return;
    }
    setEnabledFields((prev) => toggleCardField(prev, fieldId));
  };

  // Move a field next to another one (both by id)
  const moveField = (fieldId, targetId) => {
    if (!targetId) return;
    setEnabledFields((prev) => moveFieldNear(prev, fieldId, targetId));
  };

  // HTML5 Drag & Drop reorder
  const handleDragStart = (e, fieldId) => {
    setDraggedId(fieldId);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e, fieldId) => {
    e.preventDefault();
    if (!draggedId || draggedId === fieldId || fieldId === LOCKED_FIELD) return;
    moveField(draggedId, fieldId);
  };

  const handleDragEnd = () => {
    setDraggedId(null);
  };

  // Toggle quick action
  const toggleQuickAction = (key) => {
    setQuickActions((prev) => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  const handleApply = () => {
    onApply?.(sanitizeCardConfig({ layout, enabledFields, quickActions }));
    toast.success(t("card.customize.applied"));
    onClose?.();
  };

  // Search filtering
  const q = searchQuery.toLowerCase().trim();

  // Filtered enabled fields
  const filteredEnabledFields = enabledFields.filter((id) => {
    if (!isCardField(id)) return false;
    if (!q) return true;
    return cardFieldLabel(id, t).toLowerCase().includes(q);
  });

  // Filtered add field groups
  const filteredGroups = CARD_FIELD_GROUPS.map((group) => {
    const filteredKeys = group.fieldKeys.filter((key) => {
      if (!q) return true;
      return cardFieldLabel(key, t).toLowerCase().includes(q) || t(`card.groups.${group.id}`, { defaultValue: group.title }).toLowerCase().includes(q);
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

  // Fields to render inside Card Preview: the same split as the card (name, tags, owner, value, contact and status
  // have a fixed place, everything else is a labelled row).
  const FIXED = new Set(["opportunity_name", "smart_tags", "opportunity_owner", "value", "contact", "status"]);
  const previewBodyFields = enabledFields.filter((id) => !FIXED.has(id) && isCardField(id));

  const quickActionItems = [
    { key: "call", icon: Phone },
    { key: "chat", icon: MessageSquare },
    { key: "notes", icon: StickyNote },
    { key: "tasks", icon: CheckSquare },
    { key: "appointment", icon: Calendar },
    { key: "tags", icon: Tag }
  ].map((item) => ({ ...item, title: t(`card.customize.qa.${item.key}`), desc: t(`card.customize.qa.${item.key}_desc`) }));

  const checkboxClass = "h-4 w-4 shrink-0 cursor-pointer rounded border-line-2 accent-[#2563eb] disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose?.()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <div className="border-b border-line px-5 py-4 pr-12">
          <SheetTitle className="text-[15px] font-semibold text-ink">{t("card.customize.title")}</SheetTitle>
          <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {t("card.customize.description")}
          </SheetDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
          {/* Card preview */}
          <section className="space-y-2" aria-labelledby="card-preview-title">
            <h3 id="card-preview-title" className="text-[12.5px] font-medium text-ink-2">{t("card.customize.preview")}</h3>
            <div className="rounded-xl border border-line bg-canvas p-4" aria-hidden="true">
              <div className={cn("relative overflow-hidden rounded-lg border border-line bg-surface-2 pl-3.5 pr-2.5", layout === "compact" ? "py-2" : "py-2.5")}>
                <span className="absolute inset-y-0 left-0 w-[3px] bg-[#f59e0b]" />
                <div className="flex items-start gap-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium leading-5 text-ink">{t("card.customize.preview_name")}</p>
                    <p className="truncate text-[12px] leading-4 text-ink-3">Jane Smith · Tech Innovators Inc.</p>{/* i18n-ignore: sample data */}
                  </div>
                  {enabledFields.includes("opportunity_owner") && (
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-4 text-[9.5px] font-semibold text-ink-2">
                      JD
                    </span>
                  )}
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  {enabledFields.includes("value") && <span className="text-[13px] font-medium tabular-nums text-ink">$50,000</span>}
                  {enabledFields.includes("status") && <StatusPill tone="blue" className="py-0 text-[11px]">{t("card.customize.preview_status")}</StatusPill>}
                  <span className="text-[11.5px] tabular-nums text-ink-4">{t("card.customize.preview_days")}</span>
                </div>

                {enabledFields.includes("smart_tags") && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    <span className="inline-flex items-center rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">vip</span>{/* i18n-ignore: sample tag */}
                    <span className="inline-flex items-center rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[11px] font-medium text-ink-2">referral</span>{/* i18n-ignore: sample tag */}
                  </div>
                )}

                {previewBodyFields.length > 0 && (
                  <div
                    className={cn(
                      "mt-2 grid gap-y-0.5 text-[12px] leading-[18px]",
                      layout === "unlabeled" ? "grid-cols-1" : "grid-cols-[auto_minmax(0,1fr)] gap-x-2",
                      layout === "compact" && "text-[11.5px] leading-4"
                    )}
                  >
                    {previewBodyFields.map((fieldId) => {
                      const sample = FIELD_DEFINITIONS[fieldId]?.sample;
                      if (layout === "unlabeled") {
                        return <p key={fieldId} className="truncate text-ink-2">{sample}</p>;
                      }
                      return (
                        <React.Fragment key={fieldId}>
                          <span className="max-w-[110px] truncate text-ink-4">{cardFieldLabel(fieldId, t)}</span>
                          <span className="truncate text-ink-2">{sample}</span>
                        </React.Fragment>
                      );
                    })}
                  </div>
                )}

                {Object.values(quickActions).some(Boolean) && (
                  <div className="mt-2 flex items-center gap-2.5 border-t border-line pt-2 text-ink-4">
                    {quickActions.call && <Phone className="h-3.5 w-3.5" />}
                    {quickActions.chat && (
                      <>
                        <span className="relative">
                          <MessageSquare className="h-3.5 w-3.5" />
                          <span className="absolute -right-1.5 -top-1.5 grid h-3.5 min-w-[14px] place-items-center rounded-full bg-primary px-[3px] text-[9px] font-semibold text-white tabular-nums">2</span>
                        </span>
                        <Mail className="h-3.5 w-3.5" />
                      </>
                    )}
                    {quickActions.notes && <StickyNote className="h-3.5 w-3.5" />}
                    {quickActions.tasks && (
                      <span className="relative">
                        <CheckSquare className="h-3.5 w-3.5" />
                        <span className="absolute -right-1.5 -top-1.5 grid h-3.5 min-w-[14px] place-items-center rounded-full border border-line-2 bg-surface-4 px-[3px] text-[9px] font-semibold text-ink-2 tabular-nums">1</span>
                      </span>
                    )}
                    {quickActions.tags && !enabledFields.includes("smart_tags") && (
                      <span className="inline-flex items-center gap-1 text-[11px] tabular-nums">
                        <Tag className="h-3.5 w-3.5" />2
                      </span>
                    )}
                    {quickActions.appointment && (
                      <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-blue-300">
                        <Calendar className="h-3 w-3" />
                        {t("card.customize.preview_appt")}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Layout */}
          <section className="flex items-center justify-between gap-3">
            <h3 id="card-layout-title" className="text-[12.5px] font-medium text-ink-2">{t("card.customize.layout")}</h3>
            <Segmented
              aria-label={t("card.customize.layout_label")}
              value={layout}
              onChange={setLayout}
              items={[
                { key: "default", label: t("card.customize.layout_default") },
                { key: "compact", label: t("card.customize.layout_compact") },
                { key: "unlabeled", label: t("card.customize.layout_unlabeled") }
              ]}
            />
          </section>

          <div>
            <PageTabs
              size="sm"
              value={activeTab}
              onChange={setActiveTab}
              items={[
                { key: "fields", label: t("card.customize.fields"), count: `${enabledFields.length}/${MAX_CARD_FIELDS}` },
                { key: "quick_actions", label: t("card.customize.quick_actions") }
              ]}
            />

            {activeTab === "fields" && (
              <div className="space-y-5 pt-4">
                <SearchInput
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder={t("card.customize.search")}
                  size="md"
                />

                {/* Enabled, reorderable fields */}
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-[12.5px] font-medium text-ink-2">{t("card.customize.shown")}</h3>
                    <p className={cn("text-[12px] tabular-nums", isFull ? "text-amber-300" : "text-ink-4")} aria-live="polite">
                      {isFull ? t("card.customize.all_used", { n: MAX_CARD_FIELDS }) : t("card.customize.can_add", { n: MAX_CARD_FIELDS - enabledFields.length })}
                    </p>
                  </div>
                  {filteredEnabledFields.length === 0 ? (
                    <EmptyState compact title={t("card.customize.no_match")} body={t("card.customize.retry_hint")} />
                  ) : (
                    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
                      {filteredEnabledFields.map((fieldId, index) => {
                        const def = FIELD_DEFINITIONS[fieldId];
                        const isLocked = fieldId === LOCKED_FIELD;
                        const inputId = `card-field-${fieldId}`;
                        const label = cardFieldLabel(fieldId, t);
                        // Neighbours in the list as shown (search may hide some): moving swaps with the visible one.
                        const prevId = filteredEnabledFields[index - 1];
                        const nextId = filteredEnabledFields[index + 1];
                        const canMoveUp = Boolean(prevId) && prevId !== LOCKED_FIELD;

                        return (
                          <li
                            key={fieldId}
                            draggable={!isLocked}
                            onDragStart={isLocked ? undefined : (e) => handleDragStart(e, fieldId)}
                            onDragOver={(e) => handleDragOver(e, fieldId)}
                            onDragEnd={handleDragEnd}
                            className={cn(
                              "group flex h-10 items-center gap-2.5 px-2.5 transition-colors hover:bg-surface-2",
                              draggedId === fieldId && "bg-surface-3 opacity-50"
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
                              {label}
                            </label>
                            {def?.isNew && <StatusPill tone="blue" dot={false}>{t("card.customize.new")}</StatusPill>}

                            <div className="flex shrink-0 items-center gap-1">
                              {isLocked ? (
                                <Lock aria-label={t("card.customize.required")} className="h-3.5 w-3.5 text-ink-4" />
                              ) : def?.hasCreateLink ? (
                                <button
                                  type="button"
                                  onClick={handleCreateTag}
                                  className="inline-flex items-center gap-1 rounded px-1 text-[12px] font-medium text-blue-300 transition-colors hover:text-blue-400"
                                >
                                  {t("card.customize.create_tag")}
                                  <ExternalLink aria-hidden="true" className="h-3 w-3" />
                                </button>
                              ) : null}

                              {!isLocked && (
                                <div className="flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                                  <button
                                    type="button"
                                    aria-label={t("card.customize.up", { label })}
                                    title={t("card.customize.up_title")}
                                    disabled={!canMoveUp} // never above the locked opportunity name
                                    onClick={() => moveField(fieldId, prevId)}
                                    className="grid h-6 w-6 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30"
                                  >
                                    <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={t("card.customize.down", { label })}
                                    title={t("card.customize.down_title")}
                                    disabled={!nextId}
                                    onClick={() => moveField(fieldId, nextId)}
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
                  <h3 className="text-[12.5px] font-medium text-ink-2">{t("card.customize.add_fields")}</h3>
                  {filteredGroups.length === 0 ? (
                    <EmptyState compact icon={Search} title={t("card.customize.none_found")} body={t("card.customize.retry_hint")} />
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
                              <span className="flex-1">{t(`card.groups.${group.id}`, { defaultValue: group.title })}</span>
                              <span className="text-[12px] tabular-nums text-ink-4">{group.fieldKeys.length}</span>
                            </button>
                            {expanded && (
                              <ul id={panelId} className="pb-1.5">
                                {group.fieldKeys.map((key) => {
                                  const checked = enabledFields.includes(key);
                                  const blocked = !checked && isFull;
                                  return (
                                    <li key={key}>
                                      <label
                                        title={blocked ? FULL_MESSAGE : undefined}
                                        className={cn(
                                          "flex h-9 items-center gap-2.5 pl-9 pr-3 text-[13px] transition-colors",
                                          blocked ? "cursor-not-allowed text-ink-4" : "cursor-pointer text-ink-2 hover:bg-surface-2 hover:text-ink"
                                        )}
                                      >
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          disabled={blocked}
                                          onChange={() => toggleField(key)}
                                          className={checkboxClass}
                                        />
                                        <span className="truncate">{cardFieldLabel(key, t)}</span>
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
                <p className="text-[12.5px] text-ink-3">{t("card.customize.qa_intro")}</p>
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
            {t("common:actions.cancel")}
          </Button>
          <Button type="button" onClick={handleApply}>
            {t("card.customize.apply")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
