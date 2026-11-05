import { useEffect, useState } from "react";
import { Loader2, CheckCircle2, AlertCircle, X, ChevronDown, ChevronUp } from "lucide-react";
import { useBackgroundImport } from "@/lib/backgroundImport";

export default function BackgroundImportPopup() {
  const { importJob, dismiss } = useBackgroundImport();
  const [minimized, setMinimized] = useState(false);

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

  const isImporting = importJob.status === "importing";
  const isCompleted = importJob.status === "completed";
  const isError = importJob.status === "error";

  if (minimized) {
    return (
      <div className="fixed bottom-5 right-5 z-[9999] flex items-center gap-2 bg-white border border-slate-200/90 shadow-xl rounded-full px-3 py-1.5 text-xs select-none animate-in fade-in slide-in-from-bottom-2">
        {isImporting && <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin" />}
        {isCompleted && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
        {isError && <AlertCircle className="w-3.5 h-3.5 text-rose-600" />}
        <span className="font-medium text-slate-700">
          {isImporting ? `Importing (${importJob.progress}%)` : isCompleted ? "Import done" : "Import error"}
        </span>
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="p-0.5 text-slate-400 hover:text-slate-600 rounded cursor-pointer ml-1"
          title="Expand"
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[9999] w-80 max-w-[calc(100vw-2.5rem)] bg-white border border-slate-200/90 shadow-2xl rounded-xl p-3.5 text-xs select-none animate-in fade-in slide-in-from-bottom-3 duration-200"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isImporting && (
            <div className="w-6 h-6 rounded-full bg-blue-50 flex items-center justify-center shrink-0">
              <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin" />
            </div>
          )}
          {isCompleted && (
            <div className="w-6 h-6 rounded-full bg-emerald-50 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            </div>
          )}
          {isError && (
            <div className="w-6 h-6 rounded-full bg-rose-50 flex items-center justify-center shrink-0">
              <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
            </div>
          )}
          <div className="truncate">
            <h4 className="font-semibold text-slate-800 leading-tight">
              {isImporting && "Importing contacts"}
              {isCompleted && "Import complete"}
              {isError && "Import error"}
            </h4>
            <p className="text-[10px] text-slate-400 truncate mt-0.5">
              {importJob.fileName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setMinimized(true)}
            className="p-1 rounded text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            title="Minimize"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={dismiss}
            className="p-1 rounded text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Progress body */}
      {isImporting && (
        <div className="mt-2.5">
          <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-blue-600 h-1.5 rounded-full transition-all duration-300 ease-out"
              style={{ width: `${importJob.progress}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-500 mt-1.5 font-mono">
            <span>{importJob.done} of {importJob.total} contacts</span>
            <span className="font-semibold text-blue-600">{importJob.progress}%</span>
          </div>
          <p className="text-[10px] text-slate-400 italic mt-1">
            Running in background. You can keep working.
          </p>
        </div>
      )}

      {/* Completed details */}
      {isCompleted && (
        <div className="mt-2 text-[11px] text-slate-600">
          <p>
            Successfully imported <span className="font-semibold text-slate-900">{importJob.result?.imported || importJob.done}</span> contact{importJob.result?.imported !== 1 ? "s" : ""}.
            {Boolean(importJob.result?.skippedDuplicates) && (
              <span className="text-slate-400"> ({importJob.result.skippedDuplicates} duplicates skipped)</span>
            )}
          </p>
        </div>
      )}

      {/* Error details */}
      {isError && (
        <div className="mt-2 text-[11px] text-rose-600">
          <p>{importJob.error || "An unexpected error occurred during import."}</p>
        </div>
      )}
    </div>
  );
}
