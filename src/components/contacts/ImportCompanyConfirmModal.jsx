import { useState } from "react";
import { X, FileText, CheckCircle2, Building2 } from "lucide-react";
import { cn } from "@/lib/utils";

export default function ImportCompanyConfirmModal({
  open,
  companies = [],
  fileName,
  existingCompanies = [],
  onConfirm,
  onCancel,
  importing
}) {
  const [duplicateStrategy, setDuplicateStrategy] = useState("skip"); // 'skip' | 'update' | 'create_all'

  if (!open) return null;

  const total = companies.length;
  const preview = companies.slice(0, 5);
  const withWebsite = companies.filter((c) => c.website).length;
  const withPhone = companies.filter((c) => c.phone || c.business_phone).length;
  const withEmail = companies.filter((c) => c.email || c.business_email).length;
  const withLocation = companies.filter((c) => c.city || c.state || c.address).length;

  // Calculate potential duplicates
  const existingNames = new Set(
    (existingCompanies || []).map((b) => (b.name || b.company || b.business_name || "").toLowerCase().trim()).filter(Boolean)
  );
  const potentialDuplicates = companies.filter((c) => existingNames.has((c.name || "").toLowerCase().trim())).length;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
      <div className="bg-surface-1 rounded-xl w-full max-w-2xl shadow-2xl border border-line flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-blue-500/7 rounded-t-2xl flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl border border-line bg-surface-2 text-ink-3 flex items-center justify-center text-blue-300">
              <Building2 aria-hidden="true" className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">Confirm Company Import</h2>
              <p className="text-[11px] text-ink-3">Review preview data and duplicate settings before importing.</p>
            </div>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onCancel}
            disabled={importing}
            className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3 disabled:opacity-50 cursor-pointer"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Summary stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Total Companies</p>
              <p className="text-xl font-semibold text-ink mt-0.5 tabular-nums">{total}</p>
            </div>
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">With Website</p>
              <p className="text-xl font-semibold text-blue-400 mt-0.5 tabular-nums">{withWebsite}</p>
            </div>
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">With Phone</p>
              <p className="text-xl font-semibold text-emerald-400 mt-0.5 tabular-nums">{withPhone}</p>
            </div>
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">With Email</p>
              <p className="text-xl font-semibold text-ink mt-0.5 tabular-nums">{withEmail}</p>
            </div>
          </div>

          {fileName && (
            <div className="flex items-center justify-between px-3 py-2 bg-surface-2 border border-line rounded-xl text-xs">
              <div className="flex items-center gap-2 text-ink-3">
                <FileText aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                <span className="font-medium text-ink">{fileName}</span>
              </div>
              <span className="text-[11px] text-ink-3">{total} records detected</span>
            </div>
          )}

          {/* Duplicate Resolution Setting */}
          <div className="border border-line rounded-xl p-3.5 bg-surface-1 space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-ink">Duplicate Company Handling</label>
              {potentialDuplicates > 0 && (
                <span className="text-[11px] font-semibold bg-amber-500/10 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-full">
                  {potentialDuplicates} matching existing name{potentialDuplicates > 1 ? "s" : ""}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setDuplicateStrategy("skip")}
                className={cn(
                  "p-2.5 rounded-lg border text-left transition cursor-pointer",
                  duplicateStrategy === "skip"
                    ? "border-primary bg-primary/5 text-primary font-semibold"
                    : "border-line bg-surface-1 text-ink-3 hover:border-line-2"
                )}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <span>Skip Duplicates</span>
                </div>
                <p className="text-[11px] text-ink-3 font-normal mt-0.5">
                  Do not overwrite existing companies
                </p>
              </button>

              <button
                type="button"
                onClick={() => setDuplicateStrategy("update")}
                className={cn(
                  "p-2.5 rounded-lg border text-left transition cursor-pointer",
                  duplicateStrategy === "update"
                    ? "border-primary bg-primary/5 text-primary font-semibold"
                    : "border-line bg-surface-1 text-ink-3 hover:border-line-2"
                )}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <span>Update Existing</span>
                </div>
                <p className="text-[11px] text-ink-3 font-normal mt-0.5">
                  Merge missing fields into existing records
                </p>
              </button>

              <button
                type="button"
                onClick={() => setDuplicateStrategy("create_all")}
                className={cn(
                  "p-2.5 rounded-lg border text-left transition cursor-pointer",
                  duplicateStrategy === "create_all"
                    ? "border-primary bg-primary/5 text-primary font-semibold"
                    : "border-line bg-surface-1 text-ink-3 hover:border-line-2"
                )}
              >
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <span>Import All</span>
                </div>
                <p className="text-[11px] text-ink-3 font-normal mt-0.5">
                  Add all records without deduplication
                </p>
              </button>
            </div>
          </div>

          {/* Preview table */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-ink">Preview Sample</p>
              <p className="text-[11px] text-ink-3">Showing first {preview.length} of {total}</p>
            </div>
            <div className="border border-line rounded-xl overflow-hidden">
              <div className="overflow-x-auto max-h-56 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Company Name</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Phone</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Email</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Website</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Industry</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Location</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60 bg-surface-1">
                    {preview.map((c, i) => (
                      <tr key={i} className="hover:bg-surface-2/60">
                        <td className="px-3 py-2 text-ink font-semibold whitespace-nowrap">
                          {c.name || "Unnamed Company"}
                        </td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap">
                          {c.phone || c.business_phone || "—"}
                        </td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap truncate max-w-[150px]">
                          {c.email || c.business_email || "—"}
                        </td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap truncate max-w-[130px]">
                          {c.website || "—"}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {c.industry ? (
                            <span className="text-[11px] px-2 py-0.5 rounded bg-surface-3 text-ink-3 font-medium">
                              {c.industry}
                            </span>
                          ) : (
                            <span className="text-ink-4">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap">
                          {[c.city, c.state, c.country].filter(Boolean).join(", ") || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-line bg-surface-1 rounded-b-2xl flex-shrink-0">
          <p className="text-[11px] text-ink-3 flex items-center gap-1.5">
            <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 text-emerald-500" />
            {total} record{total !== 1 ? "s" : ""} ready for import
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={importing}
              className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3 disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(duplicateStrategy)}
              disabled={importing}
              className={cn(
                "px-4 py-1.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-[#3b76f6] disabled:opacity-60 flex items-center gap-1.5 cursor-pointer"
              )}
            >
              {importing ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-line/40 border-t-line rounded-full animate-spin" />
                  Importing…
                </>
              ) : (
                <>Confirm & Import {total}</>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
