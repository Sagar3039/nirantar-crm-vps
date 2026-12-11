import { useEffect, useMemo, useRef, useState } from "react";
import { Upload, FileSpreadsheet, Download, AlertCircle, Check, Loader2, X, FileText, ArrowLeft, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { vpsList } from "@/lib/vpsRecords";
import { vpsListAssignees, vpsReadSubAccount } from "@/lib/crmVpsApi";
import { useAuth } from "@/lib/AuthContext";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonTable } from "@/components/ui/skeleton";
import FieldPicker from "@/components/import/FieldPicker";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import { cn } from "@/lib/utils";
import { parseRFC4180Csv, downloadCsvFile } from "@/utils/csvHelper";
import { currencyFor, isRestrictedUser } from "@/lib/pipelineOps";
import { pgListPipelines } from "@/lib/opportunitiesApi";
import { formatCurrency } from "./pipelineConstants";
import { stagesForEditing } from "./manage/stageModel";
import {
  DUPLICATE_MODES,
  MAX_IMPORT_ROWS,
  importFields,
  autoMapColumns,
  buildImportRows,
  planImport,
  summarizePlan,
  detectDateOrder,
  hasAmbiguousDates,
  buildReportCsv,
  buildTemplateCsv,
  importText,
} from "./manage/importModel";
import { runOpportunityImport, loadDealsForImport, findImportContacts, newImportBatchId } from "./manage/importRunner";
import { loadAccountContacts } from "@/lib/contactsData";
import { isOpportunityCustomField } from "./modal/opportunityForm";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatNumber } from "@/i18n/format";

// The model's row messages in the reader's language (importModel stays free of @/i18n for the Node tests).
importText.t = tr;

const STEPS = ["upload", "map", "review", "import"];
const STEP_INDEX = { upload: 0, map: 1, review: 2, importing: 3, done: 3 };
const NAME_FIELDS = ["title", "contact_name", "contact_email", "contact_phone", "contact_company"];
const ACTION_PILL = { create: "green", update: "blue", skip: "neutral", fail: "red" };

/** "dmy" when this browser writes the day first (25/11/2026), else "mdy". */
function localeDateOrder() {
  try {
    const parts = new Intl.DateTimeFormat(undefined).formatToParts(new Date(2026, 10, 25));
    return parts.find((p) => p.type === "day" || p.type === "month")?.type === "day" ? "dmy" : "mdy";
  } catch {
    return "mdy";
  }
}

const rowsText = (n) => tr("pipeline:import.row_count", { count: n, n: formatNumber(n) });

/**
 * Import opportunities from a CSV: upload -> match columns (auto-matched, editable) and choose options -> review
 * (first 5 rows and what will happen to each row) -> import with progress -> summary with a downloadable report.
 *
 * Props: open, onOpenChange, activePipeline (default pipeline for rows without one), accountId, agencyId, contacts
 * (every existing contact; when not passed they are loaded here, or - in a large sub-account - looked up by the emails and
 * phones in the file), onImportComplete. Optional: pipelines, subAccount, assignees
 * (loaded here when not passed), currency (else the sub-account's).
 */
