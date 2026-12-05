import { useEffect, useState } from "react";
import { Loader2, CheckCircle2, AlertCircle, X, ChevronDown, ChevronUp } from "lucide-react";
import { confirmAction } from "@/components/app/confirm";
import "@/lib/backGuard"; // loaded with the app, before the router mounts (see there)
import { cancelActiveImport, importPhaseLine, useBackgroundImport } from "@/lib/backgroundImport";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

export default function BackgroundImportPopup() {
  const { importJob, dismiss } = useBackgroundImport();
  const { t } = useTranslation("contacts");
  const strong = { n: <span className="font-semibold text-ink" /> };
  const [minimized, setMinimized] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const jobId = importJob?.id;
  useEffect(() => setCancelling(false), [jobId]);

  // Auto-dismiss 8 seconds after completion
  useEffect(() => {
    if (importJob?.status === "completed") {
      const timer = setTimeout(() => {
        dismiss();
      }, 8000);
      return () => clearTimeout(timer);
    }
  }, [importJob?.status, dismiss]);

  if (!importJob) return null;
  // Inside a sub-account the floating Bulk Actions tray (components/bulk/BulkActionTray.jsx) shows the import, from its
  // BulkAction record, together with every other bulk action. This popup remains for imports started outside one.
  if (importJob.bulkActionId && window.location.pathname.startsWith("/account/")) return null;

  const isImporting = importJob.status === "importing";
  const isCompleted = importJob.status === "completed";
  const isError = importJob.status === "error";
  const phase = importPhaseLine(importJob);

  const cancel = async () => {
    const n = (v) => formatNumber(Number(v || 0));
    const ok = await confirmAction({
      title: t("import.background.cancel_title"),
      description: importJob.done > 0
        ? t("import.background.cancel_partial", { done: n(importJob.done), total: n(importJob.total) })
        : t("import.background.cancel_nothing"),
      confirmText: t("import.background.cancel_confirm"),
      cancelText: t("import.background.keep_importing"),
    });
    if (!ok) return;
    setCancelling(true);
    cancelActiveImport();
  };

  if (minimized) {
    return (
      <div className="fixed bottom-5 right-5 z-[55] flex items-center gap-2 bg-surface-1 border border-line/90 shadow-xl rounded-full px-3 py-1.5 text-xs select-none animate-in fade-in slide-in-from-bottom-2">
        {isImporting && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 text-blue-400 animate-spin" />}
        {isCompleted && <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" />}
        {isError && <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 text-red-400" />}
        <span className="font-medium text-ink-2">
          {isImporting ? t("import.background.importing_percent", { percent: importJob.progress }) : isCompleted ? t("import.background.done_short") : t("import.background.error")}
        </span>
        <button aria-label={t("import.background.expand")}
          type="button"
          onClick={() => setMinimized(false)}
          className="p-0.5 text-ink-3 hover:text-ink-2 rounded cursor-pointer ml-1"
          title={t("import.background.expand")}
        >
          <ChevronUp aria-hidden="true" className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[55] w-80 max-w-[calc(100vw-2.5rem)] bg-surface-1 border border-line/90 shadow-2xl rounded-xl p-3.5 text-xs select-none animate-in fade-in slide-in-from-bottom-3 duration-200"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isImporting && (
            <div className="w-6 h-6 rounded-full bg-blue-500/10 flex items-center justify-center shrink-0">
              <Loader2 aria-hidden="true" className="w-3.5 h-3.5 text-blue-400 animate-spin" />
            </div>
          )}
          {isCompleted && (
            <div className="w-6 h-6 rounded-full bg-emerald-500/10 flex items-center justify-center shrink-0">
              <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" />
            </div>
          )}
          {isError && (
            <div className="w-6 h-6 rounded-full bg-red-500/10 flex items-center justify-center shrink-0">
              <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 text-red-400" />
            </div>
          )}
          <div className="truncate">
            <h4 className="font-semibold text-ink leading-tight">
              {isImporting && t("import.background.importing")}
              {isCompleted && t("import.background.complete")}
              {isError && t("import.background.error")}
            </h4>
            <p className="text-[11px] text-ink-3 truncate mt-0.5">
              {importJob.fileName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button aria-label={t("import.background.minimize")}
            type="button"
            onClick={() => setMinimized(true)}
            className="p-1 rounded text-ink-3 hover:text-ink-2 hover:bg-surface-3 transition-colors cursor-pointer"
            title={t("import.background.minimize")}
          >
            <ChevronDown aria-hidden="true" className="w-3.5 h-3.5" />
          </button>
          {/* While the rows are still being sent the popup stays (closing the tab then would stop it); once the server
              runs the import it can be closed: the import carries on and Bulk Actions shows it. */}
          {(!isImporting || importJob.onServer) && (
            <button aria-label={t("common:actions.close")}
              type="button"
              onClick={dismiss}
              className="p-1 rounded text-ink-3 hover:text-ink-2 hover:bg-surface-3 transition-colors cursor-pointer"
              title={t("common:actions.close")}
            >
              <X aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progress body */}
      {isImporting && (
        <div className="mt-2.5">
          <div className="w-full bg-surface-3 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-blue-600 h-1.5 rounded-full transition-[width] duration-300 ease-out"
              style={{ width: `${importJob.progress}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-ink-3 mt-1.5 font-mono">
            <span>{phase || t("import.background.done_of_total", { done: formatNumber(importJob.done), total: formatNumber(importJob.total) })}</span>
            <span className="font-semibold text-blue-400">{importJob.progress}%</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <p className="text-[11px] text-ink-3 italic">
              {cancelling ? t("import.background.stopping") : importJob.onServer ? t("import.background.on_server") : t("import.background.keep_tab_open")}
            </p>
            {!cancelling && <button type="button" onClick={cancel} className="shrink-0 text-[11.5px] text-red-300 hover:underline">{t("common:actions.cancel")}</button>}
          </div>
        </div>
      )}

      {/* Completed details */}
      {isCompleted && (
        <div className="mt-2 text-[11px] text-ink-2">
          <p>
            <span data-import-summary="created"><Trans t={t} i18nKey="import.background.created" values={{ n: importJob.result?.imported ?? importJob.done }} components={strong} /></span>
            {Boolean(importJob.result?.updatedByEmail) && (
              <span data-import-summary="updated_by_email"> <Trans t={t} i18nKey="import.background.updated_by_email" values={{ n: importJob.result.updatedByEmail }} components={strong} /></span>
            )}
            {Boolean(importJob.result?.updated) && importJob.result.updated > (importJob.result.updatedByEmail || 0) && (
              <span> <Trans t={t} i18nKey="import.background.updated_by_id" values={{ n: importJob.result.updated - (importJob.result.updatedByEmail || 0) }} components={strong} /></span>
            )}
            {Boolean(importJob.result?.unchangedByPhone) && (
              <span data-import-summary="unchanged_by_phone"> <Trans t={t} i18nKey="import.background.unchanged_by_phone" values={{ n: importJob.result.unchangedByPhone }} components={strong} /></span>
            )}
            {Boolean(importJob.result?.skippedDuplicates) && (
              <span className="text-ink-3">
                {" "}{importJob.result.skippedNoMatch
                  ? t("import.background.skipped_both", { duplicates: importJob.result.skippedDuplicates - importJob.result.skippedNoMatch, nomatch: importJob.result.skippedNoMatch })
                  : t("import.background.skipped_duplicates", { duplicates: importJob.result.skippedDuplicates })}
              </span>
            )}
          </p>
        </div>
      )}

      {/* Error details */}
      {isError && (
        <div className="mt-2 text-[11px] text-red-400">
          <p>{importJob.error || t("import.background.unexpected_error")}</p>
        </div>
      )}
    </div>
  );
}
