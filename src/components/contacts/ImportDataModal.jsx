import { useState, useMemo } from "react";
import {
  X, FileText, Settings as GearIcon, BarChart3, Eye,
  ChevronDown, CheckCircle2, AlertCircle, Clock, Loader2, ExternalLink
} from "lucide-react";
import { cn } from "@/lib/utils";

const STATUS_STYLES = {
  completed: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  failed: "bg-red-500/10 text-red-300 border-red-500/30",
  in_progress: "bg-amber-500/10 text-amber-300 border-amber-500/30",
};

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

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="bg-surface-1 rounded-xl w-full max-w-3xl shadow-2xl border border-line flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface-2 rounded-t-2xl flex-shrink-0">
          <h2 className="text-sm font-semibold text-ink">Import data</h2>
          <button aria-label="Close"
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">

          {/* Section 1: Import method */}
          <div>
            <h3 className="text-sm font-semibold text-ink mb-3">Choose an import method</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* CSV card */}
              <div className="border border-line rounded-xl p-4 bg-surface-1 flex flex-col gap-2.5">
                <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
                  <FileText aria-hidden="true" className="w-4 h-4 text-ink-3" />
                </div>
                <p className="text-sm font-semibold text-ink">Import records from CSV</p>
                <p className="text-xs text-ink-3 leading-relaxed">
                  Upload a CSV file, map fields, review your data, and import records.
                </p>
                <button
                  type="button"
                  onClick={() => { onStartCsv?.(); }}
                  className="mt-1 self-start px-3.5 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-[#3b76f6] transition-colors"
                >
                  Start CSV import
                </button>
              </div>

              {/* HubSpot card */}
              <div className="border border-line rounded-xl p-4 bg-surface-1 flex flex-col gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-orange-500/10 flex items-center justify-center">
                  <GearIcon aria-hidden="true" className="w-5 h-5 text-orange-500" />
                </div>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-ink">Import from HubSpot</p>
                  <span className="text-[11px] bg-blue-500/10 text-blue-400 border border-blue-500/30 px-1.5 py-0.5 rounded-full font-semibold">
                    New
                  </span>
                </div>
                <p className="text-xs text-ink-3 leading-relaxed">
                  Paste a HubSpot Private App access token to import your contacts. Create one in HubSpot → Settings → Integrations → Private Apps.
                </p>
                <a
                  href="https://app.hubspot.com/l/private-apps"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-blue-400 hover:underline self-start"
                >
                  Get a token <ExternalLink aria-hidden="true" className="w-3 h-3" />
                </a>
                <input
                  type="password"
                  value={hubspotToken}
                  onChange={e => setHubspotToken(e.target.value)}
                  placeholder="pat-xxxxx-xxxx-xxxx-xxxx"
                  className="w-full border border-line-2 rounded-lg px-3 py-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-blue-500 bg-surface-1 font-mono"
                />
                <button
                  type="button"
                  disabled={hubspotImporting || !hubspotToken.trim()}
                  onClick={() => {
                    if (!window.confirm("Are you sure you want to import contacts from HubSpot? This will add new records to your account.")) return;
                    onHubSpotImport?.(hubspotToken.trim(), {
                      onStart: () => setHubspotImporting(true),
                      onDone: () => { setHubspotImporting(false); setHubspotToken(""); }
                    });
                  }}
                  className="mt-1 self-start inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-[#3b76f6] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {hubspotImporting ? <><Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" /> Importing…</> : "Import from HubSpot"}
                </button>
              </div>
            </div>
          </div>

          {/* Section 2: Import history */}
          <div>
            <div className="mb-1">
              <h3 className="text-sm font-semibold text-ink">Import history</h3>
              <p className="text-xs text-ink-3">Track import progress, results, and errors.</p>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-2 py-3">
              <div className="relative">
                <select
                  value={dateFilter}
                  onChange={e => setDateFilter(e.target.value)}
                  className="appearance-none border border-line bg-surface-1 rounded-lg pl-3 pr-8 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="all">Date</option>
                  <option value="today">Today</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                </select>
                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              <div className="relative">
                <select
                  value={sourceFilter}
                  onChange={e => setSourceFilter(e.target.value)}
                  className="appearance-none border border-line bg-surface-1 rounded-lg pl-3 pr-8 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="all">Source: All</option>
                  <option value="File">File</option>
                  <option value="HubSpot">HubSpot</option>
                </select>
                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              <div className="relative">
                <select
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value)}
                  className="appearance-none border border-line bg-surface-1 rounded-lg pl-3 pr-8 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                >
                  <option value="all">Status: All</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                  <option value="in_progress">In progress</option>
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
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Imported by</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Status</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Objects</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Records</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Errors</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Started</th>
                      <th className="text-left px-3 py-2.5 whitespace-nowrap">Completed</th>
                      <th className="px-3 py-2.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60 bg-surface-1">
                    {filtered.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="py-12 text-center">
                          <div className="flex flex-col items-center gap-2 text-ink-3">
                            <div className="w-10 h-10 rounded-full bg-surface-3 flex items-center justify-center">
                              <Clock aria-hidden="true" className="w-5 h-5 text-ink-3" />
                            </div>
                            <p className="text-xs font-medium">No imports yet</p>
                            <p className="text-[11px]">Your import activity will appear here.</p>
                          </div>
                        </td>
                      </tr>
                    ) : filtered.map(h => (
                      <tr key={h.id} className="hover:bg-surface-2/60">
                        <td className="px-3 py-2.5 text-ink whitespace-nowrap">{h.source}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <div className="w-6 h-6 rounded-full bg-blue-600 flex items-center justify-center text-[11px] font-semibold text-white">
                              {initials(h.importedBy)}
                            </div>
                            <span className="text-ink truncate max-w-[140px]" title={h.importedBy}>{h.importedBy}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={cn(
                            "inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-semibold border capitalize",
                            STATUS_STYLES[h.status] || STATUS_STYLES.completed
                          )}>
                            {h.status === "completed" ? <CheckCircle2 aria-hidden="true" className="w-3 h-3" /> : h.status === "failed" ? <AlertCircle aria-hidden="true" className="w-3 h-3" /> : <Clock aria-hidden="true" className="w-3 h-3" />}
                            {h.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{h.objects}</td>
                        <td className="px-3 py-2.5 text-ink font-medium whitespace-nowrap">{h.records}</td>
                        <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{h.errors}</td>
                        <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{fmt(h.startedAt)}</td>
                        <td className="px-3 py-2.5 text-ink-3 whitespace-nowrap">{fmt(h.completedAt)}</td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            <button aria-label="View report" type="button" className="p-1 text-ink-3 hover:text-blue-400 rounded" title="View report">
                              <BarChart3 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                            <button aria-label="View details" type="button" className="p-1 text-ink-3 hover:text-blue-400 rounded" title="View details">
                              <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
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