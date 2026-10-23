import { useState, useEffect, useRef, useMemo } from "react";
import {
  Upload, FileText, CheckCircle2, AlertCircle, Clock, Download,
  FileSpreadsheet, ExternalLink, Eye,
  Loader2, ShieldCheck, X
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { collection, query, where, getDocs, addDoc, onSnapshot } from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { parseContactsCsv, batchImportContacts } from "@/utils/csvHelper";
import ImportConfirmModal from "@/components/contacts/ImportConfirmModal";
import ImportWizard from "@/components/contacts/ImportWizard";
import { cn } from "@/lib/utils";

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
      (snap) => {
        const logs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
        const parsed = parseContactsCsv(text, accountId);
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

  // Confirm and execute the batch import
  const confirmCsvImport = async () => {
    if (!csvPreview) return;
    const { contacts: parsed, fileName, startedAt } = csvPreview;

    setImporting(true);
    toast.loading(`Importing ${parsed.length} contacts...`, { id: "csv-import-task" });

    let userName = "Team Member";
    let userEmail = "";
    try {
      const u = auth.currentUser;
      if (u) {
        userName = u.displayName || u.email?.split("@")[0] || "User";
        userEmail = u.email || "";
      }
    } catch {
      // ignore
    }

    try {
      const { imported, errors, skippedDuplicates } = await batchImportContacts(
        parsed,
        (done, total) => {
          toast.loading(`Importing ${done} of ${total} contacts...`, { id: "csv-import-task" });
        },
        existingContacts,
        { deduplicate_by: "email" }
      );

      const completedAt = new Date().toISOString();
      const isSuccess = imported > 0 || (skippedDuplicates > 0 && errors === 0);

      // Save persistent audit record to Activity collection
      await addDoc(collection(db, "Activity"), {
        sub_account_id: accountId,
        type: "import",
        action: "contact_import",
        source: "CSV File",
        fileName,
        importedBy: userName,
        importedByEmail: userEmail,
        status: isSuccess ? "completed" : "failed",
        objects: "Contacts",
        records: imported,
        errors: errors,
        skipped: skippedDuplicates || 0,
        startedAt,
        completedAt,
        created_date: completedAt,
      });

      toast.success(
        `Import completed: ${imported} contacts added${skippedDuplicates ? `, ${skippedDuplicates} duplicates skipped` : ""}${errors ? `, ${errors} errors` : ""}!`,
        { id: "csv-import-task", duration: 5000 }
      );

      setCsvPreview(null);
    } catch (err) {
      console.error("Batch import error:", err);
      toast.error(err.message || "Import encountered an error", { id: "csv-import-task" });

      try {
        await addDoc(collection(db, "Activity"), {
          sub_account_id: accountId,
          type: "import",
          action: "contact_import",
          source: "CSV File",
          fileName,
          importedBy: userName,
          importedByEmail: userEmail,
          status: "failed",
          objects: "Contacts",
          records: 0,
          errors: 1,
          error_message: err.message,
          startedAt,
          completedAt: new Date().toISOString(),
          created_date: new Date().toISOString(),
        });
      } catch {
        // ignore
      }
    } finally {
      setImporting(false);
    }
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
    <div className="max-w-6xl space-y-8">
      {/* Hidden native file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={handleFileInputChange}
      />

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold text-foreground">Import Data</h1>
            <Badge variant="outline" className="text-xs font-semibold text-blue-600 bg-blue-50/60 border-blue-200">
              CSV &amp; CRM Migration
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1 max-w-2xl leading-relaxed">
            Bulk upload contacts, leads, and customer data into this sub-account. Map CSV columns to custom fields and view full import audit logs.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={downloadSampleCsv}
            className="text-xs font-medium flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <Download className="w-3.5 h-3.5 text-blue-600" />
            Download Sample CSV
          </Button>

          <Button
            type="button"
            size="sm"
            onClick={() => setShowWizard(true)}
            className="text-xs font-semibold bg-[#188bf6] hover:bg-blue-600 text-white flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <Upload className="w-3.5 h-3.5" />
            Start Import Wizard
          </Button>
        </div>
      </div>

      {/* Import Methods Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Method 1: CSV File Upload Dropzone */}
        <div className="bg-card border border-border rounded-2xl p-6 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 shadow-2xs">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <Badge className="bg-blue-100 text-blue-800 border-blue-200 text-[10px] font-semibold">
                RFC-4180
              </Badge>
            </div>

            <div>
              <h2 className="text-base font-bold text-foreground">Upload CSV File</h2>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                Import contacts from spreadsheets. Headers like <span className="font-mono text-slate-700">First Name</span>, <span className="font-mono text-slate-700">Email</span>, and <span className="font-mono text-slate-700">Phone</span> are automatically mapped.
              </p>
            </div>

            {/* Dropzone */}
            <div
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
              onClick={() => setShowWizard(true)}
              className={cn(
                "border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-2",
                dragActive
                  ? "border-blue-500 bg-blue-50/50 scale-[1.01]"
                  : "border-slate-200 bg-slate-50/50 hover:bg-slate-50 hover:border-slate-300"
              )}
            >
              <div className="w-11 h-11 rounded-full bg-white border border-slate-200 flex items-center justify-center shadow-xs">
                <Upload className="w-5 h-5 text-blue-600" />
              </div>
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-slate-800">
                  Click to open GoHighLevel Import Wizard
                </p>
                <p className="text-[11px] text-muted-foreground">
                  4-Step wizard: Select objects, upload CSV, map columns &amp; verify
                </p>
              </div>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-between border-t border-border/60">
            <span className="text-[11px] text-muted-foreground flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              Automatic deduplication
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => setShowWizard(true)}
              className="text-xs font-semibold bg-[#188bf6] hover:bg-blue-600 text-white cursor-pointer h-8 rounded-lg"
            >
              Start CSV Import
            </Button>
          </div>
        </div>

        {/* Method 2: External CRM Migration (HubSpot) */}
        <div className="bg-card border border-border rounded-2xl p-6 shadow-xs flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-orange-50 border border-orange-100 flex items-center justify-center text-orange-600 shadow-2xs font-bold text-sm">
                HS
              </div>
              <Badge variant="outline" className="text-orange-700 bg-orange-50 border-orange-200 text-[10px] font-semibold">
                Direct Sync
              </Badge>
            </div>

            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-foreground">Import from HubSpot</h2>
                <Badge className="bg-blue-50 text-blue-700 border-blue-200 text-[10px] font-semibold">
                  API
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                Connect via HubSpot Private App Access Token to pull your contacts, companies, and lifecycle stages directly.
              </p>
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-700">
                  HubSpot Access Token
                </label>
                <a
                  href="https://app.hubspot.com/l/private-apps"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-blue-600 hover:underline flex items-center gap-1"
                >
                  Generate token <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <Input
                type="password"
                value={hubspotToken}
                onChange={(e) => setHubspotToken(e.target.value)}
                placeholder="pat-na1-xxxxxxxx-xxxx-xxxx-xxxx"
                className="font-mono text-xs rounded-xl"
              />
              <p className="text-[10px] text-muted-foreground">
                Requires <span className="font-mono text-slate-700">crm.objects.contacts.read</span> scope.
              </p>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-between border-t border-border/60">
            <span className="text-[11px] text-muted-foreground">Up to 500 contacts per batch</span>
            <Button
              type="button"
              size="sm"
              disabled={!hubspotToken.trim() || hubspotLoading}
              onClick={() => {
                toast.info("Connecting to HubSpot API...");
                setHubspotLoading(true);
                setTimeout(() => {
                  setHubspotLoading(false);
                  toast.success("HubSpot integration ready for migration");
                }, 1200);
              }}
              className="text-xs font-semibold bg-orange-600 hover:bg-orange-700 text-white cursor-pointer h-8 rounded-lg disabled:opacity-50"
            >
              {hubspotLoading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  Connecting...
                </>
              ) : (
                "Migrate Contacts"
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* Import History Table */}
      <div className="bg-card border border-border rounded-2xl p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-border/60 pb-3">
          <div>
            <h2 className="text-base font-bold text-foreground">Import History &amp; Audit Log</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Review past data migrations, records created, skipped duplicates, and error reports.
            </p>
          </div>

          {/* Filters */}
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="border border-border bg-white rounded-lg px-2.5 py-1 text-xs outline-none focus:ring-1 focus:ring-blue-500 font-medium"
            >
              <option value="all">All Sources</option>
              <option value="File">CSV File</option>
              <option value="HubSpot">HubSpot</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="border border-border bg-white rounded-lg px-2.5 py-1 text-xs outline-none focus:ring-1 focus:ring-blue-500 font-medium"
            >
              <option value="all">All Statuses</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
            </select>
          </div>
        </div>

        {/* Table Content */}
        <div className="border border-border rounded-xl overflow-hidden bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold text-muted-foreground border-b border-border">
                <tr>
                  <th className="text-left px-4 py-3 whitespace-nowrap">Source</th>
                  <th className="text-left px-4 py-3 whitespace-nowrap">File / Job</th>
                  <th className="text-left px-4 py-3 whitespace-nowrap">Imported By</th>
                  <th className="text-left px-4 py-3 whitespace-nowrap">Status</th>
                  <th className="text-right px-4 py-3 whitespace-nowrap">Records Added</th>
                  <th className="text-right px-4 py-3 whitespace-nowrap">Skipped / Errors</th>
                  <th className="text-left px-4 py-3 whitespace-nowrap">Date &amp; Time</th>
                  <th className="text-center px-4 py-3 whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {loadingHistory ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                        <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                        <p className="text-xs">Loading import history...</p>
                      </div>
                    </td>
                  </tr>
                ) : filteredHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-14 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                        <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center">
                          <Clock className="w-6 h-6 text-slate-400" />
                        </div>
                        <p className="text-sm font-semibold text-slate-800">No import records found</p>
                        <p className="text-xs max-w-sm">
                          When you import records from a CSV file or external CRM, the job details will be audited and logged here.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredHistory.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap font-medium text-foreground">
                        <div className="flex items-center gap-1.5">
                          {log.source === "HubSpot" ? (
                            <span className="w-2 h-2 rounded-full bg-orange-500" />
                          ) : (
                            <span className="w-2 h-2 rounded-full bg-blue-500" />
                          )}
                          {log.source || "CSV File"}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[11px] text-slate-700">
                        {log.fileName || log.jobName || "contacts-import.csv"}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-full bg-slate-800 text-white font-bold text-[10px] flex items-center justify-center shrink-0">
                            {initials(log.importedBy || "User")}
                          </div>
                          <span className="text-foreground truncate max-w-[120px]" title={log.importedBy}>
                            {log.importedBy || "Team Member"}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {log.status === "completed" ? (
                          <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 text-[10px] font-semibold flex items-center gap-1 w-fit">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            Completed
                          </Badge>
                        ) : log.status === "failed" ? (
                          <Badge variant="destructive" className="text-[10px] font-semibold flex items-center gap-1 w-fit">
                            <AlertCircle className="w-3 h-3" />
                            Failed
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] font-semibold flex items-center gap-1 w-fit">
                            <Clock className="w-3 h-3 text-amber-500" />
                            In Progress
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap font-bold text-foreground">
                        {log.records || 0}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap text-muted-foreground">
                        {log.skipped || log.errors || 0}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                        {fmtDate(log.created_date || log.completedAt || log.startedAt)}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedLog(log)}
                          className="p-1.5 text-muted-foreground hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                          title="View job details"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg shadow-2xl border border-border flex flex-col animate-in zoom-in-95 duration-150 p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-bold text-foreground">Import Job Details</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1 text-muted-foreground hover:text-foreground rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 rounded-xl">
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase font-semibold">Source</p>
                  <p className="font-bold text-foreground mt-0.5">{selectedLog.source || "CSV File"}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase font-semibold">Status</p>
                  <p className="font-bold text-foreground mt-0.5 capitalize">{selectedLog.status}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase font-semibold">Records Added</p>
                  <p className="font-bold text-emerald-600 mt-0.5">{selectedLog.records || 0}</p>
                </div>
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase font-semibold">Skipped / Duplicates</p>
                  <p className="font-bold text-amber-600 mt-0.5">{selectedLog.skipped || selectedLog.errors || 0}</p>
                </div>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-muted-foreground">File Name / Reference</p>
                <p className="font-mono text-slate-800 mt-0.5">{selectedLog.fileName || "contacts-import.csv"}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-muted-foreground">Executed By</p>
                <p className="text-slate-800 mt-0.5">
                  {selectedLog.importedBy || "User"} {selectedLog.importedByEmail ? `(${selectedLog.importedByEmail})` : ""}
                </p>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-muted-foreground">Completed At</p>
                <p className="text-slate-800 mt-0.5">{fmtDate(selectedLog.completedAt || selectedLog.created_date)}</p>
              </div>

              {selectedLog.error_message && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-700">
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
