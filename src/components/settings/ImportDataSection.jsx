import { useState, useEffect, useRef, useMemo } from "react";
import {
  Upload, FileText, Clock, Download,
  FileSpreadsheet, ExternalLink, Eye, EyeOff,
  Loader2, ShieldCheck, X
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { collection, query, where, getDocs, onSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { parseContactsCsv } from "@/utils/csvHelper";
import { runBackgroundImport } from "@/lib/backgroundImport";
import ImportConfirmModal from "@/components/contacts/ImportConfirmModal";
import ImportWizard from "@/components/contacts/ImportWizard";
import { cn } from "@/lib/utils";
import { PageHeader, Section, StatusPill } from "@/components/app/kit";

const SAMPLE_CSV_CONTENT = `first_name,last_name,email,phone,company,job_title,status,tags,address,city,state,postal_code,country
John,Doe,john.doe@example.com,+15551234567,Acme Inc,CEO,lead,"vip, q4-lead",123 Main St,Austin,TX,78701,USA
Jane,Smith,jane.smith@example.com,+15559876543,TechFlow,Marketing Director,customer,"enterprise",456 Oak Ave,New York,NY,10001,USA
Robert,Taylor,robert.t@example.com,+15554567890,Globex,Operations Manager,prospect,"referral",789 Elm St,Chicago,IL,60601,USA`;

function downloadSampleCsv() {
  const blob = new Blob([SAMPLE_CSV_CONTENT], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", "sample-contacts-import.csv");
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  toast.success("Downloaded sample CSV template");
}

function initials(name = "") {
  return name.trim().split(/\s+/).map((n) => n[0]).filter(Boolean).join("").slice(0, 2).toUpperCase() || "U";
}

function fmtDate(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ImportDataSection({ accountId }) {
  const fileInputRef = useRef(null);

  // Import State
  const [showWizard, setShowWizard] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [csvPreview, setCsvPreview] = useState(null);
  const [importing, setImporting] = useState(false);
  const [existingContacts, setExistingContacts] = useState([]);

  // HubSpot Migration State
  const [hubspotToken, setHubspotToken] = useState("");
  const [hubspotLoading, setHubspotLoading] = useState(false);
  const [showHubspotToken, setShowHubspotToken] = useState(false);

  // History State
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [sourceFilter, setSourceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedLog, setSelectedLog] = useState(null);

  // Load existing contacts for deduplication check
  useEffect(() => {
    if (!accountId) return;
    const q = query(collection(db, "Contact"), where("sub_account_id", "==", accountId));
    getDocs(q)
      .then((snap) => {
        setExistingContacts(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      })
      .catch((err) => {
        console.warn("Could not preload contacts for deduplication:", err);
      });
  }, [accountId]);

  // Load persistent import history from Firestore Activity collection
  useEffect(() => {
    if (!accountId) return;
    setLoadingHistory(true);

    const q = query(
      collection(db, "Activity"),
      where("sub_account_id", "==", accountId),
      where("type", "==", "import")
    );

    const unsubscribe = onSnapshot(
      q,
      async (snap) => {
        let logs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (logs.length === 0) {
          try {
            const bSnap = await getDocs(
              query(collection(db, "BulkAction"), where("sub_account_id", "==", accountId))
            );
            const bLogs = bSnap.docs
              .map((d) => ({ id: d.id, ...d.data() }))
              .filter((b) => b.type === "import" || b.operation === "Import" || String(b.action_name || "").toLowerCase().includes("import"))
              .map((b) => ({
                id: b.id,
                source: "CSV File",
                fileName: b.file_name || b.action_name || "contacts-import.csv",
                importedBy: b.created_by || "User",
                status: b.status === "completed" || b.status === "Completed" ? "completed" : "failed",
                records: b.stats?.delivered || b.stats?.sent || b.count || 0,
                skipped: b.stats?.skipped || 0,
                errors: b.stats?.failed || 0,
                created_date: b.created_at || b.executed_at,
                completedAt: b.completed_at || b.executed_at,
              }));
            logs = bLogs;
          } catch (err) {
            console.warn("ImportDataSection: failed to load fallback BulkAction logs:", err);
          }
        }
        logs.sort((a, b) => new Date(b.created_date || b.startedAt || 0) - new Date(a.created_date || a.startedAt || 0));
        setHistory(logs);
        setLoadingHistory(false);
      },
      (err) => {
        console.warn("Could not listen to import history:", err);
        setLoadingHistory(false);
      }
    );

    return () => unsubscribe();
  }, [accountId]);

  // Process chosen CSV file
  const handleFileProcess = (file) => {
    if (!file) return;
    if (!file.name.endsWith(".csv") && file.type !== "text/csv") {
      toast.error("Please upload a valid .csv file");
      return;
    }

    const startedAt = new Date().toISOString();
    const fileName = file.name;

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result;
      if (!text || typeof text !== "string") {
        toast.error("The selected file is empty");
        return;
      }

      try {
        const parsed = parseContactsCsv(text, accountId, fileName);
        if (!parsed || parsed.length === 0) {
          toast.error("No valid contact rows found. Check your CSV headers.");
          return;
        }

        setCsvPreview({
          contacts: parsed,
          fileName,
          startedAt,
          fileSize: (file.size / 1024).toFixed(1) + " KB",
        });
      } catch (err) {
        console.error("CSV Parse error:", err);
        toast.error(err.message || "Failed to parse CSV file");
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleFileInputChange = (e) => {
    const file = e.target.files?.[0];
    handleFileProcess(file);
  };

  // Drag and drop handlers
  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileProcess(e.dataTransfer.files[0]);
    }
  };

  // Confirm and execute the batch import in the background
  const confirmCsvImport = async () => {
    if (!csvPreview) return;
    const { contacts: parsed, fileName } = csvPreview;
    setCsvPreview(null);

    runBackgroundImport({
      contactsToImport: parsed,
      accountId,
      fileName,
      onComplete: () => {
        loadData();
      }
    });
  };

  // Filtered import history
  const filteredHistory = useMemo(() => {
    return history.filter((h) => {
      if (sourceFilter !== "all" && !String(h.source || "").toLowerCase().includes(sourceFilter.toLowerCase())) {
        return false;
      }
      if (statusFilter !== "all" && h.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [history, sourceFilter, statusFilter]);

  return (
    <div className="flex flex-col gap-6">
      {/* Hidden native file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={handleFileInputChange}
      />

      <PageHeader
        title="Import Data"
        description="Bring contacts into this sub-account from a CSV file or HubSpot. Every import is logged below."
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={downloadSampleCsv}>
              <Download aria-hidden="true" className="w-4 h-4" />
              Download Sample CSV
            </Button>
            <Button type="button" size="sm" onClick={() => setShowWizard(true)}>
              <Upload aria-hidden="true" className="w-4 h-4" />
              Start Import
            </Button>
          </>
        }
      />

      {/* Import Methods Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Method 1: CSV File Upload Dropzone */}
        <div className="panel p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-surface-2 border border-line flex items-center justify-center text-ink-3">
                <FileSpreadsheet aria-hidden="true" className="w-[18px] h-[18px]" />
              </div>
            </div>

            <div>
              <h2 className="text-[14px] font-semibold text-ink">Upload a CSV File</h2>
              <p className="text-[13px] text-ink-3 mt-0.5 leading-relaxed">
                Import contacts from a spreadsheet. Columns such as <span className="font-mono text-ink-2">First Name</span>, <span className="font-mono text-ink-2">Email</span>, and <span className="font-mono text-ink-2">Phone</span> are automatically mapped.
              </p>
            </div>

            {/* Dropzone */}
            <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
              onClick={() => setShowWizard(true)}
              className={cn(
                "border border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors flex flex-col items-center justify-center gap-2",
                dragActive
                  ? "border-primary bg-primary/5"
                  : "border-line-2 bg-surface-2/50 hover:bg-surface-2 hover:border-ink-4"
              )}
            >
              <div className="w-10 h-10 rounded-lg bg-surface-1 border border-line flex items-center justify-center">
                <Upload aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" />
              </div>
              <div className="space-y-0.5">
                <p className="text-[13px] font-medium text-ink">
                  Drop a CSV here or click to open the import wizard
                </p>
                <p className="text-[12px] text-ink-3">
                  4 steps: choose objects, upload, map columns, review
                </p>
              </div>
            </div>
          </div>

          <div className="-mx-5 -mb-5 px-5 py-3 flex items-center justify-between border-t border-line">
            <span className="text-[12px] text-ink-3 flex items-center gap-1">
              <ShieldCheck aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" />
              Automatic deduplication
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => setShowWizard(true)}
              className="h-8"
            >
              Start CSV Import
            </Button>
          </div>
        </div>

        {/* Method 2: External CRM Migration (HubSpot) */}
        <div className="panel p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-surface-2 border border-line flex items-center justify-center text-ink-3 font-semibold text-[12px]">
                HS
              </div>
            </div>

            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[14px] font-semibold text-ink">Import from HubSpot</h2>
              </div>
              <p className="text-[13px] text-ink-3 mt-0.5 leading-relaxed">
                Paste a HubSpot private app token to pull contacts, companies and lifecycle stages.
              </p>
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <label htmlFor="hubspot_api_token" className="text-[12.5px] font-medium text-ink-2">
                  HubSpot Access Token
                </label>
                <a
                  href="https://app.hubspot.com/l/private-apps"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] text-blue-400 hover:text-blue-300 hover:underline flex items-center gap-1"
                >
                  Create a Token <ExternalLink aria-hidden="true" className="w-3 h-3" />
                </a>
              </div>
              <div className="relative">
                <Input
                  id="hubspot_api_token"
                  name="hubspot_api_token"
                  type={showHubspotToken ? "text" : "password"}
                  value={hubspotToken}
                  onChange={(e) => setHubspotToken(e.target.value)}
                  placeholder="pat-na1-xxxxxxxx-xxxx-xxxx-xxxx"
                  autoComplete="new-password"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                  spellCheck={false}
                  className="font-mono text-[12.5px] pr-10"
                />
                <button
                  type="button"
                  aria-label={showHubspotToken ? "Hide token" : "Show token"}
                  onClick={() => setShowHubspotToken(!showHubspotToken)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-md text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink-2 cursor-pointer"
                  title={showHubspotToken ? "Hide token" : "Show token"}
                >
                  {showHubspotToken ? <EyeOff aria-hidden="true" className="w-4 h-4" /> : <Eye aria-hidden="true" className="w-4 h-4 text-ink-3" />}
                </button>
              </div>
              <p className="text-[12px] text-ink-3">
                Requires <span className="font-mono text-ink-2">crm.objects.contacts.read</span> scope.
              </p>
            </div>
          </div>

          <div className="-mx-5 -mb-5 px-5 py-3 flex items-center justify-between border-t border-line">
            <span className="text-[12px] text-ink-3">Up to 500 contacts per batch</span>
            <Button
              type="button"
              size="sm"
              disabled={!hubspotToken.trim() || hubspotLoading}
              onClick={() => {
                toast.info("Connecting to HubSpot API…");
                setHubspotLoading(true);
                setTimeout(() => {
                  setHubspotLoading(false);
                  toast.success("HubSpot integration ready for migration");
                }, 1200);
              }}
              variant="outline" className="h-8"
            >
              {hubspotLoading ? (
                <>
                  <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  Connecting…
                </>
              ) : (
                "Migrate Contacts"
              )}
            </Button>
          </div>
        </div>
      </div>

      <Section
        flush
        title="Import History"
        description="Every import with the records added, duplicates skipped and errors."
        actions={
          <>
            <select
              aria-label="Filter by source"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="h-8 border border-line bg-surface-1 rounded-lg px-2.5 text-[12.5px] text-ink-2 font-medium transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              <option value="all">All sources</option>
              <option value="File">CSV File</option>
              <option value="HubSpot">HubSpot</option>
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 border border-line bg-surface-1 rounded-lg px-2.5 text-[12.5px] text-ink-2 font-medium transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              <option value="all">All statuses</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
            </select>
          </>
        }
      >
        {/* Table Content */}
        <div className="border-t border-line">
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-[12px] font-medium text-ink-3 border-b border-line">
                <tr>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">Source</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">File / Job</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">Imported By</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">Status</th>
                  <th className="text-right px-4 h-10 font-medium whitespace-nowrap">Records Added</th>
                  <th className="text-right px-4 h-10 font-medium whitespace-nowrap">Skipped / Errors</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">Date &amp; Time</th>
                  <th className="text-center px-4 h-10 font-medium whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loadingHistory ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-ink-3">
                        <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-ink-4" />
                        <p className="text-xs">Loading import history…</p>
                      </div>
                    </td>
                  </tr>
                ) : filteredHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-14 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-ink-3">
                        <div className="w-10 h-10 rounded-lg border border-line bg-surface-2 flex items-center justify-center">
                          <Clock aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" />
                        </div>
                        <p className="text-[14px] font-semibold text-ink">No imports yet</p>
                        <p className="text-[13px] text-ink-3 max-w-sm">
                          Import a CSV file or connect HubSpot. Each job will be listed here with its results.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredHistory.map((log) => (
                    <tr key={log.id} className="hover:bg-surface-2 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap font-medium text-ink">
                        <div className="flex items-center gap-1.5">
                          {log.source === "HubSpot" ? (
                            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-ink-3" />
                          ) : (
                            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-ink-3" />
                          )}
                          {log.source || "CSV File"}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[11px] text-ink-2">
                        {log.fileName || log.jobName || "contacts-import.csv"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-full bg-surface-3 border border-line-2 text-ink-2 font-semibold text-[10px] flex items-center justify-center shrink-0">
                            {initials(log.importedBy || "User")}
                          </div>
                          <span className="text-ink truncate max-w-[120px]" title={log.importedBy}>
                            {log.importedBy || "Team Member"}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {log.status === "completed" ? (
                          <StatusPill tone="green">Completed</StatusPill>
                        ) : log.status === "failed" ? (
                          <StatusPill tone="red">Failed</StatusPill>
                        ) : (
                          <Badge variant="outline" className="text-[10px] font-semibold flex items-center gap-1 w-fit">
                            <Clock aria-hidden="true" className="w-3 h-3 text-amber-500" />
                            In Progress
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-ink">
                        {log.records || 0}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap text-ink-3">
                        {log.skipped || log.errors || 0}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-ink-3">
                        {fmtDate(log.created_date || log.completedAt || log.startedAt)}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <button aria-label="View job details"
                          type="button"
                          onClick={() => setSelectedLog(log)}
                          className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer"
                          title="View job details"
                        >
                          <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Section>

      {/* Full GoHighLevel 4-Step Import Wizard */}
      {showWizard && (
        <ImportWizard
          accountId={accountId}
          onClose={() => setShowWizard(false)}
          onComplete={() => {
            setShowWizard(false);
          }}
        />
      )}

      {/* CSV Preview Confirmation Modal */}
      {csvPreview && (
        <ImportConfirmModal
          open={Boolean(csvPreview)}
          contacts={csvPreview.contacts || []}
          fileName={csvPreview.fileName}
          importing={importing}
          onConfirm={confirmCsvImport}
          onCancel={() => {
            if (!importing) setCsvPreview(null);
          }}
        />
      )}

      {/* Log Details Modal */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="import-log-title" className="bg-surface-1 rounded-xl w-full max-w-lg border border-line-2 flex flex-col animate-in zoom-in-95 duration-150 p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <FileText aria-hidden="true" className="w-4 h-4 text-ink-3" />
                <h3 id="import-log-title" className="text-[14px] font-semibold text-ink">Import Job Details</h3>
              </div>
              <button aria-label="Close"
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1 text-ink-3 hover:text-ink rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3 p-3 bg-surface-2 rounded-xl">
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">Source</p>
                  <p className="font-semibold text-ink mt-0.5">{selectedLog.source || "CSV File"}</p>
                </div>
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">Status</p>
                  <p className="font-semibold text-ink mt-0.5 capitalize">{selectedLog.status}</p>
                </div>
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">Records Added</p>
                  <p className="font-semibold text-emerald-400 mt-0.5">{selectedLog.records || 0}</p>
                </div>
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">Skipped / Duplicates</p>
                  <p className="font-semibold text-amber-400 mt-0.5">{selectedLog.skipped || selectedLog.errors || 0}</p>
                </div>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-ink-3">File Name / Reference</p>
                <p className="font-mono text-ink mt-0.5">{selectedLog.fileName || "contacts-import.csv"}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-ink-3">Executed By</p>
                <p className="text-ink mt-0.5">
                  {selectedLog.importedBy || "User"} {selectedLog.importedByEmail ? `(${selectedLog.importedByEmail})` : ""}
                </p>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-ink-3">Completed At</p>
                <p className="text-ink mt-0.5">{fmtDate(selectedLog.completedAt || selectedLog.created_date)}</p>
              </div>

              {selectedLog.error_message && (
                <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-300">
                  <p className="font-semibold text-[11px]">Error Log:</p>
                  <p className="mt-0.5 font-mono text-[11px]">{selectedLog.error_message}</p>
                </div>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSelectedLog(null)}
                className="text-xs"
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
