import { Loader2, UserRound } from "lucide-react";
import { t as tr } from "@/i18n";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { EmptyState } from "@/components/app/kit";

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
    <div role="status" className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3">
      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
      {label || t("modal.shared.loading")}
    </div>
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
