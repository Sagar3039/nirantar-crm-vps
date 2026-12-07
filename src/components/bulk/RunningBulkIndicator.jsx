import { useState } from "react";
import { Link } from "react-router-dom";
import { Layers, Loader2 } from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useMyRunningBulkActions } from "@/lib/bulkActions";
import { runningProgressLine } from "@/lib/bulkActionModel";
import { useTranslation } from "@/i18n/react";

/**
 * Header button next to the bell: the bulk actions you started that are still running, in every sub-account (they run
 * on the server, so they go on whatever tab or sub-account you are in). Hidden when nothing runs. Finishing one puts
 * an entry in the bell.
 */
export default function RunningBulkIndicator({ className }) {
  const { t } = useTranslation("bulk");
  const { user } = useAuth();
  const { items } = useMyRunningBulkActions(user?.uid || null);
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  const active = items.filter((v) => v.status === "in_progress" || v.status === "queued" || v.status === "preparing").length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("running.aria", { count: items.length })}
          title={t("running.title")}
          className={cn("relative grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink", open && "bg-surface-3 text-ink", className)}
        >
          {active ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-blue-400" /> : <Layers aria-hidden="true" className="h-4 w-4" />}
          <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold leading-none tabular-nums text-white ring-2 ring-canvas">
            {items.length > 9 ? "9+" : items.length}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-80 p-0">
        <div className="border-b border-line px-3 py-2">
          <p className="text-[13px] font-semibold text-ink">{t("running.title")}</p>
          <p className="text-[11.5px] text-ink-3">{t("running.hint")}</p>
        </div>
        <ul className="max-h-80 overflow-y-auto py-1" data-running-bulk>
          {items.map((v) => (
            <li key={v.id}>
              <Link
                to={v.accountId ? `/account/${v.accountId}/contacts?tab=bulk-actions&bulkAction=${v.id}` : "/"}
                onClick={() => setOpen(false)}
                className="block px-3 py-2 hover:bg-surface-3"
              >
                <p className="truncate text-[12.5px] font-medium text-ink">{v.title}</p>
                <p className="text-[11.5px] text-ink-3">
                  {runningProgressLine(v)}
                </p>
                {v.total > 0 && (
                  <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-surface-3">
                    <div className="h-1 rounded-full bg-blue-600" style={{ width: `${Math.min(100, Math.floor(((Number(v.stats?.processed) || 0) / v.total) * 100))}%` }} />
                  </div>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
