import { useEffect, useMemo, useRef, useState } from "react";
import { Upload, FileSpreadsheet, Download, AlertCircle, Check, Loader2, X, FileText, ArrowLeft, AlertTriangle } from "lucide-react";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, StatusPill } from "@/components/app/kit";
import FieldPicker from "@/components/import/FieldPicker";
import useAbandonGuard from "@/components/import/useAbandonGuard";
import { cn } from "@/lib/utils";
import { parseRFC4180Csv, downloadCsvFile } from "@/utils/csvHelper";
import { listAssignees } from "@/lib/crmApi";
import { currencyFor, isRestrictedUser } from "@/lib/pipelineOps";
import { usesPgOpportunities, pgListPipelines } from "@/lib/opportunitiesApi";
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
  buildTemplateCsv
} from "./manage/importModel";
import { runOpportunityImport, loadDealsForImport, findImportContacts, newImportBatchId } from "./manage/importRunner";
import { loadAccountContacts } from "@/lib/contactsData";
import { isOpportunityCustomField } from "./modal/opportunityForm";

const STEPS = [
  { key: "upload", label: "Upload" },
  { key: "map", label: "Match Columns" },
  { key: "review", label: "Review" },
  { key: "import", label: "Import" }
];
const STEP_INDEX = { upload: 0, map: 1, review: 2, importing: 3, done: 3 };
const NAME_FIELDS = ["title", "contact_name", "contact_email", "contact_phone", "contact_company"];
const ACTION_PILL = {
  create: { tone: "green", label: "Create" },
  update: { tone: "blue", label: "Update" },
  skip: { tone: "neutral", label: "Skip" },
  fail: { tone: "red", label: "Problem" }
};

