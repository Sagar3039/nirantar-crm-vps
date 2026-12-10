import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import {
  UploadCloud, Users, Sparkles, Building2, Check, ChevronRight,
  ChevronDown, FileText, Trash2, X, Info, ExternalLink, RefreshCw
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import ContentAreaOverlay from "@/components/ContentAreaOverlay";
import FieldPicker from "@/components/import/FieldPicker";
import HubSpotImport from "@/components/import/HubSpotImport";
import { toast } from "sonner";
import {
  parseCsvFile,
  downloadCsvFile
} from "@/utils/csvHelper";
import {
  contactImportFields, autoMapContactColumns, buildContactImportRecordsAsync, mappedCustomFields, ambiguousDateColumns, shortDateSample
} from "@/lib/contactImportModel";
import { accountDialCode } from "@/lib/accountPhoneCountry";
import { tagCounts, tagPreviewText } from "@/lib/tagNames";
import { scopedList } from "@/lib/accountDocs";
import { runBackgroundImport } from "@/lib/backgroundImport";
import { loadAccountContacts } from "@/lib/contactsData";
import TagSuggestInput from "@/components/common/TagSuggestInput";
import useAccountTags from "@/hooks/useAccountTags";
import { addTagsCaseInsensitive } from "@/utils/validation";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import { Trans, useTranslation } from "@/i18n/react";
import i18n from "@/i18n";
import { formatNumber } from "@/i18n/format";

const rowsText = (n) => i18n.t("contacts:import.wizard.rows", { count: Number(n || 0), formatted: formatNumber(Number(n || 0)) });

// Sample CSV for download
const SAMPLE_CSV = `First Name,Last Name,Email,Phone,Business Name,Job Title,Status,Contact Source,Tags,Street Address,City,State,Postal Code,Country,Website
John,Doe,john.doe@example.com,+15551234567,Acme Inc,CEO,lead,Website,"vip, lead",123 Main St,Austin,TX,78701,United States,https://acme.com
Jane,Smith,jane.smith@example.com,+15559876543,TechCorp,VP Operations,customer,Referral,"customer",456 Market St,San Francisco,CA,94105,United States,https://techcorp.io
Alex,Taylor,alex.t@example.com,+15554567890,Apex Logistics,Director,prospect,LinkedIn,"partner",789 Elm St,Chicago,IL,60601,United States,https://apexlog.com`;

// ─────────────────────────────────────────────────────────────
// Fields a column can go to: the standard contact fields plus this sub-account's Contact custom fields
// (src/lib/contactImportModel.js). Custom values are saved in contact.custom_fields[<CustomField id>], where the
// contact page, smart lists, merge tags and exports read them. Opportunity / Business fields are never offered.
// ─────────────────────────────────────────────────────────────

/** Settings > Custom Fields (Contact tab) of the sub-account: create a field there, then "Refresh fields". */
const customFieldsUrl = (accountId) => `/account/${encodeURIComponent(accountId)}/settings-account?tab=custom-fields`;

/** Steps of the wizard; labels are contacts:import.wizard.steps.<key>.label / .desc */
const STEPS = [
  { id: 1, key: "start" },
  { id: 2, key: "upload" },
  { id: 3, key: "map" },
  { id: 4, key: "verify" }
];

const IMPORT_OBJECTS = [
  {
    id: "contacts",
    icon: Users,
    enabled: true
  },
  {
    id: "opportunities",
    icon: Sparkles,
    enabled: false,
    badge: true
  },
  {
    id: "companies",
    icon: Building2,
    enabled: false,
    badge: true
  }
];

/** The duplicate rule (email first, then phone) as it applies to each mode, in one line under the mode picker:
 * contacts:import.wizard.duplicate_rule.<mode>. */
const DUPLICATE_RULE = {
  create_update: "import.wizard.duplicate_rule.create_update",
  update: "import.wizard.duplicate_rule.update",
  create: "import.wizard.duplicate_rule.create",
};

/** Import modes (saved value) -> contacts:import.wizard.modes.<value> */
const IMPORT_MODES = [
  { value: "create" },
  { value: "create_update" },
  { value: "update" }
];

// ─────────────────────────────────────────────────────────────
// Stepper Header Component
// ─────────────────────────────────────────────────────────────
function Stepper({ currentStep }) {
  const { t } = useTranslation("contacts");
  return (
    <ol className="mx-auto flex w-full max-w-5xl items-center gap-2 px-6 py-3 lg:px-8" aria-label={t("import.progress_label")}>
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
              <span className={cn("block truncate text-[13px] font-medium", isCurrent || isCompleted ? "text-ink" : "text-ink-3")}>{t(`import.wizard.steps.${step.key}.label`)}</span>
              <span className="block truncate text-[12px] text-ink-3">{t(`import.wizard.steps.${step.key}.desc`)}</span>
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
function StepStart({ selectedObjects, setSelectedObjects, onViewBulkActions, onHubSpot }) {
  const { t } = useTranslation("contacts");
  const toggleObject = (id) => {
    const obj = IMPORT_OBJECTS.find((o) => o.id === id);
    if (!obj || obj.enabled === false) return;
    setSelectedObjects((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Select objects card */}
      <div className="bg-surface-1 border border-line rounded-xl p-6">
        <h2 className="text-[14px] font-semibold text-ink">{t("import.wizard.start.title")}</h2>
        <p className="mb-4 mt-0.5 text-[12.5px] text-ink-3">{t("import.wizard.start.subtitle")}</p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {IMPORT_OBJECTS.map((obj) => {
            const isSelected = selectedObjects.includes(obj.id);
            const isClickable = obj.enabled !== false;
            const Icon = obj.icon;

            return (
              <div role="checkbox" aria-checked={isSelected} aria-disabled={!isClickable} tabIndex={isClickable ? 0 : -1} onKeyDown={(e) => { if (e.target !== e.currentTarget || !isClickable) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                key={obj.id}
                onClick={() => toggleObject(obj.id)}
                className={cn(
                  "flex min-h-[104px] select-none flex-col justify-between rounded-xl border p-4 transition-colors",
                  !isClickable && "cursor-not-allowed opacity-60 border-line bg-surface-2/40",
                  isClickable && isSelected && "cursor-pointer border-primary/50 bg-primary/[0.06]",
                  isClickable && !isSelected && "cursor-pointer border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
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
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-ink leading-tight">
                          {t(`import.wizard.objects.${obj.id}.label`)}
                        </h3>
                        {obj.badge && (
                          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10.5px] font-medium text-ink-3">
                            {t(`import.wizard.objects.${obj.id}.badge`)}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-3 mt-1 leading-snug">
                        {t(`import.wizard.objects.${obj.id}.desc`)}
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

      {/* HubSpot card */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface-1 p-6">
        <div>
          <h2 className="text-sm font-semibold text-ink">{t("hubspot.title")}</h2>
          <p className="mt-1 text-xs text-ink-2">{t("hubspot.description")}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onHubSpot}>{t("hubspot.title")}</Button>
      </div>

      {/* Previous imports card */}
      <div className="bg-surface-1 border border-line rounded-xl p-6">
        <h2 className="text-sm font-semibold text-ink mb-2">{t("import.wizard.start.previous_title")}</h2>
        <p className="text-xs text-ink-2">
          {t("import.wizard.start.previous_body")}
        </p>
        <button
          type="button"
          onClick={onViewBulkActions}
          className="mt-2 text-xs font-medium text-blue-400 hover:underline cursor-pointer"
        >
          {t("import.wizard.start.view_bulk_actions")}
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
  rowCount,
  reading,
  importMode,
  setImportMode,
  onFileChosen,
  onFileRemoved
}) {
  const { t } = useTranslation("contacts");
  const fileInputRef = useRef(null);
  const [dragActive, setDragActive] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      onFileChosen(e.dataTransfer.files[0]);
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
    toast.success(t("import.wizard.upload.sample_downloaded"));
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="bg-surface-1 border border-line rounded-xl p-8">
        <div className="mb-6">
          <h2 className="text-base font-semibold text-ink">{t("import.wizard.upload.title")}</h2>
          <p className="text-xs text-ink-3 mt-1">
            {t("import.wizard.upload.before")}{" "}
            <button
              type="button"
              onClick={downloadSample}
              className="text-blue-400 hover:underline font-medium cursor-pointer"
            >
              {t("import.wizard.upload.download_sample")}
            </button>{" "}
            {t("import.wizard.upload.or")}{" "}
            <span className="text-blue-400 hover:underline font-medium cursor-pointer">
              {t("import.wizard.upload.learn_more")}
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
            if (e.target.files?.[0]) onFileChosen(e.target.files[0]);
            e.target.value = ""; // choosing the same file again reads it again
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
              {t("import.wizard.upload.drop_hint")}
            </p>
            <p className="text-[11px] text-ink-3 mt-1">
              {t("import.wizard.upload.max_size")}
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
                <p className="text-[11px] text-ink-3 tabular-nums" role="status">
                  {reading
                    ? t("import.wizard.upload.reading", { percent: reading.percent, rows: rowsText(reading.rows) })
                    : `${t("import.wizard.upload.file_size", { kb: (file.size / 1024).toFixed(1) })}${rowCount ? ` • ${rowsText(rowCount)}` : ""}`}
                </p>
              </div>
            </div>
            <button aria-label={t("import.wizard.upload.remove_file")}
              type="button"
              onClick={onFileRemoved}
              className="p-1.5 text-ink-3 hover:text-red-500 hover:bg-surface-1 rounded-lg transition-colors cursor-pointer"
              title={t("import.wizard.upload.remove_file")}
            >
              <Trash2 aria-hidden="true" className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Import Mode Dropdown */}
        <div className="mt-8 max-w-xl">
          <label className="block text-xs font-semibold text-ink-2 mb-2">
            {t("import.wizard.upload.mode_label")}
          </label>
          <div className="relative">
            <button
              type="button"
              aria-expanded={dropdownOpen}
              onClick={() => setDropdownOpen(!dropdownOpen)}
              onKeyDown={(e) => { if (e.key === "Escape" && dropdownOpen) { e.preventDefault(); setDropdownOpen(false); } }}
              className="w-full flex items-center justify-between border border-blue-400/80 ring-2 ring-blue-500/10 rounded-lg px-3.5 py-2.5 bg-surface-1 text-xs text-ink font-medium text-left cursor-pointer"
            >
              <span>{IMPORT_MODES.some((m) => m.value === importMode) ? t(`import.wizard.modes.${importMode}`) : null}</span>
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
                    <span>{t(`import.wizard.modes.${mode.value}`)}</span>
                    {importMode === mode.value && <Check aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />}
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* The duplicate rule (server/src/lib/contactMatch.js), in one line. */}
          <p data-duplicate-rule="" className="mt-2 text-[11.5px] text-ink-3">
            {t(DUPLICATE_RULE[importMode] || DUPLICATE_RULE.create_update)}
          </p>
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
  fields,
  accountId,
  onRefreshFields,
  refreshingFields,
  customFieldCount,
  dateOrder,
  setDateOrder,
  tagColumns = {},
  setTagColumns = () => {},
  knownTags = []
}) {
  const { t } = useTranslation("contacts");
  // Field -> the column that uses it (a field takes one column; the others show it as used).
  const usedBy = useMemo(() => {
    const m = new Map();
    Object.entries(columnMappings).forEach(([idx, val]) => {
      if (val && !m.has(val)) m.set(val, csvHeaders[Number(idx)] || t("import.wizard.map.column_n", { n: Number(idx) + 1 }));
    });
    return m;
  }, [columnMappings, csvHeaders, t]);

  // Short dates that read either way (03/04/1990) in a mapped date column: ask which way round they are.
  const ambiguousCols = useMemo(() => ambiguousDateColumns(csvRows, columnMappings, fields), [csvRows, columnMappings, fields]);
  const ambiguousSample = useMemo(() => shortDateSample(csvRows, ambiguousCols), [ambiguousCols, csvRows]);

  const pickerFooter = (
    <div className="flex items-center justify-between gap-2 text-[11.5px]">
      {accountId ? (
        <a href={customFieldsUrl(accountId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-blue-400 hover:underline">
          <ExternalLink aria-hidden="true" className="h-3 w-3" /> {t("import.wizard.map.create_custom_field")}
        </a>
      ) : <span />}
      <button type="button" onClick={onRefreshFields} disabled={refreshingFields} className="inline-flex items-center gap-1 text-ink-3 hover:text-ink disabled:opacity-50">
        <RefreshCw aria-hidden="true" className={cn("h-3 w-3", refreshingFields && "animate-spin")} /> {t("import.wizard.map.refresh_fields")}
      </button>
    </div>
  );

  // The tags each column would give: a column mapped to Tags (its cells split on commas) and a column with "Also add
  // value as a tag" on. Counted over the whole file, spelled as the sub-account's tag list spells them.
  const tagPreviews = useMemo(() => {
    const out = {};
    csvHeaders.forEach((_, i) => {
      const tc = tagColumns[i];
      const asTags = columnMappings[i] === "tags";
      if (!asTags && !tc?.on) return;
      const cells = csvRows.map((r) => r?.[i]);
      if (asTags) out[`f${i}`] = tagCounts(cells, { split: true }, knownTags);
      if (tc?.on) out[`t${i}`] = tagCounts(cells, { prefix: tc.prefix || "", split: tc.split === true }, knownTags);
    });
    return out;
  }, [csvHeaders, csvRows, columnMappings, tagColumns, knownTags]);
  const setTagOption = (idx, patch) => setTagColumns((prev) => ({ ...prev, [idx]: { on: false, prefix: "", split: false, ...(prev[idx] || {}), ...patch } }));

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
        <h2 className="text-sm font-semibold text-ink">{t("import.wizard.map.requirements_title")}</h2>
        <p className="text-xs text-ink-3 mt-0.5">
          {t("import.wizard.map.requirements_body")}
        </p>

        <div className="mt-4 border border-line rounded-xl p-4 bg-surface-2/40">
          <p className="text-xs font-semibold text-ink-2 mb-2">{t("import.wizard.map.required_to")}</p>
          <div className="space-y-1.5 text-xs text-ink-2">
            <div className="flex items-center gap-1.5">
              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
              <span>
                <Trans t={t} i18nKey="import.wizard.map.required_create" components={{ b: <strong className="text-ink" /> }} />
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
              <span>
                <Trans t={t} i18nKey="import.wizard.map.required_update" components={{ b: <strong className="text-ink" /> }} />
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
              <span>
                <Trans t={t} i18nKey="import.wizard.map.custom_fields_exist" count={customFieldCount} values={{ count: customFieldCount }} components={{ b: <strong className="text-ink" /> }} />
                {accountId && (
                  <>
                    {" "}
                    <a href={customFieldsUrl(accountId)} target="_blank" rel="noreferrer" className="font-medium text-blue-400 hover:underline">{t("import.wizard.map.create_link")}</a>
                    {t("import.wizard.map.then")}
                    <button type="button" onClick={onRefreshFields} disabled={refreshingFields} className="font-medium text-blue-400 hover:underline disabled:opacity-50">{t("import.wizard.map.refresh_fields_lower")}</button>{t("import.wizard.map.period")}
                  </>
                )}
              </span>
            </div>
          </div>
        </div>

        {ambiguousCols.length > 0 && (
          <div className="mt-4 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <label htmlFor="import-date-order" className="text-xs font-semibold text-ink-2">
              {t("import.wizard.map.dates_like", { sample: ambiguousSample })}
            </label>
            <select
              id="import-date-order"
              value={dateOrder === "mdy" ? "mdy" : "dmy"}
              onChange={(e) => setDateOrder(e.target.value)}
              className="rounded-lg border border-line-2 bg-surface-1 px-2.5 py-1.5 text-xs text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
            >
              <option value="dmy">{t("import.wizard.map.day_first")}</option>
              <option value="mdy">{t("import.wizard.map.month_first")}</option>
            </select>
          </div>
        )}
      </div>

      {/* Mapped columns table */}
      <div>
        <h3 className="text-sm font-semibold text-ink mb-3">{t("import.wizard.map.mapped_columns")}</h3>

        <div className="bg-surface-1 border border-line rounded-xl overflow-hidden">
          <div className="overflow-x-auto max-h-[580px] overflow-y-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line sticky top-0 z-10">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[140px]">{t("import.wizard.map.col_column")}</th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">{t("import.wizard.map.col_samples")}</th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[100px]">{t("import.wizard.map.col_status")}</th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[90px]">
                    <div className="flex items-center gap-1">
                      <span>{t("import.wizard.map.col_object")}</span>
                      <Info aria-hidden="true" className="w-3 h-3 text-ink-3" />
                    </div>
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[220px]">
                    <div className="flex items-center gap-1">
                      <span>{t("import.wizard.map.col_field")}</span>
                      <Info aria-hidden="true" className="w-3 h-3 text-ink-3" />
                    </div>
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[140px]">
                    {t("import.wizard.map.col_update_empty")}
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap min-w-[220px]">
                    {t("import.wizard.map.col_add_tag")}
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
                          {isMapped ? t("import.wizard.map.mapped") : t("import.wizard.map.not_mapped")}
                        </span>
                      </td>

                      {/* Object */}
                      <td className="px-4 py-3 text-ink-2 whitespace-nowrap">
                        {t("import.wizard.map.object_contact")}
                      </td>

                      {/* Field */}
                      <td className="px-4 py-3">
                        <FieldPicker
                          ariaLabel={t("import.wizard.map.field_for_column", { header })}
                          value={mappedField}
                          onChange={(val) => handleFieldChange(idx, val)}
                          fields={fields}
                          usedBy={usedBy}
                          footer={pickerFooter}
                        />
                        {tagPreviews[`f${idx}`] && (
                          <p className="mt-1 max-w-[260px] text-[11px] leading-snug text-ink-3" data-testid={`tags-field-preview-${idx}`}>
                            {t("import.wizard.map.tags_field_note")} {tagPreviewText(tagPreviews[`f${idx}`])}
                          </p>
                        )}
                      </td>

                      {/* Update empty values */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        <label className="flex items-center gap-2 cursor-pointer select-none" title={t("import.wizard.map.update_empty_hint")}>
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
                          <span className="text-xs text-ink-2">{t("import.wizard.map.dont_update_empty")}</span>
                        </label>
                      </td>

                      {/* Also add value as a tag (any column, mapped or not) */}
                      <td className="px-4 py-3 align-top">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={tagColumns[idx]?.on === true}
                            onChange={(e) => setTagOption(idx, { on: e.target.checked })}
                            aria-label={t("import.wizard.map.also_tag_aria", { header })}
                            className="h-3.5 w-3.5 cursor-pointer accent-[#2563eb]"
                          />
                          <span className="text-xs text-ink-2 whitespace-nowrap">{t("import.wizard.map.also_tag")}</span>
                        </label>
                        {tagColumns[idx]?.on && (
                          <div className="mt-2 space-y-1.5">
                            <input
                              type="text"
                              value={tagColumns[idx]?.prefix || ""}
                              onChange={(e) => setTagOption(idx, { prefix: e.target.value })}
                              placeholder={t("import.wizard.map.prefix_placeholder", { header })}
                              aria-label={t("import.wizard.map.prefix_aria", { header })}
                              maxLength={60}
                              className="w-full rounded-md border border-line-2 bg-surface-1 px-2 py-1 text-[11.5px] text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                            />
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={tagColumns[idx]?.split === true}
                                onChange={(e) => setTagOption(idx, { split: e.target.checked })}
                                aria-label={t("import.wizard.map.split_aria", { header })}
                                className="h-3.5 w-3.5 cursor-pointer accent-[#2563eb]"
                              />
                              <span className="text-[11.5px] text-ink-2">{t("import.wizard.map.split")}</span>
                            </label>
                            <p className="max-w-[240px] text-[11px] leading-snug text-ink-3" data-testid={`tag-column-preview-${idx}`}>
                              {tagPreviewText(tagPreviews[`t${idx}`])}
                            </p>
                          </div>
                        )}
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
  loadingWorkflows = false,
  fields = []
}) {
  const { t } = useTranslation("contacts");
  const [tagInput, setTagInput] = useState("");
  const tagInputRef = useRef(null);

  // Enter / comma / a picked suggestion (TagSuggestInput gives the existing spelling): "Lead" and "lead " are one tag.
  const handleAddTag = (text) => {
    setSelectedTags(addTagsCaseInsensitive(text, selectedTags));
    setTagInput("");
  };

  const handleRemoveTag = (tagToRemove) => {
    setSelectedTags(selectedTags.filter((tag) => tag !== tagToRemove));
  };

  const getSampleValue = (colIdx) => {
    for (let i = 0; i < Math.min(5, csvRows.length); i++) {
      const val = csvRows[i]?.[colIdx];
      if (val !== undefined && val !== null && String(val).trim().length > 0) {
        return String(val).trim();
      }
    }
    return "";
  };

  const fieldByKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  const customMapped = useMemo(() => mappedCustomFields(columnMappings, fields), [columnMappings, fields]);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Card 1: Preferences */}
      <div className="bg-surface-1 border border-line rounded-xl p-6">
        <h2 className="text-base font-semibold text-ink">{t("import.wizard.verify.preferences")}</h2>
        <p className="text-xs text-ink-3 mt-0.5">
          {t("import.wizard.verify.preferences_body")}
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
                {t("import.wizard.verify.create_smartlist")}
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
                placeholder={t("import.wizard.verify.smartlist_name")}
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
                {t("import.wizard.verify.add_to_workflow")}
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
                <option value="">{t("import.wizard.verify.select_workflow")}</option>
                {workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name || t("import.wizard.verify.untitled_workflow")}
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
                {t("import.wizard.verify.add_tags")}
              </span>
            </label>
            <div className="w-full sm:w-80 relative">
              <div
                onClick={() => addTags && tagInputRef.current?.focus()}
                className={cn(
                  "w-full min-h-[38px] border rounded-lg px-2.5 py-1.5 flex flex-wrap items-center gap-1.5 transition-colors cursor-pointer",
                  addTags
                    ? "border-line-2 bg-surface-1 focus-within:ring-1 focus-within:ring-blue-500"
                    : "border-line bg-surface-2 opacity-60 cursor-not-allowed"
                )}
              >
                {selectedTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-300 border border-blue-500/30 text-xs font-medium"
                  >
                    {tag}
                    <button aria-label={t("import.wizard.verify.remove_tag")}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveTag(tag);
                      }}
                      className="text-blue-500 hover:text-blue-300 cursor-pointer"
                    >
                      <X aria-hidden="true" className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                {/* The list opens under the whole box (the outer div is `relative`): the wrapper here is static. */}
                <TagSuggestInput
                  ref={tagInputRef}
                  aria-label={t("import.wizard.verify.tags_aria")}
                  disabled={!addTags}
                  value={tagInput}
                  onChange={setTagInput}
                  onCommit={handleAddTag}
                  suggestions={availableTags}
                  exclude={selectedTags}
                  showAllWhenEmpty
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.preventDefault();
                    else if (e.key === "Backspace" && !tagInput && selectedTags.length > 0) {
                      handleRemoveTag(selectedTags[selectedTags.length - 1]);
                    }
                  }}
                  placeholder={selectedTags.length === 0 ? t("import.wizard.verify.select_tags") : t("import.wizard.verify.add_tag")}
                  className="static flex-1 min-w-[80px]"
                  inputClassName="w-full bg-transparent text-xs text-ink outline-none placeholder:text-ink-4"
                />
                <ChevronDown aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 shrink-0 ml-auto" />
              </div>

            </div>
          </div>
        </div>
      </div>

      {/* Card 2: Review import */}
      <div className="bg-surface-1 border border-line rounded-xl p-6 space-y-6">
        <h2 className="text-base font-semibold text-ink">{t("import.wizard.verify.review_import")}</h2>

        {/* File Subsection */}
        <div>
          <h3 className="text-xs font-semibold text-ink-2 mb-2">{t("import.wizard.verify.file")}</h3>
          <div className="border border-line rounded-xl p-3 bg-surface-1 flex items-center gap-3 max-w-sm">
            <div className="w-8 h-8 rounded-lg bg-surface-3 flex items-center justify-center text-ink-3 shrink-0">
              <FileText aria-hidden="true" className="w-4 h-4 stroke-[1.75]" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-ink truncate">
                {file?.name || "contacts-all.csv"}
              </p>
              <p className="text-[11px] text-ink-3 mt-0.5">
                {file ? (file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(0)} KB`) : "2 KB"} • {rowsText(csvRows.length)}
              </p>
            </div>
          </div>
        </div>

        {/* Mapping Subsection */}
        <div>
          <h3 className="text-xs font-semibold text-ink-2 mb-2">{t("import.wizard.verify.mapping")}</h3>
          <div className="border border-line rounded-xl overflow-hidden">
            <div className="overflow-x-auto max-h-[550px] overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line sticky top-0 z-10">
                  <tr>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">{t("import.wizard.map.col_column")}</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">{t("import.wizard.map.col_samples")}</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[120px]">{t("import.wizard.map.col_status")}</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[120px]">{t("import.wizard.map.col_object")}</th>
                    <th className="px-4 py-3 whitespace-nowrap min-w-[160px]">{t("import.wizard.map.col_field")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line bg-surface-1">
                  {csvHeaders.map((header, idx) => {
                    const mappedKey = columnMappings[idx];
                    const isMapped = Boolean(mappedKey);
                    const sample = getSampleValue(idx);
                    const field = mappedKey ? fieldByKey.get(mappedKey) : null;
                    const fieldLabel = field ? field.label : "";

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
                              {t("import.wizard.map.mapped")}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-surface-3 text-ink-3 border border-line">
                              {t("import.wizard.verify.dont_import")}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-ink-2 whitespace-nowrap">
                          {t("import.wizard.map.object_contact")}
                        </td>
                        <td className="px-4 py-3 font-medium text-ink whitespace-nowrap">
                          {fieldLabel || <span className="text-ink-3 italic">—</span>}
                          {field?.custom && <span className="font-normal text-ink-4"> · {t("import.wizard.verify.custom")} · {field.typeLabel}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Custom fields subsection: which file columns fill which custom fields */}
        <div>
          <h3 className="text-xs font-semibold text-ink-2 mb-2">
            {t("import.wizard.verify.custom_fields")} <span className="font-normal tabular-nums text-ink-3">({customMapped.length})</span>
          </h3>
          {customMapped.length === 0 ? (
            <p className="text-xs text-ink-3">{t("import.wizard.verify.no_custom")}</p>
          ) : (
            <ul className="space-y-1 text-xs text-ink-2" aria-label={t("import.wizard.verify.custom_aria")}>
              {customMapped.map(({ column, field }) => (
                <li key={column} className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-ink">{csvHeaders[column]}</span>{" "}
                  <ChevronRight aria-hidden="true" className="h-3 w-3 text-ink-4" />
                  <span className="sr-only">{t("import.wizard.verify.goes_to")}</span>{" "}
                  <span>{field.label}</span>{" "}
                  <span className="text-ink-4">({field.group} · {field.typeLabel})</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[11.5px] text-ink-3">
            {t("import.wizard.verify.value_left_out")}
          </p>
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
  const { t } = useTranslation("contacts");
  const [currentStep, setCurrentStep] = useState(1);
  const [hubSpotOpen, setHubSpotOpen] = useState(false);

  // Step 1: Selected objects (Contacts selected by default)
  const [selectedObjects, setSelectedObjects] = useState(["contacts"]);

  // Step 2: Upload file & mode
  const [file, setFile] = useState(null);
  const [reading, setReading] = useState(null); // { percent, rows } while the file is read
  const [importMode, setImportMode] = useState("create_update"); // Default: Create and update contacts

  // Step 3: Headers, rows & mappings
  const [csvHeaders, setCsvHeaders] = useState([]);
  const [csvRows, setCsvRows] = useState([]);
  const [columnMappings, setColumnMappings] = useState({});
  const [skipEmpty, setSkipEmpty] = useState({});
  // "Also add value as a tag" per column: { [index]: { on, prefix, split } }
  const [tagColumns, setTagColumns] = useState({});
  // "Don't import data in N unmapped columns": off by default; Continue waits until each column is mapped or skipped,
  // or this is ticked (GoHighLevel).
  const [dontImportUnmapped, setDontImportUnmapped] = useState(false);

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
  // The saved tag list (Settings > Tags) first, then those found below: one suggestion per tag, whatever the case.
  const { tags: savedTags } = useAccountTags(accountId);
  const suggestTags = useMemo(() => [...savedTags, ...availableTags], [savedTags, availableTags]);
  const [loadingWorkflows, setLoadingWorkflows] = useState(false);

  // Load workflows and available contact tags for this account
  useEffect(() => {
    if (!accountId) return;
    setLoadingWorkflows(true);
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    scopedList("Automation", accountId)
      .then((list) => {
        setWorkflows(list);
      })
      .catch((err) => console.warn("Could not load automations for import:", err))
      .finally(() => setLoadingWorkflows(false));

    // Tags to suggest: the saved ones, and those on the contacts (on the newest few of a large sub-account).
    Promise.allSettled([
      scopedList("Tag", accountId),
      loadAccountContacts(accountId)
    ]).then(([saved, loaded]) => {
      const tagSet = new Set();
      const add = (tag) => { if (typeof tag === "string" && tag.trim()) tagSet.add(tag.trim()); };
      if (saved.status === "fulfilled") saved.value.forEach((d) => add(d?.name));
      if (loaded.status === "fulfilled") loaded.value.contacts.forEach((c) => (Array.isArray(c.tags) ? c.tags : []).forEach(add));
      else console.warn("Could not load contact tags for import:", loaded.reason);
      setAvailableTags(Array.from(tagSet).sort());
    });
  }, [accountId]);

  // This sub-account's custom fields (Settings > Custom Fields). Only Contact ones become mapping targets.
  const [customFieldDocs, setCustomFieldDocs] = useState([]);
  const [refreshingFields, setRefreshingFields] = useState(false);
  const loadCustomFields = useCallback(async ({ announce = false } = {}) => {
    if (!accountId) return;
    setRefreshingFields(true);
    try {
      setCustomFieldDocs(await scopedList("CustomField", accountId));
      if (announce) toast.success(t("import.wizard.toasts.fields_refreshed"));
    } catch (err) {
      console.warn("Could not load custom fields for import:", err);
      if (announce) toast.error(t("import.wizard.toasts.fields_failed"));
    } finally {
      setRefreshingFields(false);
    }
  }, [accountId, t]);
  useEffect(() => {
    loadCustomFields();
  }, [loadCustomFields]);
  const fields = useMemo(() => contactImportFields(customFieldDocs), [customFieldDocs]);
  const customFieldCount = useMemo(() => fields.filter((f) => f.custom).length, [fields]);

  // "auto": each date column is read day first unless its own values show month first; "dmy" / "mdy": the user's pick.
  const [dateOrder, setDateOrder] = useState("auto");

  // Reading a file: 30 MB / 160,000 rows are read piece by piece; a newer file (or removing it) stops the older one.
  const readToken = useRef(0);
  const clearFile = useCallback(() => {
    readToken.current += 1;
    setFile(null);
    setReading(null);
    setCsvHeaders([]);
    setCsvRows([]);
    setColumnMappings({});
    setSkipEmpty({});
    setTagColumns({});
  }, []);

  const handleRowsParsed = useCallback((parsed) => {
    const headers = parsed[0];
    const dataRows = parsed.slice(1);

    setCsvHeaders(headers);
    setCsvRows(dataRows);
    setDateOrder("auto");
    setDontImportUnmapped(false);

    // Auto-map: standard field names, then custom field names / keys, then standard synonyms (contactImportModel).
    const auto = autoMapContactColumns(headers, fields);
    const autoMappings = {};
    const autoSkip = {};
    headers.forEach((_, idx) => {
      if (auto[idx]) autoMappings[idx] = auto[idx];
      autoSkip[idx] = true;
    });

    setColumnMappings(autoMappings);
    setSkipEmpty(autoSkip);
    setTagColumns({});
  }, [fields]);

  const chooseFile = useCallback(async (selected) => {
    if (!selected) return;
    if (!selected.name.toLowerCase().endsWith(".csv")) {
      toast.error(t("import.wizard.toasts.not_csv"));
      return;
    }
    if (selected.size > 30 * 1024 * 1024) {
      toast.error(t("import.wizard.toasts.too_big"));
      return;
    }
    clearFile();
    const token = readToken.current;
    const stale = () => token !== readToken.current;
    setFile(selected);
    setReading({ percent: 0, rows: 0 });
    try {
      const parsed = await parseCsvFile(selected, { isCancelled: stale, onProgress: (p) => { if (!stale()) setReading(p); } });
      if (!parsed || stale()) return;
      if (parsed.length < 2) {
        toast.error(t("import.wizard.toasts.empty_file"));
        clearFile();
        return;
      }
      handleRowsParsed(parsed);
      setReading(null);
    } catch (err) {
      if (stale()) return;
      console.warn("The import file could not be read:", err);
      toast.error(t("import.wizard.toasts.unreadable"));
      clearFile();
    }
  }, [clearFile, handleRowsParsed, t]);

  // Custom fields loaded (or refreshed) after the file was read: match the columns nobody has set yet, and drop
  // mappings to fields that no longer exist. A column set to "Do not import" ("") is left alone.
  useEffect(() => {
    if (!csvHeaders.length) return;
    const auto = autoMapContactColumns(csvHeaders, fields);
    const keys = new Set(fields.map((f) => f.key));
    setColumnMappings((prev) => {
      const next = {};
      const used = new Set();
      csvHeaders.forEach((_, i) => {
        const k = prev[i];
        if (k === "") next[i] = "";
        else if (k && keys.has(k) && !used.has(k)) { next[i] = k; used.add(k); }
      });
      csvHeaders.forEach((_, i) => {
        if (next[i] !== undefined || prev[i] === "") return;
        if (auto[i] && !used.has(auto[i])) { next[i] = auto[i]; used.add(auto[i]); }
      });
      const same = Object.keys(next).length === Object.keys(prev).length && Object.entries(next).every(([i, k]) => prev[i] === k);
      return same ? prev : next;
    });
  }, [fields, csvHeaders]);

  // Validation
  const canProceed = useMemo(() => {
    switch (currentStep) {
      case 1:
        return selectedObjects.length > 0;
      case 2:
        return Boolean(file && csvRows.length > 0 && !reading);
      case 3: {
        const mappedVals = new Set(Object.values(columnMappings).filter(Boolean));
        const hasIdentity = ["first_name", "email", "full_name", "phone", "id"].some((k) => mappedVals.has(k));
        // A column used only for "Also add value as a tag" is decided too.
        const undecided = csvHeaders.some((_, i) => columnMappings[i] === undefined && !tagColumns[i]?.on);
        return hasIdentity && (!undecided || dontImportUnmapped);
      }
      case 4:
        return consentAgreed;
      default:
        return false;
    }
  }, [currentStep, selectedObjects, file, reading, csvRows, csvHeaders, columnMappings, tagColumns, dontImportUnmapped, consentAgreed]);

  // A file was chosen: leaving now (Cancel, X, Escape, Back, another page, closing the tab) asks first.
  const dirty = Boolean(file);
  const { confirmLeave, release } = useAbandonGuard({
    active: dirty,
    description: t(`import.wizard.discard.${csvRows.length ? "file_rows" : "file"}${currentStep > 2 ? "_mapping" : ""}`, {
      file: file?.name || t("import.the_file"),
      rows: csvRows.length ? rowsText(csvRows.length) : "",
    })
  });
  const requestClose = useCallback(async () => {
    if (await confirmLeave()) onClose?.();
  }, [confirmLeave, onClose]);

  useEffect(() => {
    const onKey = (e) => {
      // Menus, pickers and dialogs close themselves first (they prevent the default).
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (e.target?.closest?.('select, [role="dialog"], [role="alertdialog"], [role="listbox"]')) return;
      if (variant === "page" && !dirty) return; // a page with nothing on it yet: Escape does nothing
      requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [requestClose, dirty, variant]);

  // Contact records from the mapped columns (contactImportModel.buildContactImportRecords): standard fields at the
  // top level, custom values in custom_fields[<field id>] in their type. Each record carries `_row` (its line in the
  // file; the header is line 1) and `_warnings` for values left out; rows with nothing mapped are `invalid`.
  const buildRecords = useCallback((progress) => buildContactImportRecordsAsync({
    rows: csvRows,
    mapping: columnMappings,
    fields,
    skipEmpty,
    dateOrder,
    accountId,
    dialCode: accountDialCode(), // phones without "+" take the sub-account's calling code (else the server gives it)
    fileName: file?.name || "contacts-import.csv",
    tagColumns,
  }, progress), [csvRows, columnMappings, fields, skipEmpty, dateOrder, accountId, file, tagColumns]);

  // Execute import in the background so user is never blocked
  const [preparing, setPreparing] = useState(null); // percent while the rows are prepared
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; readToken.current += 1; };
  }, []);
  const executeImport = async () => {
    if (preparing !== null) return;
    setPreparing(0);
    const built = await buildRecords({
      isCancelled: () => gone.current,
      onProgress: (done, total) => setPreparing(Math.round((done / Math.max(total, 1)) * 100))
    });
    if (!built) return; // cancelled meanwhile
    const { records: contactsToImport, invalid: invalidRows } = built;
    if (contactsToImport.length === 0) {
      setPreparing(null);
      toast.error(t("import.wizard.toasts.no_records"));
      return;
    }

    release();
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

  // Columns nobody has decided on yet: not matched to a field and not set to "Do not import".
  const unmappedCount = csvHeaders.filter((_, i) => columnMappings[i] === undefined && !tagColumns[i]?.on).length;

  return (
    <WizardShell variant={variant}>
      <HubSpotImport
        accountId={accountId}
        open={hubSpotOpen}
        onOpenChange={setHubSpotOpen}
        onStarted={() => {
          release();
          onClose?.();
          onViewBulkActions?.();
        }}
      />
      {/* Top Header */}
      <div className="flex-shrink-0 border-b border-line px-6 pb-4 pt-6 lg:px-8">
        <div className="mx-auto flex max-w-5xl items-end justify-between gap-6">
          <div className="min-w-0">
            <p className="eyebrow mb-1.5">{t("import.wizard.header.eyebrow")}</p>
            <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{t("import.wizard.header.title")}</h1>
            <p className="mt-1 text-[13px] leading-5 text-ink-3">
              {t("import.wizard.header.subtitle")}
            </p>
          </div>
          <button aria-label={t("import.wizard.header.close")}
            type="button"
            onClick={requestClose}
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
            onHubSpot={() => setHubSpotOpen(true)}
            onViewBulkActions={async () => {
              if (!(await confirmLeave())) return;
              onClose?.();
              onViewBulkActions?.();
            }}
          />
        )}

        {currentStep === 2 && (
          <StepUpload
            file={file}
            rowCount={csvRows.length}
            reading={reading}
            importMode={importMode}
            setImportMode={setImportMode}
            onFileChosen={chooseFile}
            onFileRemoved={clearFile}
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
            fields={fields}
            accountId={accountId}
            onRefreshFields={() => loadCustomFields({ announce: true })}
            refreshingFields={refreshingFields}
            customFieldCount={customFieldCount}
            dateOrder={dateOrder}
            setDateOrder={setDateOrder}
            tagColumns={tagColumns}
            setTagColumns={setTagColumns}
            knownTags={suggestTags}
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
            availableTags={suggestTags}
            loadingWorkflows={loadingWorkflows}
            fields={fields}
          />
        )}
      </div>

      {/* Footer Navigation Bar */}
      <div className="flex flex-shrink-0 items-center justify-between gap-4 border-t border-line px-6 py-3 lg:px-8">
        <div>
          <Button type="button" variant="outline" size="sm" onClick={currentStep === 1 ? requestClose : handleBack}>
            {t("common:actions.back")}
          </Button>
        </div>

        <div className="flex items-center gap-4">
          {/* Step 3 (GoHighLevel): every column is mapped, set to "Do not import", or this box is ticked. */}
          {currentStep === 3 && unmappedCount > 0 && (
            <div className="flex flex-col items-end gap-0.5">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={dontImportUnmapped}
                  onChange={(e) => setDontImportUnmapped(e.target.checked)}
                  className="rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 w-3.5 h-3.5 cursor-pointer"
                />
                <span className="text-[12.5px] text-ink-2">
                  {t("import.wizard.footer.dont_import_unmapped", { count: unmappedCount })}
                </span>
              </label>
              {!dontImportUnmapped && (
                <span role="status" className="text-[11.5px] text-amber-300">
                  {t("import.wizard.footer.map_or_skip", { count: unmappedCount })}
                </span>
              )}
            </div>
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
                {t("import.wizard.footer.consent")}
              </span>
            </label>
          )}

          <Button type="button" variant="ghost" size="sm" onClick={requestClose}>
            {t("common:actions.cancel")}
          </Button>

          <Button type="button" size="sm" disabled={!canProceed || preparing !== null} onClick={handleNext}>
            {preparing !== null ? t("import.wizard.footer.preparing", { percent: preparing }) : currentStep === 4 ? t("import.wizard.footer.start_import") : t("common:actions.continue")}
          </Button>
        </div>
      </div>
    </WizardShell>
  );
}
