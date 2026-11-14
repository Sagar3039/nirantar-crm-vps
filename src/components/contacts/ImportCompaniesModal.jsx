import { useState, useMemo } from "react";
import { FileText, Download, Clock, Upload, Info } from "lucide-react";
import { downloadCompanySampleCsv } from "@/utils/csvHelper";
import { Button } from "@/components/ui/button";
import { EmptyState, FormDialog, NativeSelect, StatusPill } from "@/components/app/kit";

const STATUS_TONES = { completed: "green", failed: "red", in_progress: "amber" };
const STATUS_TEXT = { completed: "Completed", failed: "Failed", in_progress: "In progress" };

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


  const columns = ["Phone", "Email", "Website", "Industry", "Address", "City", "State", "Postal Code", "Country"];

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v) onClose(); }}
      title="Import Companies"
      description="Bulk upload organizations, domains, and B2B accounts from a CSV file."
      cancelText="Close"
      size="xl"
      className="max-w-3xl"
    >
      <div className="space-y-6">
        {/* Method */}
        <section aria-labelledby="company-import-method" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <h3 id="company-import-method" className="sr-only">Import method</h3>
          <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4">
            <div className="flex items-center gap-2">
              <FileText aria-hidden="true" className="h-4 w-4 text-ink-3" />
              <p className="text-[13.5px] font-semibold text-ink">Import from CSV</p>
            </div>
            <p className="text-[12.5px] leading-5 text-ink-3">
              Upload a CSV file containing company records. We map the headers automatically and show a preview before saving.
            </p>
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" size="sm" onClick={() => onStartCsv?.()}>
                <Upload aria-hidden="true" />
                Start CSV Import
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => downloadCompanySampleCsv()}
                title="Download a template CSV with example data"
              >
                <Download aria-hidden="true" />
                Download Template
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4">
            <div className="flex items-center gap-2">
              <Info aria-hidden="true" className="h-4 w-4 text-ink-3" />
              <p className="text-[13.5px] font-semibold text-ink">Supported CSV Columns</p>
            </div>
            <p className="text-[12.5px] leading-5 text-ink-3">Your CSV can include any of these column headers:</p>
            <ul className="flex flex-wrap gap-1" aria-label="Supported columns">
              <li className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[12px] font-medium text-blue-300">
                Company Name <span className="font-normal text-ink-3">(required)</span>
              </li>
              {columns.map((c) => (
                <li key={c} className="rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[12px] text-ink-2">{c}</li>
              ))}
            </ul>
            <p className="mt-auto text-[12px] text-ink-3">
              Contacts whose company matches an imported company name are linked to it automatically.
            </p>
          </div>
        </section>

        {/* History */}
        <section aria-labelledby="company-import-history" className="border-t border-line pt-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 id="company-import-history" className="text-[14px] font-semibold text-ink">Company Import History</h3>
              <p className="mt-0.5 text-[12.5px] text-ink-3">Track bulk imports, records added, and timestamps.</p>
            </div>
            <NativeSelect size="sm" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">Status: All</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
            </NativeSelect>
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border border-line">
            {filteredHistory.length === 0 ? (
              <EmptyState compact icon={Clock} title="No imports yet" body="Upload your first company CSV file to see history here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="border-b border-line bg-surface-2 text-[12px] text-ink-3">
                    <tr>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Source</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Imported By</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Status</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Records</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Updated</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Skipped</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredHistory.map((h) => (
                      <tr key={h.id} className="transition-colors hover:bg-surface-2">
                        <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">{h.source || "CSV File"}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-medium text-ink-2">
                              {initials(h.importedBy)}
                            </span>
                            <span className="max-w-[120px] truncate text-ink-2">{h.importedBy || "You"}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <StatusPill tone={STATUS_TONES[h.status] || "green"}>{STATUS_TEXT[h.status] || h.status}</StatusPill>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums text-ink">{h.records || 0}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-3">{h.updated || 0}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-3">{h.skippedDuplicates || 0}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-ink-3">{fmt(h.completedAt || h.startedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>
    </FormDialog>
  );
}
