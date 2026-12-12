import { useCallback, useEffect, useState } from "react";
import { Download, FileDown, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, Section, StatusPill } from "@/components/app/kit";
import { SkeletonTable } from "@/components/ui/skeleton";
import catalog from "@/lib/auditCatalog";
import { downloadAuditExport, listAuditExports } from "@/lib/auditLogApi";
import { exportStatus, formatAuditTime, formatBytes, moduleLabel } from "@/lib/auditLogModel";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/** What an export covered, in a few words. */
function filtersText(f = {}, timeZone, t) {
  const parts = [];
  if (f.from || f.to) parts.push(t("logs.exports.covers_range", { from: f.from ? formatAuditTime(f.from, timeZone).date : t("logs.exports.covers_start"), to: f.to ? formatAuditTime(f.to, timeZone).date : t("logs.exports.covers_now") }));
  if (f.module) parts.push(moduleLabel(catalog, f.module));
  if (f.action) parts.push(catalog.actions[f.action]?.label || f.action);
  if (f.actors?.length) parts.push(t("logs.exports.covers_users", { count: f.actors.length }));
  if (f.documentId) parts.push(t("logs.exports.covers_id", { id: f.documentId }));
  return parts.join(" · ") || t("logs.exports.covers_everything");
}

/** The Exports tab: CSV exports of this log, newest first, with a download link while the file exists. */
export default function AuditExportsTab({ target, timeZone, refreshKey = 0 }) {
  const { t } = useTranslation("audit");
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);

  const targetKey = JSON.stringify(target);
  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const res = await listAuditExports(JSON.parse(targetKey));
      setItems(Array.isArray(res.exports) ? res.exports : []);
    } catch (err) {
      setError(err?.message || t("logs.exports.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [targetKey, t]);

  useEffect(() => { load(); }, [load, refreshKey]);

  // While an export is being built, check again every few seconds.
  const pending = items.some((e) => e.status === "queued" || e.status === "running");
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setInterval(() => load({ quiet: true }), 4000);
    return () => clearInterval(timer);
  }, [pending, load]);

  const download = async (e) => {
    setBusy(e.id);
    try {
      const res = await downloadAuditExport(target, e.id);
      if (res?.url) window.open(res.url, "_blank", "noopener");
    } catch (err) {
      toast.error(err?.message || t("logs.exports.download_failed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section flush title={t("logs.exports.title")} description={t("logs.exports.description")} actions={
      <Button variant="outline" size="sm" onClick={() => load()} aria-label={t("logs.exports.refresh")}><RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} /> {t("common:actions.refresh")}</Button>
    }>
      {error ? (
        <EmptyState compact icon={FileDown} title={t("logs.exports.error_title")} body={error} action={<Button size="sm" variant="outline" onClick={() => load()}>{t("logs.actions.try_again")}</Button>} />
      ) : loading && !items.length ? (
        <SkeletonTable rows={4} cols={5} label={t("common:status.loading")} />
      ) : !items.length ? (
        <EmptyState compact icon={FileDown} title={t("logs.exports.empty_title")} body={t("logs.exports.empty_body")} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left" aria-label={t("logs.exports.table_label")}>
            <thead>
              <tr className="border-b border-line text-[12px] text-ink-3">
                <th scope="col" className="px-5 py-2.5 font-medium">{t("logs.exports.created")}</th>
                <th scope="col" className="px-3 py-2.5 font-medium">{t("logs.exports.created_by")}</th>
                <th scope="col" className="px-3 py-2.5 font-medium">{t("logs.exports.covers")}</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">{t("logs.exports.rows")}</th>
                <th scope="col" className="px-3 py-2.5 font-medium">{t("logs.exports.status")}</th>
                <th scope="col" className="px-5 py-2.5 text-right font-medium"><span className="sr-only">{t("common:actions.download")}</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const st = exportStatus(e);
                const when = formatAuditTime(e.created_at, timeZone);
                return (
                  <tr key={e.id} className="border-b border-line last:border-0 text-[12.5px]">
                    <td className="px-5 py-2.5 align-top text-ink"><span className="block tabular-nums">{when.date}</span><span className="block text-[11.5px] text-ink-3">{when.time}</span></td>
                    <td className="px-3 py-2.5 align-top text-ink-2">{e.created_by?.name || e.created_by?.email || "—"}</td>
                    <td className="px-3 py-2.5 align-top text-ink-2">{filtersText(e.filters, timeZone, t)}</td>
                    <td className="px-3 py-2.5 text-right align-top tabular-nums text-ink">{e.status === "ready" || e.status === "expired" ? formatNumber(Number(e.row_count || 0)) : "—"}{e.truncated ? "+" : ""}</td>
                    <td className="px-3 py-2.5 align-top">
                      <StatusPill tone={st.tone}>{st.label}</StatusPill>
                      {e.error && <p className="mt-1 text-[11.5px] text-red-300">{e.error}</p>}
                    </td>
                    <td className="px-5 py-2.5 text-right align-top">
                      {e.status === "ready" ? (
                        <Button variant="outline" size="sm" disabled={busy === e.id} onClick={() => download(e)} aria-label={t("logs.exports.download_from", { when: when.full })}>
                          <Download aria-hidden="true" /> {formatBytes(e.size_bytes)}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
