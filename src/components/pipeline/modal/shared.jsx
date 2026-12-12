import { UserRound } from "lucide-react";
import { t as tr } from "@/i18n";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { EmptyState } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";

/** "Nov 16, 2026, 3:05 PM" (year only when it is not this year); "" for unreadable values. */
export function formatWhen(value, { time = true } = {}) {
  if (!value) return "";
  const d = typeof value?.toDate === "function" ? value.toDate() : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const opts = { month: "short", day: "numeric" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  if (time) Object.assign(opts, { hour: "numeric", minute: "2-digit" });
  return formatDateTime(d, opts);
}

export function TabLoading({ label }) {
  const { t } = useTranslation("pipeline");
  return (
    <SkeletonGroup label={label || t("modal.shared.loading")} className="flex flex-col gap-2">
      {["w-3/5", "w-2/5", "w-1/2"].map((w) => (
        <div key={w} className="flex items-center gap-3 rounded-xl border border-line bg-surface-1 p-3">
          <div className="min-w-0 flex-1 space-y-2.5"><Skeleton className={`h-3 ${w}`} /><Skeleton className="h-2.5 w-1/3 opacity-60" /></div>
          <Skeleton className="h-3 w-12 flex-shrink-0" />
        </div>
      ))}
    </SkeletonGroup>
  );
}

export function TabError({ message, onRetry }) {
  const { t } = useTranslation("pipeline");
  return (
    <div role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-[13px] text-red-300">
      {message}
      {onRetry && (
        <button type="button" onClick={onRetry} className="ml-2 font-medium underline underline-offset-2 hover:text-red-200">
          {t("modal.shared.try_again")}
        </button>
      )}
    </div>
  );
}

/** Shown on the contact tabs when the opportunity has no contact yet. */
export function NoContactState({ what }) {
  const { t } = useTranslation("pipeline");
  return (
    <EmptyState
      compact
      icon={UserRound}
      title={t("modal.shared.no_contact_title")}
      body={t("modal.shared.no_contact_body", { what })}
    />
  );
}

/** Friendly message for a failed Firestore call. */
export function errorText(err, fallback) {
  return err?.code === "permission-denied" ? tr("pipeline:modal.shared.no_permission") : fallback;
}
