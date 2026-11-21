import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import {
  UploadCloud, Users, Sparkles, Building2, Check, ChevronRight,
  ChevronDown, FileText, Trash2, X, Info
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import ContentAreaOverlay from "@/components/ContentAreaOverlay";
import { toast } from "sonner";
import {
  parseRFC4180Csv,
  normalizeHeaderKey,
  downloadCsvFile
} from "@/utils/csvHelper";
import { collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { runBackgroundImport } from "@/lib/backgroundImport";

// Sample CSV for download
const SAMPLE_CSV = `First Name,Last Name,Email,Phone,Business Name,Job Title,Status,Contact Source,Tags,Street Address,City,State,Postal Code,Country,Website
John,Doe,john.doe@example.com,+15551234567,Acme Inc,CEO,lead,Website,"vip, lead",123 Main St,Austin,TX,78701,United States,https://acme.com
Jane,Smith,jane.smith@example.com,+15559876543,TechCorp,VP Operations,customer,Referral,"customer",456 Market St,San Francisco,CA,94105,United States,https://techcorp.io
Alex,Taylor,alex.t@example.com,+15554567890,Apex Logistics,Director,prospect,LinkedIn,"partner",789 Elm St,Chicago,IL,60601,United States,https://apexlog.com`;

// ─────────────────────────────────────────────────────────────
// Master contact fields list matching GoHighLevel
// ─────────────────────────────────────────────────────────────
export const CONTACT_FIELDS = [
  { value: "first_name", label: "First Name", required: true },
  { value: "last_name", label: "Last Name" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "company", label: "Business Name" },
  { value: "job_title", label: "Job Title" },
  { value: "status", label: "Status" },
  { value: "source", label: "Contact Source" },
  { value: "tags", label: "Tags" },
  { value: "address", label: "Street Address" },
  { value: "city", label: "City" },
  { value: "state", label: "State" },
  { value: "postal_code", label: "Postal Code" },
  { value: "country", label: "Country" },
  { value: "website", label: "Website" },
  { value: "created_date", label: "Created Date" },
  { value: "assigned_to", label: "Contact Owner" },
  { value: "date_of_birth", label: "Date Of Birth" },
  { value: "business_website", label: "Business Website" },
  { value: "contact_type", label: "Contact Type" },
  { value: "linkedin", label: "LinkedIn URL" },
  { value: "socials", label: "Socials" },
  { value: "campaign", label: "Campaign" },
  { value: "lost_reason", label: "Lost Reason" },
  { value: "currency", label: "Currency" },
  { value: "opportunity_notes", label: "Opportunity Notes" },
  { value: "company_linkedin_url", label: "Company LinkedIn URL" },
  { value: "industry", label: "Industry" },
  { value: "other_url", label: "Other URL" },
  { value: "designation", label: "Designation" },
  { value: "probability", label: "Probability" },
  { value: "business_industry", label: "Business Industry" },
  { value: "notes", label: "Notes" },
  { value: "business_description", label: "Business Description" },
  { value: "business_postal_code", label: "Business Postal Code" },
  { value: "stage", label: "Stage" },
  { value: "employee_count", label: "Employee Count" },
  { value: "deal_value", label: "Deal Value" },
  { value: "annual_revenue", label: "Annual Revenue" },
  { value: "business_country", label: "Business Country" },
  { value: "company_size", label: "Company Size" },
  { value: "timezone", label: "Time Zone" },
  { value: "created_by", label: "Created By" },
  { value: "close_date", label: "Close Date" },
  { value: "experience", label: "Experience" }
];

const FIELD_VALUE_SET = new Set(CONTACT_FIELDS.map((f) => f.value));

const STEPS = [
  { id: 1, label: "Start", desc: "Select objects to import" },
  { id: 2, label: "Upload", desc: "Upload your file and configure settings" },
  { id: 3, label: "Map", desc: "Map columns to fields" },
  { id: 4, label: "Verify", desc: "Review and confirm import" }
];

const IMPORT_OBJECTS = [
  {
    id: "contacts",
    label: "Contacts",
    icon: Users,
    desc: "Contains contact records and their associated details."
  },
  {
    id: "opportunities",
    label: "Opportunities",
    icon: Sparkles,
    desc: "Includes deals, their stages, statuses, and pipeline progress."
  },
  {
    id: "companies",
    label: "Companies",
    icon: Building2,
    desc: "Contains businesses, their details, and associated contact information."
  }
];

const IMPORT_MODES = [
  { value: "create", label: "Create contacts" },
  { value: "create_update", label: "Create and update contacts" },
  { value: "update", label: "Update contacts" }
];

// ─────────────────────────────────────────────────────────────
// Stepper Header Component
// ─────────────────────────────────────────────────────────────
function Stepper({ currentStep }) {
  return (
    <ol className="mx-auto flex w-full max-w-5xl items-center gap-2 px-6 py-3 lg:px-8" aria-label="Import progress">
      {STEPS.map((step, idx) => {
        const isCompleted = currentStep > step.id;
        const isCurrent = currentStep === step.id;
        return (
          <li key={step.id} className="flex min-w-0 flex-1 items-center gap-2 last:flex-none" aria-current={isCurrent ? "step" : undefined}>
            <span
              className={cn(
                "grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-medium tabular-nums transition-colors",
                isCompleted && "bg-primary/20 text-blue-300",
                isCurrent && "bg-primary text-white",
                !isCompleted && !isCurrent && "border border-line-2 text-ink-3"
              )}
            >
              {isCompleted ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : step.id}
            </span>
            <span className="hidden min-w-0 sm:block">
              <span className={cn("block truncate text-[13px] font-medium", isCurrent || isCompleted ? "text-ink" : "text-ink-3")}>{step.label}</span>
              <span className="block truncate text-[12px] text-ink-3">{step.desc}</span>
            </span>
            {idx < STEPS.length - 1 && <span aria-hidden="true" className={cn("mx-2 h-px min-w-6 flex-1", isCompleted ? "bg-primary/40" : "bg-line")} />}
          </li>
        );
      })}
    </ol>
  );
}

// ─────────────────────────────────────────────────────────────
// Step 1: Start Component
// ─────────────────────────────────────────────────────────────
function StepStart({ selectedObjects, setSelectedObjects, onViewBulkActions }) {
  const toggleObject = (id) => {
    setSelectedObjects((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Select objects card */}
      <div className="bg-surface-1 border border-line rounded-xl p-6">
        <h2 className="text-[14px] font-semibold text-ink">What are you importing?</h2>
        <p className="mb-4 mt-0.5 text-[12.5px] text-ink-3">Pick one or more record types. You map the columns in step 3.</p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {IMPORT_OBJECTS.map((obj) => {
            const isSelected = selectedObjects.includes(obj.id);
            const Icon = obj.icon;

            return (
              <div role="checkbox" aria-checked={isSelected} tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                key={obj.id}
                onClick={() => toggleObject(obj.id)}
                className={cn(
                  "flex min-h-[104px] cursor-pointer select-none flex-col justify-between rounded-xl border p-4 transition-colors",
                  isSelected
                    ? "border-primary/50 bg-primary/[0.06]"
                    : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div
                      className={cn(
                        "w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5",
                        "border border-line bg-surface-2 text-ink-3"
                      )}
                    >
                      <Icon aria-hidden="true" className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-ink leading-tight">
                        {obj.label}
                      </h3>
                      <p className="text-xs text-ink-3 mt-1 leading-snug">
                        {obj.desc}
                      </p>
                    </div>
                  </div>

                  {/* Checkbox */}
                  <div
                    className={cn(
                      "w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors mt-0.5",
                      isSelected
                        ? "bg-primary border-primary text-white"
                        : "border-line-2 bg-surface-1"
                    )}
                  >
                    {isSelected && <Check aria-hidden="true" className="w-3 h-3 stroke-[3]" />}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Previous imports card */}
      <div className="bg-surface-1 border border-line rounded-xl p-6">
        <h2 className="text-sm font-semibold text-ink mb-2">Previous imports</h2>
        <p className="text-xs text-ink-2">
          View previous imports in bulk actions.
        </p>
        <button
          type="button"
          onClick={onViewBulkActions}
          className="mt-2 text-xs font-medium text-blue-400 hover:underline cursor-pointer"
        >
          View bulk actions
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Step 2: Upload Component
// ─────────────────────────────────────────────────────────────
function StepUpload({
  file,
  setFile,
  importMode,
  setImportMode,
  onFileParsed
}) {
  const fileInputRef = useRef(null);
  const [dragActive, setDragActive] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const processFile = useCallback(
    (selectedFile) => {
      if (!selectedFile) return;
      if (!selectedFile.name.toLowerCase().endsWith(".csv")) {
        toast.error("Please upload a valid .csv file");
        return;
      }
      if (selectedFile.size > 30 * 1024 * 1024) {
        toast.error("File size exceeds 30 MB");
        return;
      }
      setFile(selectedFile);

      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target?.result;
        if (text) onFileParsed(text, selectedFile.name);
      };
      reader.readAsText(selectedFile);
    },
    [setFile, onFileParsed]
  );

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const downloadSample = () => {
    downloadCsvFile(SAMPLE_CSV, "ghl-sample-contacts.csv");
    toast.success("Downloaded sample CSV file");
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="bg-surface-1 border border-line rounded-xl p-8">
        <div className="mb-6">
          <h2 className="text-base font-semibold text-ink">Upload your file</h2>
          <p className="text-xs text-ink-3 mt-1">
            Before uploading, make sure your file is ready to import.{" "}
            <button
              type="button"
              onClick={downloadSample}
              className="text-blue-400 hover:underline font-medium cursor-pointer"
            >
              Download a sample file
            </button>{" "}
            or{" "}
            <span className="text-blue-400 hover:underline font-medium cursor-pointer">
              learn more.
            </span>
          </p>
        </div>

        {/* Drop zone */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.[0]) processFile(e.target.files[0]);
          }}
        />

        {!file ? (
          <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "border-2 border-dashed rounded-xl py-14 px-6 flex flex-col items-center justify-center cursor-pointer transition",
              dragActive
                ? "border-blue-500 bg-blue-500/5 scale-[1.005]"
                : "border-line bg-surface-2/30 hover:border-line-2 hover:bg-surface-2/80"
            )}
          >
            <div className="w-12 h-12 rounded-full bg-surface-3 flex items-center justify-center text-ink-3 mb-3">
              <UploadCloud aria-hidden="true" className="w-6 h-6 stroke-[1.75]" />
            </div>
            <p className="text-xs font-semibold text-ink-2">
              Click to upload or drag and drop
            </p>
            <p className="text-[11px] text-ink-3 mt-1">
              CSV (max size 30 MB)
            </p>
          </div>
        ) : (
          <div className="border border-line rounded-xl p-4 bg-surface-2/60 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center shrink-0">
                <FileText aria-hidden="true" className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-ink">{file.name}</p>
                <p className="text-[11px] text-ink-3">
                  {(file.size / 1024).toFixed(1)} KB &bull; CSV
                </p>
              </div>
            </div>
            <button aria-label="Remove file"
              type="button"
              onClick={() => setFile(null)}
              className="p-1.5 text-ink-3 hover:text-red-500 hover:bg-surface-1 rounded-lg transition-colors cursor-pointer"
              title="Remove file"
            >
              <Trash2 aria-hidden="true" className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Import Mode Dropdown */}
        <div className="mt-8 max-w-xl">
          <label className="block text-xs font-semibold text-ink-2 mb-2">
            Choose how to import contacts
          </label>
          <div className="relative">
            <button
              type="button"
              onClick={() => setDropdownOpen(!dropdownOpen)}
              className="w-full flex items-center justify-between border border-blue-400/80 ring-2 ring-blue-500/10 rounded-lg px-3.5 py-2.5 bg-surface-1 text-xs text-ink font-medium text-left cursor-pointer"
            >
              <span>{IMPORT_MODES.find((m) => m.value === importMode)?.label}</span>
              <ChevronDown aria-hidden="true" className="w-4 h-4 text-ink-3" />
            </button>

            {dropdownOpen && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-surface-1 border border-line rounded-lg shadow-lg z-20 py-1 divide-y divide-line animate-in fade-in-50 zoom-in-95 duration-100">
                {IMPORT_MODES.map((mode) => (
                  <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                    key={mode.value}
                    onClick={() => {
                      setImportMode(mode.value);
                      setDropdownOpen(false);
                    }}
                    className={cn(
                      "px-3.5 py-2 text-xs flex items-center justify-between cursor-pointer hover:bg-surface-2 transition-colors",
                      importMode === mode.value ? "text-blue-400 font-semibold bg-blue-500/5" : "text-ink-2 font-normal"
                    )}
                  >
                    <span>{mode.label}</span>
                    {importMode === mode.value && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Step 3: Map Component
// ─────────────────────────────────────────────────────────────
function StepMap({
  csvHeaders,
  csvRows,
  columnMappings,
  setColumnMappings,
  skipEmpty,
  setSkipEmpty,
  dontImportUnmapped,
  setDontImportUnmapped
}) {
  const [reqsOpen, setReqsOpen] = useState(true);

  // Calculate used mapping target values
  const usedFields = useMemo(() => {
    const s = new Set();
    Object.values(columnMappings).forEach((val) => {
      if (val) s.add(val);
    });
    return s;
  }, [columnMappings]);

  const mappedCount = Object.values(columnMappings).filter(Boolean).length;
  const unmappedCount = csvHeaders.length - mappedCount;

  const getSampleValues = (colIdx) => {
    const samples = [];
    for (let i = 0; i < Math.min(3, csvRows.length); i++) {
      const val = csvRows[i]?.[colIdx];
      if (val !== undefined && val !== null && String(val).trim().length > 0) {
        samples.push(String(val).trim());
      }
    }
    return samples;
  };

  const handleFieldChange = (colIdx, val) => {
    setColumnMappings((prev) => ({
      ...prev,
      [colIdx]: val || ""
    }));
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Mapping requirements */}
      <div className="bg-surface-1 border border-line rounded-xl p-5">
        <h2 className="text-sm font-semibold text-ink">Mapping requirements</h2>
        <p className="text-xs text-ink-3 mt-0.5">
          Make sure all required fields are mapped before continuing. You can review and adjust mappings before completing the import.
        </p>

        <div className="mt-4 border border-line rounded-xl p-4 bg-surface-2/40">
          <p className="text-xs font-semibold text-ink-2 mb-2">Fields required to</p>
          <div className="space-y-1.5 text-xs text-ink-2">
            <div className="flex items-center gap-1.5">
              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
              <span>
                <strong className="text-ink">Create contacts:</strong> First Name or Email is required.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
              <span>
                <strong className="text-ink">Update contacts:</strong> Email or Phone is used to match existing records.
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Mapped columns table */}
      <div>
        <h3 className="text-sm font-semibold text-ink mb-3">Mapped columns</h3>

        <div className="bg-surface-1 border border-line rounded-xl overflow-hidden">
          <div className="overflow-x-auto max-h-[580px] overflow-y-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[140px]">Column in file</th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">Sample values</th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[100px]">Status</th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[90px]">
                    <div className="flex items-center gap-1">
                      <span>Object</span>
                      <Info aria-hidden="true" className="w-3 h-3 text-ink-3" />
                    </div>
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[220px]">
                    <div className="flex items-center gap-1">
                      <span>Field</span>
                      <Info aria-hidden="true" className="w-3 h-3 text-ink-3" />
                    </div>
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[140px]">
                    Update empty values
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line bg-surface-1">
                {csvHeaders.map((header, idx) => {
                  const mappedField = columnMappings[idx] || "";
                  const isMapped = Boolean(mappedField);
                  const samples = getSampleValues(idx);

                  return (
                    <tr key={idx} className="hover:bg-surface-2/50 transition-colors">
                      {/* Column in file */}
                      <td className="px-4 py-3 font-semibold text-ink whitespace-nowrap">
                        {header}
                      </td>

                      {/* Sample values */}
                      <td className="px-4 py-3 text-ink-3 font-mono text-[11px]">
                        {samples.length > 0 ? (
                          <div className="space-y-0.5 leading-tight">
                            {samples.map((s, i) => (
                              <div key={i} className="truncate max-w-[180px]" title={s}>
                                {s}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-3 italic">—</span>
                        )}
                      </td>

                      {/* Status */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border",
                            isMapped
                              ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                              : "bg-surface-3 text-ink-3 border-line"
                          )}
                        >
                          <span
                            className={cn(
                              "w-1.5 h-1.5 rounded-full",
                              isMapped ? "bg-emerald-500" : "bg-ink-4"
                            )}
                          />
                          {isMapped ? "Mapped" : "Not mapped"}
                        </span>
                      </td>

                      {/* Object */}
                      <td className="px-4 py-3 text-ink-2 whitespace-nowrap">
                        Contact
                      </td>

                      {/* Field */}
                      <td className="px-4 py-3">
                        <select
                          value={mappedField}
                          onChange={(e) => handleFieldChange(idx, e.target.value)}
                          className={cn(
                            "w-full border rounded-lg px-2.5 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-blue-500 transition-colors bg-surface-1",
                            isMapped ? "border-line-2 text-ink font-medium" : "border-line text-ink-3"
                          )}
                        >
                          <option value="">Please Select</option>
                          {CONTACT_FIELDS.map((f) => (
                            <option
                              key={f.value}
                              value={f.value}
                              disabled={usedFields.has(f.value) && f.value !== mappedField}
                            >
                              {f.label} {f.required ? "*" : ""}
                            </option>
                          ))}
                        </select>
                      </td>

                      {/* Update empty values */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={skipEmpty[idx] !== false}
                            onChange={(e) =>
                              setSkipEmpty((prev) => ({
                                ...prev,
                                [idx]: e.target.checked
                              }))
                            }
                            className="h-3.5 w-3.5 cursor-pointer accent-[#2563eb]"
                          />
                          <span className="text-xs text-ink-2">Skip empty values</span>
                        </label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Default SmartList Name Generator matching GoHighLevel format: DD_MMM_YYYY_H_MM_AM/PM
// ─────────────────────────────────────────────────────────────
export function generateDefaultSmartListName() {
  const now = new Date();
  const day = now.getDate();
  const monthNames = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const month = monthNames[now.getMonth()];
  const year = now.getFullYear();
  let hours = now.getHours();
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12;
  hours = hours ? hours : 12;
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${day}_${month}_${year}_${hours}_${minutes}_${ampm}`;
}

// ─────────────────────────────────────────────────────────────
// Step 4: Verify Component matching GoHighLevel
// ─────────────────────────────────────────────────────────────
function StepVerify({
  csvHeaders,
  csvRows,
  columnMappings,
  selectedObjects,
  importMode,
  file,
  createSmartList,
  setCreateSmartList,
  smartListName,
  setSmartListName,
  addToWorkflow,
  setAddToWorkflow,
  selectedWorkflowId,
  setSelectedWorkflowId,
  addTags,
  setAddTags,
  selectedTags,
  setSelectedTags,
  workflows = [],
  availableTags = [],
  loadingWorkflows = false
}) {
  const [tagInput, setTagInput] = useState("");
  const [tagDropdownOpen, setTagDropdownOpen] = useState(false);
  const tagDropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (tagDropdownRef.current && !tagDropdownRef.current.contains(e.target)) {
        setTagDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleAddTag = (tagToAdd) => {
    const trimmed = (tagToAdd || tagInput).trim();
    if (!trimmed) return;
    if (!selectedTags.includes(trimmed)) {
      setSelectedTags([...selectedTags, trimmed]);
    }
    setTagInput("");
  };

  const handleRemoveTag = (tagToRemove) => {
    setSelectedTags(selectedTags.filter((t) => t !== tagToRemove));
  };

  const filteredTagSuggestions = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    return availableTags.filter(
      (t) => !selectedTags.includes(t) && (!q || t.toLowerCase().includes(q))
    );
  }, [availableTags, selectedTags, tagInput]);

  const getSampleValue = (colIdx) => {
    for (let i = 0; i < Math.min(5, csvRows.length); i++) {
      const val = csvRows[i]?.[colIdx];
      if (val !== undefined && val !== null && String(val).trim().length > 0) {
        return String(val).trim();
      }
    }
    return "";
  };

  const mappedFieldMap = useMemo(() => {
    const map = new Map();
    CONTACT_FIELDS.forEach((f) => map.set(f.value, f.label));
    return map;
  }, []);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Card 1: Preferences */}
      <div className="bg-surface-1 border border-line rounded-xl p-6">
        <h2 className="text-base font-semibold text-ink">Preferences</h2>
        <p className="text-xs text-ink-3 mt-0.5">
          Review your data and settings before starting the import.
        </p>

        <div className="mt-5 space-y-4">
          {/* Row 1: Create a Smartlist */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={createSmartList}
                onChange={(e) => setCreateSmartList(e.target.checked)}
                className="w-4 h-4 rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 cursor-pointer"
              />
              <span className="text-xs text-ink">
                Create a Smartlist for new contacts created by the import
              </span>
            </label>
            <div className="w-full sm:w-80">
              <input
                type="text"
                value={smartListName}
                onChange={(e) => setSmartListName(e.target.value)}
                disabled={!createSmartList}
                className={cn(
                  "w-full text-xs px-3 py-2 border rounded-lg outline-none transition-colors font-mono",
                  createSmartList
                    ? "border-line-2 bg-surface-1 text-ink focus-visible:ring-1 focus-visible:ring-blue-500 focus:border-blue-500"
                    : "border-line bg-surface-2 text-ink-3 cursor-not-allowed"
                )}
                placeholder="Smartlist Name"
              />
            </div>
          </div>

          {/* Row 2: Add imported contacts to a workflow */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={addToWorkflow}
                onChange={(e) => setAddToWorkflow(e.target.checked)}
                className="w-4 h-4 rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 cursor-pointer"
              />
              <span className="text-xs text-ink">
                Add imported contacts to a workflow
              </span>
            </label>
            <div className="w-full sm:w-80">
              <select
                value={selectedWorkflowId}
                onChange={(e) => setSelectedWorkflowId(e.target.value)}
                disabled={!addToWorkflow}
                className={cn(
                  "w-full text-xs px-3 py-2 border rounded-lg outline-none transition-colors cursor-pointer",
                  addToWorkflow
                    ? "border-line-2 bg-surface-1 text-ink focus-visible:ring-1 focus-visible:ring-blue-500 focus:border-blue-500"
                    : "border-line bg-surface-2 text-ink-3 cursor-not-allowed"
                )}
              >
                <option value="">Please select workflow</option>
                {workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name || "Untitled Workflow"}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Row 3: Add tags to imported contacts */}
          <div className="flex flex-col sm:flex-row sm:items-start sm:items-center justify-between gap-3">
            <label className="flex items-center gap-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={addTags}
                onChange={(e) => setAddTags(e.target.checked)}
                className="w-4 h-4 rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 cursor-pointer"
              />
              <span className="text-xs text-ink">
                Add tags to imported contacts
              </span>
            </label>
            <div className="w-full sm:w-80 relative" ref={tagDropdownRef}>
              <div
                onClick={() => addTags && setTagDropdownOpen(true)}
                className={cn(
                  "w-full min-h-[38px] border rounded-lg px-2.5 py-1.5 flex flex-wrap items-center gap-1.5 transition-colors cursor-pointer",
                  addTags
                    ? "border-line-2 bg-surface-1 focus-within:ring-1 focus-within:ring-blue-500"
                    : "border-line bg-surface-2 opacity-60 cursor-not-allowed"
                )}
              >
                {selectedTags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-300 border border-blue-500/30 text-xs font-medium"
                  >
                    {t}
                    <button aria-label="Remove tag"
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveTag(t);
                      }}
                      className="text-blue-500 hover:text-blue-300 cursor-pointer"
                    >
                      <X aria-hidden="true" className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  disabled={!addTags}
                  value={tagInput}
                  onChange={(e) => {
                    setTagInput(e.target.value);
                    if (!tagDropdownOpen) setTagDropdownOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      handleAddTag();
                    } else if (e.key === "Backspace" && !tagInput && selectedTags.length > 0) {
                      handleRemoveTag(selectedTags[selectedTags.length - 1]);
                    }
                  }}
                  placeholder={selectedTags.length === 0 ? "Select tags" : "Add tag…"}
                  className="flex-1 min-w-[80px] bg-transparent text-xs text-ink outline-none placeholder:text-ink-4"
                />
                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 shrink-0 ml-auto" />
              </div>

              {/* Tag suggestions dropdown */}
              {addTags && tagDropdownOpen && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-surface-1 border border-line rounded-lg shadow-lg z-30 max-h-48 overflow-y-auto py-1">
                  {tagInput.trim() && !selectedTags.includes(tagInput.trim()) && (
                    <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                      onClick={() => handleAddTag(tagInput.trim())}
                      className="px-3 py-1.5 text-xs text-blue-400 hover:bg-blue-500/10 cursor-pointer font-medium flex items-center justify-between"
                    >
                      <span>Create "{tagInput.trim()}"</span>
                      <span className="text-[11px] text-ink-3">Press Enter</span>
                    </div>
                  )}
                  {filteredTagSuggestions.length > 0 ? (
                    filteredTagSuggestions.map((tag) => (
                      <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                        key={tag}
                        onClick={() => handleAddTag(tag)}
                        className="px-3 py-1.5 text-xs text-ink-2 hover:bg-surface-2 cursor-pointer flex items-center justify-between"
                      >
                        <span>{tag}</span>
                      </div>
                    ))
                  ) : !tagInput.trim() ? (
                    <div className="px-3 py-2 text-xs text-ink-3 italic">
                      Type a tag name and press Enter to add
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Card 2: Review import */}
      <div className="bg-surface-1 border border-line rounded-xl p-6 space-y-6">
        <h2 className="text-base font-semibold text-ink">Review import</h2>

        {/* File Subsection */}
        <div>
          <h3 className="text-xs font-semibold text-ink-2 mb-2">File</h3>
          <div className="border border-line rounded-xl p-3 bg-surface-1 flex items-center gap-3 max-w-sm">
            <div className="w-8 h-8 rounded-lg bg-surface-3 flex items-center justify-center text-ink-3 shrink-0">
              <FileText aria-hidden="true" className="w-4 h-4 stroke-[1.75]" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-ink truncate">
                {file?.name || "contacts-all.csv"}
              </p>
              <p className="text-[11px] text-ink-3 mt-0.5">
                {file ? (file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(0)} KB`) : "2 KB"} • uploaded
              </p>
            </div>
          </div>
        </div>

        {/* Mapping Subsection */}
        <div>
          <h3 className="text-xs font-semibold text-ink-2 mb-2">Mapping</h3>
          <div className="border border-line rounded-xl overflow-hidden">
            <div className="overflow-x-auto max-h-[550px] overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line sticky top-0 z-10">
                  <tr>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">Column in file</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">Sample values</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[120px]">Status</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[120px]">Object</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">Field</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line bg-surface-1">
                  {csvHeaders.map((header, idx) => {
                    const mappedKey = columnMappings[idx];
                    const isMapped = Boolean(mappedKey);
                    const sample = getSampleValue(idx);
                    const fieldLabel = mappedKey ? (mappedFieldMap.get(mappedKey) || mappedKey) : "";

                    return (
                      <tr key={idx} className="hover:bg-surface-2/50 transition-colors">
                        <td className="px-4 py-3 font-semibold text-ink whitespace-nowrap">
                          {header}
                        </td>
                        <td className="px-4 py-3 text-ink-3 whitespace-nowrap truncate max-w-[200px]" title={sample}>
                          {sample || <span className="text-ink-3 italic">—</span>}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {isMapped ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                              <Check aria-hidden="true" className="w-3 h-3 text-emerald-400 stroke-[3]" />
                              Mapped
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-surface-3 text-ink-3 border border-line">
                              Don't import
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-ink-2 whitespace-nowrap">
                          Contact
                        </td>
                        <td className="px-4 py-3 font-medium text-ink whitespace-nowrap">
                          {fieldLabel || <span className="text-ink-3 italic">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Master ImportWizard Main Page Component
// ─────────────────────────────────────────────────────────────
/**
 * variant "page": it is a routed page, so it fills the layout's content area in normal flow (sidebar stays visible).
 * variant "overlay" (default): opened on top of another page; it covers only the content area, never the sidebar.
 */
function WizardShell({ variant, children }) {
  const cls = "flex flex-col bg-canvas overflow-hidden";
  if (variant === "page") return <div className={cn("h-full min-h-0", cls)}>{children}</div>;
  return <ContentAreaOverlay className={cn("z-50", cls)}>{children}</ContentAreaOverlay>;
}

export default function ImportWizard({ onClose, onComplete, accountId, onViewBulkActions, variant = "overlay" }) {
  const [currentStep, setCurrentStep] = useState(1);

  // Step 1: Selected objects (Contacts selected by default)
  const [selectedObjects, setSelectedObjects] = useState(["contacts"]);

  // Step 2: Upload file & mode
  const [file, setFile] = useState(null);
  const [importMode, setImportMode] = useState("create_update"); // Default: Create and update contacts

  // Step 3: Headers, rows & mappings
  const [csvHeaders, setCsvHeaders] = useState([]);
  const [csvRows, setCsvRows] = useState([]);
  const [columnMappings, setColumnMappings] = useState({});
  const [skipEmpty, setSkipEmpty] = useState({});
  const [dontImportUnmapped, setDontImportUnmapped] = useState(true);

  // Step 4: Preferences & Consent
  const [createSmartList, setCreateSmartList] = useState(false);
  const [smartListName, setSmartListName] = useState(() => generateDefaultSmartListName());
  const [addToWorkflow, setAddToWorkflow] = useState(false);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [addTags, setAddTags] = useState(false);
  const [selectedTags, setSelectedTags] = useState([]);
  const [consentAgreed, setConsentAgreed] = useState(false);

  // Dynamic data for Step 4
  const [workflows, setWorkflows] = useState([]);
  const [availableTags, setAvailableTags] = useState([]);
  const [loadingWorkflows, setLoadingWorkflows] = useState(false);

  // Load workflows and available contact tags for this account
  useEffect(() => {
    if (!accountId) return;
    setLoadingWorkflows(true);
    getDocs(query(collection(db, "Automation"), where("sub_account_id", "==", accountId)))
      .then((snap) => {
        setWorkflows(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      })
      .catch((err) => console.warn("Could not load automations for import:", err))
      .finally(() => setLoadingWorkflows(false));

    getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", accountId)))
      .then((snap) => {
        const tagSet = new Set();
        snap.docs.forEach((d) => {
          const tArr = d.data()?.tags;
          if (Array.isArray(tArr)) {
            tArr.forEach((t) => {
              if (t && typeof t === "string") tagSet.add(t.trim());
            });
          }
        });
        setAvailableTags(Array.from(tagSet).sort());
      })
      .catch((err) => console.warn("Could not load contact tags for import:", err));
  }, [accountId]);

  // Handle parsed CSV text
  const handleFileParsed = useCallback((text, fileName) => {
    const parsed = parseRFC4180Csv(text);
    if (!parsed || parsed.length < 2) {
      toast.error("CSV file appears to be empty or missing data rows");
      return;
    }

    const headers = parsed[0];
    const dataRows = parsed.slice(1);

    setCsvHeaders(headers);
    setCsvRows(dataRows);

    // Auto-map columns using normalizeHeaderKey
    const autoMappings = {};
    const autoSkip = {};
    const usedFields = new Set();

    headers.forEach((header, idx) => {
      const canonical = normalizeHeaderKey(header);
      if (FIELD_VALUE_SET.has(canonical) && !usedFields.has(canonical)) {
        autoMappings[idx] = canonical;
        usedFields.add(canonical);
        autoSkip[idx] = true;
      } else {
        autoSkip[idx] = true;
      }
    });

    setColumnMappings(autoMappings);
    setSkipEmpty(autoSkip);
  }, []);

  // Validation
  const canProceed = useMemo(() => {
    switch (currentStep) {
      case 1:
        return selectedObjects.length > 0;
      case 2:
        return Boolean(file && csvRows.length > 0);
      case 3: {
        const mappedVals = new Set(Object.values(columnMappings).filter(Boolean));
        return mappedVals.has("first_name") || mappedVals.has("email");
      }
      case 4:
        return consentAgreed;
      default:
        return false;
    }
  }, [currentStep, selectedObjects, file, csvRows, columnMappings, consentAgreed]);

  // Construct contacts payload according to mapped fields. Each record carries `_row` (its line in the file; the header
  // is line 1) so the import can say which rows failed; rows with nothing mapped are returned as `invalid`.
  const buildRecords = useCallback(() => {
    const records = [];
    const invalid = [];
    const now = new Date().toISOString();

    for (const [rowIndex, row] of csvRows.entries()) {
      const contact = {
        status: "lead",
        source: "import",
        created_source: "import",
        created_by_name: "CSV import",
        created_by_id: null,
        import_file: file?.name || "contacts-import.csv",
        tags: [],
        created_date: now,
        updated_at: now
      };
      if (accountId) contact.sub_account_id = accountId;

      let hasValidIdentity = false;

      Object.entries(columnMappings).forEach(([colIdxStr, fieldKey]) => {
        if (!fieldKey) return;
        const colIdx = Number(colIdxStr);
        const cellVal = (row[colIdx] || "").trim();

        if (!cellVal && skipEmpty[colIdx] !== false) {
          return;
        }

        if (fieldKey === "tags") {
          const splitTags = cellVal.split(/[,;|]/).map((t) => t.trim()).filter(Boolean);
          contact.tags = Array.from(new Set([...(contact.tags || []), ...splitTags]));
        } else {
          contact[fieldKey] = cellVal;
        }

        if (cellVal) hasValidIdentity = true;
      });

      // Always guarantee import provenance
      contact.created_source = "import";
      contact.created_by_name = "CSV import";
      contact.created_by_id = null;
      if (!contact.import_file) {
        contact.import_file = file?.name || "contacts-import.csv";
      }

      if (hasValidIdentity) {
        contact._row = rowIndex + 2;
        records.push(contact);
      } else if (row.some((cell) => String(cell || "").trim())) {
        invalid.push({ row: rowIndex + 2, label: "", reason: "None of the mapped columns has a value in this row" });
      }
    }
    return { records, invalid };
  }, [csvRows, columnMappings, skipEmpty, accountId, file]);

  // Execute import into Firestore
  // Execute import in the background so user is never blocked
  const executeImport = () => {
    const { records: contactsToImport, invalid: invalidRows } = buildRecords();
    if (contactsToImport.length === 0) {
      toast.error("No valid records found to import");
      return;
    }

    runBackgroundImport({
      contactsToImport,
      invalidRows,
      accountId,
      file,
      fileName: file?.name,
      importMode,
      createSmartList,
      smartListName,
      addToWorkflow,
      selectedWorkflowId,
      addTags,
      selectedTags,
      selectedObjects,
      onComplete
    });

    onClose?.();
  };

  const handleNext = () => {
    if (currentStep === 4) {
      executeImport();
    } else {
      setCurrentStep((s) => Math.min(s + 1, 4));
    }
  };

  const handleBack = () => {
    setCurrentStep((s) => Math.max(s - 1, 1));
  };

  const unmappedCount = csvHeaders.length - Object.values(columnMappings).filter(Boolean).length;

  return (
    <WizardShell variant={variant}>
      {/* Top Header */}
      <div className="flex-shrink-0 border-b border-line px-6 pb-4 pt-6 lg:px-8">
        <div className="mx-auto flex max-w-5xl items-end justify-between gap-6">
          <div className="min-w-0">
            <p className="eyebrow mb-1.5">Contacts</p>
            <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">Import Data</h1>
            <p className="mt-1 text-[13px] leading-5 text-ink-3">
              Bring in contacts, opportunities and companies from a CSV file.
            </p>
          </div>
          <button aria-label="Close import"
            type="button"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center rounded-lg text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Stepper */}
      <div className="flex-shrink-0 border-b border-line">
        <Stepper currentStep={currentStep} />
      </div>

      {/* Main Body */}
      <div className="flex-1 overflow-y-auto px-6 py-6 lg:px-8">
        {currentStep === 1 && (
          <StepStart
            selectedObjects={selectedObjects}
            setSelectedObjects={setSelectedObjects}
            onViewBulkActions={() => {
              onClose?.();
              onViewBulkActions?.();
            }}
          />
        )}

        {currentStep === 2 && (
          <StepUpload
            file={file}
            setFile={setFile}
            importMode={importMode}
            setImportMode={setImportMode}
            onFileParsed={handleFileParsed}
          />
        )}

        {currentStep === 3 && (
          <StepMap
            csvHeaders={csvHeaders}
            csvRows={csvRows}
            columnMappings={columnMappings}
            setColumnMappings={setColumnMappings}
            skipEmpty={skipEmpty}
            setSkipEmpty={setSkipEmpty}
            dontImportUnmapped={dontImportUnmapped}
            setDontImportUnmapped={setDontImportUnmapped}
          />
        )}

        {currentStep === 4 && (
          <StepVerify
            csvHeaders={csvHeaders}
            csvRows={csvRows}
            columnMappings={columnMappings}
            selectedObjects={selectedObjects}
            importMode={importMode}
            file={file}
            createSmartList={createSmartList}
            setCreateSmartList={setCreateSmartList}
            smartListName={smartListName}
            setSmartListName={setSmartListName}
            addToWorkflow={addToWorkflow}
            setAddToWorkflow={setAddToWorkflow}
            selectedWorkflowId={selectedWorkflowId}
            setSelectedWorkflowId={setSelectedWorkflowId}
            addTags={addTags}
            setAddTags={setAddTags}
            selectedTags={selectedTags}
            setSelectedTags={setSelectedTags}
            workflows={workflows}
            availableTags={availableTags}
            loadingWorkflows={loadingWorkflows}
          />
        )}
      </div>

      {/* Footer Navigation Bar */}
      <div className="flex flex-shrink-0 items-center justify-between gap-4 border-t border-line px-6 py-3 lg:px-8">
        <div>
          <Button type="button" variant="outline" size="sm" onClick={currentStep === 1 ? onClose : handleBack}>
            Back
          </Button>
        </div>

        <div className="flex items-center gap-4">
          {/* Step 3 special checkbox: Don't import data in X unmapped columns */}
          {currentStep === 3 && unmappedCount > 0 && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dontImportUnmapped}
                onChange={(e) => setDontImportUnmapped(e.target.checked)}
                className="rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
              />
              <span className="text-[12.5px] text-ink-2">
                Don't import data in {unmappedCount} unmapped column{unmappedCount !== 1 ? "s" : ""}
              </span>
            </label>
          )}

          {/* Step 4 Consent Checkbox */}
          {currentStep === 4 && (
            <label className="flex items-center gap-2.5 cursor-pointer select-none max-w-xl text-left">
              <input
                type="checkbox"
                checked={consentAgreed}
                onChange={(e) => setConsentAgreed(e.target.checked)}
                className="h-4 w-4 shrink-0 cursor-pointer accent-[#2563eb]"
              />
              <span className="text-[12px] leading-4 text-ink-2">
                I confirm everyone in this file agreed to hear from us, we contacted them within the past year, and the list is not from a third party.
              </span>
            </label>
          )}

          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>

          <Button type="button" size="sm" disabled={!canProceed} onClick={handleNext}>
            {currentStep === 4 ? "Start Import" : "Continue"}
          </Button>
        </div>
      </div>
    </WizardShell>
  );
}
