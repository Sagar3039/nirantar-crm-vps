import { useState, useRef } from "react";
import {
  Upload,
  FileSpreadsheet,
  Download,
  AlertCircle,
  Check,
  Loader2,
  X,
  FileText
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { addDoc, collection, doc, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { findDealStage, stageWriteFields } from "./pipelineConstants";

export default function ImportOpportunitiesModal({
  open,
  onOpenChange,
  activePipeline,
  accountId,
  agencyId = null,
  contacts = [],
  onImportComplete
}) {
  const { user } = useAuth();
  const fileInputRef = useRef(null);

  const [file, setFile] = useState(null);
  const [parsedRows, setParsedRows] = useState([]);
  const [importing, setImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const resetState = () => {
    setFile(null);
    setParsedRows([]);
    setImporting(false);
    setErrorMsg("");
  };

  const handleDownloadSample = () => {
    const csvContent =
      "Opportunity Name,Contact Name,Contact Email,Contact Phone,Company,Value,Stage,Status,Probability,Close Date,Tags\n" +
      'Enterprise Deal,Acme Corp John,john@acme.com,+15551234567,Acme Corp,15000,Lead In,open,60,2026-11-30,"High Priority,Enterprise"\n' +
      'Website Redesign,Sarah Miller,sarah@designhub.io,+15559876543,Design Hub,4500,Contacted,open,40,2026-12-15,"Design,Lead"\n' +
      'SaaS Annual Plan,Devon Lane,devon@techflow.ai,+15554443322,TechFlow,12000,Proposal Sent,open,75,2026-11-20,"SaaS,Annual"';

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "opportunities_import_template.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success("Sample template downloaded");
  };

  const parseCSV = (text) => {
    const lines = text
      .split(/\r\n|\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      throw new Error("CSV file must contain a header row and at least one data row");
    }

    const headers = lines[0].split(",").map((h) => h.replace(/^["']|["']$/g, "").trim().toLowerCase());
    const rows = [];

    for (let i = 1; i < lines.length; i++) {
      // Basic CSV splitter supporting quoted strings
      const rawRow = lines[i];
      const match = rawRow.match(/(".*?"|[^",]+)(?=\s*,|\s*$)/g);
      const cells = match ? match.map((c) => c.replace(/^["']|["']$/g, "").trim()) : rawRow.split(",");

      if (cells.length === 0 || !cells[0]) continue;

      const rowObj = {};
      headers.forEach((header, idx) => {
        rowObj[header] = cells[idx] || "";
      });

      // Normalize fields
      const oppTitle =
        rowObj["opportunity name"] ||
        rowObj["title"] ||
        rowObj["deal name"] ||
        rowObj["name"] ||
        `Opportunity #${i}`;

      const contactName =
        rowObj["contact name"] ||
        rowObj["contact"] ||
        rowObj["name"] ||
        "";

      const contactEmail =
        rowObj["contact email"] ||
        rowObj["email"] ||
        "";

      const contactPhone =
        rowObj["contact phone"] ||
        rowObj["phone"] ||
        "";

      const company =
        rowObj["company"] ||
        rowObj["organization"] ||
        "";

      const val = parseFloat((rowObj["value"] || "0").replace(/[^0-9.]/g, "")) || 0;
      const rawStage = rowObj["stage"] || activePipeline?.stages?.[0]?.name || "Lead In";
      // Match the CSV stage to the pipeline's stage (case-insensitive) and store its id too.
      const pipelineStages = activePipeline?.stages || [];
      const stageFields = stageWriteFields(findDealStage({ stage: rawStage }, pipelineStages) || rawStage, pipelineStages);
      const status = (rowObj["status"] || "open").toLowerCase();
      const prob = parseInt(rowObj["probability"] || "50", 10) || 50;
      const closeDate = rowObj["close date"] || rowObj["expected close"] || "";
      const tagsStr = rowObj["tags"] || "";
      const tags = tagsStr ? tagsStr.split(";").map((t) => t.trim()).filter(Boolean) : [];

      rows.push({
        title: oppTitle,
        contact_name: contactName,
        contact_email: contactEmail,
        contact_phone: contactPhone,
        contact_company: company,
        value: val,
        ...stageFields,
        status: ["open", "won", "lost", "abandoned"].includes(status) ? status : "open",
        probability: prob,
        close_date: closeDate,
        tags,
        pipeline_id: activePipeline?.id || ""
      });
    }

    return rows;
  };

  const handleFileChange = (e) => {
    const selected = e.target.files?.[0];
    if (!selected) return;

    if (!selected.name.endsWith(".csv") && selected.type !== "text/csv") {
      setErrorMsg("Please upload a valid .csv spreadsheet file");
      return;
    }

    setFile(selected);
    setErrorMsg("");

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result;
        const rows = parseCSV(text);
        if (rows.length === 0) {
          setErrorMsg("No valid opportunity records found in this file.");
          setParsedRows([]);
        } else {
          setParsedRows(rows);
        }
      } catch (err) {
        setErrorMsg(err.message || "Failed to parse CSV file");
        setParsedRows([]);
      }
    };
    reader.readAsText(selected);
  };

  const handleExecuteImport = async () => {
    if (parsedRows.length === 0) {
      toast.error("No valid opportunities to import");
      return;
    }
    if (!accountId) {
      toast.error("Open a sub-account before importing opportunities.");
      return;
    }

    setImporting(true);
    try {
      const now = new Date().toISOString();
      const byEmail = new Map(contacts.filter((c) => c.email).map((c) => [String(c.email).trim().toLowerCase(), c]));
      const byPhone = new Map(contacts.filter((c) => c.phone).map((c) => [String(c.phone).replace(/\D/g, "").slice(-10), c]));
      let linked = 0;

      // Firestore batches hold up to 500 writes.
      for (let i = 0; i < parsedRows.length; i += 400) {
        const batch = writeBatch(db);
        for (const row of parsedRows.slice(i, i + 400)) {
          const match = (row.contact_email && byEmail.get(row.contact_email.trim().toLowerCase()))
            || (row.contact_phone && byPhone.get(String(row.contact_phone).replace(/\D/g, "").slice(-10)))
            || null;
          if (match) linked++;
          batch.set(doc(collection(db, "Deal")), {
            ...row,
            contact_id: match?.id || null,
            contact_name: row.contact_name || (match ? `${match.first_name || ""} ${match.last_name || ""}`.trim() : ""),
            sub_account_id: accountId,
            agency_id: agencyId || null,
            source: row.source || "CSV import",
            created_by: user?.uid || null,
            created_at: now,
            updated_at: now,
            last_stage_change: now
          });
        }
        await batch.commit();
      }
      const createdCount = parsedRows.length;

      // History row for the Bulk Actions tab (see integration-proposals/crm.md for the rule).
      await addDoc(collection(db, "BulkAction"), {
        action_name: `CSV Import: ${createdCount} opportunities`,
        name: "CSV Import: Opportunities",
        channel: "opportunity_import",
        type: "opportunity_import",
        status: "completed",
        count: createdCount,
        executed_at: now,
        created_at: now,
        completed_at: now,
        pipeline_name: activePipeline?.name || "",
        pipeline_id: activePipeline?.id || "",
        sub_account_id: accountId,
        agency_id: agencyId || null,
        user_email: user?.email || null
      }).catch(() => null);

      toast.success(`Imported ${createdCount} ${createdCount === 1 ? "opportunity" : "opportunities"}${linked ? ` (${linked} linked to existing contacts)` : ""}`);
      onImportComplete?.();
      onOpenChange(false);
      resetState();
    } catch (err) {
      console.error("Import error:", err);
      toast.error(err?.code === "permission-denied" ? "You do not have permission to create opportunities." : `Import failed: ${err.message || "unknown error"}`);
    } finally {
      setImporting(false);
    }
  };

  const steps = ["Upload File", "Review Rows", "Import"];
  const currentStep = importing ? 2 : file ? 1 : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(val) => {
        if (!val) resetState();
        onOpenChange(val);
      }}
    >
      <DialogContent className="flex max-h-[88vh] max-w-xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Import Opportunities</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Upload a CSV file to add deals to{" "}
            <span className="font-medium text-ink-2">{activePipeline?.name || "the current pipeline"}</span>.
          </DialogDescription>
          <ol className="mt-3 flex items-center gap-2" aria-label="Import progress">
            {steps.map((label, i) => {
              const done = i < currentStep;
              const active = i === currentStep;
              return (
                <li key={label} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
                  {i > 0 && <span aria-hidden="true" className="h-px w-6 bg-line-2" />}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-medium tabular-nums",
                      active
                        ? "bg-primary text-white"
                        : done
                          ? "bg-surface-4 text-ink-2"
                          : "border border-line text-ink-3"
                    )}
                  >
                    {done ? <Check className="h-3 w-3" /> : i + 1}
                  </span>
                  <span className={cn("text-[12px]", active ? "font-medium text-ink" : "text-ink-3")}>
                    {label}
                    {done && <span className="sr-only"> (done)</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!file ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv"
                onChange={handleFileChange}
                className="hidden"
                tabIndex={-1}
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full flex-col items-center justify-center rounded-xl border border-dashed border-line-2 bg-surface-1 px-6 py-10 text-center transition-colors hover:border-primary/60 hover:bg-surface-2"
              >
                <span className="mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
                  <Upload aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
                </span>
                <span className="text-[13.5px] font-medium text-ink">Choose a CSV File</span>
                <span className="mt-1 text-[12px] text-ink-3">
                  Include a header row: Opportunity Name, Contact Name, Value, Stage and so on.
                </span>
              </button>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex h-12 items-center gap-3 rounded-xl border border-line bg-surface-1 px-3">
                <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{file.name}</p>
                  <p className="text-[12px] tabular-nums text-ink-3">
                    {(file.size / 1024).toFixed(1)} KB · {parsedRows.length} opportunities ready
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Remove file"
                  title="Remove file"
                  onClick={resetState}
                  disabled={importing}
                  className="h-7 w-7 text-ink-4 hover:bg-surface-3 hover:text-ink"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </Button>
              </div>

              {parsedRows.length > 0 && (
                <div className="max-h-56 overflow-auto rounded-xl border border-line">
                  <table className="w-full text-left text-[12.5px]">
                    <thead className="sticky top-0 border-b border-line bg-surface-2 text-[12px] text-ink-3">
                      <tr>
                        <th scope="col" className="h-9 px-3 font-medium">Opportunity</th>
                        <th scope="col" className="h-9 px-3 font-medium">Contact</th>
                        <th scope="col" className="h-9 px-3 text-right font-medium">Value</th>
                        <th scope="col" className="h-9 px-3 font-medium">Stage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {parsedRows.slice(0, 10).map((row, idx) => (
                        <tr key={idx} className="h-10 transition-colors hover:bg-surface-2">
                          <td className="max-w-[160px] truncate px-3 font-medium text-ink">{row.title}</td>
                          <td className="max-w-[130px] truncate px-3 text-ink-2">{row.contact_name || "—"}</td>
                          <td className="px-3 text-right tabular-nums text-ink-2">${row.value.toLocaleString()}</td>
                          <td className="px-3">
                            <StatusPill dot={false}>{row.stage}</StatusPill>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {parsedRows.length > 10 && (
                    <p className="border-t border-line bg-surface-1 px-3 py-2 text-center text-[12px] tabular-nums text-ink-3">
                      {parsedRows.length - 10} more opportunities will be imported
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-[12.5px] text-red-300">
              <AlertCircle aria-hidden="true" className="mt-px h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <FileSpreadsheet aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
            <span>Not sure about the columns?</span>
            <button
              type="button"
              onClick={handleDownloadSample}
              className="inline-flex items-center gap-1 rounded font-medium text-blue-300 transition-colors hover:text-blue-400"
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5" />
              Download Template
            </button>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={importing}>
            Cancel
          </Button>
          <Button type="button" disabled={parsedRows.length === 0 || importing} onClick={handleExecuteImport}>
            {importing && <Loader2 aria-hidden="true" className="animate-spin" />}
            {importing
              ? `Importing ${parsedRows.length}…`
              : parsedRows.length > 0
                ? `Import ${parsedRows.length} Opportunities`
                : "Import Opportunities"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