export default function ImportOpportunitiesModal({
  open,
  onOpenChange,
  activePipeline,
  accountId,
  agencyId = null,
  contacts,
  pipelines: pipelinesProp,
  subAccount: subAccountProp,
  assignees: assigneesProp,
  currency: currencyProp,
  onImportComplete
}) {
  const { user } = useAuth();
  const fileInputRef = useRef(null);

  const [step, setStep] = useState("upload");
  const { t } = useTranslation("pipeline");
  const [file, setFile] = useState(null);
  const [headers, setHeaders] = useState([]);
  const [dataRows, setDataRows] = useState([]);
  const [mapping, setMapping] = useState([]);
  const [errorMsg, setErrorMsg] = useState("");
  const [dragOver, setDragOver] = useState(false);

  const [defaultPipelineId, setDefaultPipelineId] = useState(null);
  const [defaultStageId, setDefaultStageId] = useState(null);
  const [createContacts, setCreateContacts] = useState(true);
  const [duplicateMode, setDuplicateMode] = useState(null); // null = from the account setting
  const [skipAutomation, setSkipAutomation] = useState(false);
  const [dateOrderChoice, setDateOrderChoice] = useState(null); // null = detect

  // lookups.contacts: every contact of the sub-account (null: not loaded, or too many to load - see contactMatch).
  const [lookups, setLookups] = useState({ pipelines: null, subAccount: null, assignees: null, customFields: [], contacts: null, tooManyContacts: false });
  const [contactMatch, setContactMatch] = useState({ rows: null, contacts: null, failed: false, done: 0, total: 0 });
  const [existing, setExisting] = useState({ loading: false, deals: null, limited: false, failed: false });
  const [progress, setProgress] = useState({ done: 0, total: 0, phase: "sending" });
  const [outcome, setOutcome] = useState(null); // { results, counts }
  // The import's job on the server (set once it has the rows): from then on this window may close, the import goes on.
  const [serverJobId, setServerJobId] = useState(null);
  const watchRef = useRef(null);

  const pipelines = useMemo(() => {
    const list = pipelinesProp || lookups.pipelines || [];
    return activePipeline && !list.some((p) => p.id === activePipeline.id) ? [activePipeline, ...list] : list;
  }, [pipelinesProp, lookups.pipelines, activePipeline]);
  const subAccount = subAccountProp || lookups.subAccount;
  const assignees = useMemo(() => assigneesProp || lookups.assignees || [], [assigneesProp, lookups.assignees]);
  const currency = currencyProp || currencyFor(subAccount);
  const allowDuplicates = subAccount?.opportunity_settings?.allow_duplicate_opportunities === true;
  const dupMode = duplicateMode || (allowDuplicates ? "create" : "skip");

  // Staff limited to "only assigned data" may only create opportunities they own (firestore.rules).
  const restricted = isRestrictedUser(user, accountId);
  const forceOwner = useMemo(
    () => (restricted && user?.uid ? { id: user.uid, name: user.displayName || user.email || "Me" } : null), // i18n-ignore: stored owner name (data)
    [restricted, user?.uid, user?.displayName, user?.email]
  );

  const defaultPipeline = pipelines.find((p) => p.id === defaultPipelineId) || activePipeline || pipelines.find((p) => p.is_default) || pipelines[0] || null;
  const defaultStages = useMemo(() => stagesForEditing(defaultPipeline?.stages || []), [defaultPipeline]);

  const reset = () => {
    setStep("upload");
    setFile(null);
    setHeaders([]);
    setDataRows([]);
    setMapping([]);
    setErrorMsg("");
    setDragOver(false);
    setDefaultPipelineId(null);
    setDefaultStageId(null);
    setCreateContacts(true);
    setDuplicateMode(null);
    setSkipAutomation(false);
    setDateOrderChoice(null);
    setExisting({ loading: false, deals: null, limited: false, failed: false });
    setProgress({ done: 0, total: 0, phase: "sending" });
    setOutcome(null);
    setServerJobId(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Lookups the board does not pass: team members, opportunity custom fields, and (if missing) pipelines,
  // sub-account and contacts.
  useEffect(() => {
    if (!open || !accountId) return undefined;
    let cancelled = false;
    const set = (patch) => { if (!cancelled) setLookups((prev) => ({ ...prev, ...patch })); };
    if (!assigneesProp) vpsListAssignees(accountId).then((list) => set({ assignees: list || [] })).catch(() => set({ assignees: [] }));
    vpsList(accountId, "CustomField", { sub_account_id: accountId })
      // Same fields as the opportunity window (not the ones named like a built-in field, which it never shows).
      .then((list) => set({ customFields: list.filter(isOpportunityCustomField) }))
      .catch(() => set({ customFields: [] }));
    if (!pipelinesProp) {
      pgListPipelines(accountId)
        .then((list) => set({ pipelines: list }))
        .catch(() => set({ pipelines: [] }));
    }
    if (!subAccountProp) {
      vpsReadSubAccount(accountId)
        .then((sub) => set({ subAccount: sub }))
        .catch(() => null);
    }
    if (!contacts) {
      loadAccountContacts(accountId, { preview: 1 })
        .then((res) => set(res.complete ? { contacts: res.contacts, tooManyContacts: false } : { contacts: null, tooManyContacts: true }))
        .catch(() => set({ contacts: null, tooManyContacts: true })); // look the file's contacts up instead
    }
    return () => { cancelled = true; };
  }, [open, accountId]);

  // Closing (Cancel, X, Escape, or the parent) always starts the next import from scratch.
  useEffect(() => {
    if (!open) reset();
  }, [open]);

  const fields = useMemo(() => importFields(lookups.customFields), [lookups.customFields, t]); // t: labels follow the language

  // Re-run auto-matching when custom fields arrive after the file was read (only for columns still unmatched).
  useEffect(() => {
    if (!headers.length || !lookups.customFields.length) return;
    const auto = autoMapColumns(headers, fields);
    setMapping((prev) => prev.map((k, i) => k || (auto[i]?.startsWith("cf:") && !prev.includes(auto[i]) ? auto[i] : "")));
  }, [lookups.customFields]);

  const closeValues = useMemo(() => {
    const idx = mapping.indexOf("close_date");
    return idx < 0 ? [] : dataRows.map((r) => r[idx]).filter(Boolean);
  }, [mapping, dataRows]);
  const ambiguousDates = useMemo(() => hasAmbiguousDates(closeValues), [closeValues]);
  const detectedOrder = useMemo(() => detectDateOrder(closeValues, localeDateOrder()), [closeValues]);
  const dateOrder = dateOrderChoice || detectedOrder;

  const inReview = step === "review" || step === "importing" || step === "done";
  const rows = useMemo(() => {
    if (!inReview) return [];
    return buildImportRows(dataRows, mapping, {
      pipelines,
      defaultPipelineId: defaultPipeline?.id || null,
      defaultStageId: defaultStageId || defaultStages[0]?.id || null,
      assignees,
      customFields: lookups.customFields,
      dateOrder,
      forceOwner
    });
  }, [inReview, dataRows, mapping, pipelines, defaultPipeline, defaultStageId, defaultStages, assignees, lookups.customFields, dateOrder, forceOwner]);

  // A sub-account with too many contacts to load: look up the ones the file mentions, by email and phone.
  const lookUp = open && inReview && !contacts && lookups.tooManyContacts && rows.length > 0;
  useEffect(() => {
    if (!lookUp || contactMatch.rows === rows) return undefined;
    let cancelled = false;
    setContactMatch({ rows, contacts: null, failed: false, done: 0, total: 0 });
    findImportContacts(accountId, rows, (done, total) => { if (!cancelled) setContactMatch((m) => ({ ...m, done, total })); })
      .then((list) => { if (!cancelled) setContactMatch((m) => ({ ...m, contacts: list })); })
      .catch((err) => {
        console.warn("Existing contacts could not be looked up:", err?.code || err?.message);
        if (!cancelled) setContactMatch((m) => ({ ...m, contacts: [], failed: true }));
      });
    return () => { cancelled = true; };
  }, [lookUp, rows, accountId]);
  const contactList = contacts || lookups.contacts || (contactMatch.rows === rows ? contactMatch.contacts : null);

  const plan = useMemo(
    () => (inReview && existing.deals && contactList ? planImport(rows, { contacts: contactList, deals: existing.deals, duplicateMode: dupMode, createContacts }) : null),
    [inReview, rows, contactList, existing.deals, dupMode, createContacts]
  );
  const summary = useMemo(() => (plan ? summarizePlan(plan) : null), [plan]);

  /* ── Upload ─────────────────────────────────────────────────────────────────────────────── */

  const readFile = (selected) => {
    if (!selected) return;
    if (!/\.csv$/i.test(selected.name) && selected.type !== "text/csv") {
      setErrorMsg(t("import.bad_type"));
      return;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setErrorMsg(t("import.too_big"));
      return;
    }
    setErrorMsg("");
    const reader = new FileReader();
    reader.onerror = () => setErrorMsg(t("import.read_failed"));
    reader.onload = (event) => {
      const table = parseRFC4180Csv(String(event.target?.result || ""));
      if (table.length < 2) {
        setErrorMsg(t("import.need_rows"));
        return;
      }
      const head = table[0].map((h, i) => String(h || "").trim() || t("import.column_n", { n: i + 1 }));
      const body = table.slice(1);
      if (body.length > MAX_IMPORT_ROWS) {
        setErrorMsg(t("import.row_limit", { rows: formatNumber(body.length), max: formatNumber(MAX_IMPORT_ROWS) }));
        return;
      }
      setFile(selected);
      setHeaders(head);
      setDataRows(body);
      setMapping(autoMapColumns(head, fields));
      setStep("map");
    };
    reader.readAsText(selected);
  };

  const downloadTemplate = () => {
    downloadCsvFile(buildTemplateCsv(activePipeline || defaultPipeline), "opportunities_import_template.csv");
    toast.success(t("import.template_done"));
  };

  /* ── Map ────────────────────────────────────────────────────────────────────────────────── */

  const setColumnField = (col, key) => {
    setMapping((prev) => prev.map((k, i) => (i === col ? key : key && k === key ? "" : k)));
  };
  const example = (col) => {
    for (const r of dataRows.slice(0, 20)) {
      const v = String(r[col] ?? "").trim();
      if (v) return v;
    }
    return "";
  };
  const hasName = mapping.some((k) => NAME_FIELDS.includes(k));
  const mappedCount = mapping.filter(Boolean).length;
  // Field -> the column that uses it (the field picker shows "now: <column>").
  const usedBy = useMemo(() => {
    const m = new Map();
    mapping.forEach((k, i) => { if (k && !m.has(k)) m.set(k, headers[i]); });
    return m;
  }, [mapping, headers]);

  const goReview = async () => {
    if (!hasName) return;
    setStep("review");
    if (existing.deals) return;
    setExisting({ loading: true, deals: null, limited: false, failed: false });
    try {
      const res = await loadDealsForImport(accountId, user?.uid, restricted);
      setExisting({ loading: false, deals: res.deals, limited: res.limited, failed: false });
    } catch (err) {
      console.warn("Could not load existing opportunities for duplicate checks:", err?.message || err);
      setExisting({ loading: false, deals: [], limited: false, failed: true });
    }
  };

  /* ── Import ─────────────────────────────────────────────────────────────────────────────── */

  const runImport = async () => {
    if (!plan || !accountId) {
      if (!accountId) toast.error(t("import.need_account"));
      return;
    }
    if (!summary.create && !summary.update) {
      toast.error(t("import.nothing_valid"));
      return;
    }
    setStep("importing");
    setServerJobId(null);
    try {
      const res = await runOpportunityImport(
        plan,
        {
          accountId,
          agencyId: agencyId || subAccount?.agency_id || null,
          uid: user?.uid || null,
          fileName: file?.name || "",
          batchId: newImportBatchId(),
          skipAutomation,
          duplicateMode: dupMode
        },
        (done, total, phase) => setProgress({ done, total, phase }),
        {
          watchRef,
          onStarted: (id) => {
            setServerJobId(id);
          }
        }
      );
      if (res.running) return; // this window was closed: the server carries on (Bulk Actions, the bell)
      setOutcome(res);
      setStep("done");
      const { created, updated, failed } = res.counts;
      if (created + updated > 0) {
        toast.success(`${t("import.imported", { count: created + updated })}${failed ? t("import.failed_part", { n: failed }) : ""}`);
        onImportComplete?.(res);
      } else toast.error(t("import.nothing_imported"));
    } catch (err) {
      console.error("Import error:", err);
      toast.error(t("import.stopped", { error: err?.message || t("import.unknown_error") }));
      setOutcome({ results: [], counts: { created: 0, updated: 0, skipped: 0, failed: rows.length, contactsCreated: 0 }, error: err?.message || t("import.unknown_error") });
      setStep("done");
    }
  };

  const downloadReport = (results) => {
    downloadCsvFile(buildReportCsv(headers, results), `opportunity_import_report_${new Date().toISOString().slice(0, 10)}.csv`);
  };
  const planResults = () =>
    (plan?.entries || []).map((e) => ({
      line: e.row.line,
      outcome: e.action === "fail" ? "failed" : e.action === "skip" ? "skipped" : e.action === "update" ? "updated" : "created",
      reason: [e.reason, ...(e.action === "fail" ? [] : e.row.warnings || [])].filter(Boolean).join("; ") || null,
      cells: e.row.cells
    }));

  // A file was chosen and nothing is imported yet: Cancel, X, Escape, a click outside, another page or closing the tab
  // ask first. While it imports the window can't be closed, and closing the tab asks.
  const { confirmLeave } = useAbandonGuard({
    active: open && (step === "map" || step === "review"),
    running: open && step === "importing" && !serverJobId,
    description: t("import.discard", { file: file?.name || t("import.the_file"), rows: rowsText(dataRows.length) })
  });
  const handleOpenChange = async (v) => {
    if (!v && step === "importing") {
      if (!serverJobId) return; // the rows are still being sent: nothing is saved until they all arrived
      // The server has the import: closing this window only stops following it.
      watchRef.current?.stop?.();
      toast.info(t("import.carries_on"));
      onImportComplete?.({ bulkActionId: serverJobId, running: true });
      reset();
      onOpenChange(false);
      return;
    }
    if (!v && !(await confirmLeave())) return;
    if (!v) reset();
    onOpenChange(v);
  };

  /* ── Render ─────────────────────────────────────────────────────────────────────────────── */

  const currentStep = STEP_INDEX[step] ?? 0;
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("import.title")}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {t("import.desc")}{" "}
            <span className="font-medium text-ink-2">{defaultPipeline?.name || t("import.current_pipeline")}</span>.
          </DialogDescription>
          <ol className="mt-3 flex flex-wrap items-center gap-2" aria-label={t("import.progress_label")}>
            {STEPS.map((key, i) => {
              const done = i < currentStep || step === "done";
              const active = i === currentStep && step !== "done";
              return (
                <li key={key} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
                  {i > 0 && <span aria-hidden="true" className="h-px w-6 bg-line-2" />}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-medium tabular-nums",
                      active ? "bg-primary text-white" : done ? "bg-surface-4 text-ink-2" : "border border-line text-ink-3"
                    )}
                  >
                    {done ? <Check className="h-3 w-3" /> : i + 1}
                  </span>
                  <span className={cn("text-[12px]", active ? "font-medium text-ink" : "text-ink-3")}>
                    {t(`import.steps.${key}`)}
                    {done && <span className="sr-only">{t("import.done_sr")}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {step === "upload" && (
            <>
              <input ref={fileInputRef} type="file" accept=".csv,text/csv" onChange={(e) => readFile(e.target.files?.[0])} className="hidden" tabIndex={-1} aria-hidden="true" />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => { e.preventDefault(); setDragOver(false); readFile(e.dataTransfer.files?.[0]); }}
                className={cn(
                  "flex w-full flex-col items-center justify-center rounded-xl border border-dashed bg-surface-1 px-6 py-10 text-center transition-colors hover:border-primary/60 hover:bg-surface-2",
                  dragOver ? "border-primary/70 bg-surface-2" : "border-line-2"
                )}
              >
                <span className="mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
                  <Upload aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
                </span>
                <span className="text-[13.5px] font-medium text-ink">{t("import.choose")}</span>
                <span className="mt-1 text-[12px] text-ink-3">{t("import.choose_hint")}</span>
              </button>
              <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
                <FileSpreadsheet aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                <span>{t("import.not_sure")}</span>
                <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-1 rounded font-medium text-blue-300 transition-colors hover:text-blue-400">
                  <Download aria-hidden="true" className="h-3.5 w-3.5" />
                  {t("import.template")}
                </button>
              </div>
            </>
          )}

          {step === "map" && (
            <>
              <FileBar file={file} rows={dataRows.length} onRemove={reset} />

              <section className="space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-[13px] font-medium text-ink">{t("import.match_title")}</h3>
                  <p className="text-[12px] text-ink-3 tabular-nums">{t("import.mapped", { n: mappedCount, total: headers.length })}</p>
                </div>
                <div className="max-h-72 overflow-auto rounded-xl border border-line">
                  <table className="w-full text-left text-[12.5px]">
                    <thead className="sticky top-0 z-10 border-b border-line bg-surface-2 text-[12px] text-ink-3">
                      <tr>
                        <th scope="col" className="h-9 px-3 font-medium">{t("import.col_file")}</th>
                        <th scope="col" className="h-9 px-3 font-medium">{t("import.col_example")}</th>
                        <th scope="col" className="h-9 w-[44%] px-3 font-medium">{t("import.col_as")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {headers.map((h, col) => (
                        <tr key={`${h}-${col}`} className={cn("h-11", !mapping[col] && "text-ink-4")}>
                          <td className="max-w-[180px] truncate px-3 font-medium text-ink-2" title={h}>{h}</td>
                          <td className="max-w-[180px] truncate px-3 text-ink-3" title={example(col)}>{example(col) || "—"}</td>
                          <td className="px-3 py-1.5">
                            {/* Opportunity fields only: standard, then the opportunity custom fields by folder. Picking a
                                field another column uses moves it here. */}
                            <FieldPicker
                              ariaLabel={t("import.col_label", { name: h })}
                              value={mapping[col] || ""}
                              onChange={(key) => setColumnField(col, key)}
                              fields={fields}
                              usedBy={usedBy}
                              stealUsed
                              noneLabel={t("import.dont_import")}
                              placeholder={t("import.dont_import")}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!hasName && (
                  <p role="alert" className="flex items-center gap-1.5 text-[12.5px] text-amber-300">
                    <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                    {t("import.need_name")}
                  </p>
                )}
              </section>

              <section className="grid gap-4 rounded-xl border border-line bg-surface-1 p-4 sm:grid-cols-2">
                {forceOwner && (
                  <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2 sm:col-span-2">
                    {t("import.forced_owner")}
                  </p>
                )}
                <div className="space-y-1.5">
                  <label htmlFor="imp-pipeline" className="block text-[12.5px] font-medium text-ink-2">{t("import.default_pipeline")}</label>
                  <NativeSelect id="imp-pipeline" value={defaultPipeline?.id || ""} onChange={(e) => { setDefaultPipelineId(e.target.value); setDefaultStageId(null); }}>
                    {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name || t("import.untitled_pipeline")}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="imp-stage" className="block text-[12.5px] font-medium text-ink-2">{t("import.default_stage")}</label>
                  <NativeSelect id="imp-stage" value={defaultStageId || defaultStages[0]?.id || ""} onChange={(e) => setDefaultStageId(e.target.value)} disabled={!defaultStages.length}>
                    {defaultStages.map((s, i) => <option key={s.id || i} value={s.id || ""}>{s.name}</option>)}
                  </NativeSelect>
                </div>
                <p className="text-[12px] text-ink-3 sm:col-span-2">
                  {t("import.id_hint")}
                </p>

                {ambiguousDates && (
                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="imp-date-order" className="block text-[12.5px] font-medium text-ink-2">{t("import.dates_like", { example: closeValues.find((v) => /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(String(v).trim())) })}</label>
                    <NativeSelect id="imp-date-order" value={dateOrder} onChange={(e) => setDateOrderChoice(e.target.value)} className="sm:max-w-xs">
                      <option value="dmy">{t("import.day_first")}</option>
                      <option value="mdy">{t("import.month_first")}</option>
                    </NativeSelect>
                  </div>
                )}

                <label className="flex items-start gap-2.5 text-[13px] sm:col-span-2">
                  <Checkbox checked={createContacts} onCheckedChange={(v) => setCreateContacts(v === true)} className="mt-0.5" />
                  <span>
                    <span className="block font-medium text-ink">{t("import.create_contacts")}</span>
                    <span className="block text-[12px] text-ink-3">{t("import.create_contacts_hint")}</span>
                  </span>
                </label>

                <fieldset className="space-y-1.5 sm:col-span-2">
                  <legend className="text-[12.5px] font-medium text-ink-2">{t("import.dup_legend")}</legend>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {DUPLICATE_MODES.map((m) => (
                      <label
                        key={m.key}
                        className={cn(
                          "flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-[12.5px] transition-colors",
                          dupMode === m.key ? "border-primary/50 bg-primary/5" : "border-line hover:border-line-2"
                        )}
                      >
                        <input type="radio" name="imp-dup" className="mt-0.5 accent-[rgb(59,130,246)]" checked={dupMode === m.key} onChange={() => setDuplicateMode(m.key)} />
                        <span>
                          <span className="block font-medium text-ink">{t(`import.duplicates.${m.key}`, { defaultValue: m.label })}</span>
                          <span className="block text-[12px] text-ink-3">{t(`import.duplicates.${m.key}_hint`, { defaultValue: m.hint })}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  <p className="text-[12px] text-ink-3">
                    {allowDuplicates
                      ? t("import.dups_allowed")
                      : t("import.dups_blocked")}
                  </p>
                </fieldset>

                <label className="flex items-start gap-2.5 text-[13px] sm:col-span-2">
                  <Checkbox checked={skipAutomation} onCheckedChange={(v) => setSkipAutomation(v === true)} className="mt-0.5" />
                  <span>
                    <span className="block font-medium text-ink">{t("import.skip_auto")}</span>
                    <span className="block text-[12px] text-ink-3">{t("import.skip_auto_hint")}</span>
                  </span>
                </label>
              </section>
            </>
          )}

          {step === "review" && (
            <>
              <FileBar file={file} rows={dataRows.length} />
              {existing.loading || !plan ? (
                <>
                  {lookUp && contactMatch.total > 0 && (
                    <p className="flex flex-wrap gap-2 text-[13px] text-ink-3">
                      {t("import.checking")}
                      <span className="tabular-nums">{t("import.of", { n: formatNumber(contactMatch.done), total: formatNumber(contactMatch.total) })}</span>
                    </p>
                  )}
                  <SkeletonGroup label={t("import.checking")} className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className="rounded-lg border border-line bg-surface-1 px-3 py-2.5">
                        <Skeleton className="h-2.5 w-16 opacity-60" />
                        <Skeleton className="mt-3 h-4 w-8" />
                      </div>
                    ))}
                  </SkeletonGroup>
                  <SkeletonTable rows={5} cols={5} label={t("import.checking")} className="rounded-xl border border-line" />
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    <Stat label={t("import.stat.new")} value={summary.create} />
                    <Stat label={t("import.stat.updates")} value={summary.update} />
                    <Stat label={t("import.stat.skipped")} value={summary.skip} muted />
                    <Stat label={t("import.stat.problems")} value={summary.fail} danger={summary.fail > 0} />
                    <Stat label={t("import.stat.new_contacts")} value={summary.newContacts} muted />
                  </div>
                  {lookUp && contactMatch.failed && (
                    <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-amber-300">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {t("import.contacts_failed")}
                    </p>
                  )}
                  {(existing.limited || existing.failed) && (
                    <p className="flex items-start gap-1.5 text-[12.5px] text-amber-300">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {existing.failed
                        ? t("import.deals_failed")
                        : t("import.deals_limited")}
                    </p>
                  )}

                  <section className="space-y-2">
                    <h3 className="text-[13px] font-medium text-ink">{t("import.first_rows", { n: Math.min(5, rows.length) })}</h3>
                    <div className="overflow-x-auto rounded-xl border border-line">
                      <table className="w-full text-left text-[12.5px]">
                        <thead className="border-b border-line bg-surface-2 text-[12px] text-ink-3">
                          <tr className="whitespace-nowrap">
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.row")}</th>
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.opportunity")}</th>
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.contact")}</th>
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.pipeline_stage")}</th>
                            <th scope="col" className="h-9 px-3 text-right font-medium">{t("import.th.value")}</th>
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.status")}</th>
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.owner")}</th>
                            <th scope="col" className="h-9 px-3 font-medium">{t("import.th.will_be")}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {plan.entries.slice(0, 5).map((e) => {
                            const r = e.row;
                            const tone = ACTION_PILL[e.action];
                            return (
                              <tr key={r.line} className="h-10 align-middle">
                                <td className="px-3 tabular-nums text-ink-4">{r.line}</td>
                                <td className="max-w-[150px] truncate px-3 font-medium text-ink" title={r.title}>{r.title || "—"}</td>
                                <td className="max-w-[140px] truncate px-3 text-ink-2" title={r.contact.email || r.contact.phone}>
                                  {r.contact.name || r.contact.email || r.contact.phone || "—"}
                                  {e.contactRef?.pending && <span className="ml-1 text-[11px] text-ink-4">{t("import.new_tag")}</span>}
                                </td>
                                <td className="max-w-[170px] truncate px-3 text-ink-2">{r.pipeline ? `${r.pipeline.name} › ${r.stage?.name || "—"}` : "—"}</td>
                                <td className="px-3 text-right tabular-nums text-ink-2">{r.provided.has("value") ? formatCurrency(r.deal.value, currency) : "—"}</td>
                                <td className="px-3 text-ink-2">{t(`modal.status.${r.deal.status || "open"}`)}</td>
                                <td className="max-w-[110px] truncate px-3 text-ink-2">{r.deal.owner_name || "—"}</td>
                                <td className="px-3" title={e.reason || undefined}>
                                  <StatusPill tone={tone} dot={false}>{t(`import.pill.${e.action}`)}</StatusPill>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>

                  <ProblemList
                    entries={plan.entries.filter((e) => e.action === "fail" || e.action === "skip")}
                    onDownload={() => downloadReport(planResults())}
                  />
                  {summary.warnings > 0 && (
                    <p className="text-[12.5px] text-ink-3">
                      {t("import.with_note", { count: summary.warnings })}
                    </p>
                  )}
                </>
              )}
            </>
          )}

          {step === "importing" && (
            <div className="space-y-3 py-8" role="status" aria-live="polite">
              <p className="text-center text-[13.5px] font-medium text-ink">
                {progress.phase === "sending"
                  ? t("import.sending")
                  : t("import.importing_server")}
              </p>
              <div className="mx-auto h-2 max-w-md overflow-hidden rounded-full bg-surface-3">
                <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-center text-[12.5px] tabular-nums text-ink-3">
                {t(progress.phase === "sending" ? "import.sent" : "import.saved", { n: formatNumber(progress.done), total: formatNumber(progress.total), pct })}
              </p>
            </div>
          )}

          {step === "done" && outcome && (
            <DoneSummary outcome={outcome} onDownload={() => downloadReport(outcome.results)} />
          )}

          {errorMsg && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-[12.5px] text-red-300">
              <AlertCircle aria-hidden="true" className="mt-px h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <div className="mr-auto">
            {step === "map" && (
              <Button type="button" variant="ghost" size="sm" onClick={reset}>
                <ArrowLeft aria-hidden="true" />
                {t("import.another_file")}
              </Button>
            )}
            {step === "review" && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setStep("map")}>
                <ArrowLeft aria-hidden="true" />
                {t("import.back")}
              </Button>
            )}
          </div>
          {step !== "done" && (
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={step === "importing" && !serverJobId}>
              {step === "importing" ? t("common:actions.close") : t("common:actions.cancel")}
            </Button>
          )}
          {step === "map" && (
            <Button type="button" onClick={goReview} disabled={!hasName || !pipelines.length}>
              {t("import.review")}
            </Button>
          )}
          {step === "review" && (
            <Button type="button" onClick={runImport} disabled={!plan || !(summary?.create || summary?.update)}>
              {summary && (summary.create || summary.update)
                ? t("import.import_n", { count: summary.create + summary.update })
                : t("import.nothing")}
            </Button>
          )}
          {step === "importing" && (
            <Button type="button" disabled>
              <Loader2 aria-hidden="true" className="animate-spin" />
              {t("import.importing")}
            </Button>
          )}
          {step === "done" && (
            <Button type="button" onClick={() => handleOpenChange(false)}>{t("common:actions.done")}</Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FileBar({ file, rows, onRemove }) {
  const { t } = useTranslation("pipeline");
  if (!file) return null;
  return (
    <div className="flex h-12 items-center gap-3 rounded-xl border border-line bg-surface-1 px-3">
      <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-ink">{file.name}</p>
        <p className="text-[12px] tabular-nums text-ink-3">{t("import.size", { kb: formatNumber(file.size / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), rows: rowsText(rows) })}</p>
      </div>
      {onRemove && (
        <Button type="button" variant="ghost" size="icon" aria-label={t("import.remove_file")} title={t("import.remove_file")} onClick={onRemove} className="h-7 w-7 text-ink-4 hover:bg-surface-3 hover:text-ink">
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}

function Stat({ label, value, muted = false, danger = false }) {
  return (
    <div className="rounded-lg border border-line bg-surface-1 px-3 py-2">
      <p className="text-[11.5px] text-ink-3">{label}</p>
      <p className={cn("text-[18px] font-semibold tabular-nums", danger ? "text-red-300" : muted ? "text-ink-2" : "text-ink")}>{formatNumber(Number(value || 0))}</p>
    </div>
  );
}

function ProblemList({ entries, onDownload }) {
  const { t } = useTranslation("pipeline");
  if (!entries.length) return null;
  return (
    <section className="space-y-2 rounded-xl border border-line bg-surface-1 p-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-medium text-ink">{t("import.wont", { count: entries.length })}</h3>
        <Button type="button" variant="ghost" size="sm" onClick={onDownload} className="text-blue-300">
          <Download aria-hidden="true" />
          {t("import.download_rows")}
        </Button>
      </div>
      <ul className="space-y-1 text-[12.5px]">
        {entries.slice(0, 6).map((e) => (
          <li key={e.row.line} className="flex gap-2">
            <span className="w-14 shrink-0 tabular-nums text-ink-4">{t("import.row_n", { n: e.row.line })}</span>
            <span className={e.action === "fail" ? "text-red-300" : "text-ink-2"}>{e.reason}</span>
          </li>
        ))}
      </ul>
      {entries.length > 6 && <p className="text-[12px] text-ink-4">{t("import.more", { count: entries.length - 6 })}</p>}
    </section>
  );
}

function DoneSummary({ outcome, onDownload }) {
  const { t } = useTranslation("pipeline");
  const { counts, results, error } = outcome;
  const reasons = new Map();
  for (const r of results) {
    if (!r.reason || (r.outcome !== "failed" && r.outcome !== "skipped")) continue;
    const key = `${t(`import.outcome.${r.outcome}`)}: ${r.reason.replace(/“[^”]*”|«[^»]*»/g, (q) => (q.startsWith("«") ? "«…»" : "“…”"))}`;
    reasons.set(key, (reasons.get(key) || 0) + 1);
  }
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const hasReport = results.some((r) => r.reason);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat label={t("import.stat.created")} value={counts.created} />
        <Stat label={t("import.stat.updated")} value={counts.updated} />
        <Stat label={t("import.stat.skipped")} value={counts.skipped} muted />
        <Stat label={t("import.stat.failed")} value={counts.failed} danger={counts.failed > 0} />
        <Stat label={t("import.stat.new_contacts")} value={counts.contactsCreated} muted />
      </div>
      {error && <p role="alert" className="text-[12.5px] text-red-300">{t("import.stopped_early", { error })}</p>}
      {top.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="text-[13px] font-medium text-ink">{t("import.why")}</h3>
          <ul className="space-y-1 text-[12.5px] text-ink-2">
            {top.map(([reason, n]) => (
              <li key={reason} className="flex gap-2">
                <span className="w-10 shrink-0 text-right tabular-nums text-ink-4">{n}×</span>
                <span className="first-letter:uppercase">{reason}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {hasReport && (
        <Button type="button" variant="outline" size="sm" onClick={onDownload}>
          <Download aria-hidden="true" />
          {t("import.report")}
        </Button>
      )}
    </div>
  );
}
