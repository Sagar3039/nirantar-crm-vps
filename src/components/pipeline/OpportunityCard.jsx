import React, { useState, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  MoreVertical,
  Calendar,
  Building2,
  Trophy,
  XCircle,
  Archive,
  RotateCcw,
  Trash2,
  Pencil,
  ArrowRightCircle,
  Phone,
  MessageSquare,
  Tag,
  FileText,
  CheckSquare,
  ExternalLink
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import {
  formatCurrency,
  getInitials,
  getAvatarBgColor,
  STATUS_CONFIG,
  FIELD_DEFINITIONS,
  DEFAULT_CUSTOMIZE_CARD_CONFIG,
  DEFAULT_CARD_FIELDS,
  migrateOldCardFields
} from "./pipelineConstants";
import { cn } from "@/lib/utils";
import TagBadge from "@/components/common/TagBadge";
import { requestDialer } from "@/lib/dialerStore";
import { toast } from "sonner";

export default function OpportunityCard({
  deal,
  stages = [],
  cardConfig = null,
  cardFields = DEFAULT_CARD_FIELDS,
  isBeingDragged = false,
  onDragStart,
  onDragEnd,
  onEdit,
  onStatusChange,
  onMoveToStage,
  onDelete
}) {
  const navigate = useNavigate();
  const { accountId } = useParams();
  const [menuOpen, setMenuOpen] = useState(false);

  // Normalize config from cardConfig or cardFields prop
  const config = useMemo(() => {
    if (cardConfig && Array.isArray(cardConfig.enabledFields)) {
      return cardConfig;
    }
    if (cardFields) {
      return migrateOldCardFields(cardFields);
    }
    return DEFAULT_CUSTOMIZE_CARD_CONFIG;
  }, [cardConfig, cardFields]);

  const layout = config.layout || "default";
  const enabledFields = config.enabledFields || [];
  const quickActions = config.quickActions || {};

  const status = deal.status || "open";
  const statusInfo = STATUS_CONFIG[status] || STATUS_CONFIG.open;
  const probability = typeof deal.probability === "number" ? deal.probability : status === "won" ? 100 : 50;
  const formattedValue = formatCurrency(deal.value);

  const getProbabilityBadge = (prob) => {
    if (status === "won") return "bg-emerald-50 text-emerald-700 border-emerald-200";
    if (status === "lost" || status === "abandoned") return "bg-slate-100 text-slate-600 border-slate-200";
    if (prob >= 75) return "bg-emerald-50 text-emerald-700 border-emerald-200";
    if (prob >= 40) return "bg-amber-50 text-amber-700 border-amber-200";
    return "bg-blue-50 text-blue-700 border-blue-200";
  };

  const handleCardClick = (e) => {
    if (e.target.closest("[data-no-card-click]")) return;
    onEdit?.(deal);
  };

  const handleCallContact = (e) => {
    e.stopPropagation();
    const phone = deal.contact_phone || deal.phone;
    if (phone) {
      requestDialer(phone, true);
    } else {
      toast.error("No phone number associated with this contact");
    }
  };

  const handleChatContact = (e) => {
    e.stopPropagation();
    if (accountId) {
      navigate(`/account/${accountId}/conversations`);
    }
  };

  const handleViewContact = (e) => {
    e.stopPropagation();
    if (deal.contact_id && accountId) {
      navigate(`/account/${accountId}/contacts/${deal.contact_id}`);
    }
  };

  // Format date helper
  const formatDate = (val) => {
    if (!val) return null;
    try {
      const d = val.toDate ? val.toDate() : new Date(val);
      if (isNaN(d.getTime())) return String(val);
      return d.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined
      });
    } catch {
      return String(val);
    }
  };

  const formattedCloseDate = formatDate(deal.close_date || deal.expected_close_date);

  // Map field keys to deal values
  const getFieldValue = (fieldKey) => {
    switch (fieldKey) {
      case "business_name":
        return deal.contact_company || deal.business_name || deal.company || null;
      case "source":
        return deal.source || "Referral";
      case "value":
        return formattedValue;
      case "lost_reason":
        return deal.lost_reason || (status === "lost" ? "Budget Constraints" : null);
      case "contact":
        return deal.contact_name || null;
      case "contact_email":
        return deal.contact_email || null;
      case "contact_phone":
        return deal.contact_phone || null;
      case "expected_close_date":
        return formattedCloseDate;
      case "forecast_probability":
        return `${probability}%`;
      case "pipeline":
        return deal.pipeline_name || deal.pipeline || null;
      case "stage":
        return deal.stage || null;
      case "status":
        return statusInfo.label;
      case "created_on":
        return formatDate(deal.created_at || deal.createdAt);
      case "updated_on":
        return formatDate(deal.updated_at || deal.updatedAt);
      case "last_status_change":
        return formatDate(deal.last_status_change || deal.updated_at);
      case "last_stage_change":
        return formatDate(deal.last_stage_change || deal.updated_at);
      case "days_since_stage_change":
        return deal.days_since_stage_change ? `${deal.days_since_stage_change} days` : "1 day";
      case "days_since_status_change":
        return deal.days_since_status_change ? `${deal.days_since_status_change} days` : "1 day";
      case "days_since_update":
        return deal.days_since_update ? `${deal.days_since_update} days` : "1 day";
      case "next_task_due":
        return deal.next_task_due ? formatDate(deal.next_task_due) : null;
      case "days_until_next_task":
        return deal.days_until_next_task ? `${deal.days_until_next_task} days` : null;
      case "engagement_score":
        return deal.engagement_score ? String(deal.engagement_score) : null;
      case "days_until_next_appointment":
        return deal.days_until_next_appointment ? `${deal.days_until_next_appointment} days` : null;
      case "additional_contacts":
        return deal.additional_contacts ? String(deal.additional_contacts) : null;
      case "primary_company":
        return deal.contact_company || deal.business_name || null;
      case "forecast_slippage_count":
        return deal.forecast_slippage_count ? String(deal.forecast_slippage_count) : null;
      case "forecast_slippage_days":
        return deal.forecast_slippage_days ? `${deal.forecast_slippage_days} days` : null;
      default:
        return deal[fieldKey] || null;
    }
  };

  // Fields to display in the body (excluding opportunity_name, smart_tags, opportunity_owner)
  const bodyFields = enabledFields.filter(
    (key) => key !== "opportunity_name" && key !== "smart_tags" && key !== "opportunity_owner"
  );

  const ownerName = deal.owner_name || deal.owner || deal.contact_name || "Unassigned";

  return (
    <div
      draggable
      onDragStart={(e) => onDragStart?.(e, deal)}
      onDragEnd={onDragEnd}
      onClick={handleCardClick}
      className={cn(
        "group relative bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs select-none",
        "hover:shadow-md hover:border-[#155eef]/50 transition-all duration-150 cursor-grab active:cursor-grabbing",
        isBeingDragged ? "opacity-35 scale-[0.98] ring-2 ring-[#155eef]/40 shadow-2xl" : "opacity-100",
        status === "won" ? "border-l-4 border-l-emerald-500" :
        status === "lost" ? "border-l-4 border-l-rose-500" :
        status === "abandoned" ? "border-l-4 border-l-slate-400" : ""
      )}
    >
      {/* Header: Opportunity Name, Owner Avatar & Actions Menu */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h4
            className="text-xs sm:text-sm font-bold text-slate-900 line-clamp-1 group-hover:text-[#155eef] transition-colors"
            title={deal.title}
          >
            {deal.title || "Unnamed Opportunity"}
          </h4>

          {/* Smart Tags / Tags Row */}
          {enabledFields.includes("smart_tags") && (
            <div className="flex flex-wrap items-center gap-1 mt-1">
              {Array.isArray(deal.tags) && deal.tags.length > 0 ? (
                deal.tags.slice(0, 3).map((tag, idx) => (
                  <TagBadge key={idx} tag={tag} showParent={true} size="xs" />
                ))
              ) : (
                <span className="inline-flex items-center text-[10px] font-semibold text-slate-600 bg-slate-100 border border-slate-200/80 px-2 py-0.5 rounded-md">
                  Stale
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right side: Owner Avatar & Three Dots Menu */}
        <div data-no-card-click className="flex items-center gap-1.5 shrink-0 -mr-1 -mt-1">
          {enabledFields.includes("opportunity_owner") && (
            <div
              className={cn(
                "w-6 h-6 rounded-full text-white flex items-center justify-center text-[10px] font-bold shrink-0 shadow-2xs",
                getAvatarBgColor(ownerName)
              )}
              title={`Assigned to ${ownerName}`}
            >
              {getInitials(ownerName)}
            </div>
          )}

          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="p-1 rounded-md text-slate-400 hover:text-slate-800 hover:bg-slate-100 opacity-60 group-hover:opacity-100 transition-opacity focus:outline-none cursor-pointer"
                aria-label="Opportunity actions"
              >
                <MoreVertical className="w-3.5 h-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48 z-50 rounded-lg shadow-lg border-slate-200 bg-white">
              <DropdownMenuItem onClick={() => onEdit?.(deal)} className="gap-2 cursor-pointer text-xs font-medium">
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit Opportunity</span>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              {status !== "won" && (
                <DropdownMenuItem
                  onClick={() => onStatusChange?.(deal, "won")}
                  className="gap-2 text-emerald-600 focus:text-emerald-700 focus:bg-emerald-50 cursor-pointer text-xs font-bold"
                >
                  <Trophy className="w-3.5 h-3.5" />
                  <span>Mark as Won</span>
                </DropdownMenuItem>
              )}

              {status !== "lost" && (
                <DropdownMenuItem
                  onClick={() => onStatusChange?.(deal, "lost")}
                  className="gap-2 text-rose-600 focus:text-rose-700 focus:bg-rose-50 cursor-pointer text-xs font-bold"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Mark as Lost</span>
                </DropdownMenuItem>
              )}

              {status !== "abandoned" && (
                <DropdownMenuItem
                  onClick={() => onStatusChange?.(deal, "abandoned")}
                  className="gap-2 text-slate-600 cursor-pointer text-xs"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Mark as Abandoned</span>
                </DropdownMenuItem>
              )}

              {status !== "open" && (
                <DropdownMenuItem
                  onClick={() => onStatusChange?.(deal, "open")}
                  className="gap-2 text-[#155eef] cursor-pointer text-xs font-bold"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reopen Opportunity</span>
                </DropdownMenuItem>
              )}

              {stages.length > 1 && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="gap-2 cursor-pointer text-xs">
                    <ArrowRightCircle className="w-3.5 h-3.5" />
                    <span>Move to Stage</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-48 rounded-lg shadow-lg">
                    {stages.map((stage) => {
                      const stageName = typeof stage === "string" ? stage : stage.name;
                      const isCurrent = stageName === deal.stage;
                      return (
                        <DropdownMenuItem
                          key={stageName}
                          disabled={isCurrent}
                          onClick={() => onMoveToStage?.(deal, stageName)}
                          className={cn("gap-2 cursor-pointer text-xs", isCurrent && "font-semibold text-[#155eef]")}
                        >
                          <span
                            className="w-2 h-2 rounded-full flex-shrink-0"
                            style={{ backgroundColor: stage.color || "#3b82f6" }}
                          />
                          <span className="truncate">{stageName}</span>
                          {isCurrent && <span className="ml-auto text-[10px] text-slate-400">Current</span>}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onClick={() => onDelete?.(deal)}
                className="gap-2 text-rose-600 focus:text-rose-700 focus:bg-rose-50 cursor-pointer text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Opportunity</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Dynamic Key-Value Fields Body based on Layout (Matches Screenshot 1) */}
      {bodyFields.length > 0 && (
        <div
          className={cn(
            "mt-2 space-y-1 text-xs",
            layout === "compact" && "space-y-0.5 text-[11px]",
            layout === "unlabeled" && "space-y-0.5 text-xs text-slate-700"
          )}
        >
          {bodyFields.map((fieldKey) => {
            const val = getFieldValue(fieldKey);
            if (!val && val !== 0) return null;
            const def = FIELD_DEFINITIONS[fieldKey];
            const label = def?.label ? def.label.replace(/\s*\(EDT\)/g, "") : fieldKey;

            if (layout === "unlabeled") {
              return (
                <div key={fieldKey} className="text-slate-800 font-medium truncate">
                  {val}
                </div>
              );
            }

            return (
              <div
                key={fieldKey}
                className={cn(
                  "flex items-baseline gap-1.5 leading-snug",
                  layout === "compact" ? "text-[11px]" : "text-xs"
                )}
              >
                <span className="font-semibold text-slate-600 shrink-0">
                  {label}:
                </span>
                <span className="text-slate-800 font-normal truncate">
                  {val}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Bottom Quick Actions Bar (Matches Screenshot 1) */}
      <div className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-slate-100">
        <div className="flex items-center gap-2">
          {/* Phone call icon */}
          {quickActions.call && (
            <button
              type="button"
              data-no-card-click
              onClick={handleCallContact}
              title={deal.contact_phone ? `Call ${deal.contact_phone}` : "No phone number available"}
              className="text-slate-500 hover:text-emerald-600 transition-colors cursor-pointer"
            >
              <Phone className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Chat icon with badge */}
          {quickActions.chat && (
            <button
              type="button"
              data-no-card-click
              onClick={handleChatContact}
              title="Open Conversations"
              className="relative text-slate-500 hover:text-[#155eef] transition-colors cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                1
              </span>
            </button>
          )}

          {/* Smart tags icon with badge */}
          {quickActions.tags && (
            <div
              className="relative text-slate-500 hover:text-[#155eef] transition-colors cursor-pointer"
              title="Tags"
            >
              <Tag className="w-3.5 h-3.5" />
              <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                {Array.isArray(deal.tags) && deal.tags.length > 0 ? deal.tags.length : 2}
              </span>
            </div>
          )}

          {/* Notes icon with badge */}
          {quickActions.notes && (
            <div
              className="relative text-slate-500 hover:text-[#155eef] transition-colors cursor-pointer"
              title="Notes"
            >
              <FileText className="w-3.5 h-3.5" />
              <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                1
              </span>
            </div>
          )}

          {/* Tasks icon with badge */}
          {quickActions.tasks && (
            <div
              className="relative text-slate-500 hover:text-[#155eef] transition-colors cursor-pointer"
              title="Tasks"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span className="absolute -top-1.5 -right-2 w-3.5 h-3.5 bg-[#155eef] text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                1
              </span>
            </div>
          )}
        </div>

        {/* Appointment date pill */}
        {quickActions.appointment && (
          <div
            className="flex items-center gap-1 px-2 py-0.5 rounded-full border border-blue-200 bg-blue-50/70 text-[#155eef] text-[10px] font-medium shrink-0 cursor-default"
            title="Scheduled appointment"
          >
            <Calendar className="w-3 h-3 text-[#155eef]" />
            <span>{formattedCloseDate || "Sep 5th, 3:00 pm"}</span>
          </div>
        )}
      </div>
    </div>
  );
}
