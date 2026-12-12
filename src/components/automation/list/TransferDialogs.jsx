/** Import from JSON, "Copy to other sub-accounts" and the bulk-action results dialog. */
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileJson, Loader2, Upload, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { FormDialog, SearchInput, EmptyState } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";
import { listScoped } from "@/lib/tenantScope";
import { countSteps } from "@/components/automation/workflowModel";
import { buildImportDocs, describeUnresolved, exportWorkflow, parseBundle, MAX_IMPORT_BYTES } from "./workflowTransfer.js";
import { friendlyError } from "./workflowListModel.js";
import { createWorkflowDocs, loadTransferLookups, newAutomationId } from "./workflowData.js";

// ---- Import -------------------------------------------------------------------------------

/**
 * Pick an export file, see what it contains and what will need re-selecting here, then import (as drafts).
 * props: open, onOpenChange, lookups (this sub-account; may still be loading), folderLabel, onImport(portables) -> Promise
 */
export function ImportDialog({ open, onOpenChange, lookups, folderLabel, onImport, busy }) {
  const { t } = useTranslation("automation");
  const [file, setFile] = useState(null); // { name, parsed }
  const inputRef = useRef(null);
  useEffect(() => { if (open) setFile(null); }, [open]);

  const read = async (f) => {
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) { setFile({ name: f.name, parsed: { error: t("list.transfer.tooLarge") } }); return; }
    const text = await f.text().catch(() => "");
    setFile({ name: f.name, parsed: parseBundle(text) });
  };

  const preview = useMemo(() => {
    if (!file?.parsed?.workflows || lookups?.loading) return null;
    return buildImportDocs(file.parsed.workflows, lookups, { subAccountId: "preview", ownerUid: null, newId: (i) => `preview_${i}` });
  }, [file, lookups]);

  const workflows = file?.parsed?.workflows || [];
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("list.transfer.importTitle")}
      description={folderLabel ? t("list.transfer.importBodyIn", { folder: folderLabel }) : t("list.transfer.importBody")}
      submitText={workflows.length ? t("list.transfer.importN", { count: workflows.length }) : t("list.transfer.import")}
      submitDisabled={!workflows.length || !preview}
      submitting={busy}
      onSubmit={() => onImport(workflows)}
    >
      <div className="space-y-4">
        <div
          className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line-2 bg-surface-1 px-4 py-6 text-center"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); read(e.dataTransfer.files?.[0]); }}
        >
          <FileJson aria-hidden="true" className="h-6 w-6 text-ink-3" />
          <p className="text-[13px] text-ink-2">{file ? file.name : t("list.transfer.drop")}</p>
          <input ref={inputRef} type="file" accept=".json,application/json" className="sr-only" aria-label={t("list.transfer.file")} onChange={(e) => { read(e.target.files?.[0]); e.target.value = ""; }} />
          <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}><Upload aria-hidden="true" /> {t("list.transfer.choose")}</Button>
        </div>

        {file?.parsed?.error && (
          <p role="alert" className="flex items-start gap-2 rounded-md border border-red-500/25 bg-red-500/10 p-2.5 text-[12.5px] text-red-200">
            <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />{file.parsed.error}
          </p>
        )}

        {workflows.length > 0 && (
          !preview ? (
            <p className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />{t("list.transfer.checking")}</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {preview.map((p, i) => (
                <li key={i} className="px-3 py-2 text-[13px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate font-medium text-ink">{p.name}</span>
                    <span className="shrink-0 text-[12px] tabular-nums text-ink-3">{t("list.transfer.steps", { count: countSteps(p.data.steps) })}</span>
                  </div>
                  {p.unresolved.length > 0 ? (
                    <p className="mt-0.5 flex items-start gap-1.5 text-[12px] text-amber-300"><AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t("list.transfer.notFound", { what: describeUnresolved(p.unresolved) })}</p>
                  ) : (
                    <p className="mt-0.5 text-[12px] text-ink-3">{t("list.transfer.allFound")}</p>
                  )}
                </li>
              ))}
            </ul>
          )
        )}
      </div>
    </FormDialog>
  );
}

// ---- Copy to other sub-accounts ------------------------------------------------------------

/**
 * Agency owners: copy workflows into other sub-accounts of the agency, as drafts owned by them. Each sub-account is
 * written in one batch (all of its copies, or none).
 * props: open, onOpenChange, items: [{ workflow, sourceAccountId }], excludeAccountId, ownerUid,
 *        sourceLookups: { [accountId]: lookups } already loaded (others are loaded on demand), onDone()
 */
