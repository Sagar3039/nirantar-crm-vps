import { useState, useRef } from "react";
import {
  Upload,
  FileSpreadsheet,
  Download,
  AlertCircle,
  CheckCircle2,
  Loader2,
  X,
  FileText
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { addDoc, collection } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";

export default function ImportOpportunitiesModal({
  open,
  onOpenChange,
  activePipeline,
  accountId,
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
      const stage = rowObj["stage"] || activePipeline?.stages?.[0]?.name || "Lead In";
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
        stage,
        status: ["open", "won", "lost", "abandoned"].includes(status) ? status : "open",
        probability: prob,
        close_date: closeDate,
        tags,
        pipeline_id: activePipeline?.id || "",
        sub_account_id: accountId || undefined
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

    setImporting(true);
    try {
      let createdCount = 0;
      const now = new Date().toISOString();

      for (const row of parsedRows) {
        const payload = {
          ...row,
          created_at: now,
          updated_at: now
        };

        await addDoc(collection(db, "Deal"), payload);
        await addDoc(collection(db, "Opportunity"), payload).catch(() => null);
        createdCount++;
      }

      // Log to BulkAction collection for Bulk Actions history
      await addDoc(collection(db, "BulkAction"), {
        action_name: "CSV Import: Opportunities",
        status: "Completed",
        count: createdCount,
        executed_at: now,
        pipeline_name: activePipeline?.name || "Pipeline",
        pipeline_id: activePipeline?.id || "",
        sub_account_id: accountId || undefined,
        user_email: user?.email || "System User"
      }).catch(() => null);

      toast.success(`Successfully imported ${createdCount} opportunities`);
      onImportComplete?.();
      onOpenChange(false);
      resetState();
    } catch (err) {
      console.error("Import error:", err);
      toast.error("Failed to complete import: " + (err.message || "Unknown error"));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(val) => {
        if (!val) resetState();
        onOpenChange(val);
      }}
    >
      <DialogContent className="max-w-xl rounded-xl p-6 bg-white z-50 shadow-2xl border-slate-200">
        <DialogHeader className="space-y-1.5 pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2 text-slate-900">
            <Upload className="w-5 h-5 text-[#155eef]" />
            <DialogTitle className="text-base font-bold">Import Opportunities</DialogTitle>
          </div>
          <DialogDescription className="text-xs text-slate-500">
            Upload a CSV file to bulk import deals into{" "}
            <span className="font-semibold text-slate-800">{activePipeline?.name || "current pipeline"}</span>.
          </DialogDescription>
        </DialogHeader>

        <div className="py-3 space-y-4">
          {/* Sample template banner */}
          <div className="flex items-center justify-between p-3 rounded-lg bg-blue-50/70 border border-blue-150 text-xs">
            <div className="flex items-center gap-2 text-blue-900">
              <FileSpreadsheet className="w-4 h-4 text-[#155eef]" />
              <span className="font-medium">Need the correct column format?</span>
            </div>
            <button
              type="button"
              onClick={handleDownloadSample}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#155eef] hover:underline cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download sample template</span>
            </button>
          </div>

          {/* Upload Dropzone */}
          {!file ? (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-slate-300 hover:border-[#155eef] bg-slate-50/50 hover:bg-blue-50/30 rounded-xl p-8 flex flex-col items-center justify-center text-center cursor-pointer transition-all duration-150"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv"
                onChange={handleFileChange}
                className="hidden"
              />
              <div className="w-12 h-12 rounded-full bg-white border border-slate-200 shadow-2xs flex items-center justify-center mb-3 text-slate-500">
                <Upload className="w-5 h-5 text-[#155eef]" />
              </div>
              <p className="text-xs sm:text-sm font-semibold text-slate-800">
                Click to browse or drop CSV file here
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Supports .CSV files with headers (Title, Contact, Value, Stage, etc.)
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between p-3 rounded-lg border border-slate-200 bg-slate-50">
                <div className="flex items-center gap-2.5">
                  <FileText className="w-5 h-5 text-[#155eef]" />
                  <div>
                    <p className="text-xs font-bold text-slate-800 truncate max-w-xs">{file.name}</p>
                    <p className="text-[11px] text-slate-500">
                      {(file.size / 1024).toFixed(1)} KB • {parsedRows.length} opportunities ready
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={resetState}
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
                  title="Remove file"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Preview table */}
              {parsedRows.length > 0 && (
                <div className="border border-slate-200 rounded-lg overflow-hidden max-h-48 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100/80 text-[10px] uppercase font-bold text-slate-600 sticky top-0 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Opportunity</th>
                        <th className="px-3 py-2">Contact</th>
                        <th className="px-3 py-2">Value</th>
                        <th className="px-3 py-2">Stage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parsedRows.slice(0, 10).map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-medium text-slate-800 truncate max-w-[140px]">
                            {row.title}
                          </td>
                          <td className="px-3 py-2 text-slate-600 truncate max-w-[120px]">
                            {row.contact_name || "—"}
                          </td>
                          <td className="px-3 py-2 font-mono font-bold text-slate-700">
                            ${row.value.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-medium">
                              {row.stage}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {parsedRows.length > 10 && (
                    <div className="p-2 text-center text-[11px] text-slate-400 bg-slate-50 border-t border-slate-100">
                      + {parsedRows.length - 10} more opportunities will be imported
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <DialogFooter className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={importing}
            className="text-xs cursor-pointer border-slate-200"
          >
            Cancel
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={parsedRows.length === 0 || importing}
            onClick={handleExecuteImport}
            className="bg-[#155eef] hover:bg-[#124bba] text-white text-xs font-medium cursor-pointer gap-1.5"
          >
            {importing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Importing ({parsedRows.length})...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Import {parsedRows.length} Opportunities</span>
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
