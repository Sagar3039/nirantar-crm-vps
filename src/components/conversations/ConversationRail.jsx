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

export default function ConversationRail({
  filter,
  setFilter,
  onNew,
  onExport
}) {
  const filters = [
    { key: "all", label: "All Messages", icon: Inbox },
    { key: "mine", label: "Assigned to Me", icon: User },
    { key: "unassigned", label: "Unassigned", icon: Share2 },
    { key: "unanswered", label: "Awaiting Reply", icon: Eye },
    { key: "internal", label: "Internal Notes", icon: StickyNote },
  ];

  return (
    <TooltipProvider delayDuration={150}>
      <div className="w-16 flex-shrink-0 border-r border-border bg-card flex flex-col items-center py-3.5 justify-between select-none">
        <div className="flex flex-col items-center gap-1.5 w-full px-2">
          {/* Inbox Filter Navigation Buttons */}
          <div className="flex flex-col items-center gap-1.5 w-full">
            {filters.map(({ key, label, icon: Icon }) => {
              const isFilterActive = filter === key;
              return (
                <Tooltip key={key}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setFilter(key)}
                      className={cn(
                        "w-11 h-11 rounded-xl flex items-center justify-center transition-all cursor-pointer",
                        isFilterActive
                          ? "bg-primary/10 text-primary font-bold border border-primary/30 shadow-2xs"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      )}
                    >
                      <Icon className="w-5 h-5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right" className="text-xs font-semibold">
                    {label}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>

        {/* Bottom actions (Export CSV) */}
        <div className="flex flex-col items-center gap-2 w-full px-2 pt-2 border-t border-border/60">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onExport}
                className="w-10 h-10 rounded-xl flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="text-xs font-semibold">
              Export CSV
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </TooltipProvider>
  );
}