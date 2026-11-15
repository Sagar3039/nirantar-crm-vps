import React, { useState, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  MoreHorizontal,
  GripVertical,
  Check,
  User,
  Calendar,
  Trophy,
  XCircle,
  Archive,
  RotateCcw,
  Trash2,
  Pencil,
  ArrowRightCircle,
  Phone,
  MessageSquare,
  Tag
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
  migrateOldCardFields,
  dealStageName
} from "./pipelineConstants";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import TagBadge from "@/components/common/TagBadge";
import { requestDialer } from "@/lib/dialerStore";
import { toast } from "sonner";

export default function OpportunityCard({
  deal,
  stages = [],
  cardConfig = null,
  cardFields = DEFAULT_CARD_FIELDS,
  isBeingDragged = false,
  accountId: accountIdProp = null,
  onDragStart,
  onDragEnd,
  onEdit,
  onStatusChange,
  onMoveToStage,
  onDelete
}) {
  const navigate = useNavigate();
  const params = useParams();
  const accountId = accountIdProp || params.accountId;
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
  const probability = typeof deal.probability === "number" ? deal.probability : null;
  const formattedValue = formatCurrency(deal.value);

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

  // Whole days since a timestamp (null when the record has no such timestamp).
  const daysSince = (val) => {
    if (!val) return null;
    const d = val.toDate ? val.toDate() : new Date(val);
    if (isNaN(d.getTime())) return null;
    const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
    return days === 0 ? "Today" : `${days} ${days === 1 ? "day" : "days"}`;
  };
  const created = deal.created_at || deal.createdAt || deal.created_date;

  // Map field keys to deal values
  const getFieldValue = (fieldKey) => {
    switch (fieldKey) {
      case "business_name":
        return deal.contact_company || deal.business_name || deal.company || null;
      case "source":
        return deal.source || null;
      case "value":
        return formattedValue;
      case "lost_reason":
        return status === "lost" ? deal.lost_reason || null : null;
      case "contact":
        return deal.contact_name || null;
      case "contact_email":
        return deal.contact_email || null;
      case "contact_phone":
        return deal.contact_phone || null;
      case "expected_close_date":
        return formattedCloseDate;
      case "forecast_probability":
        return probability === null ? null : `${probability}%`;
      case "pipeline":
        return deal.pipeline_name || deal.pipeline || null;
      case "stage":
        return dealStageName(deal, stages) || null;
      case "status":
        return statusInfo.label;
      case "created_on":
        return formatDate(deal.created_at || deal.createdAt);
      case "updated_on":
        return formatDate(deal.updated_at || deal.updatedAt);
      case "last_status_change":
        return formatDate(deal.last_status_change || created);
      case "last_stage_change":
        return formatDate(deal.last_stage_change || created);
      case "days_since_stage_change":
        return daysSince(deal.last_stage_change || created);
      case "days_since_status_change":
        return daysSince(deal.last_status_change || created);
      case "days_since_update":
        return daysSince(deal.updated_at || created);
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

  const ownerName = deal.owner_name || null;

  const hasTags = Array.isArray(deal.tags) && deal.tags.length > 0;
  const phone = deal.contact_phone || deal.phone;
  const iconBtn =
    "relative grid h-6 w-6 place-items-center rounded-md text-ink-4 hover:bg-surface-4 hover:text-ink transition-colors";

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${deal.title || "Unnamed Opportunity"}, ${formattedValue}, ${statusInfo.label}. Press Enter to open, drag to move.`}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
      draggable
      onDragStart={(e) => onDragStart?.(e, deal)}
      onDragEnd={onDragEnd}
      onClick={handleCardClick}
      className={cn(
        "group relative rounded-lg border border-line bg-surface-2 px-3 py-2.5 select-none",
        "cursor-grab active:cursor-grabbing transition-[border-color,background-color,opacity,transform] duration-150",
        "hover:border-line-2 hover:bg-surface-3",
        isBeingDragged ? "opacity-40 scale-[0.98] border-primary/50" : "opacity-100"
      )}
    >
      {/* Drag affordance */}
      <GripVertical
        aria-hidden="true"
        className="absolute left-0 top-3 h-3.5 w-3.5 text-ink-4 opacity-0 group-hover:opacity-100 transition-opacity"
      />

      {/* Title row */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h4 className="text-[13px] font-medium leading-5 text-ink truncate" title={deal.title}>
            {deal.title || "Unnamed Opportunity"}
          </h4>
          {deal.contact_name && (
            <p className="text-[12px] leading-4 text-ink-3 truncate">
              {deal.contact_name}
              {deal.contact_company ? ` · ${deal.contact_company}` : ""}
            </p>
          )}
        </div>

        <div data-no-card-click className="-mr-1 -mt-0.5 shrink-0">
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="grid h-6 w-6 place-items-center rounded-md text-ink-4 hover:text-ink hover:bg-surface-4 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 transition-opacity"
                aria-label="Opportunity actions"
              >
                <MoreHorizontal aria-hidden="true" className="w-4 h-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onClick={() => onEdit?.(deal)} className="gap-2">
                <Pencil aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                <span>Edit Opportunity</span>
              </DropdownMenuItem>
              {deal.contact_id && accountId && (
                <DropdownMenuItem onClick={handleViewContact} className="gap-2">
                  <User aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>View Contact</span>
                </DropdownMenuItem>
              )}

              <DropdownMenuSeparator />

              {status !== "won" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "won")} className="gap-2">
                  <Trophy aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Mark as Won</span>
                </DropdownMenuItem>
              )}
              {status !== "lost" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "lost")} className="gap-2">
                  <XCircle aria-hidden="true" className="w-3.5 h-3.5 text-red-400" />
                  <span>Mark as Lost</span>
                </DropdownMenuItem>
              )}
              {status !== "abandoned" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "abandoned")} className="gap-2">
                  <Archive aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>Mark as Abandoned</span>
                </DropdownMenuItem>
              )}
              {status !== "open" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "open")} className="gap-2">
                  <RotateCcw aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>Reopen Opportunity</span>
                </DropdownMenuItem>
              )}

              {stages.length > 1 && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="gap-2">
                    <ArrowRightCircle aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                    <span>Move to Stage</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-52">
                    {stages.map((stage) => {
                      const stageName = typeof stage === "string" ? stage : stage.name;
                      const isCurrent = stageName === dealStageName(deal, stages);
                      return (
                        <DropdownMenuItem
                          key={stageName}
                          disabled={isCurrent}
                          onClick={() => onMoveToStage?.(deal, stageName)}
                          className="gap-2"
                        >
                          <span className="truncate">{stageName}</span>
                          {isCurrent && <Check aria-hidden="true" className="ml-auto w-3.5 h-3.5 text-blue-400" />}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onClick={() => onDelete?.(deal)}
                className="gap-2 text-red-300 focus:text-red-300 focus:bg-red-500/10"
              >
                <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                <span>Delete Opportunity</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {status === "lost" && deal.lost_reason && !enabledFields.includes("lost_reason") && (
        <p className="mt-1.5 truncate text-[12px] text-ink-3" title={deal.lost_note ? `${deal.lost_reason}: ${deal.lost_note}` : deal.lost_reason}>
          <span className="text-ink-4">Lost reason</span> {deal.lost_reason}
        </p>
      )}

      {/* Tags */}
      {enabledFields.includes("smart_tags") && hasTags && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {deal.tags.slice(0, 3).map((tag, idx) => (
            <TagBadge key={idx} tag={tag} showParent={true} size="xs" />
          ))}
          {deal.tags.length > 3 && (
            <span className="text-[11px] text-ink-4 tabular-nums">+{deal.tags.length - 3}</span>
          )}
        </div>
      )}

      {/* Configurable fields (value, contact and status already have a fixed place on the card) */}
      {bodyFields.length > 0 && (
        <dl
          className={cn(
            "mt-2 grid gap-y-0.5 text-[12px] leading-[18px]",
            layout === "unlabeled" ? "grid-cols-1" : "grid-cols-[auto_minmax(0,1fr)] gap-x-2",
            layout === "compact" && "text-[11.5px] leading-4"
          )}
        >
          {bodyFields.map((fieldKey) => {
            if (fieldKey === "value" || fieldKey === "contact" || fieldKey === "status") return null;
            const val = getFieldValue(fieldKey);
            if (!val && val !== 0) return null;
            const def = FIELD_DEFINITIONS[fieldKey];
            const label = def?.label ? def.label.replace(/\s*\(EDT\)/g, "") : fieldKey;

            if (layout === "unlabeled") {
              return (
                <dd key={fieldKey} className="text-ink-2 truncate">
                  {val}
                </dd>
              );
            }
            return (
              <React.Fragment key={fieldKey}>
                <dt className="text-ink-4 truncate max-w-[110px]">{label}</dt>
                <dd className="text-ink-2 truncate tabular-nums">{val}</dd>
              </React.Fragment>
            );
          })}
        </dl>
      )}

      {/* Footer: value, status, quick actions, owner */}
      <div className="mt-2.5 flex items-center gap-2">
        {enabledFields.includes("value") && (
          <span className="text-[13px] font-medium text-ink tabular-nums">{formattedValue}</span>
        )}
        <StatusPill tone={statusInfo.tone} className="py-0 text-[11px]">
          {statusInfo.label}
        </StatusPill>

        <div data-no-card-click className="ml-auto flex items-center gap-0.5">
          {quickActions.call && (
            <button
              type="button"
              aria-label={phone ? `Call ${phone}` : "No phone number available"}
              title={phone ? `Call ${phone}` : "No phone number available"}
              onClick={handleCallContact}
              className={iconBtn}
            >
              <Phone aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}
          {quickActions.chat && (
            <button
              type="button"
              aria-label="Open Conversations"
              title="Open Conversations"
              onClick={handleChatContact}
              className={iconBtn}
            >
              <MessageSquare aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}
          {quickActions.tags && hasTags && (
            <span className="inline-flex h-6 items-center gap-1 px-1 text-[11px] text-ink-4 tabular-nums" title="Tags">
              <Tag aria-hidden="true" className="w-3.5 h-3.5" />
              {deal.tags.length}
            </span>
          )}
          {quickActions.appointment && formattedCloseDate && (
            <span className="inline-flex h-6 items-center gap-1 px-1 text-[11px] text-ink-3 tabular-nums" title="Expected close date">
              <Calendar aria-hidden="true" className="w-3.5 h-3.5 text-ink-4" />
              {formattedCloseDate}
            </span>
          )}
          {enabledFields.includes("opportunity_owner") && ownerName && (
            <span
              className={cn(
                "ml-1 grid h-5 w-5 place-items-center rounded-full border border-line-2 text-[9.5px] font-semibold text-ink-2",
                getAvatarBgColor(ownerName)
              )}
              title={`Owner: ${ownerName}`}
              aria-label={`Owner: ${ownerName}`}
            >
              {getInitials(ownerName)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
