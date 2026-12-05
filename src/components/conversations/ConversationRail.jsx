import React from "react";
import {
  Download,
  User,
  Share2,
  Eye,
  Inbox,
  StickyNote
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTranslation } from "@/i18n/react";

export default function ConversationRail({
  filter,
  setFilter,
  onNew,
  onExport,
  touch = false, // phone layout: 40px tap targets
}) {
  const { t } = useTranslation("conversations");
  const filters = [
    { key: "all", label: t("inbox.rail.all"), icon: Inbox },
    { key: "mine", label: t("inbox.rail.mine"), icon: User },
    { key: "unassigned", label: t("inbox.rail.unassigned"), icon: Share2 },
    { key: "unanswered", label: t("inbox.rail.unanswered"), icon: Eye },
    { key: "internal", label: t("inbox.rail.internal"), icon: StickyNote },
  ];

  return (
    <TooltipProvider delayDuration={150}>
      <nav aria-label={t("inbox.rail.label")} className={cn(touch ? "w-14" : "w-12", "flex-shrink-0 border-r border-line bg-surface-1 flex flex-col items-center py-2.5 justify-between select-none")}>
        <div className="flex flex-col items-center gap-1 w-full px-1.5">
          {/* Inbox Filter Navigation Buttons */}
          <div className="flex flex-col items-center gap-1 w-full">
            {filters.map(({ key, label, icon: Icon }) => {
              const isFilterActive = filter === key;
              return (
                <Tooltip key={key}>
                  <TooltipTrigger asChild>
                    <button aria-label={label}
                      aria-pressed={isFilterActive}
                      type="button"
                      onClick={() => setFilter(key)}
                      className={cn(
                        "relative rounded-lg", touch ? "h-10 w-10" : "w-9 h-9", " flex items-center justify-center transition-colors",
                        isFilterActive
                          ? "bg-surface-4 text-ink"
                          : "text-ink-4 hover:bg-surface-3 hover:text-ink-2"
                      )}
                    >
                      <Icon aria-hidden="true" className="w-4 h-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right" className="text-xs">
                    {label}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>

        {/* Bottom actions (Export CSV) */}
        <div className="flex flex-col items-center gap-1 w-full px-1.5 pt-2 border-t border-line">
          <Tooltip>
            <TooltipTrigger asChild>
              <button aria-label={t("inbox.rail.export_label")}
                type="button"
                onClick={onExport}
                className={cn(touch ? "h-10 w-10" : "w-9 h-9", "rounded-lg flex items-center justify-center text-ink-4 hover:bg-surface-3 hover:text-ink-2 transition-colors")}
              >
                <Download aria-hidden="true" className="w-4 h-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="text-xs">
              {t("inbox.rail.export")}
            </TooltipContent>
          </Tooltip>
        </div>
      </nav>
    </TooltipProvider>
  );
}