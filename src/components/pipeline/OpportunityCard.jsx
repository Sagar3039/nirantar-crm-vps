import React, { useState } from "react";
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
  Tag as TagIcon,
  Phone,
  MessageSquare,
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
import { formatCurrency, getInitials, getAvatarBgColor, STATUS_CONFIG } from "./pipelineConstants";
import { cn } from "@/lib/utils";
import TagBadge from "@/components/common/TagBadge";
import { requestDialer } from "@/lib/dialerStore";
import { toast } from "sonner";

export default function OpportunityCard({
  deal,
  stages = [],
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

  const status = deal.status || "open";
  const statusInfo = STATUS_CONFIG[status] || STATUS_CONFIG.open;
  const probability = typeof deal.probability === "number" ? deal.probability : status === "won" ? 100 : 50;
  const formattedValue = formatCurrency(deal.value);

  // Probability pill color
  const getProbabilityBadge = (prob) => {
    if (status === "won") return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20";
    if (status === "lost" || status === "abandoned") return "bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20";
    if (prob >= 75) return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20";
    if (prob >= 40) return "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20";
    return "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20";
  };

  const handleCardClick = (e) => {
    if (e.target.closest("[data-no-card-click]")) return;
    onEdit?.(deal);
  };

  const handleCallContact = (e) => {
    e.stopPropagation();
    if (deal.contact_phone) {
      requestDialer(deal.contact_phone, true);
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

  const formattedCloseDate = deal.close_date
    ? new Date(deal.close_date).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: new Date(deal.close_date).getFullYear() !== new Date().getFullYear() ? "numeric" : undefined
      })
    : null;

  return (
    <div
      draggable
      onDragStart={(e) => onDragStart?.(e, deal)}
      onDragEnd={onDragEnd}
      onClick={handleCardClick}
      className={cn(
        "group relative bg-card border border-border rounded-2xl p-4 shadow-xs select-none",
        "hover:shadow-md hover:border-primary/40 transition-all duration-150 cursor-grab active:cursor-grabbing",
        isBeingDragged ? "opacity-35 scale-[0.98] ring-2 ring-primary/40 shadow-2xl" : "opacity-100",
        status === "won" ? "border-l-4 border-l-emerald-500" :
        status === "lost" ? "border-l-4 border-l-rose-500" :
        status === "abandoned" ? "border-l-4 border-l-slate-400" : ""
      )}
    >
      {/* Header: Title & 3-Dot Menu */}
      <div className="flex items-start justify-between gap-2">
        <h4
          className="text-xs font-bold text-foreground line-clamp-1 group-hover:text-primary transition-colors flex-1"
          title={deal.title}
        >
          {deal.title}
        </h4>

        <div data-no-card-click className="flex-shrink-0">
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted opacity-80 group-hover:opacity-100 transition-opacity focus:outline-none cursor-pointer"
                aria-label="Opportunity actions"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48 z-50 rounded-xl">
              <DropdownMenuItem onClick={() => onEdit?.(deal)} className="gap-2 cursor-pointer text-xs font-medium">
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit Opportunity</span>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              {status !== "won" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "won")} className="gap-2 text-emerald-600 dark:text-emerald-400 focus:text-emerald-600 cursor-pointer text-xs font-bold">
                  <Trophy className="w-3.5 h-3.5" />
                  <span>Mark as Won</span>
                </DropdownMenuItem>
              )}

              {status !== "lost" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "lost")} className="gap-2 text-rose-600 dark:text-rose-400 focus:text-rose-600 cursor-pointer text-xs font-bold">
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Mark as Lost</span>
                </DropdownMenuItem>
              )}

              {status !== "abandoned" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "abandoned")} className="gap-2 text-slate-600 dark:text-slate-400 cursor-pointer text-xs">
                  <Archive className="w-3.5 h-3.5" />
                  <span>Mark as Abandoned</span>
                </DropdownMenuItem>
              )}

              {status !== "open" && (
                <DropdownMenuItem onClick={() => onStatusChange?.(deal, "open")} className="gap-2 text-blue-600 dark:text-blue-400 cursor-pointer text-xs font-bold">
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
                  <DropdownMenuSubContent className="w-48 rounded-xl">
                    {stages.map((stage) => {
                      const stageName = typeof stage === "string" ? stage : stage.name;
                      const isCurrent = stageName === deal.stage;
                      return (
                        <DropdownMenuItem
                          key={stageName}
                          disabled={isCurrent}
                          onClick={() => onMoveToStage?.(deal, stageName)}
                          className={cn("gap-2 cursor-pointer text-xs", isCurrent && "font-semibold text-primary")}
                        >
                          <span
                            className="w-2 h-2 rounded-full flex-shrink-0"
                            style={{ backgroundColor: stage.color || "#3b82f6" }}
                          />
                          <span className="truncate">{stageName}</span>
                          {isCurrent && <span className="ml-auto text-[10px] opacity-70">Current</span>}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onClick={() => onDelete?.(deal)}
                className="gap-2 text-destructive focus:text-destructive cursor-pointer text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Opportunity</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Contact Badge / Name & Interconnected Actions */}
      {(deal.contact_name || deal.contact_company || deal.contact_email) && (
        <div className="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-border/40">
          <div
            onClick={handleViewContact}
            data-no-card-click
            className={cn(
              "flex items-center gap-2 min-w-0 flex-1",
              deal.contact_id && "cursor-pointer hover:opacity-80 transition-opacity"
            )}
            title="View Contact Record"
          >
            <div
              className={cn(
                "w-6 h-6 rounded-full text-white flex items-center justify-center text-[10px] font-extrabold shrink-0 shadow-2xs",
                getAvatarBgColor(deal.contact_name || deal.contact_company || deal.id)
              )}
            >
              {getInitials(deal.contact_name || deal.contact_company || "Deal")}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-foreground truncate flex items-center gap-1">
                <span>{deal.contact_name || "Unassigned"}</span>
                {deal.contact_id && <ExternalLink className="w-2.5 h-2.5 text-muted-foreground opacity-50" />}
              </p>
              {deal.contact_company && (
                <p className="text-[10px] text-muted-foreground truncate flex items-center gap-1">
                  <Building2 className="w-2.5 h-2.5 shrink-0" />
                  <span>{deal.contact_company}</span>
                </p>
              )}
            </div>
          </div>

          {/* Quick Action Contact Buttons */}
          <div data-no-card-click className="flex items-center gap-1 shrink-0">
            {deal.contact_phone && (
              <button
                type="button"
                onClick={handleCallContact}
                title={`Call ${deal.contact_phone}`}
                className="p-1 rounded-md text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition-colors cursor-pointer"
              >
                <Phone className="w-3 h-3" />
              </button>
            )}

            <button
              type="button"
              onClick={handleChatContact}
              title="Open Conversation"
              className="p-1 rounded-md text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition-colors cursor-pointer"
            >
              <MessageSquare className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Financials & Probability Row */}
      <div className="flex items-center justify-between gap-2 mt-3 pt-1">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-extrabold text-foreground tracking-tight">
            {formattedValue}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Probability pill */}
          <span
            className={cn(
              "text-[10px] font-bold px-2 py-0.5 rounded-full border",
              getProbabilityBadge(probability)
            )}
            title={`Win Probability: ${probability}%`}
          >
            {probability}%
          </span>

          {/* Status pill (if not open) */}
          {status !== "open" && (
            <span
              className={cn(
                "text-[10px] font-bold px-2 py-0.5 rounded-full border capitalize",
                statusInfo.badgeClass
              )}
            >
              {statusInfo.label}
            </span>
          )}
        </div>
      </div>

      {/* Tags Row */}
      {Array.isArray(deal.tags) && deal.tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 mt-2.5">
          {deal.tags.slice(0, 3).map((tag, idx) => (
            <TagBadge
              key={idx}
              tag={tag}
              showParent={true}
              size="xs"
            />
          ))}
          {deal.tags.length > 3 && (
            <span className="text-[10px] bg-slate-100 px-1.5 py-0.5 rounded-full font-medium text-slate-500 border border-slate-200">
              +{deal.tags.length - 3}
            </span>
          )}
        </div>
      )}

      {/* Expected Close Date */}
      {formattedCloseDate && (
        <div className="flex items-center justify-between text-[11px] text-muted-foreground mt-2.5 pt-2 border-t border-border/40">
          <span className="flex items-center gap-1 text-[10px]">
            <Calendar className="w-3 h-3 text-muted-foreground/80 shrink-0" />
            <span>Close: {formattedCloseDate}</span>
          </span>
        </div>
      )}
    </div>
  );
}