export function CopyToAccountsDialog({ open, onOpenChange, items, excludeAccountId, ownerUid, sourceLookups = {}, onDone }) {
  const { t } = useTranslation("automation");
  const [accounts, setAccounts] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState(new Set());
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setPicked(new Set()); setResults(null); setSearch(""); setError("");
    listScoped("SubAccount")
      .then((subs) => {
        if (!alive) return;
        setAccounts(subs
          .filter((s) => !s.deletion_requested_at && s.lifecycle_status !== "deleted" && s.id !== excludeAccountId)
          .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
      })
      .catch((err) => { if (alive) { setAccounts([]); setError(friendlyError(err)); } });
    return () => { alive = false; };
  }, [open, excludeAccountId]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (accounts || []).filter((a) => !q || String(a.name || "").toLowerCase().includes(q));
  }, [accounts, search]);

  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const run = async () => {
    if (results) { onOpenChange(false); return; }
    setRunning(true);
    try {
      // Portable copies, made once (each source sub-account names its own templates, pipelines, ...).
      const lookupsBySource = { ...sourceLookups };
      const portables = [];
      for (const { workflow, sourceAccountId } of items) {
        if (!lookupsBySource[sourceAccountId]) lookupsBySource[sourceAccountId] = await loadTransferLookups(sourceAccountId);
        portables.push(exportWorkflow(workflow, lookupsBySource[sourceAccountId]));
      }
      const out = [];
      for (const id of picked) {
        const account = accounts.find((a) => a.id === id);
        try {
          const target = await loadTransferLookups(id);
          const built = buildImportDocs(portables, target, { subAccountId: id, ownerUid, folderId: null, newId: newAutomationId });
          await createWorkflowDocs(id, built);
          out.push({ id, name: account?.name || id, ok: true, unresolved: built.flatMap((b) => b.unresolved) });
        } catch (err) {
          out.push({ id, name: account?.name || id, ok: false, reason: friendlyError(err) });
        }
      }
      setResults(out);
      if (out.some((r) => r.ok)) onDone?.();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setRunning(false);
    }
  };

  const n = items.length;
  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!running) onOpenChange(v); }}
      title={n === 1 ? t("list.transfer.copyOne", { name: items[0]?.workflow?.name || t("list.transfer.workflow") }) : t("list.transfer.copyN", { count: n })}
      description={t("list.transfer.copyBody")}
      submitText={results ? t("common:actions.done") : picked.size ? t("list.transfer.copyTo", { count: picked.size }) : t("list.transfer.copy")}
      submitDisabled={!results && (!picked.size || !n)}
      submitting={running}
      onSubmit={run}
    >
      {results ? (
        <ul className="divide-y divide-line rounded-lg border border-line" aria-live="polite">
          {results.map((r) => (
            <li key={r.id} className="flex items-start gap-2 px-3 py-2 text-[13px]">
              {r.ok ? <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> : <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />}
              <span className="min-w-0">
                <span className="font-medium text-ink">{r.name}</span>
                <span className="block text-[12px] text-ink-3">
                  {r.ok ? (r.unresolved.length ? t("list.transfer.copiedPartial", { what: describeUnresolved(r.unresolved) }) : t("list.transfer.copiedAll")) : r.reason}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : accounts === null ? (
        <SkeletonList rows={4} dense avatar={false} trailing={false} label={t("list.transfer.loadingAccounts")} className="rounded-lg border border-line" />
      ) : (
        <div className="space-y-3">
          {error && <p role="alert" className="text-[12.5px] text-red-300">{error}</p>}
          {accounts.length === 0 ? (
            <EmptyState compact title={t("list.transfer.noAccounts")} body={t("list.transfer.noAccountsBody")} />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <SearchInput value={search} onChange={setSearch} placeholder={t("list.transfer.searchAccounts")} size="sm" className="flex-1" onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(picked.size === shown.length ? new Set() : new Set(shown.map((a) => a.id)))}>
                  {picked.size === shown.length && shown.length ? t("common:actions.clear") : t("list.transfer.selectAll")}
                </Button>
              </div>
              <ul className="max-h-[45vh] overflow-y-auto rounded-lg border border-line">
                {shown.map((a) => (
                  <li key={a.id} className="border-b border-line last:border-0">
                    <label className={cn("flex cursor-pointer items-center gap-3 px-3 py-2 text-[13.5px] transition-colors hover:bg-surface-2", picked.has(a.id) && "bg-surface-2")}>
                      <input type="checkbox" className="accent-[#2563eb]" checked={picked.has(a.id)} onChange={() => toggle(a.id)} />
                      <span className="truncate text-ink">{a.name || t("list.transfer.untitledAccount")}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </FormDialog>
  );
}

// ---- Bulk results ---------------------------------------------------------------------------

/** result: summarizeBulk() output. */
export function BulkResultDialog({ result, onOpenChange }) {
  const { t } = useTranslation("automation");
  const rows = result ? [...result.failed.map((r) => ({ ...r, tone: "red" })), ...result.skipped.map((r) => ({ ...r, tone: "amber" }))] : [];
  return (
    <FormDialog open={Boolean(result)} onOpenChange={onOpenChange} title={result?.title || ""} description={result?.ok.length ? t("list.transfer.doneN", { count: result.ok.length }) : undefined} size="sm" cancelText={t("common:actions.close")}>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {rows.map((r, i) => (
          <li key={`${r.name}-${i}`} className="flex items-start gap-2 px-3 py-2 text-[13px]">
            {r.tone === "red" ? <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-400" /> : <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />}
            <span className="min-w-0"><span className="font-medium text-ink">{r.name}</span><span className="block text-[12px] text-ink-3">{r.reason}</span></span>
          </li>
        ))}
      </ul>
    </FormDialog>
  );
}
