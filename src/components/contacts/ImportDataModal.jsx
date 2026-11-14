import { useState, useMemo } from "react";
import {
  FileText, Settings as GearIcon, BarChart3, Eye, Clock, Loader2, ExternalLink, Upload
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, FormDialog, NativeSelect, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";

const STATUS_TONES = { completed: "green", failed: "red", in_progress: "amber" };
const STATUS_TEXT = { completed: "Completed", failed: "Failed", in_progress: "In progress" };

function initials(name = "") {
  return name.trim().split(/\s+/).map(n => n[0]).filter(Boolean).join("").slice(0, 2).toUpperCase() || "U";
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

export default function ImportDataModal({ open, onClose, onStartCsv, onHubSpotImport, history }) {
  const [sourceFilter, setSourceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("all");

  // HubSpot private-app token flow
  const [hubspotToken, setHubspotToken] = useState("");
  const [hubspotImporting, setHubspotImporting] = useState(false);

  const filtered = useMemo(() => {
    return (history || []).filter(h => {
      if (sourceFilter !== "all" && h.source !== sourceFilter) return false;
      if (statusFilter !== "all" && h.status !== statusFilter) return false;
      return true;
    });
  }, [history, sourceFilter, statusFilter]);


  const handleHubSpot = async () => {
    const ok = await confirmAction({
      title: "Import Contacts from HubSpot?",
      description: "This adds the contacts from your HubSpot account as new records in this account.",
      confirmText: "Import Contacts",
      tone: "default",
    });
    if (!ok) return;
    onHubSpotImport?.(hubspotToken.trim(), {
      onStart: () => setHubspotImporting(true),
      onDone: () => { setHubspotImporting(false); setHubspotToken(""); }
    });
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v) onClose(); }}
      title="Import Data"
      description="Bring contacts in from a CSV file or HubSpot, and track past imports."
      cancelText="Close"
      size="xl"
      className="max-w-3xl"
    >
      <div className="space-y-6">
        {/* Import method */}
        <section aria-labelledby="import-method-title">
          <h3 id="import-method-title" className="mb-3 text-[14px] font-semibold text-ink">Choose an Import Method</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* CSV */}
            <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4">
              <div className="flex items-center gap-2">
                <FileText aria-hidden="true" className="h-4 w-4 text-ink-3" />
                <p className="text-[13.5px] font-semibold text-ink">Import from CSV</p>
              </div>
              <p className="text-[12.5px] leading-5 text-ink-3">
                Upload a CSV file, map fields, review your data, and import records.
              </p>
              <Button type="button" size="sm" onClick={() => { onStartCsv?.(); }} className="mt-auto self-start">
                <Upload aria-hidden="true" />
                Start CSV Import
              </Button>
            </div>

            {/* HubSpot */}
            <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4">
              <div className="flex items-center gap-2">
                <GearIcon aria-hidden="true" className="h-4 w-4 text-ink-3" />
                <p className="text-[13.5px] font-semibold text-ink">Import from HubSpot</p>
                <StatusPill tone="blue" dot={false}>New</StatusPill>
              </div>
              <p className="text-[12.5px] leading-5 text-ink-3">
                Paste a HubSpot Private App access token to import your contacts. Create one in HubSpot → Settings → Integrations → Private Apps.{" "}
                <a
                  href="https://app.hubspot.com/l/private-apps"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-blue-300 hover:text-blue-400 hover:underline"
                >
                  Get a token <ExternalLink aria-hidden="true" className="h-3 w-3" />
                </a>
              </p>
              <Field label="Private App Token">
                <Input
                  type="password"
                  value={hubspotToken}
                  onChange={e => setHubspotToken(e.target.value)}
                  placeholder="pat-xxxxx-xxxx-xxxx-xxxx"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-[12.5px]"
                />
              </Field>
              <Button
                type="button"
                size="sm"
                disabled={hubspotImporting || !hubspotToken.trim()}
                onClick={handleHubSpot}
                className="mt-1 self-start"
              >
                {hubspotImporting ? <><Loader2 aria-hidden="true" className="animate-spin" /> Importing…</> : "Import from HubSpot"}
              </Button>
            </div>
          </div>
        </section>

        {/* Import history */}
        <section aria-labelledby="import-history-title" className="border-t border-line pt-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 id="import-history-title" className="text-[14px] font-semibold text-ink">Import History</h3>
              <p className="mt-0.5 text-[12.5px] text-ink-3">Track import progress, results, and errors.</p>
            </div>
            <Toolbar>
              <NativeSelect size="sm" aria-label="Filter by date" value={dateFilter} onChange={e => setDateFilter(e.target.value)}>
                <option value="all">Date: Any</option>
                <option value="today">Today</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
              </NativeSelect>
              <NativeSelect size="sm" aria-label="Filter by source" value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}>
                <option value="all">Source: All</option>
                <option value="File">File</option>
                <option value="HubSpot">HubSpot</option>
              </NativeSelect>
              <NativeSelect size="sm" aria-label="Filter by status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="all">Status: All</option>
                <option value="completed">Completed</option>
                <option value="failed">Failed</option>
                <option value="in_progress">In progress</option>
              </NativeSelect>
            </Toolbar>
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border border-line">
            {filtered.length === 0 ? (
              <EmptyState compact icon={Clock} title="No imports yet" body="Your import activity will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead className="border-b border-line bg-surface-2 text-[12px] text-ink-3">
                    <tr>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Source</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Imported By</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Status</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Objects</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Records</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-medium">Errors</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Started</th>
                      <th scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">Completed</th>
                      <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filtered.map(h => (
                      <tr key={h.id} className="transition-colors hover:bg-surface-2">
                        <td className="whitespace-nowrap px-3 py-2 text-ink">{h.source}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-surface-4 text-[11px] font-medium text-ink-2">
                              {initials(h.importedBy)}
                            </span>
                            <span className="max-w-[140px] truncate text-ink-2" title={h.importedBy}>{h.importedBy}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <StatusPill tone={STATUS_TONES[h.status] || "green"}>{STATUS_TEXT[h.status] || h.status}</StatusPill>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-ink-3">{h.objects}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums text-ink">{h.records}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-3">{h.errors}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-ink-3">{fmt(h.startedAt)}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-ink-3">{fmt(h.completedAt)}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          <div className="flex items-center justify-end gap-0.5">
                            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-ink-3" aria-label="View report" title="View report">
                              <BarChart3 aria-hidden="true" className="!size-3.5" />
                            </Button>
                            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-ink-3" aria-label="View details" title="View details">
                              <Eye aria-hidden="true" className="!size-3.5" />
                            </Button>
                          </div>
                        </td>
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