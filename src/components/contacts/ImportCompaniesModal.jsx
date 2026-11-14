import { useState, useMemo } from "react";
import {
  X, FileText, Download, Building2,
  ChevronDown, CheckCircle2, AlertCircle, Clock, Upload, Info
} from "lucide-react";
import { cn } from "@/lib/utils";
import { downloadCompanySampleCsv } from "@/utils/csvHelper";

const STATUS_STYLES = {
  completed: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  failed: "bg-red-500/10 text-red-300 border-red-500/30",
  in_progress: "bg-amber-500/10 text-amber-300 border-amber-500/30",
};

function initials(name = "") {
  return name.trim().split(/\s+/).map((n) => n[0]).filter(Boolean).join("").slice(0, 2).toUpperCase() || "U";
}

function fmt(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

export default function ImportCompaniesModal({
  open,
  onClose,
  onStartCsv,
  history = []
}) {
  const [dateFilter, setDateFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  const filteredHistory = useMemo(() => {
    return (history || []).filter((h) => {
      if (statusFilter !== "all" && h.status !== statusFilter) return false;
      return true;
    });
  }, [history, statusFilter]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="bg-surface-1 rounded-xl w-full max-w-3xl shadow-2xl border border-line flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface-2 rounded-t-2xl flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
              <Building2 aria-hidden="true" className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">Import Companies</h2>
              <p className="text-[11px] text-ink-3">Bulk upload organizations, domains, and B2B accounts</p>
            </div>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3 cursor-pointer"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* Section 1: Method selection */}
          <div>
            <h3 className="text-sm font-semibold text-ink mb-3">Choose an import method</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {/* CSV Upload Card */}
              <div className="border border-line rounded-xl p-4 bg-surface-1 flex flex-col justify-between gap-3 hover:border-blue-500/30 transition-colors">
                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
                    <FileText aria-hidden="true" className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-ink">Import records from CSV</p>
                    <p className="text-xs text-ink-3 leading-relaxed mt-1">
                      Upload a CSV file containing company records. We'll automatically map headers and preview before saving.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onStartCsv?.()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-[#3b76f6] transition-colors cursor-pointer"
                  >
                    <Upload aria-hidden="true" className="w-3.5 h-3.5" /> Start CSV Import
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadCompanySampleCsv()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-line text-ink rounded-lg text-xs font-medium hover:bg-surface-3 transition-colors cursor-pointer"
                    title="Download template CSV with example data"
                  >
                    <Download aria-hidden="true" className="w-3.5 h-3.5" /> Sample Template
                  </button>
                </div>
              </div>

              {/* Supported Columns & Guide */}
              <div className="border border-line rounded-xl p-4 bg-surface-1 flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
                    <Info aria-hidden="true" className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-ink">Supported CSV Columns</p>
                    <p className="text-xs text-ink-3 leading-relaxed mt-0.5">
                      Your CSV can include any of the following standard column headers:
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1 text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-blue-500/12 text-blue-300 font-semibold border border-blue-500/30">
                    Company Name *
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Phone</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Email</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Website</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Industry</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Address</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">City</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">State</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Postal Code</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-3 text-ink-3">Country</span>
                </div>

                <p className="text-[11px] text-ink-4 bg-surface-2 p-2 rounded-lg border border-line">
                  <strong className="text-ink">Pro-tip:</strong> Any contacts matching an imported company name will automatically link together!
                </p>
              </div>
            </div>
          </div>

          {/* Section 2: Import History */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="text-sm font-semibold text-ink">Company Import History</h3>
                <p className="text-xs text-ink-3">Track bulk imports, records added, and timestamps.</p>
              </div>

              <div className="relative">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="appearance-none border border-line bg-surface-1 rounded-lg pl-3 pr-8 py-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-primary cursor-pointer"
                >
                  <option value="all">Status: All</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                </select>
                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* Table */}
            <div className="border border-line rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line">
                    <tr>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Source</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Imported By</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Status</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Records</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Updated</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Skipped</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60 bg-surface-1">
                    {filteredHistory.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center">
                          <div className="flex flex-col items-center gap-1.5 text-ink-3">
                            <div className="w-9 h-9 rounded-full bg-surface-3 flex items-center justify-center">
                              <Clock aria-hidden="true" className="w-4 h-4 text-ink-3" />
                            </div>
                            <p className="text-xs font-semibold text-ink">No imports yet</p>
                            <p className="text-[11px]">Upload your first company CSV file to see history here.</p>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredHistory.map((h) => (
                        <tr key={h.id} className="hover:bg-surface-2/60">
                          <td className="px-3 py-2.5 text-ink font-medium whitespace-nowrap">{h.source || "CSV File"}</td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <div className="w-5 h-5 rounded-full bg-primary flex items-center justify-center text-[11px] font-semibold text-white">
                                {initials(h.importedBy)}
                              </div>
                              <span className="text-ink truncate max-w-[120px]">{h.importedBy || "You"}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-semibold border capitalize",
                                STATUS_STYLES[h.status] || STATUS_STYLES.completed
                              )}
                            >
                              {h.status === "completed" ? (
                                <CheckCircle2 aria-hidden="true" className="w-3 h-3" />
                              ) : (
                                <AlertCircle aria-hidden="true" className="w-3 h-3" />
                              )}
                              {h.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-ink font-semibold whitespace-nowrap">{h.records || 0}</td>
                          <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{h.updated || 0}</td>
                          <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{h.skippedDuplicates || 0}</td>
                          <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{fmt(h.completedAt || h.startedAt)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
