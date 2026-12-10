import { useState, useEffect, useRef, useMemo } from "react";
import {
  Upload, FileText, Clock, Download,
  FileSpreadsheet, Eye,
  Loader2, ShieldCheck, X
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { scopedList } from "@/lib/accountDocs";
import { pgListJobs } from "@/lib/contactsApi";
import { parseContactsCsvFile } from "@/utils/csvHelper";
import { normalizeAction } from "@/lib/bulkActionModel";
import { runBackgroundImport } from "@/lib/backgroundImport";
import ImportConfirmModal from "@/components/contacts/ImportConfirmModal";
import ImportWizard from "@/components/contacts/ImportWizard";
import HubSpotImport from "@/components/import/HubSpotImport";
import { cn } from "@/lib/utils";
import { PageHeader, Section, StatusPill } from "@/components/app/kit";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useTranslation, Trans } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDateTime } from "@/i18n/format";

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
  toast.success(tr("settings:dataImport.toasts.sample_downloaded"));
}

function initials(name = "") {
  return name.trim().split(/\s+/).map((n) => n[0]).filter(Boolean).join("").slice(0, 2).toUpperCase() || "U";
}

function fmtDate(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "—";
  return formatDateTime(d, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Import history entries read at most. */

export default function ImportDataSection({ accountId }) {
  const { t } = useTranslation("settings");
  const fileInputRef = useRef(null);
  // "CSV File" is the stored source value (the filter matches it); it is translated where it is shown.
  const sourceLabel = (source) => (!source || source === "CSV File" ? t("dataImport.source.csv") : source);
  const statusLabel = (status) => (["completed", "failed", "importing"].includes(status) ? t(`dataImport.status.${status}`) : status);

  // Import State
  const [showWizard, setShowWizard] = useState(false);
  const [showHubSpot, setShowHubSpot] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [csvPreview, setCsvPreview] = useState(null);
  const [importing, setImporting] = useState(false);
  const [reading, setReading] = useState(null); // { name, percent } while a dropped file is read

  // History State
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [sourceFilter, setSourceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedLog, setSelectedLog] = useState(null);

  // Import history: the sub-account's import jobs on the VPS (polled)
  useEffect(() => {
    if (!accountId) return;
    setLoadingHistory(true);

    // Imports are server jobs (server/src/jobs); their records are BulkAction-shaped
    let alive = true;
    const load = () => pgListJobs(accountId, { limit: 100 })
      .then((items) => {
        if (!alive) return;
        const logs = (items || []).map(normalizeAction).filter((b) => b.type === "contacts_import" || b.type === "hubspot_import").map((b) => ({
          id: b.id, source: b.type === "hubspot_import" ? "HubSpot" : "CSV File", fileName: b.fileName || b.title || "contacts-import.csv", importedBy: b.createdBy.name || "User",
          status: b.running ? "importing" : b.status === "completed" || b.status === "completed_with_errors" ? "completed" : "failed",
          records: b.stats.created ?? b.stats.succeeded ?? 0, updated: b.stats.updated || 0, skipped: b.stats.skipped || 0, errors: b.stats.failed || 0,
          created_date: b.raw.created_at || b.raw.executed_at, completedAt: b.raw.completed_at || b.raw.executed_at,
        }));
        logs.sort((a, b) => new Date(b.created_date || 0) - new Date(a.created_date || 0));
        setHistory(logs);
      })
      .catch((err) => console.warn("Could not load import history:", err?.message))
      .finally(() => { if (alive) setLoadingHistory(false); });
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, [accountId]);

  // Process chosen CSV file (read in pieces: a large file never freezes the page). A newer file, or leaving the page,
  // stops the older one.
  const readToken = useRef(0);
  useEffect(() => () => { readToken.current += 1; }, []);
  const handleFileProcess = async (file) => {
    if (!file) return;
    if (!file.name.endsWith(".csv") && file.type !== "text/csv") {
      toast.error(t("dataImport.toasts.invalid_file"));
      return;
    }

    const startedAt = new Date().toISOString();
    const token = ++readToken.current;
    const stale = () => token !== readToken.current;
    setReading({ name: file.name, percent: 0 });
    try {
      // The sub-account's custom fields: columns named like one go to contact.custom_fields[<field id>].
      let customFields = [];
      if (accountId) {
        try {
          // Firestore, or the VPS custom fields (src/lib/accountDocs.js)
          customFields = await scopedList("CustomField", accountId);
        } catch (cfErr) {
          console.warn("ImportDataSection: could not load custom fields:", cfErr);
        }
      }
      const parsed = await parseContactsCsvFile(file, accountId, {
        customFields,
        isCancelled: stale,
        onProgress: (p) => { if (!stale()) setReading({ name: file.name, percent: p.percent }); }
      });
      if (!parsed || stale()) return;
      if (parsed.contacts.length === 0) {
        toast.error(t("dataImport.toasts.no_rows"));
        return;
      }

      setCsvPreview({
        contacts: parsed.contacts,
        rejected: parsed.rejected,
        fileName: file.name,
        startedAt,
        fileSize: (file.size / 1024).toFixed(1) + " KB",
      });
    } catch (err) {
      if (stale()) return;
      console.error("CSV Parse error:", err);
      toast.error(err.message || t("dataImport.toasts.parse_failed"));
    } finally {
      if (!stale()) setReading(null);
    }
  };

  const handleFileInputChange = (e) => {
    const file = e.target.files?.[0];
    handleFileProcess(file);
    e.target.value = "";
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
    const { contacts: parsed, rejected = [], fileName } = csvPreview;
    setCsvPreview(null);

    runBackgroundImport({
      contactsToImport: parsed,
      invalidRows: rejected,
      accountId,
      fileName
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
        title={t("dataImport.title")}
        description={t("dataImport.description")}
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={downloadSampleCsv}>
              <Download aria-hidden="true" className="w-4 h-4" />
              {t("dataImport.actions.sample")}
            </Button>
            <Button type="button" size="sm" onClick={() => setShowWizard(true)}>
              <Upload aria-hidden="true" className="w-4 h-4" />
              {t("dataImport.actions.start")}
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
              <h2 className="text-[14px] font-semibold text-ink">{t("dataImport.csv.title")}</h2>
              <p className="text-[13px] text-ink-3 mt-0.5 leading-relaxed">
                <Trans t={t} i18nKey="dataImport.csv.body" components={{ col: <span className="font-mono text-ink-2" /> }} />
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
                <p className="text-[13px] font-medium text-ink" role="status">
                  {reading ? t("dataImport.csv.reading", { name: reading.name, percent: reading.percent }) : t("dataImport.csv.drop")}
                </p>
                <p className="text-[12px] text-ink-3">
                  {t("dataImport.csv.steps")}
                </p>
              </div>
            </div>
          </div>

          <div className="-mx-5 -mb-5 px-5 py-3 flex items-center justify-between border-t border-line">
            <span className="text-[12px] text-ink-3 flex items-center gap-1">
              <ShieldCheck aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" />
              {t("dataImport.csv.dedupe")}
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => setShowWizard(true)}
              className="h-8"
            >
              {t("dataImport.actions.start_csv")}
            </Button>
          </div>
        </div>

        {/* Method 2: HubSpot */}
        <div className="panel p-5 flex flex-col space-y-3">
          <div className="flex items-center justify-between">
            <div className="w-9 h-9 rounded-lg bg-surface-2 border border-line flex items-center justify-center text-ink-3 font-semibold text-[12px]">
              HS
            </div>
          </div>
          <div>
            <h2 className="text-[14px] font-semibold text-ink">{t("dataImport.hubspot.title")}</h2>
            <p className="text-[13px] text-ink-3 mt-0.5 leading-relaxed">
              {t("dataImport.hubspot.body")}
            </p>
          </div>
          <div className="!mt-auto flex justify-end pt-3">
            <Button type="button" size="sm" className="h-8" onClick={() => setShowHubSpot(true)}>{t("dataImport.hubspot.title")}</Button>
          </div>
        </div>
      </div>
      <HubSpotImport accountId={accountId} open={showHubSpot} onOpenChange={setShowHubSpot} />

      <Section
        flush
        title={t("dataImport.history.title")}
        description={t("dataImport.history.description")}
        actions={
          <>
            <select
              aria-label={t("dataImport.history.filter_source")}
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="h-8 border border-line bg-surface-1 rounded-lg px-2.5 text-[12.5px] text-ink-2 font-medium transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              <option value="all">{t("dataImport.history.all_sources")}</option>
              <option value="File">{t("dataImport.source.csv")}</option>
              <option value="HubSpot">{"HubSpot"}</option>{/* i18n-ignore: a product name */}
            </select>

            <select
              aria-label={t("dataImport.history.filter_status")}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-8 border border-line bg-surface-1 rounded-lg px-2.5 text-[12.5px] text-ink-2 font-medium transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            >
              <option value="all">{t("dataImport.history.all_statuses")}</option>
              <option value="completed">{t("dataImport.status.completed")}</option>
              <option value="failed">{t("dataImport.status.failed")}</option>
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
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.source")}</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.file")}</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.imported_by")}</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.status")}</th>
                  <th className="text-right px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.records_added")}</th>
                  <th className="text-right px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.skipped_errors")}</th>
                  <th className="text-left px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.date_time")}</th>
                  <th className="text-center px-4 h-10 font-medium whitespace-nowrap">{t("dataImport.table.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loadingHistory ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center">
                      <div className="flex flex-col items-center justify-center gap-2 text-ink-3">
                        <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-ink-4" />
                        <p className="text-xs">{t("dataImport.history.loading")}</p>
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
                        <p className="text-[14px] font-semibold text-ink">{t("dataImport.history.empty_title")}</p>
                        <p className="text-[13px] text-ink-3 max-w-sm">
                          {t("dataImport.history.empty_body")}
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
                          {sourceLabel(log.source)}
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
                            {log.importedBy || t("dataImport.team_member")}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {log.status === "completed" ? (
                          <StatusPill tone="green">{t("dataImport.status.completed")}</StatusPill>
                        ) : log.status === "failed" ? (
                          <StatusPill tone="red">{t("dataImport.status.failed")}</StatusPill>
                        ) : (
                          <Badge variant="outline" className="text-[10px] font-semibold flex items-center gap-1 w-fit">
                            <Clock aria-hidden="true" className="w-3 h-3 text-amber-500" />
                            {t("dataImport.status.in_progress")}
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
                        <button aria-label={t("dataImport.view_details")}
                          type="button"
                          onClick={() => setSelectedLog(log)}
                          className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer"
                          title={t("dataImport.view_details")}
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
      <Dialog open={!!selectedLog} onOpenChange={(o) => { if (!o) setSelectedLog(null); }}>
        {selectedLog && (
          // own Close button in the header, so the built-in corner X (last child) is hidden
          <DialogContent aria-describedby={undefined} className="bg-surface-1 rounded-xl sm:rounded-xl w-[calc(100%-2rem)] max-w-lg border border-line-2 flex flex-col gap-0 p-5 space-y-4 [&>button:last-child]:hidden">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <FileText aria-hidden="true" className="w-4 h-4 text-ink-3" />
                <DialogTitle className="text-[14px] font-semibold leading-normal tracking-normal text-ink">{t("dataImport.details.title")}</DialogTitle>
              </div>
              <button aria-label={t("common:actions.close")}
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
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">{t("dataImport.table.source")}</p>
                  <p className="font-semibold text-ink mt-0.5">{sourceLabel(selectedLog.source)}</p>
                </div>
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">{t("dataImport.table.status")}</p>
                  <p className="font-semibold text-ink mt-0.5 capitalize">{statusLabel(selectedLog.status)}</p>
                </div>
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">{t("dataImport.table.records_added")}</p>
                  <p className="font-semibold text-emerald-400 mt-0.5">{selectedLog.records || 0}</p>
                </div>
                <div>
                  <p className="text-[10px] text-ink-3 uppercase font-semibold">{t("dataImport.details.skipped")}</p>
                  <p className="font-semibold text-amber-400 mt-0.5">{selectedLog.skipped || selectedLog.errors || 0}</p>
                </div>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-ink-3">{t("dataImport.details.file")}</p>
                <p className="font-mono text-ink mt-0.5">{selectedLog.fileName || "contacts-import.csv"}</p>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-ink-3">{t("dataImport.details.executed_by")}</p>
                <p className="text-ink mt-0.5">
                  {selectedLog.importedBy || t("dataImport.user")} {selectedLog.importedByEmail ? `(${selectedLog.importedByEmail})` : ""}
                </p>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-ink-3">{t("dataImport.details.completed_at")}</p>
                <p className="text-ink mt-0.5">{fmtDate(selectedLog.completedAt || selectedLog.created_date)}</p>
              </div>

              {selectedLog.error_message && (
                <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-300">
                  <p className="font-semibold text-[11px]">{t("dataImport.details.error_log")}</p>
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
                {t("common:actions.close")}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
