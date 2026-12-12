/**
 * Contacts > Import > "Import history" (GoHighLevel parity): every CSV import of the sub-account (contacts,
 * companies, opportunities), newest first: file, what it imported, rows, created / updated / failed, who, when, and
 * the problems as a CSV. Reads the server jobs of the import types; "Load more" pages on by time.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, RefreshCw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { pgListJobs } from "@/lib/contactsApi";
import { revertImport } from "@/lib/bulkMessagingApi";
import { confirmAction } from "@/components/app/confirm";
import { csvFileName, failuresCsv, statusMeta } from "@/lib/bulkActionModel";
import { IMPORT_TYPE_LIST, filterImportRows, importHistoryRow } from "@/lib/importHistoryModel";
import { downloadCsvFile } from "@/utils/csvHelper";
import { Button } from "@/components/ui/button";
import { SkeletonTableRows } from "@/components/ui/skeleton";
import { EmptyState, Section, StatusPill } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

const PAGE = 50;
const SELECT = "h-8 rounded-lg border border-line-2 bg-surface-2 px-2 text-[12.5px] text-ink";

export default function ImportHistory({ accountId }) {
  const { t } = useTranslation("contacts");
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [status, setStatus] = useState("all");
  const [object, setObject] = useState("all");

  const load = useCallback(async (before = null) => {
    if (!accountId) return;
    setLoading(true);
    try {
      const page = await pgListJobs(accountId, { limit: PAGE, types: IMPORT_TYPE_LIST, before });
      setJobs((prev) => (before ? [...prev, ...page] : page));
      setMore(page.length >= PAGE);
    } catch (e) {
      toast.error(e?.message || t("import.history.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [accountId, t]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => filterImportRows(jobs.map(importHistoryRow), { status, object }), [jobs, status, object]);
  const download = (r) => downloadCsvFile(failuresCsv(r.view), csvFileName(r.view, "errors"));
  // Undo: the contacts this import created go to the Recycle Bin (a bulk delete of its own); updated ones stay.
  const [undoing, setUndoing] = useState(null);
  const undo = async (r) => {
    const ok = await confirmAction({
      title: t("import.history.undo_title", { file: r.file }),
      description: t("import.history.undo_body", { count: r.created, n: formatNumber(r.created) }),
      confirmText: t("import.history.undo"),
      tone: "danger",
    });
    if (!ok) return;
    setUndoing(r.id);
    try {
      await revertImport(accountId, r.id);
      toast.success(t("import.history.undo_started"));
      await load();
    } catch (e) {
      toast.error(e?.message || t("import.history.undo_failed"));
    } finally {
      setUndoing(null);
    }
  };
  const when = (ms) => (ms ? formatDateTime(new Date(ms)) : "—");

  return (
    <Section
      title={t("import.history.title")}
      description={t("import.history.description")}
      actions={(
        <div className="flex items-center gap-2">
          <select aria-label={t("import.history.filter_object")} className={SELECT} value={object} onChange={(e) => setObject(e.target.value)}>
            {["all", "contacts", "companies", "opportunities"].map((o) => <option key={o} value={o}>{t(`import.history.objects.${o}`)}</option>)}
          </select>
          <select aria-label={t("import.history.filter_status")} className={SELECT} value={status} onChange={(e) => setStatus(e.target.value)}>
            {["all", "running", "completed", "with_errors", "failed"].map((o) => <option key={o} value={o}>{t(`import.history.statuses.${o}`)}</option>)}
          </select>
          <Button variant="ghost" size="sm" onClick={() => load()} disabled={loading} aria-label={t("import.history.refresh")}>
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
      flush
    >
      {!loading && rows.length === 0 ? (
        <EmptyState compact icon={FileSpreadsheet} title={t("import.history.empty_title")} body={t("import.history.empty_body")} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-line text-[11.5px] uppercase tracking-wide text-ink-4">
              <tr>
                {["file", "object", "status", "rows", "created", "updated", "failed", "by", "started", "completed", "actions"].map((c) => (
                  <th key={c} scope="col" className={`whitespace-nowrap px-3 py-2 font-medium ${["rows", "created", "updated", "failed"].includes(c) ? "text-right" : ""}`}>
                    {c === "actions" ? <span className="sr-only">{t("import.history.cols.actions")}</span> : t(`import.history.cols.${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 ? <SkeletonTableRows rows={5} cols={11} /> : null}
              {rows.map((r) => {
                const m = statusMeta(r.status);
                return (
                  <tr key={r.id} className="border-b border-line/60 last:border-0">
                    <td className="max-w-[240px] truncate px-3 py-2 font-medium text-ink" title={r.file}>{r.file || "—"}</td>
                    <td className="px-3 py-2 text-ink-2">{t(`import.history.objects.${r.object}`)}</td>
                    <td className="px-3 py-2"><StatusPill tone={m.tone}>{m.label}</StatusPill></td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber(r.rows)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber(r.created)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatNumber(r.updated)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${r.failed ? "text-red-300" : ""}`}>{formatNumber(r.failed)}</td>
                    <td className="max-w-[160px] truncate px-3 py-2 text-ink-2" title={r.by}>{r.by || "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-ink-3">{when(r.startedAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-ink-3">{r.running ? t("import.history.running") : when(r.completedAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {r.undone && <span className="text-[12px] text-ink-3">{t("import.history.undone")}</span>}
                      {r.canUndo && (
                        <Button variant="ghost" size="sm" onClick={() => undo(r)} disabled={undoing === r.id} aria-label={t("import.history.undo_for", { file: r.file })}>
                          <Undo2 aria-hidden="true" className="h-3.5 w-3.5" /> {t("import.history.undo")}
                        </Button>
                      )}
                      {r.hasErrors && (
                        <Button variant="ghost" size="sm" onClick={() => download(r)} aria-label={t("import.history.download_errors_for", { file: r.file })}>
                          <Download aria-hidden="true" className="h-3.5 w-3.5" /> {t("import.history.download_errors")}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {more && (
            <div className="flex justify-center py-2">
              <Button variant="ghost" size="sm" disabled={loading} onClick={() => load(jobs[jobs.length - 1]?.created_at || null)}>{t("import.history.load_more")}</Button>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