/** "dmy" when this browser writes the day first (25/11/2026), else "mdy". */
function localeDateOrder() {
  try {
    const parts = new Intl.DateTimeFormat(undefined).formatToParts(new Date(2026, 10, 25));
    return parts.find((p) => p.type === "day" || p.type === "month")?.type === "day" ? "dmy" : "mdy";
  } catch {
    return "mdy";
  }
}

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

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
    () => (restricted && user?.uid ? { id: user.uid, name: user.displayName || user.email || "Me" } : null),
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
    if (!assigneesProp) listAssignees(accountId).then((list) => set({ assignees: list || [] })).catch(() => set({ assignees: [] }));
    getDocs(query(collection(db, "CustomField"), where("sub_account_id", "==", accountId)))
      // Same fields as the opportunity window (not the ones named like a built-in field, which it never shows).
      .then((snap) => set({ customFields: snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(isOpportunityCustomField) }))
      .catch(() => set({ customFields: [] }));
    if (!pipelinesProp) {
      (usesPgOpportunities(accountId) ? pgListPipelines(accountId) : getDocs(query(collection(db, "Pipeline"), where("sub_account_id", "==", accountId))).then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
        .then((list) => set({ pipelines: list }))
        .catch(() => set({ pipelines: [] }));
    }
    if (!subAccountProp) {
      getDoc(doc(db, "SubAccount", accountId))
        .then((snap) => set({ subAccount: snap.exists() ? { id: snap.id, ...snap.data() } : null }))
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

  const fields = useMemo(() => importFields(lookups.customFields), [lookups.customFields]);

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
      setErrorMsg("Please choose a .csv file. In Excel or Google Sheets use File → Download → CSV.");
      return;
    }
    if (selected.size > 10 * 1024 * 1024) {
      setErrorMsg("That file is larger than 10 MB. Split it into smaller files and import them one by one.");
      return;
    }
    setErrorMsg("");
    const reader = new FileReader();
    reader.onerror = () => setErrorMsg("Could not read that file. Try saving it again as CSV.");
    reader.onload = (event) => {
      const table = parseRFC4180Csv(String(event.target?.result || ""));
      if (table.length < 2) {
        setErrorMsg("The file needs a header row and at least one row of data.");
        return;
      }
      const head = table[0].map((h, i) => String(h || "").trim() || `Column ${i + 1}`);
      const body = table.slice(1);
      if (body.length > MAX_IMPORT_ROWS) {
        setErrorMsg(`This file has ${body.length.toLocaleString()} rows. Import up to ${MAX_IMPORT_ROWS.toLocaleString()} at a time.`);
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
    toast.success("Template downloaded");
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
      if (!accountId) toast.error("Open a sub-account before importing opportunities.");
      return;
    }
    if (!summary.create && !summary.update) {
      toast.error("No rows can be imported. Fix the problems listed and try again.");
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
        toast.success(`Imported ${plural(created + updated, "opportunity", "opportunities")}${failed ? ` (${failed} failed)` : ""}`);
        onImportComplete?.(res);
      } else toast.error("Nothing was imported. Download the report to see why.");
    } catch (err) {
      console.error("Import error:", err);
      toast.error(`Import stopped: ${err?.message || "unknown error"}`);
      setOutcome({ results: [], counts: { created: 0, updated: 0, skipped: 0, failed: rows.length, contactsCreated: 0 }, error: err?.message || "Unknown error" });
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
    description: `Nothing has been imported yet. “${file?.name || "The file"}” (${plural(dataRows.length, "row")}) and the column matches will be discarded.`
  });
  const handleOpenChange = async (v) => {
    if (!v && step === "importing") {
      if (!serverJobId) return; // the rows are still being sent: nothing is saved until they all arrived
      // The server has the import: closing this window only stops following it.
      watchRef.current?.stop?.();
      toast.info("The import carries on on the server. Follow it under Bulk Actions; you get a notification when it is done.");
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
          <DialogTitle className="text-[15px] font-semibold text-ink">Import Opportunities</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Add or update opportunities from a CSV file. Rows without a pipeline go to{" "}
            <span className="font-medium text-ink-2">{defaultPipeline?.name || "the current pipeline"}</span>.
          </DialogDescription>
          <ol className="mt-3 flex flex-wrap items-center gap-2" aria-label="Import progress">
            {STEPS.map((s, i) => {
              const done = i < currentStep || step === "done";
              const active = i === currentStep && step !== "done";
              return (
                <li key={s.key} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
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
                    {s.label}
                    {done && <span className="sr-only"> (done)</span>}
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
                <span className="text-[13.5px] font-medium text-ink">Choose a CSV file or drop it here</span>
                <span className="mt-1 text-[12px] text-ink-3">The first row should name the columns. You&apos;ll match them to opportunity fields next.</span>
              </button>
              <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
                <FileSpreadsheet aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                <span>Not sure how to lay it out?</span>
                <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-1 rounded font-medium text-blue-300 transition-colors hover:text-blue-400">
                  <Download aria-hidden="true" className="h-3.5 w-3.5" />
                  Download Template
                </button>
              </div>
            </>
          )}

          {step === "map" && (
            <>
              <FileBar file={file} rows={dataRows.length} onRemove={reset} />

              <section className="space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-[13px] font-medium text-ink">Match your columns</h3>
                  <p className="text-[12px] text-ink-3 tabular-nums">{mappedCount} of {headers.length} columns will be imported</p>
                </div>
                <div className="max-h-72 overflow-auto rounded-xl border border-line">
                  <table className="w-full text-left text-[12.5px]">
                    <thead className="sticky top-0 z-10 border-b border-line bg-surface-2 text-[12px] text-ink-3">
                      <tr>
                        <th scope="col" className="h-9 px-3 font-medium">Column in your file</th>
                        <th scope="col" className="h-9 px-3 font-medium">Example</th>
                        <th scope="col" className="h-9 w-[44%] px-3 font-medium">Import as</th>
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
                              ariaLabel={`Import column ${h} as`}
                              value={mapping[col] || ""}
                              onChange={(key) => setColumnField(col, key)}
                              fields={fields}
                              usedBy={usedBy}
                              stealUsed
                              noneLabel="Don't import"
                              placeholder="Don't import"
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
                    Match a column to Opportunity name (or Contact name) so every opportunity gets a name.
                  </p>
                )}
              </section>

              <section className="grid gap-4 rounded-xl border border-line bg-surface-1 p-4 sm:grid-cols-2">
                {forceOwner && (
                  <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2 sm:col-span-2">
                    Your account only works with opportunities assigned to you, so everything you import is assigned to you.
                  </p>
                )}
                <div className="space-y-1.5">
                  <label htmlFor="imp-pipeline" className="block text-[12.5px] font-medium text-ink-2">Pipeline for rows without one</label>
                  <NativeSelect id="imp-pipeline" value={defaultPipeline?.id || ""} onChange={(e) => { setDefaultPipelineId(e.target.value); setDefaultStageId(null); }}>
                    {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name || "Untitled pipeline"}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="imp-stage" className="block text-[12.5px] font-medium text-ink-2">Stage for rows without one</label>
                  <NativeSelect id="imp-stage" value={defaultStageId || defaultStages[0]?.id || ""} onChange={(e) => setDefaultStageId(e.target.value)} disabled={!defaultStages.length}>
                    {defaultStages.map((s, i) => <option key={s.id || i} value={s.id || ""}>{s.name}</option>)}
                  </NativeSelect>
                </div>
                <p className="text-[12px] text-ink-3 sm:col-span-2">
                  Pipeline and Stage columns can hold a name or an ID (capital letters don&apos;t matter). A blank stage uses the
                  stage above, or the first stage of the row&apos;s pipeline.
                </p>

                {ambiguousDates && (
                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="imp-date-order" className="block text-[12.5px] font-medium text-ink-2">Dates like &ldquo;{closeValues.find((v) => /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(String(v).trim()))}&rdquo; mean</label>
                    <NativeSelect id="imp-date-order" value={dateOrder} onChange={(e) => setDateOrderChoice(e.target.value)} className="sm:max-w-xs">
                      <option value="dmy">Day first (31/12/2026)</option>
                      <option value="mdy">Month first (12/31/2026)</option>
                    </NativeSelect>
                  </div>
                )}

                <label className="flex items-start gap-2.5 text-[13px] sm:col-span-2">
                  <Checkbox checked={createContacts} onCheckedChange={(v) => setCreateContacts(v === true)} className="mt-0.5" />
                  <span>
                    <span className="block font-medium text-ink">Create contacts that don&apos;t exist yet</span>
                    <span className="block text-[12px] text-ink-3">Rows are matched to contacts by email, then phone (last 10 digits). Off: unmatched rows are imported without a linked contact.</span>
                  </span>
                </label>

                <fieldset className="space-y-1.5 sm:col-span-2">
                  <legend className="text-[12.5px] font-medium text-ink-2">If the contact already has an open opportunity in that pipeline</legend>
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
                          <span className="block font-medium text-ink">{m.label}</span>
                          <span className="block text-[12px] text-ink-3">{m.hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  <p className="text-[12px] text-ink-3">
                    {allowDuplicates
                      ? "Your account allows more than one open opportunity per contact in a pipeline."
                      : "Your account allows one open opportunity per contact in each pipeline (Settings › Opportunities & Pipelines)."}
                  </p>
                </fieldset>

                <label className="flex items-start gap-2.5 text-[13px] sm:col-span-2">
                  <Checkbox checked={skipAutomation} onCheckedChange={(v) => setSkipAutomation(v === true)} className="mt-0.5" />
                  <span>
                    <span className="block font-medium text-ink">Don&apos;t trigger workflows for imported opportunities</span>
                    <span className="block text-[12px] text-ink-3">Useful when moving old deals in: no &ldquo;opportunity created&rdquo; automations run for the opportunities this import creates. Updates to existing opportunities still run their workflows.</span>
                  </span>
                </label>
              </section>
            </>
          )}

          {step === "review" && (
            <>
              <FileBar file={file} rows={dataRows.length} />
              {existing.loading || !plan ? (
                <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-ink-3">
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  Checking your existing contacts and opportunities…
                  {lookUp && contactMatch.total > 0 && <span className="tabular-nums">{contactMatch.done.toLocaleString()} of {contactMatch.total.toLocaleString()}</span>}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    <Stat label="New" value={summary.create} />
                    <Stat label="Updates" value={summary.update} />
                    <Stat label="Skipped" value={summary.skip} muted />
                    <Stat label="Problems" value={summary.fail} danger={summary.fail > 0} />
                    <Stat label="New contacts" value={summary.newContacts} muted />
                  </div>
                  {lookUp && contactMatch.failed && (
                    <p role="alert" className="flex items-start gap-1.5 text-[12.5px] text-amber-300">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      Existing contacts couldn&apos;t be checked, so rows may create contacts you already have. Go back and try again.
                    </p>
                  )}
                  {(existing.limited || existing.failed) && (
                    <p className="flex items-start gap-1.5 text-[12.5px] text-amber-300">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {existing.failed
                        ? "Existing opportunities couldn't be checked, so duplicates won't be detected."
                        : "You can only see your own opportunities, so duplicates are only checked against those."}
                    </p>
                  )}

                  <section className="space-y-2">
                    <h3 className="text-[13px] font-medium text-ink">First {Math.min(5, rows.length)} rows</h3>
                    <div className="overflow-x-auto rounded-xl border border-line">
                      <table className="w-full text-left text-[12.5px]">
                        <thead className="border-b border-line bg-surface-2 text-[12px] text-ink-3">
                          <tr className="whitespace-nowrap">
                            <th scope="col" className="h-9 px-3 font-medium">Row</th>
                            <th scope="col" className="h-9 px-3 font-medium">Opportunity</th>
                            <th scope="col" className="h-9 px-3 font-medium">Contact</th>
                            <th scope="col" className="h-9 px-3 font-medium">Pipeline › Stage</th>
                            <th scope="col" className="h-9 px-3 text-right font-medium">Value</th>
                            <th scope="col" className="h-9 px-3 font-medium">Status</th>
                            <th scope="col" className="h-9 px-3 font-medium">Owner</th>
                            <th scope="col" className="h-9 px-3 font-medium">Will be</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {plan.entries.slice(0, 5).map((e) => {
                            const r = e.row;
                            const pill = ACTION_PILL[e.action];
                            return (
                              <tr key={r.line} className="h-10 align-middle">
                                <td className="px-3 tabular-nums text-ink-4">{r.line}</td>
                                <td className="max-w-[150px] truncate px-3 font-medium text-ink" title={r.title}>{r.title || "—"}</td>
                                <td className="max-w-[140px] truncate px-3 text-ink-2" title={r.contact.email || r.contact.phone}>
                                  {r.contact.name || r.contact.email || r.contact.phone || "—"}
                                  {e.contactRef?.pending && <span className="ml-1 text-[11px] text-ink-4">(new)</span>}
                                </td>
                                <td className="max-w-[170px] truncate px-3 text-ink-2">{r.pipeline ? `${r.pipeline.name} › ${r.stage?.name || "—"}` : "—"}</td>
                                <td className="px-3 text-right tabular-nums text-ink-2">{r.provided.has("value") ? formatCurrency(r.deal.value, currency) : "—"}</td>
                                <td className="px-3 capitalize text-ink-2">{r.deal.status || "open"}</td>
                                <td className="max-w-[110px] truncate px-3 text-ink-2">{r.deal.owner_name || "—"}</td>
                                <td className="px-3" title={e.reason || undefined}>
                                  <StatusPill tone={pill.tone} dot={false}>{pill.label}</StatusPill>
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
                      {plural(summary.warnings, "row")} will import with a note (for example an owner that isn&apos;t a team member). They&apos;re listed in the report after the import.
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
                  ? "Sending the rows to the server… please keep this window open for a moment."
                  : "Importing on the server. You can close this window: the import carries on, and you get a notification when it is done."}
              </p>
              <div className="mx-auto h-2 max-w-md overflow-hidden rounded-full bg-surface-3">
                <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-center text-[12.5px] tabular-nums text-ink-3">
                {progress.done.toLocaleString()} of {progress.total.toLocaleString()} {progress.phase === "sending" ? "sent" : "saved"} ({pct}%)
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
                Choose Another File
              </Button>
            )}
            {step === "review" && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setStep("map")}>
                <ArrowLeft aria-hidden="true" />
                Back to Columns
              </Button>
            )}
          </div>
          {step !== "done" && (
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={step === "importing" && !serverJobId}>
              {step === "importing" ? "Close" : "Cancel"}
            </Button>
          )}
          {step === "map" && (
            <Button type="button" onClick={goReview} disabled={!hasName || !pipelines.length}>
              Review Import
            </Button>
          )}
          {step === "review" && (
            <Button type="button" onClick={runImport} disabled={!plan || !(summary?.create || summary?.update)}>
              {summary && (summary.create || summary.update)
                ? `Import ${plural(summary.create + summary.update, "Opportunity", "Opportunities")}`
                : "Nothing to Import"}
            </Button>
          )}
          {step === "importing" && (
            <Button type="button" disabled>
              <Loader2 aria-hidden="true" className="animate-spin" />
              Importing…
            </Button>
          )}
          {step === "done" && (
            <Button type="button" onClick={() => handleOpenChange(false)}>Done</Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FileBar({ file, rows, onRemove }) {
  if (!file) return null;
  return (
    <div className="flex h-12 items-center gap-3 rounded-xl border border-line bg-surface-1 px-3">
      <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-ink">{file.name}</p>
        <p className="text-[12px] tabular-nums text-ink-3">{(file.size / 1024).toFixed(1)} KB · {plural(rows, "row")}</p>
      </div>
      {onRemove && (
        <Button type="button" variant="ghost" size="icon" aria-label="Remove file" title="Remove file" onClick={onRemove} className="h-7 w-7 text-ink-4 hover:bg-surface-3 hover:text-ink">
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
      <p className={cn("text-[18px] font-semibold tabular-nums", danger ? "text-red-300" : muted ? "text-ink-2" : "text-ink")}>{Number(value || 0).toLocaleString()}</p>
    </div>
  );
}

function ProblemList({ entries, onDownload }) {
  if (!entries.length) return null;
  return (
    <section className="space-y-2 rounded-xl border border-line bg-surface-1 p-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-medium text-ink">{plural(entries.length, "row")} won&apos;t be imported</h3>
        <Button type="button" variant="ghost" size="sm" onClick={onDownload} className="text-blue-300">
          <Download aria-hidden="true" />
          Download These Rows
        </Button>
      </div>
      <ul className="space-y-1 text-[12.5px]">
        {entries.slice(0, 6).map((e) => (
          <li key={e.row.line} className="flex gap-2">
            <span className="w-14 shrink-0 tabular-nums text-ink-4">Row {e.row.line}</span>
            <span className={e.action === "fail" ? "text-red-300" : "text-ink-2"}>{e.reason}</span>
          </li>
        ))}
      </ul>
      {entries.length > 6 && <p className="text-[12px] text-ink-4">…and {plural(entries.length - 6, "more row")}. Download the rows to see them all.</p>}
    </section>
  );
}

function DoneSummary({ outcome, onDownload }) {
  const { counts, results, error } = outcome;
  const reasons = new Map();
  for (const r of results) {
    if (!r.reason || (r.outcome !== "failed" && r.outcome !== "skipped")) continue;
    const key = `${r.outcome}: ${r.reason.replace(/“[^”]*”/g, "“…”")}`;
    reasons.set(key, (reasons.get(key) || 0) + 1);
  }
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const hasReport = results.some((r) => r.reason);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat label="Created" value={counts.created} />
        <Stat label="Updated" value={counts.updated} />
        <Stat label="Skipped" value={counts.skipped} muted />
        <Stat label="Failed" value={counts.failed} danger={counts.failed > 0} />
        <Stat label="New contacts" value={counts.contactsCreated} muted />
      </div>
      {error && <p role="alert" className="text-[12.5px] text-red-300">The import stopped early: {error}</p>}
      {top.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="text-[13px] font-medium text-ink">Why some rows weren&apos;t imported</h3>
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
          Download Report (CSV)
        </Button>
      )}
    </div>
  );
}
