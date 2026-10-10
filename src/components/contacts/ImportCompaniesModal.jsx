import { useState, useMemo } from "react";
import {
  X, FileText, Download, Building2, Eye,
  ChevronDown, CheckCircle2, AlertCircle, Clock, Upload, Info
} from "lucide-react";
import { cn } from "@/lib/utils";
import { downloadCompanySampleCsv } from "@/utils/csvHelper";

const STATUS_STYLES = {
  completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  failed: "bg-rose-50 text-rose-700 border-rose-200",
  in_progress: "bg-amber-50 text-amber-700 border-amber-200",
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="bg-white rounded-2xl w-full max-w-3xl shadow-2xl border border-border flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-slate-50 rounded-t-2xl flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">Import Companies</h2>
              <p className="text-[11px] text-muted-foreground">Bulk upload organizations, domains, and B2B accounts</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* Section 1: Method selection */}
          <div>
            <h3 className="text-sm font-bold text-foreground mb-3">Choose an import method</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {/* CSV Upload Card */}
              <div className="border border-border rounded-xl p-4 bg-card flex flex-col justify-between gap-3 shadow-2xs hover:border-blue-300 transition-colors">
                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-foreground">Import records from CSV</p>
                    <p className="text-xs text-muted-foreground leading-relaxed mt-1">
                      Upload a CSV file containing company records. We'll automatically map headers and preview before saving.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onStartCsv?.()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-primary-foreground rounded-lg text-xs font-semibold hover:bg-primary/90 transition-colors cursor-pointer shadow-xs"
                  >
                    <Upload className="w-3.5 h-3.5" /> Start CSV Import
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadCompanySampleCsv()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-border text-foreground rounded-lg text-xs font-medium hover:bg-muted transition-colors cursor-pointer"
                    title="Download template CSV with example data"
                  >
                    <Download className="w-3.5 h-3.5" /> Sample Template
                  </button>
                </div>
              </div>

              {/* Supported Columns & Guide */}
              <div className="border border-border rounded-xl p-4 bg-card flex flex-col justify-between gap-3 shadow-2xs">
                <div className="space-y-2">
                  <div className="w-9 h-9 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                    <Info className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-foreground">Supported CSV Columns</p>
                    <p className="text-xs text-muted-foreground leading-relaxed mt-0.5">
                      Your CSV can include any of the following standard column headers:
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1 text-[10px]">
                  <span className="px-2 py-0.5 rounded bg-blue-100/80 text-blue-800 font-bold border border-blue-200">
                    Company Name *
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Phone</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Email</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Website</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Industry</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Address</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">City</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">State</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Postal Code</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Country</span>
                </div>

                <p className="text-[11px] text-muted-foreground/90 bg-muted/30 p-2 rounded-lg border border-border/50">
                  <strong className="text-foreground">Pro-tip:</strong> Any contacts matching an imported company name will automatically link together!
                </p>
              </div>
            </div>
          </div>

          {/* Section 2: Import History */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="text-sm font-bold text-foreground">Company Import History</h3>
                <p className="text-xs text-muted-foreground">Track bulk imports, records added, and timestamps.</p>
              </div>

              <div className="relative">
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="appearance-none border border-border bg-white rounded-lg pl-3 pr-8 py-1 text-xs outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                >
                  <option value="all">Status: All</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-muted-foreground absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            {/* Table */}
            <div className="border border-border rounded-xl overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-[11px] font-bold text-muted-foreground border-b border-border">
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
                  <tbody className="divide-y divide-border/60 bg-white">
                    {filteredHistory.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center">
                          <div className="flex flex-col items-center gap-1.5 text-muted-foreground">
                            <div className="w-9 h-9 rounded-full bg-slate-100 flex items-center justify-center">
                              <Clock className="w-4 h-4 text-slate-400" />
                            </div>
                            <p className="text-xs font-semibold text-foreground">No imports yet</p>
                            <p className="text-[11px]">Upload your first company CSV file to see history here.</p>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredHistory.map((h) => (
                        <tr key={h.id} className="hover:bg-slate-50/60">
                          <td className="px-3 py-2.5 text-foreground font-medium whitespace-nowrap">{h.source || "CSV File"}</td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <div className="w-5 h-5 rounded-full bg-primary flex items-center justify-center text-[9px] font-bold text-white">
                                {initials(h.importedBy)}
                              </div>
                              <span className="text-foreground truncate max-w-[120px]">{h.importedBy || "You"}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-semibold border capitalize",
                                STATUS_STYLES[h.status] || STATUS_STYLES.completed
                              )}
                            >
                              {h.status === "completed" ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <AlertCircle className="w-3 h-3" />
                              )}
                              {h.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-foreground font-bold whitespace-nowrap">{h.records || 0}</td>
                          <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap">{h.updated || 0}</td>
                          <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap">{h.skippedDuplicates || 0}</td>
                          <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap">{fmt(h.completedAt || h.startedAt)}</td>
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
