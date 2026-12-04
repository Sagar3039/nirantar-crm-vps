import { useEffect, useState } from "react";
import { Loader2, CheckCircle2, AlertCircle, X, ChevronDown, ChevronUp } from "lucide-react";
import { confirmAction } from "@/components/app/confirm";
import "@/lib/backGuard"; // loaded with the app, before the router mounts (see there)
import { cancelActiveImport, importPhaseLine, useBackgroundImport } from "@/lib/backgroundImport";

export default function BackgroundImportPopup() {
  const { importJob, dismiss } = useBackgroundImport();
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
    const n = (v) => Number(v || 0).toLocaleString("en-US");
    const ok = await confirmAction({
      title: "Cancel this import?",
      description: importJob.done > 0
        ? `${n(importJob.done)} of ${n(importJob.total)} rows are already imported and stay. The rest will not be imported.`
        : "Nothing has been imported yet. No contacts will be added.",
      confirmText: "Yes, Cancel Import",
      cancelText: "Keep Importing",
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
          {isImporting ? `Importing (${importJob.progress}%)` : isCompleted ? "Import done" : "Import error"}
        </span>
        <button aria-label="Expand"
          type="button"
          onClick={() => setMinimized(false)}
          className="p-0.5 text-ink-3 hover:text-ink-2 rounded cursor-pointer ml-1"
          title="Expand"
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
              {isImporting && "Importing contacts"}
              {isCompleted && "Import complete"}
              {isError && "Import error"}
            </h4>
            <p className="text-[11px] text-ink-3 truncate mt-0.5">
              {importJob.fileName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button aria-label="Minimize"
            type="button"
            onClick={() => setMinimized(true)}
            className="p-1 rounded text-ink-3 hover:text-ink-2 hover:bg-surface-3 transition-colors cursor-pointer"
            title="Minimize"
          >
            <ChevronDown aria-hidden="true" className="w-3.5 h-3.5" />
          </button>
          {/* While the rows are still being sent the popup stays (closing the tab then would stop it); once the server
              runs the import it can be closed: the import carries on and Bulk Actions shows it. */}
          {(!isImporting || importJob.onServer) && (
            <button aria-label="Close"
              type="button"
              onClick={dismiss}
              className="p-1 rounded text-ink-3 hover:text-ink-2 hover:bg-surface-3 transition-colors cursor-pointer"
              title="Close"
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
            <span>{phase || `${importJob.done.toLocaleString("en-US")} of ${importJob.total.toLocaleString("en-US")} contacts`}</span>
            <span className="font-semibold text-blue-400">{importJob.progress}%</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <p className="text-[11px] text-ink-3 italic">
              {cancelling ? "Stopping after the current batch…" : importJob.onServer ? "Running on the server: you can close this tab." : "Keep this tab open until the rows are sent."}
            </p>
            {!cancelling && <button type="button" onClick={cancel} className="shrink-0 text-[11.5px] text-red-300 hover:underline">Cancel</button>}
          </div>
        </div>
      )}

      {/* Completed details */}
      {isCompleted && (
        <div className="mt-2 text-[11px] text-ink-2">
          <p>
            <span data-import-summary="created"><span className="font-semibold text-ink">{importJob.result?.imported ?? importJob.done}</span> created.</span>
            {Boolean(importJob.result?.updatedByEmail) && (
              <span data-import-summary="updated_by_email"> <span className="font-semibold text-ink">{importJob.result.updatedByEmail}</span> updated by email.</span>
            )}
            {Boolean(importJob.result?.updated) && importJob.result.updated > (importJob.result.updatedByEmail || 0) && (
              <span> <span className="font-semibold text-ink">{importJob.result.updated - (importJob.result.updatedByEmail || 0)}</span> updated by Contact ID.</span>
            )}
            {Boolean(importJob.result?.unchangedByPhone) && (
              <span data-import-summary="unchanged_by_phone"> <span className="font-semibold text-ink">{importJob.result.unchangedByPhone}</span> left unchanged (matched by phone).</span>
            )}
            {Boolean(importJob.result?.skippedDuplicates) && (
              <span className="text-ink-3">
                {" "}({importJob.result.skippedNoMatch
                  ? `${importJob.result.skippedDuplicates - importJob.result.skippedNoMatch} duplicates skipped, ${importJob.result.skippedNoMatch} without a matching contact skipped`
                  : `${importJob.result.skippedDuplicates} duplicates skipped`})
              </span>
            )}
          </p>
        </div>
      )}

      {/* Error details */}
      {isError && (
        <div className="mt-2 text-[11px] text-red-400">
          <p>{importJob.error || "An unexpected error occurred during import."}</p>
        </div>
      )}
    </div>
  );
}
